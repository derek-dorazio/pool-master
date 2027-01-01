/**
 * AuthService — business logic for authentication and token management.
 *
 * Handles user registration, login, JWT issuance/refresh, and logout.
 * Passwords are hashed with bcrypt (`password-hash.ts`). Refresh tokens are persisted in Postgres.
 *
 * #202 step 3.4 — user reads and the registration write go through `UserRepository`. This
 * file previously held the FOURTH hand-rolled User shape (`UserProfile`), the fourth copy of
 * the row→domain enum mapping, and two more hand-written email-or-username lookups. The port
 * method those two asked for, `findByIdentifier`, was added in step 3.2 for exactly this and
 * is now wired here.
 *
 * Refresh tokens go through `RefreshTokenRepository`, and the one `passwordHash` read through
 * `UserCredentialsRepository`, which `UserRepository` deliberately never serves (#3004).
 */

import type { Clock } from '../../core/clock';
import { sign, type JwtPayload } from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { RefreshTokenRepository, UserCredentials, UserCredentialsRepository, UserRepository } from '@poolmaster/shared/db';
import { AuthProvider, isKnownLocale, isKnownTimeZone, isSuspendedAccount, type UserStatus, type User } from '@poolmaster/shared/domain';
import { FIRST_ROOT_ADMIN_ENV, type Credential, type FirstRootAdmin } from '../../core/config';
import { keepWhateverTheOutcome } from '../../core/unit-of-work';
import { hashPassword, isPasswordOf } from './password-hash';
import { hashRefreshToken } from './refresh-token-hash';
import { takenKeyOf, UniqueKey } from '../../core/unique-key-taken';
import type { ApiErrorCode } from '@poolmaster/contract';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** What the signup form read from the browser (#1039); either may be missing. */
export interface SignupDisplayPreferences {
  timezone?: string;
  locale?: string;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
  sessionId: string;
  /** How long the access token and the refresh token are good for, which their cookies live as long as. */
  accessTokenSeconds: number;
  refreshTokenSeconds: number;
}

/** The session lifetimes the system config names (`session`). */
export interface SessionLifetimes {
  readonly accessTokenSeconds: number;
  readonly refreshTokenDays: number;
  readonly rotatedTokenGraceMs: number;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** The first root admin's name until they change it on their profile. */
const FIRST_ROOT_ADMIN_NAME = { firstName: 'Root', lastName: 'Admin' } as const;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class AuthError extends Error {
  constructor(
    message: string,
    public readonly code: ApiErrorCode,
    public readonly statusCode: number = 401,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/** Owns sign-up, sign-in, token issue and refresh, and sign-out; no other code issues a token. */
export class AuthService {
  constructor(
    private readonly users: Pick<UserRepository, 'findById' | 'findActiveRootAdmins' | 'findByIdentifier' | 'create' | 'recordSignIn' | 'lockForSessionChange'>,
    private readonly refreshTokens: Pick<RefreshTokenRepository, 'findByTokenHash' | 'issue' | 'rotate' | 'revokeByTokenHash' | 'revokeSession'>,
    private readonly userCredentials: Pick<UserCredentialsRepository, 'findByUserId'>,
    private readonly now: Clock,
    /** Signs every access token this service issues. */
    private readonly jwtSecret: Credential,
    private readonly sessions: SessionLifetimes,
    /** The system config's `security.passwordHashCost`. */
    private readonly passwordHashCost: number,
    private readonly logger?: FastifyBaseLogger,
  ) {}

  /**
   * Registers a new user with username/email/password and returns a token pair. The time zone
   * and locale the signup form read from the browser are kept, when given; with none the member
   * sees US Eastern and en-US.
   */
  async register(
    username: string,
    email: string,
    password: string,
    firstName: string,
    lastName: string,
    preferences: SignupDisplayPreferences = {},
  ): Promise<{ user: User; tokens: TokenPair }> {
    const normalizedUsername = normalizeUsername(username);
    const normalizedEmail = normalizeEmail(email);
    if (preferences.timezone !== undefined && !isKnownTimeZone(preferences.timezone)) {
      throw new AuthError(`Unknown time zone: ${preferences.timezone}.`, 'TIME_ZONE_UNKNOWN', 400);
    }
    if (preferences.locale !== undefined && !isKnownLocale(preferences.locale)) {
      throw new AuthError(`Unknown locale: ${preferences.locale}.`, 'LOCALE_UNKNOWN', 400);
    }
    this.logger?.debug({
      action: 'authService.register.start',
      data: {
        username: normalizedUsername,
        email: normalizedEmail,
      },
    }, 'Registering user account');

    await this.assertIdentifierAvailability(normalizedUsername, normalizedEmail);

    const passwordHash = await hashPassword(password, this.passwordHashCost);

    const user = await this.users.create({
      email: normalizedEmail,
      username: normalizedUsername,
      firstName,
      lastName,
      isRootAdmin: false,
      authProvider: AuthProvider.EMAIL,
      ...(preferences.timezone !== undefined && { timezone: preferences.timezone }),
      ...(preferences.locale !== undefined && { locale: preferences.locale }),
    }, { passwordHash }).catch(async (error: unknown) => {
      // A sign-up sent at the same moment passed the check above too and took the address or
      // username first (#2869): answer as the check does, by running it again. Which unique
      // index Postgres reports when both are taken (a username that is the email) depends on
      // the indexes' build order, so the key alone cannot say which refusal comes first.
      const taken = takenKeyOf(error);
      if (taken !== null) await this.assertIdentifierAvailability(normalizedUsername, normalizedEmail);
      if (taken === UniqueKey.USER_EMAIL) throw emailTakenError();
      if (taken === UniqueKey.USER_USERNAME) throw usernameTakenError();
      throw error;
    });

    const tokens = await this.startSession(user);
    this.logger?.info({
      action: 'authService.register.success',
      data: {
        userId: user.id,
        isRootAdmin: user.isRootAdmin === true,
      },
    }, 'Registered user account');

    return { user, tokens };
  }

  /**
   * Makes the platform's first root admin from the sign-in the task was started with (#3293), only
   * when no active root admin exists; a platform with one is left as it is, and so is every
   * existing account. Run once at start, in one unit of work. With no root admin and no sign-in
   * to make one from, or a sign-in whose email or username another account holds, the task does
   * not start. Answers whether it made one. The password and its hash never reach a log line or an error message.
   */
  async makeFirstRootAdmin(firstRootAdmin: FirstRootAdmin | null): Promise<boolean> {
    if ((await this.users.findActiveRootAdmins()).length > 0) return false;
    if (firstRootAdmin === null) {
      throw new Error(`No root admin exists and the first one's sign-in is not set: set ${Object.values(FIRST_ROOT_ADMIN_ENV).join(', ')}.`);
    }
    const email = normalizeEmail(firstRootAdmin.email);
    const username = normalizeUsername(firstRootAdmin.username);
    const held = await this.users.findByIdentifier(email) !== null ? 'email'
      : username !== email && await this.users.findByIdentifier(username) !== null ? 'username'
        : null;
    if (held !== null) {
      // Another task starting at the same moment may have made the root admin after the check
      // above (#3543): its account holds the sign-in, and theirs stands. Refused only while there
      // is still none.
      if ((await this.users.findActiveRootAdmins()).length > 0) return false;
      throw new Error(`No root admin exists, and the first root admin's ${held} belongs to another account, which is never changed: set another.`);
    }
    const passwordHash = await hashPassword(firstRootAdmin.password.reveal(), this.passwordHashCost);
    const user = await this.users.create({
      email,
      username,
      firstName: FIRST_ROOT_ADMIN_NAME.firstName,
      lastName: FIRST_ROOT_ADMIN_NAME.lastName,
      isRootAdmin: true,
      authProvider: AuthProvider.EMAIL,
    }, { passwordHash }).catch(async (error: unknown) => {
      // Another task starting at the same moment made it first: theirs stands.
      if (takenKeyOf(error) !== null && (await this.users.findActiveRootAdmins()).length > 0) return null;
      throw error;
    });
    if (user === null) return false;
    this.logger?.info({ action: 'authService.firstRootAdmin.made', data: { userId: user.id } }, 'Made the first root admin');
    return true;
  }

  /**
   * Authenticates a user with username-or-email/password and returns a token pair.
   * Don't use for: an account just made active again. Use `issueSessionForUser`.
   */
  async login(identifier: string, password: string): Promise<{ user: User; tokens: TokenPair }> {
    const normalizedIdentifier = normalizeIdentifier(identifier);
    const identifierType = normalizedIdentifier.includes('@') ? 'email' : 'username';
    this.logger?.debug({
      action: 'authService.login.start',
      data: {
        identifierType,
      },
    }, 'Authenticating user');
    // One question, not two: email and username are both @unique and login accepts either.
    const user = await this.users.findByIdentifier(normalizedIdentifier);
    // The hash is read separately and by id, because `UserRepository` deliberately never
    // returns it — nothing that reads a user should be handed a secret.
    const credentials = user ? await this.readCredentials(user.id) : null;
    if (!user || !credentials?.passwordHash) {
      this.logger?.warn({
        action: 'authService.login.invalidCredentials',
        data: {
          identifierType,
        },
      }, 'Rejected login for missing or passwordless user');
      throw new AuthError('Invalid username, email, or password', 'INVALID_CREDENTIALS');
    }
    // An inactive account signs in, because reactivating or deleting it needs a session
    // (DOMAIN-OPERATIONS A9). A suspended one is refused, but only after the password check
    // (`startSession`): refusing before it would tell a stranger the account exists.
    const valid = await isPasswordOf(password, credentials.passwordHash);
    if (!valid) {
      this.logger?.warn({
        action: 'authService.login.invalidCredentials',
        data: {
          userId: user.id,
          identifierType,
        },
      }, 'Rejected login for invalid password');
      throw new AuthError('Invalid username, email, or password', 'INVALID_CREDENTIALS');
    }

    const tokens = await this.startSession(user);
    this.logger?.info({
      action: 'authService.login.success',
      data: {
        userId: user.id,
        isRootAdmin: user.isRootAdmin === true,
      },
    }, 'Authenticated user');

    return { user, tokens };
  }

  /**
   * Validates a refresh token and issues a new access token.
   */
  async refresh(refreshTokenValue: string): Promise<TokenPair> {
    this.logger?.debug({
      action: 'authService.refresh.start',
    }, 'Refreshing session');
    const stored = await this.refreshTokens.findByTokenHash(hashRefreshToken(refreshTokenValue));

    const now = this.now();
    if (stored?.rotatedAt && now.getTime() - stored.rotatedAt.getTime() > this.sessions.rotatedTokenGraceMs) {
      // A token a refresh replaced has come back after the two-tab grace window: someone holds a
      // copy of it. Whoever refreshed first may be the thief, so the whole session ends (#1229).
      // Behind the member's lock, so a rotation in flight commits its new token first and the
      // revoke sees it (#1264). The refusal below rolls the request's unit of work back, so the
      // revoke is kept whatever becomes of that unit: it runs once the unit ends, in a unit of its
      // own (#3237, #3250). The 401 still goes out, and still would if the revoke itself failed.
      const { userId, sessionId } = stored;
      await keepWhateverTheOutcome(async () => {
        await this.users.lockForSessionChange(userId);
        const revokedCount = await this.refreshTokens.revokeSession(userId, sessionId, now);
        this.logger?.warn({
          action: 'authService.refresh.reuseDetected',
          data: { userId, sessionId, revokedCount },
        }, 'Ended a session because a rotated refresh token was used again');
      });
      throw new AuthError('Invalid or expired refresh token', 'INVALID_REFRESH_TOKEN');
    }

    if (!stored || stored.revokedAt || stored.expiresAt < now) {
      this.logger?.warn({
        action: 'authService.refresh.invalidToken',
      }, 'Rejected refresh for invalid or expired token');
      throw new AuthError('Invalid or expired refresh token', 'INVALID_REFRESH_TOKEN');
    }
    // An inactive account keeps its session, for the same reason it may sign in (A9). A suspended
    // one does not (#2415): suspending revokes its sessions, and this refuses any it missed.
    const user = await this.users.findById(stored.userId);
    // Its account's delete, which takes its tokens too, committed since the token was read.
    if (user === null) {
      this.logger?.warn({
        action: 'authService.refresh.accountGone',
        data: { userId: stored.userId },
      }, 'Rejected refresh for a deleted account');
      throw new AuthError('Invalid or expired refresh token', 'INVALID_REFRESH_TOKEN');
    }
    this.refuseSuspended(user, 'authService.refresh.suspended');

    // Revoke the old refresh token (rotation). The read above is not enough: two refreshes with
    // the same token can both see it live, so only the one whose conditional update revokes it
    // may issue the next token (#1175). One unit of work, so a failed insert leaves the old token
    // live rather than signing the member out. The member's lock comes first, so a reuse revoke
    // under way finishes before this rotation reads the token (#1264).
    await this.users.lockForSessionChange(stored.userId);
    if (!await this.refreshTokens.rotate(stored.id, now)) {
      this.logger?.warn({
        action: 'authService.refresh.alreadyRotated',
        data: {
          userId: user.id,
          sessionId: stored.sessionId,
        },
      }, 'Rejected refresh for a token another refresh already rotated');
      throw new AuthError('Invalid or expired refresh token', 'INVALID_REFRESH_TOKEN');
    }
    const tokens = await this.issueTokens(
      user.id,
      user.email,
      user.isRootAdmin === true,
      stored.sessionId,
    );
    this.logger?.info({
      action: 'authService.refresh.success',
      data: {
        userId: user.id,
        sessionId: stored.sessionId,
      },
    }, 'Refreshed session');
    return tokens;
  }

  /**
   * Revokes a refresh token (logout).
   */
  async logout(refreshTokenValue: string): Promise<void> {
    this.logger?.debug({
      action: 'authService.logout.start',
    }, 'Revoking refresh token');
    const revokedCount = await this.refreshTokens.revokeByTokenHash(hashRefreshToken(refreshTokenValue), this.now());
    this.logger?.info({
      action: 'authService.logout.success',
      data: {
        revokedCount,
      },
    }, 'Revoked refresh token');
  }

  /**
   * A new session for an account that has just been made active again (Come back to the site), so
   * it can be used at once: its access and refresh tokens. 404 USER_NOT_FOUND.
   * Don't use for: signing someone in. Use `login`, which checks the password.
   */
  async issueSessionForUser(userId: string): Promise<TokenPair> {
    this.logger?.debug({
      action: 'authService.issueSession.start',
      data: { userId },
    }, 'Issuing session for existing user');
    const user = await this.users.findById(userId);
    if (!user) {
      this.logger?.warn({
        action: 'authService.issueSession.notFound',
        data: { userId },
      }, 'Cannot issue session for missing user');
      throw new AuthError('User not found', 'USER_NOT_FOUND', 404);
    }
    // Its one caller has just made the account active again. An inactive account may sign in
    // anyway (access rule A9), and `startSession` refuses a suspended one.
    const tokens = await this.startSession(user);
    this.logger?.info({
      action: 'authService.issueSession.success',
      data: { userId: user.id },
    }, 'Issued session for existing user');
    return tokens;
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  /**
   * A new session for `user`: its tokens, and the user's last sign-in stamped (#1882). Every
   * way a session starts goes through here (sign-in, sign-up, a session issued for a user); a
   * refresh continues one and does not.
   */
  private async startSession(user: User): Promise<TokenPair> {
    this.refuseSuspended(user, 'authService.startSession.suspended');
    const tokens = await this.issueTokens(user.id, user.email, user.isRootAdmin === true);
    try {
      await this.users.recordSignIn(user.id, this.now());
    } catch (error) {
      // Last sign-in is informational: a failed stamp is logged and the session still starts.
      this.logger?.warn({
        action: 'authService.signIn.stampFailed',
        data: { userId: user.id },
        err: error,
      }, 'Could not record the last sign-in');
    }
    return tokens;
  }

  /** A suspended account starts or continues no session (#2415): 403 `ACCOUNT_SUSPENDED`. */
  private refuseSuspended(user: { id: string; status: UserStatus }, action: string): void {
    if (!isSuspendedAccount(user)) return;
    this.logger?.warn({ action, data: { userId: user.id } }, 'Refused a session for a suspended account');
    throw new AuthError('This account is suspended.', 'ACCOUNT_SUSPENDED', 403);
  }

  private async issueTokens(
    userId: string,
    email: string,
    isRootAdmin: boolean,
    sessionId: string = randomUUID(),
  ): Promise<TokenPair> {
    this.logger?.debug({
      action: 'authService.issueTokens.start',
      data: {
        userId,
        sessionId,
        isRootAdmin,
      },
    }, 'Issuing auth tokens');
    const now = Math.floor(this.now().getTime() / 1000);

    const accessToken = sign(
      { sub: userId, email, isRootAdmin, sid: sessionId, iat: now, exp: now + this.sessions.accessTokenSeconds } satisfies JwtPayload,
      this.jwtSecret.reveal(),
    );

    const refreshTokenValue = randomUUID();
    const expiresAt = new Date(this.now().getTime() + this.sessions.refreshTokenDays * 24 * 60 * 60 * 1000);

    await this.refreshTokens.issue({
      tokenHash: hashRefreshToken(refreshTokenValue),
      sessionId,
      userId,
      expiresAt,
    });
    this.logger?.info({
      action: 'authService.issueTokens.success',
      data: {
        userId,
        sessionId,
      },
    }, 'Issued auth tokens');

    return {
      accessToken,
      refreshToken: refreshTokenValue,
      csrfToken: randomUUID(),
      sessionId,
      accessTokenSeconds: this.sessions.accessTokenSeconds,
      refreshTokenSeconds: this.sessions.refreshTokenDays * 24 * 60 * 60,
    };
  }

  /**
   * The one user column `UserRepository` never returns. Read by id, after the port has
   * resolved the identifier, so the lookup and the secret stay separate concerns.
   */
  private readCredentials(userId: string): Promise<UserCredentials | null> {
    return this.userCredentials.findByUserId(userId);
  }

  private async assertIdentifierAvailability(
    normalizedUsername: string,
    normalizedEmail: string,
  ): Promise<void> {
    const emailCollision = await this.users.findByIdentifier(normalizedEmail);

    if (emailCollision) {
      this.logger?.warn({
        action: 'authService.assertIdentifierAvailability.emailCollision',
        data: {
          email: normalizedEmail,
          conflictingUserId: emailCollision.id,
        },
      }, 'Rejected registration for duplicate email');
      throw emailTakenError();
    }

    if (normalizedUsername === normalizedEmail) {
      return;
    }

    const usernameCollision = await this.users.findByIdentifier(normalizedUsername);

    if (usernameCollision) {
      this.logger?.warn({
        action: 'authService.assertIdentifierAvailability.usernameCollision',
        data: {
          username: normalizedUsername,
          conflictingUserId: usernameCollision.id,
        },
      }, 'Rejected registration for duplicate username');
      throw usernameTakenError();
    }
  }
}

/** The refusal of a sign-up whose email address an account already holds. */
function emailTakenError(): AuthError {
  return new AuthError('Email is already in use', 'ACCOUNT_EMAIL_TAKEN', 409);
}

/** The refusal of a sign-up whose username an account already holds. */
function usernameTakenError(): AuthError {
  return new AuthError('Username is already in use', 'ACCOUNT_USERNAME_TAKEN', 409);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

/** A sign-in identifier as sign-in matches it: trimmed, without case. */
export function normalizeIdentifier(identifier: string): string {
  return identifier.trim().toLowerCase();
}


