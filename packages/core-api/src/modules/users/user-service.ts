/**
 * The `User` operations. One implementation per operation, for every caller (#202 step 3.4).
 *
 * This replaces `admin/user-service.ts` and `account/service.ts`, which implemented the same
 * operations twice — once for a root admin acting on somebody, once for a user acting on
 * themselves. `docs/DOMAIN-OPERATIONS.md` lists them as eight pairs that are **one operation
 * with two callers**: disable, enable, delete, revoke sessions, read one, list, update
 * profile/username/preferences.
 *
 * **Scope is a parameter of the operation, not a second operation.** Every method takes the
 * actor and the subject. When they are the same id it is self-service; when they differ the
 * actor must be a root admin. That rule is stated once, in `requireWritableUser` and
 * `requireReadableUser`, rather than being implicit in which route prefix the request arrived
 * on — which is how the two halves came to disagree about their guards in the first place.
 *
 * `prisma` is a constructor parameter for the three things that are not single-aggregate
 * operations — `$transaction`, the five-table delete cascade, the refresh-token revoke, all
 * in `user-lifecycle.ts` — plus the one column `UserRepository` deliberately never serves,
 * `passwordHash`.
 */
import type { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import type { FastifyBaseLogger } from 'fastify';
import type { UserRepository } from '@poolmaster/shared/db';
import {
  isActiveAccount,
  isKnownLocale,
  isKnownTimeZone,
  userStatusMoveAllowed,
  UserStatus,
  type ColorScheme,
  type PasswordResetLinkOutcome,
  type TimeFormat,
  type User,
} from '@poolmaster/shared/domain';
import { UserOperationError } from './user-errors';
import { lockMemberRow } from '../../adapters';
import type { PasswordChangedNotifier } from '../auth/password-changed-notifier';
import type { EmailChangeUndoService } from '../auth/email-change-undo-service';
import type { PasswordResetService } from '../auth/password-reset-service';
import { EmailChangedBy } from '../email';
import { forgettingReads, ReadMemoKey } from '../../core/request-read-memo';
import {
  cancelOpenPasswordResetTokens,
  countUserDeleteDependencies,
  deleteUserCascade,
  hasUserDeleteDependencies,
  requireRootAdminLeft,
  revokeUserSessions,
} from './user-lifecycle';

const BCRYPT_ROUNDS = 12;

/** Who is asking. Both fields come straight off the authenticated request. */
export interface UserWriteActor {
  userId: string;
  isRootAdmin: boolean;
}

export interface UserProfileUpdate {
  firstName: string;
  lastName: string;
  email: string;
}

export interface UserPreferencesUpdate {
  timezone?: string | null;
  locale?: string | null;
  timeFormat?: TimeFormat | null;
  colorScheme?: ColorScheme | null;
}

export interface PasswordChangeRequest {
  currentPassword: string;
  newPassword: string;
  confirmNewPassword: string;
  /** Kept alive across the change; every other session is revoked. */
  currentRefreshToken?: string | null;
}

/** The one implementation of each `User` operation, for every caller. */
export class UserService {
  constructor(
    private readonly users: UserRepository,
    private readonly prisma: PrismaClient,
    private readonly passwordChanged: PasswordChangedNotifier,
    private readonly emailChanged: Pick<EmailChangeUndoService, 'changeEmail'>,
    private readonly resetLinks: Pick<PasswordResetService, 'sendResetLink'>,
    private readonly logger?: FastifyBaseLogger,
  ) {}

  // --- Reads ------------------------------------------------------------------

  /** Read one — A6: `self` or `rootAdmin`. */
  async readUser(actor: UserWriteActor, targetUserId: string): Promise<User> {
    return this.requireReadableUser(actor, targetUserId);
  }

  // --- Profile writes ---------------------------------------------------------

  /**
   * The user `actor` may change (A6), for a write another module performs on the account, such
   * as which categories of email it gets.
   */
  async writableUser(actor: UserWriteActor, targetUserId: string): Promise<User> {
    return this.requireWritableUser(actor, targetUserId);
  }

  async updateProfile(
    actor: UserWriteActor,
    targetUserId: string,
    updates: UserProfileUpdate,
  ): Promise<User> {
    const user = await this.requireWritableUser(actor, targetUserId);
    const email = updates.email.trim().toLowerCase();
    await this.assertIdentifierAvailable(email, user.id, 'ACCOUNT_EMAIL_TAKEN');

    const profile = { email, firstName: updates.firstName.trim(), lastName: updates.lastName.trim() };
    // A new address is written with its undo link and the notice to the old one, or not at all (#2680).
    const updated = email === user.email
      ? await this.users.update(user.id, profile)
      : await this.emailChanged.changeEmail({
        user,
        updates: profile,
        changedBy: actor.userId === user.id ? EmailChangedBy.ACCOUNT_OWNER : EmailChangedBy.ROOT_ADMIN,
        changedAt: new Date(),
      });
    this.logger?.info({
      action: 'userService.updateProfile.success',
      data: { userId: updated.id, actorUserId: actor.userId },
    }, 'Updated user profile');
    return updated;
  }

  async updateUsername(
    actor: UserWriteActor,
    targetUserId: string,
    username: string,
  ): Promise<User> {
    const user = await this.requireWritableUser(actor, targetUserId);
    const normalized = username.trim().toLowerCase();
    await this.assertIdentifierAvailable(normalized, user.id, 'ACCOUNT_USERNAME_TAKEN');

    const updated = await this.users.update(user.id, { username: normalized });
    this.logger?.info({
      action: 'userService.updateUsername.success',
      data: { userId: updated.id, actorUserId: actor.userId },
    }, 'Updated user username');
    return updated;
  }

  async updatePreferences(
    actor: UserWriteActor,
    targetUserId: string,
    updates: UserPreferencesUpdate,
  ): Promise<User> {
    const user = await this.requireWritableUser(actor, targetUserId);
    assertKnownDisplayPreferences(updates);

    // `undefined` means "leave it"; `null` means "clear it". The port keeps that distinction,
    // so this passes the caller's intent straight through.
    const updated = await this.users.update(user.id, {
      ...(updates.timezone !== undefined && { timezone: normalizeOptional(updates.timezone) }),
      ...(updates.locale !== undefined && { locale: normalizeOptional(updates.locale) }),
      ...(updates.timeFormat !== undefined && { timeFormat: updates.timeFormat }),
      ...(updates.colorScheme !== undefined && { colorScheme: updates.colorScheme }),
    });
    this.logger?.info({
      action: 'userService.updatePreferences.success',
      data: { userId: updated.id, actorUserId: actor.userId },
    }, 'Updated user preferences');
    return updated;
  }

  // --- Credentials ------------------------------------------------------------

  /**
   * Changing your own password — `self` only, because it requires the current one. A6
   * distinguishes this from a reset by SUBJECT, not just by precondition, so they are two
   * operations rather than one with a flag.
   */
  async changeOwnPassword(
    actor: UserWriteActor,
    targetUserId: string,
    request: PasswordChangeRequest,
  ): Promise<void> {
    if (actor.userId !== targetUserId) {
      throw new UserOperationError(
        'You may only change your own password. Use the password reset operation instead.',
        'USER_WRITE_FORBIDDEN',
        403,
      );
    }
    const credentials = await this.requireCredentials(targetUserId);

    // Every account signs up with a password; provider sign-in, which would make one without, is
    // not built. A missing hash is a broken row (a 500), not a refusal a caller can get.
    if (!credentials.passwordHash) {
      throw new Error(`Account ${targetUserId} has no password hash.`);
    }

    if (request.newPassword !== request.confirmNewPassword) {
      throw new UserOperationError(
        'New password confirmation does not match.',
        'PASSWORD_CONFIRMATION_MISMATCH',
        400,
      );
    }

    if (!await bcrypt.compare(request.currentPassword, credentials.passwordHash)) {
      this.logger?.warn({
        action: 'userService.changePassword.invalidCurrentPassword',
        data: { userId: targetUserId },
      }, 'Rejected password change due to invalid current password');
      throw new UserOperationError('Current password is incorrect.', 'INVALID_CURRENT_PASSWORD', 400);
    }

    const passwordHash = await bcrypt.hash(request.newPassword, BCRYPT_ROUNDS);
    const changedAt = new Date();

    await forgettingReads(ReadMemoKey.user, () => this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: targetUserId }, data: { passwordHash } });

      // Every other session ends; the caller's own stays signed in.
      await revokeUserSessions(tx, targetUserId, request.currentRefreshToken);
      // A reset link sent before the change must not undo it (#847).
      await cancelOpenPasswordResetTokens(tx, targetUserId, changedAt);
    }));
    this.logger?.info({
      action: 'userService.changePassword.success',
      data: { userId: targetUserId },
    }, 'Changed own password');
    // After the commit, so a send failure can never undo the change (#848).
    await this.passwordChanged.notify(targetUserId, changedAt);
  }

  /**
   * Resetting somebody else's password — `rootAdmin` (#849): the person is emailed the same reset
   * link they could ask for on sign in, under the same hourly limit, and sets the new password
   * themselves. Their sessions end when they use it, as with any reset. Answers what came of it.
   */
  async resetPassword(
    actor: UserWriteActor,
    targetUserId: string,
  ): Promise<{ outcome: PasswordResetLinkOutcome }> {
    this.requireRootAdmin(actor, 'reset another user password');
    const user = await this.requireUser(targetUserId);
    const outcome = await this.resetLinks.sendResetLink(user);
    this.logger?.info({
      action: 'userService.resetPassword.linkSent',
      data: { userId: user.id, outcome },
    }, 'Root admin sent a password reset link');
    return { outcome };
  }

  // --- Lifecycle --------------------------------------------------------------

  /**
   * Leave the site — the member's own account only (#2415): ACTIVE to INACTIVE. A root admin
   * sets another account's status with `setStatus`. Idempotent: already inactive succeeds
   * unchanged.
   *
   * Every session is revoked except `keepRefreshToken`, which the handler passes from the
   * request's cookie: an inactive account may still sign in (A9), so signing the member out
   * would only make them sign straight back in to come back.
   */
  async disableUser(
    actor: UserWriteActor,
    targetUserId: string,
    keepRefreshToken?: string | null,
  ): Promise<User> {
    const user = await this.requireOwnAccount(actor, targetUserId);
    return this.moveStatus(actor, user, UserStatus.INACTIVE, keepRefreshToken);
  }

  /** Come back — the member's own account only: INACTIVE to ACTIVE, idempotent. */
  async enableUser(actor: UserWriteActor, targetUserId: string): Promise<User> {
    const user = await this.requireOwnAccount(actor, targetUserId);
    return this.moveStatus(actor, user, UserStatus.ACTIVE);
  }

  /**
   * Set any account's status — `rootAdmin` only (#2415): Active, Inactive or Suspended. Leaving
   * ACTIVE revokes every session of the account in the same transaction, so a suspension bites
   * at once. Idempotent.
   */
  async setStatus(actor: UserWriteActor, targetUserId: string, status: UserStatus): Promise<User> {
    this.requireRootAdmin(actor, 'set another account\'s status');
    const user = await this.requireUser(targetUserId);
    return this.moveStatus(actor, user, status);
  }

  /**
   * The one status write (#2415), for the member and the root admin alike. Who may make the move
   * is `userStatusMoveAllowed`'s; the platform keeps an active root admin; leaving ACTIVE revokes
   * the account's sessions, all but `keepRefreshToken`, in one transaction with the write.
   *
   * The move is allowed on the status read before the write, so the write matches only while the
   * account still has it (#3020): a member whose request read ACTIVE or INACTIVE while a root
   * admin suspended them gets 409 ACCOUNT_STATUS_CHANGED, and the suspension stands.
   */
  private async moveStatus(
    actor: UserWriteActor,
    user: User,
    status: UserStatus,
    keepRefreshToken?: string | null,
  ): Promise<User> {
    if (user.status === status) {
      this.logger?.info({
        action: 'userService.setStatus.unchanged',
        data: { userId: user.id, status },
      }, 'User already has this status; the change is a no-op');
      return user;
    }
    // A member acts only on their own account, so `byRootAdmin` is the actor's role.
    if (!userStatusMoveAllowed({ byRootAdmin: actor.isRootAdmin, from: user.status, to: status })) {
      this.logger?.warn({
        action: 'userService.setStatus.forbidden',
        data: { userId: user.id, from: user.status, to: status },
      }, 'Rejected a status change only a root admin may make');
      // A member's own routes only ask for ACTIVE or INACTIVE, so the one move refused here starts
      // from SUSPENDED: the code names the suspension, as sign-in's refusal does.
      throw new UserOperationError(
        'This account is suspended. Only a root admin can change its status.',
        'ACCOUNT_SUSPENDED',
        403,
      );
    }
    const updated = isActiveAccount({ status })
      ? await this.users.moveStatus(user.id, user.status, status)
      // One transaction, so the account is never out of ACTIVE with live refresh tokens.
      : await this.rejectingLastRootAdmin('setStatus', user.id, () => forgettingReads(ReadMemoKey.user, () => this.prisma.$transaction(async (tx) => {
        // Leaving ACTIVE, an account must not take the platform's last active root admin with it.
        // The root admins' lock comes first; the member's row is among them or is no root admin's.
        if (isActiveAccount(user)) {
          await requireRootAdminLeft(tx, user, 'This is the only root admin. Promote another root admin before deactivating the account.');
        }
        // Behind the member's lock, as revokeSessions is, so a refresh in flight commits its new
        // token first and is revoked with the rest (#1264). The status update would take the same
        // row lock; taking it first says so, and keeps the order if the update ever moves.
        await lockMemberRow(tx, user.id);
        const { count } = await tx.user.updateMany({ where: { id: user.id, status: user.status }, data: { status } });
        if (count === 0) return null;
        await revokeUserSessions(tx, user.id, keepRefreshToken);
        return user.id;
      }))).then((movedId) => (movedId === null ? null : this.requireUser(movedId)));

    if (updated === null) {
      this.logger?.warn({
        action: 'userService.setStatus.lostRace',
        data: { userId: user.id, from: user.status, to: status, actorUserId: actor.userId },
      }, 'Another request changed the account\'s status between this request\'s read and its write');
      throw new UserOperationError(
        'This account\'s status changed while your request was in flight. Refresh and try again.',
        'ACCOUNT_STATUS_CHANGED',
        409,
      );
    }

    this.logger?.info({
      action: 'userService.setStatus.success',
      data: { userId: user.id, from: user.status, to: status, actorUserId: actor.userId },
    }, 'Changed user status');
    return updated;
  }

  /**
   * Revoke every live session — `self` or `rootAdmin`. Self-logout-everywhere and
   * `adminForceLogout` are one operation.
   */
  async revokeSessions(actor: UserWriteActor, targetUserId: string): Promise<number> {
    const user = await this.requireWritableUser(actor, targetUserId);
    // Behind the member's lock, so a refresh in flight commits its new token first and this
    // revokes it too (#1264).
    const revokedCount = await this.prisma.$transaction(async (tx) => {
      await lockMemberRow(tx, user.id);
      return revokeUserSessions(tx, user.id);
    });

    this.logger?.info({
      action: 'userService.revokeSessions.success',
      data: { userId: user.id, revokedCount },
    }, 'Revoked user sessions');
    return revokedCount;
  }

  /**
   * Permanent delete — `self` or `rootAdmin`, and the ONE place the account's status gates a
   * write rather than filtering a read (access rule A9, "the one exception"): an ACTIVE account
   * is refused; an INACTIVE or SUSPENDED one may go.
   */
  async deleteUser(
    actor: UserWriteActor,
    targetUserId: string,
    confirmationEmail: string,
  ): Promise<void> {
    const user = await this.requireWritableUser(actor, targetUserId);

    if (isActiveAccount(user)) {
      this.logger?.warn({
        action: 'userService.delete.requiresInactive',
        data: { userId: user.id },
      }, 'Rejected delete for active user');
      throw new UserOperationError(
        'Account must be inactive before it can be permanently deleted',
        'ACCOUNT_DELETE_REQUIRES_INACTIVE',
        409,
      );
    }

    if (user.email !== confirmationEmail) {
      this.logger?.warn({
        action: 'userService.delete.confirmationMismatch',
        data: { userId: user.id },
      }, 'Rejected delete due to email confirmation mismatch');
      throw new UserOperationError(
        'Delete confirmation email must match the account email',
        'ACCOUNT_DELETE_CONFIRMATION_MISMATCH',
        400,
      );
    }

    const counts = await countUserDeleteDependencies(this.prisma, user.id);
    if (hasUserDeleteDependencies(counts)) {
      this.logger?.warn({
        action: 'userService.delete.dependenciesExist',
        data: { userId: user.id, ...counts },
      }, 'Rejected delete due to remaining dependencies');
      throw new UserOperationError(
        'Account still owns or belongs to league-scoped data. Remove those relationships before deleting the account.',
        'ACCOUNT_DELETE_DEPENDENCIES_EXIST',
        409,
      );
    }

    await this.rejectingLastRootAdmin('delete', user.id, () => forgettingReads(ReadMemoKey.user, () => this.prisma.$transaction(async (tx) => {
      // Belt and braces with the disable gate: a root admin who went inactive before that rule
      // existed can still reach delete, and that must not be the path that empties the
      // root-admin set.
      await requireRootAdminLeft(tx, user, 'This is the only root admin. Promote another root admin before deleting the account.');
      await deleteUserCascade(tx, user.id);
    })));

    this.logger?.info({
      action: 'userService.delete.success',
      data: { userId: user.id, actorUserId: actor.userId },
    }, 'Deleted user');
  }

  /**
   * Grant or revoke the platform role — `rootAdmin` only.
   *
   * Self-demotion is permitted (#202): the only rule is that the platform keeps an
   * administrator, and that is the last-root-admin count, which applies to every caller.
   */
  async setRootAdmin(
    actor: UserWriteActor,
    targetUserId: string,
    nextValue: boolean,
  ): Promise<void> {
    this.requireRootAdmin(actor, 'change a root-admin role');
    const user = await this.requireUser(targetUserId);
    const currentValue = user.isRootAdmin === true;

    if (nextValue === currentValue) {
      this.logger?.debug({
        action: 'userService.setRootAdmin.noop',
        data: { userId: user.id, isRootAdmin: currentValue },
      }, 'Skipping no-op root-admin role change');
      return;
    }

    await this.rejectingLastRootAdmin('setRootAdmin', user.id, () => forgettingReads(ReadMemoKey.user, () => this.prisma.$transaction(async (tx) => {
      if (!nextValue) {
        await requireRootAdminLeft(tx, user, 'Cannot remove the last remaining root admin.');
      }
      await tx.user.update({ where: { id: user.id }, data: { isRootAdmin: nextValue } });
      if (!nextValue) {
        // Demotion revokes sessions so the removed authority cannot be used until re-login.
        await revokeUserSessions(tx, user.id);
      }
    })));

    this.logger?.info({
      action: 'userService.setRootAdmin.success',
      data: { userId: user.id, nextValue },
    }, 'Updated root-admin role');
  }

  /** Runs a removing write, logging a refusal to remove the platform's last active root admin. */
  private async rejectingLastRootAdmin<T>(operation: string, userId: string, write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (err) {
      if (err instanceof UserOperationError && err.code === 'ACCOUNT_LAST_ROOT_ADMIN') {
        this.logger?.warn({
          action: `userService.${operation}.lastRootAdminRejected`,
          data: { userId },
        }, 'Rejected removing the last active root admin');
      }
      throw err;
    }
  }

  // --- The authority rules, stated once ---------------------------------------

  /**
   * Access rule A6: a `User` is written by themselves or by a root admin. A commissioner has
   * no write row here.
   *
   * Note what is NOT checked: the account's status. Per A9 INACTIVE is a read filter, not a
   * write lock, so an inactive account can still correct its own details — which is the
   * precondition for reactivating it, not a reason to freeze it. A SUSPENDED account's sessions are
   * revoked and it cannot sign in or refresh (#2415), so it reaches here at most until its last
   * access token expires.
   */
  private async requireWritableUser(actor: UserWriteActor, targetUserId: string): Promise<User> {
    if (actor.userId !== targetUserId && !actor.isRootAdmin) {
      this.logger?.warn({
        action: 'userService.forbidden',
        data: { userId: targetUserId, actorUserId: actor.userId },
      }, 'Rejected user write by a caller who is neither the subject nor a root admin');
      throw new UserOperationError(
        'You may only change your own account.',
        'USER_WRITE_FORBIDDEN',
        403,
      );
    }
    return this.requireUser(targetUserId);
  }

  /**
   * Leaving the site and coming back are the member's own (#2415): a root admin sets another
   * account's status with `setStatus`, so these refuse anyone else's account.
   */
  private async requireOwnAccount(actor: UserWriteActor, targetUserId: string): Promise<User> {
    if (actor.userId !== targetUserId) {
      this.logger?.warn({
        action: 'userService.ownAccountRequired',
        data: { userId: targetUserId, actorUserId: actor.userId },
      }, 'Rejected leaving or returning on another account');
      throw new UserOperationError(
        'You may only leave or come back with your own account. A root admin sets another account\'s status.',
        'USER_WRITE_FORBIDDEN',
        403,
      );
    }
    return this.requireUser(targetUserId);
  }

  /** A6 again — reads of one user are the same two callers. */
  private async requireReadableUser(actor: UserWriteActor, targetUserId: string): Promise<User> {
    if (actor.userId !== targetUserId && !actor.isRootAdmin) {
      throw new UserOperationError(
        'You may only read your own account.',
        'USER_READ_FORBIDDEN',
        403,
      );
    }
    return this.requireUser(targetUserId);
  }

  private requireRootAdmin(actor: UserWriteActor, what: string): void {
    if (!actor.isRootAdmin) {
      throw new UserOperationError(
        `Root-admin authority is required to ${what}.`,
        'ROOT_ADMIN_ACCESS_REQUIRED',
        403,
      );
    }
  }

  private async requireUser(userId: string): Promise<User> {
    const user = await this.users.findById(userId);
    if (!user) {
      this.logger?.warn({
        action: 'userService.requireUser.notFound',
        data: { userId },
      }, 'User operation rejected because the user was not found');
      throw new UserOperationError(`User not found: ${userId}`, 'USER_NOT_FOUND', 404);
    }
    return user;
  }

  /**
   * Rejects an email or username already held by someone else.
   *
   * One check for both, because both columns are `@unique` and login accepts either: a
   * username that matches another account's email is just as unusable as a duplicate
   * username. `account/service.ts` had this twice, as `assertEmailAvailableForUser` and
   * `assertUsernameAvailableForUser`, identical but for the order of the `OR` arms.
   */
  private async assertIdentifierAvailable(
    identifier: string,
    targetUserId: string,
    code: 'ACCOUNT_EMAIL_TAKEN' | 'ACCOUNT_USERNAME_TAKEN',
  ): Promise<void> {
    const holder = await this.users.findHolderOtherThan(identifier, targetUserId);
    if (!holder) {
      return;
    }

    this.logger?.warn({
      action: 'userService.identifierTaken',
      errorCode: code,
      data: { userId: targetUserId, conflictingUserId: holder.id },
    }, 'Rejected user write because the identifier is already in use');
    throw new UserOperationError(
      code === 'ACCOUNT_EMAIL_TAKEN'
        ? 'That email address is already in use. Choose another email address.'
        : 'That username is already taken. Choose another username.',
      code,
      409,
    );
  }

  /**
   * The one read that stays on Prisma: `passwordHash` is a secret, so `UserRepository`
   * deliberately never returns it, and the password change has to compare against it.
   */
  private async requireCredentials(userId: string): Promise<{ passwordHash: string | null }> {
    const credentials = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true },
    });
    if (!credentials) {
      throw new UserOperationError(`User not found: ${userId}`, 'USER_NOT_FOUND', 404);
    }
    return credentials;
  }

}

/**
 * A time zone or locale the runtime can't format with would only be ignored when the member's
 * dates are shown (#1039), so it is refused here instead.
 */
function assertKnownDisplayPreferences(preferences: { timezone?: string | null; locale?: string | null }): void {
  const timezone = preferences.timezone?.trim();
  if (timezone && !isKnownTimeZone(timezone)) {
    throw new UserOperationError(`Unknown time zone: ${timezone}.`, 'TIME_ZONE_UNKNOWN', 400);
  }
  const locale = preferences.locale?.trim();
  if (locale && !isKnownLocale(locale)) {
    throw new UserOperationError(`Unknown locale: ${locale}.`, 'LOCALE_UNKNOWN', 400);
  }
}

function normalizeOptional(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
