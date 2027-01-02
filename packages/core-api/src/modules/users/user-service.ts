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
 * actor must be a root admin. That rule is stated once, in `user-access.ts`, which this service
 * and the `/users/:userId` route gate both apply, rather than being implicit in which route prefix
 * the request arrived on — which is how the two halves came to disagree about their guards in the
 * first place.
 *
 * Every write here runs in its caller's unit of work (a write route's), so the several
 * repository calls of one operation commit together or not at all. `passwordHash`, the one column
 * `UserRepository` deliberately never serves, is read and set through `UserCredentialsRepository`.
 */
import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { LeagueMembershipRepository, PasswordResetTokenRepository, RefreshTokenRepository, SquadMembershipRepository, SquadRepository, UserCredentials, UserCredentialsRepository, UserRepository } from '@poolmaster/shared/db';
import {
  declaredStatusMove,
  isActiveAccount,
  accountDeleteRefusal,
  assertNever,
  DELETABLE_USER_STATUSES,
  isKnownLocale,
  isKnownTimeZone,
  USER_STATUS_MOVES,
  userStatusMoveAllowed,
  UserStatus,
  type AccountDeleteFacts,
  type ColorScheme,
  type PasswordResetLinkOutcome,
  type TimeFormat,
  type User,
  CodedError,
  AccountDeleteRefusal,
  EmailChangedBy,
} from '@poolmaster/shared/domain';
import { takenKeyOf, UniqueKey } from '../../core/unique-key-taken';
import type { PasswordChangedNotifier } from '../auth/password-changed-notifier';
import type { EmailChangeUndoService } from '../auth/email-change-undo-service';
import type { PasswordResetService } from '../auth/password-reset-service';
import { hashPassword, isPasswordOf } from '../auth/password-hash';
import { hashRefreshToken } from '../auth/refresh-token-hash';
import { hasUserDeleteDependencies, isLastRootAdminUnderLock, requireRootAdminLeft, type UserDeleteDependencyCounts } from './user-lifecycle';
import { UserAccess, userAccessRefusal, type UserWriteActor } from './user-access';

/** 409: the email or username is another account's. It names the field of the save it is about (#4534). */
function identifierTakenError(code: 'ACCOUNT_EMAIL_TAKEN' | 'ACCOUNT_USERNAME_TAKEN'): CodedError<'ACCOUNT_EMAIL_TAKEN'> | CodedError<'ACCOUNT_USERNAME_TAKEN'> {
  return code === 'ACCOUNT_EMAIL_TAKEN'
    ? new CodedError(code, 'That email address is already in use. Choose another email address.', { field: 'email' })
    : new CodedError(code, 'That username is already taken. Choose another username.', { field: 'username' });
}

/** The 409 a delete answers for each reason it is refused. */
function accountDeleteError(refusal: AccountDeleteRefusal): CodedError {
  switch (refusal) {
    case AccountDeleteRefusal.ACCOUNT_ACTIVE:
      return new CodedError('ACCOUNT_DELETE_REQUIRES_INACTIVE', 'Account must be inactive before it can be permanently deleted');
    case AccountDeleteRefusal.LAST_ROOT_ADMIN:
      return new CodedError('ACCOUNT_LAST_ROOT_ADMIN', 'This is the only root admin. Promote another root admin before deleting the account.');
    case AccountDeleteRefusal.LEAGUE_RECORDS:
      return new CodedError('ACCOUNT_DELETE_DEPENDENCIES_EXIST', 'Account still owns or belongs to league-scoped data. Remove those relationships before deleting the account.');
    default:
      return assertNever(refusal);
  }
}

export type { UserWriteActor } from './user-access';

export interface UserProfileUpdate {
  firstName: string;
  lastName: string;
  email: string;
  /** Left out, unchanged. */
  username?: string;
  /** Root admin only; left out, unchanged. */
  isRootAdmin?: boolean;
  /** Needed when a person changes their own email (#4619). */
  currentPassword?: string;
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
  /** Kept alive across the change; every other session is revoked. */
  currentRefreshToken?: string | null;
}

/** The leagues' and the squads' owners' counts of what still names an account, which block its delete. */
export interface UserDependents {
  leagueMemberships: Pick<LeagueMembershipRepository, 'countOfUser'>;
  squadMemberships: Pick<SquadMembershipRepository, 'countOfUser'>;
  squads: Pick<SquadRepository, 'countCreatedBy'>;
}

/** The one implementation of each `User` operation, for every caller. */
export class UserService {
  constructor(
    private readonly users: Pick<UserRepository, 'findById' | 'findHolderOtherThan' | 'editProfile' | 'setPreferences' | 'setRootAdmin' | 'moveStatus' | 'lockForSessionChange' | 'lockActiveRootAdmins' | 'countOtherActiveRootAdmins' | 'holdForDelete' | 'deleteHeld'>,
    private readonly userCredentials: Pick<UserCredentialsRepository, 'findByUserId' | 'setPasswordHash'>,
    private readonly refreshTokens: Pick<RefreshTokenRepository, 'revokeAllOfUser' | 'deleteAllOfUser'>,
    private readonly passwordResetTokens: Pick<PasswordResetTokenRepository, 'cancelOpen' | 'deleteAllOfUser'>,
    private readonly passwordChanged: PasswordChangedNotifier,
    private readonly emailChanged: Pick<EmailChangeUndoService, 'changeEmail'>,
    private readonly resetLinks: Pick<PasswordResetService, 'sendResetLink'>,
    private readonly now: Clock,
    private readonly dependents: UserDependents,
    /** The system config's `security.passwordHashCost`. */
    private readonly passwordHashCost: number,
    private readonly logger?: FastifyBaseLogger,
  ) {}

  // --- Reads ------------------------------------------------------------------

  /** Read one — A6: `self` or `rootAdmin`. */
  async readUser(actor: UserWriteActor, targetUserId: string): Promise<User> {
    return this.requireReadableUser(actor, targetUserId);
  }

  /**
   * Why `deleteUser` would refuse the account now, or null when it would delete it (#4662): the
   * same rule over the same facts, read without the delete's locks. An active account is answered
   * from its status alone.
   */
  async deletionRefusal(actor: UserWriteActor, targetUserId: string): Promise<AccountDeleteRefusal | null> {
    const user = await this.requireReadableUser(actor, targetUserId);
    const byStatus = accountDeleteRefusal({ status: user.status, isLastRootAdmin: false, hasLeagueRecords: false });
    if (byStatus !== null) return byStatus;
    const [otherRootAdmins, counts] = await Promise.all([
      user.isRootAdmin === true ? this.users.countOtherActiveRootAdmins(user.id) : null,
      this.countDeleteDependencies(user.id),
    ]);
    return accountDeleteRefusal({ status: user.status, isLastRootAdmin: otherRootAdmins === 0, hasLeagueRecords: hasUserDeleteDependencies(counts) });
  }

  // --- Profile writes ---------------------------------------------------------

  /**
   * The user `actor` may change (A6), for a write another module performs on the account, such
   * as which categories of email it gets.
   */
  async writableUser(actor: UserWriteActor, targetUserId: string): Promise<User> {
    return this.requireWritableUser(actor, targetUserId);
  }

  /**
   * Every field of one profile save (#3132): name and email, the username, and (root admin only)
   * the root-admin role. The route's unit of work holds them, so a refused part leaves nothing
   * written; each identifier is checked before the first write. A save sent at the same moment as
   * another account's that took the same email or username first passed the check too (#3211): it
   * answers as the check does, by running it again, email first, as register does.
   *
   * A person's own new email address needs their current password and ends their other sessions, as
   * their new password does (#4619): either one changes how the account signs in. The session of
   * `currentRefreshToken` stays. A root admin's change to another account asks for neither.
   * Don't use for: how the site shows things to them. Use `updatePreferences`.
   */
  async updateProfile(
    actor: UserWriteActor,
    targetUserId: string,
    updates: UserProfileUpdate,
    currentRefreshToken?: string | null,
  ): Promise<User> {
    if (updates.isRootAdmin !== undefined) this.requireRootAdmin(actor, 'change a root-admin role');
    const user = await this.requireWritableUser(actor, targetUserId);
    const email = updates.email.trim().toLowerCase();
    const changesOwnEmail = actor.userId === user.id && email !== user.email;
    // A password sent is always checked, so sending the address the account already has never reads as a change a wrong password made.
    if (changesOwnEmail || (actor.userId === user.id && updates.currentPassword !== undefined)) await this.requireCurrentPassword(user.id, updates.currentPassword);
    await this.assertIdentifierAvailable(email, user.id, 'ACCOUNT_EMAIL_TAKEN');
    const username = updates.username?.trim().toLowerCase();
    const renames = username !== undefined && username !== user.username;
    if (renames) await this.assertIdentifierAvailable(username, user.id, 'ACCOUNT_USERNAME_TAKEN');

    // The role goes first: its last-root-admin check locks the root admins before this save
    // writes the user's row, the same order a suspension takes, so the two cannot deadlock.
    const changesRole = updates.isRootAdmin !== undefined && updates.isRootAdmin !== (user.isRootAdmin === true);
    if (changesRole) await this.setRootAdmin(actor, user.id, updates.isRootAdmin === true);
    const profile = { email, firstName: updates.firstName.trim(), lastName: updates.lastName.trim(), ...(renames ? { username } : {}) };
    // A new address is written with its undo link and the notice to the old one, or not at all (#2680).
    let updated: User;
    try {
      updated = email === user.email
        ? await this.users.editProfile(user.id, profile)
        : await this.emailChanged.changeEmail({
          user,
          updates: profile,
          changedBy: actor.userId === user.id ? EmailChangedBy.ACCOUNT_OWNER : EmailChangedBy.ROOT_ADMIN,
          changedAt: this.now(),
        });
    } catch (error: unknown) {
      const taken = takenKeyOf(error);
      if (taken === null) throw error;
      await this.assertIdentifierAvailable(email, user.id, 'ACCOUNT_EMAIL_TAKEN');
      if (renames) await this.assertIdentifierAvailable(username, user.id, 'ACCOUNT_USERNAME_TAKEN');
      throw identifierTakenError(taken === UniqueKey.USER_EMAIL ? 'ACCOUNT_EMAIL_TAKEN' : 'ACCOUNT_USERNAME_TAKEN');
    }
    // After the address, whose write holds the account's row: a refresh in flight is revoked with the rest (#1264).
    if (changesOwnEmail) await this.revokeSessions(user.id, currentRefreshToken);
    this.logger?.info({
      action: 'userService.updateProfile.success',
      data: { userId: updated.id, actorUserId: actor.userId, renamed: renames, roleChanged: changesRole },
    }, 'Updated user profile');
    return updated;
  }

  /**
   * Changes how the site shows things to one user: time zone, language, time format and color
   * scheme. What is left out stays as it is; null clears it.
   * Don't use for: their name, email or username. Use `updateProfile`.
   */
  async updatePreferences(
    actor: UserWriteActor,
    targetUserId: string,
    updates: UserPreferencesUpdate,
  ): Promise<User> {
    const user = await this.requireWritableUser(actor, targetUserId);
    assertKnownDisplayPreferences(updates);

    // `undefined` means "leave it"; `null` means "clear it". The port keeps that distinction,
    // so this passes the caller's intent straight through.
    const updated = await this.users.setPreferences(user.id, {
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
    const refusal = userAccessRefusal(UserAccess.OWN_ACCOUNT, actor, targetUserId);
    if (refusal) throw refusal;
    await this.requireCurrentPassword(targetUserId, request.currentPassword);

    const passwordHash = await hashPassword(request.newPassword, this.passwordHashCost);
    const changedAt = this.now();

    await this.userCredentials.setPasswordHash(targetUserId, passwordHash);
    // Every other session ends; the caller's own stays signed in.
    await this.revokeSessions(targetUserId, request.currentRefreshToken);
    // A reset link sent before the change must not undo it (#847).
    await this.passwordResetTokens.cancelOpen(targetUserId, changedAt);
    this.logger?.info({
      action: 'userService.changePassword.success',
      data: { userId: targetUserId },
    }, 'Changed own password');
    // In the change's unit of work; it is sent after the commit, so a delivery failure never undoes the change (#848, #3646).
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
      throw new CodedError(
        'ACCOUNT_SUSPENDED',
        'This account is suspended. Only a root admin can change its status.',
      );
    }
    // Any two statuses are a declared move (`USER_STATUS_MOVES`), and the same status returned above.
    const move = declaredStatusMove(USER_STATUS_MOVES, user.status, status);
    if (move === null) throw new Error(`USER_STATUS_MOVES declares no move from ${user.status} to ${status}.`);
    const updated = isActiveAccount({ status })
      ? await this.users.moveStatus(user.id, move)
      // One unit of work, so the account is never out of ACTIVE with live refresh tokens.
      : await this.rejectingLastRootAdmin('setStatus', user.id, async () => {
        // Leaving ACTIVE, an account must not take the platform's last active root admin with it.
        // The root admins' lock comes first; the member's row is among them or is no root admin's.
        if (isActiveAccount(user)) {
          await requireRootAdminLeft(this.users, user, 'This is the only root admin. Promote another root admin before deactivating the account.');
        }
        // Behind the member's lock, so a refresh in flight commits its new
        // token first and is revoked with the rest (#1264). The status update would take the same
        // row lock; taking it first says so, and keeps the order if the update ever moves.
        await this.users.lockForSessionChange(user.id);
        const moved = await this.users.moveStatus(user.id, move);
        if (moved === null) return null;
        await this.revokeSessions(user.id, keepRefreshToken);
        return moved;
      });

    if (updated === null) {
      this.logger?.warn({
        action: 'userService.setStatus.lostRace',
        data: { userId: user.id, from: user.status, to: status, actorUserId: actor.userId },
      }, 'Another request changed the account\'s status between this request\'s read and its write');
      throw new CodedError(
        'ACCOUNT_STATUS_CHANGED',
        'This account\'s status changed while your request was in flight. Refresh and try again.',
      );
    }

    this.logger?.info({
      action: 'userService.setStatus.success',
      data: { userId: user.id, from: user.status, to: status, actorUserId: actor.userId },
    }, 'Changed user status');
    return updated;
  }

  /** Refuses a delete by the one rule the account's deletion read answers, each reason with its code. */
  private requireDeletable(userId: string, facts: AccountDeleteFacts): void {
    const refusal = accountDeleteRefusal(facts);
    if (refusal === null) return;
    this.logger?.warn({
      action: 'userService.delete.refused',
      data: { userId, refusal },
    }, 'Rejected an account delete');
    throw accountDeleteError(refusal);
  }

  /** What still names an account: the delete counts it behind the account's row lock (`UserRepository.holdForDelete`), the deletion read without. */
  private async countDeleteDependencies(userId: string): Promise<UserDeleteDependencyCounts> {
    const { leagueMemberships, squadMemberships, squads } = this.dependents;
    const [leagueCount, squadMembershipCount, createdSquadCount] = await Promise.all([
      leagueMemberships.countOfUser(userId),
      squadMemberships.countOfUser(userId),
      squads.countCreatedBy(userId),
    ]);
    return { leagueCount, squadMembershipCount, createdSquadCount };
  }

  /**
   * Permanent delete — `self` or `rootAdmin`, and the ONE place the account's status gates a
   * write rather than filtering a read (access rule A9, "the one exception"): an ACTIVE account
   * is refused; an INACTIVE or SUSPENDED one may go. The status and the league-scoped rows that
   * block the delete are read again behind the account's row lock (#3048, #3561): an account that
   * came back to ACTIVE after this request read it answers 409 ACCOUNT_STATUS_CHANGED, one that
   * joined a league meanwhile answers 409 ACCOUNT_DELETE_DEPENDENCIES_EXIST, and it stays. One that
   * another delete removed first (its own, or a root admin's) answers 404 USER_NOT_FOUND.
   */
  async deleteUser(
    actor: UserWriteActor,
    targetUserId: string,
    confirmationEmail: string,
  ): Promise<void> {
    const user = await this.requireWritableUser(actor, targetUserId);

    // The status is asked before the email typed back, and before any lock is taken.
    this.requireDeletable(user.id, { status: user.status, isLastRootAdmin: false, hasLeagueRecords: false });

    if (user.email !== confirmationEmail) {
      this.logger?.warn({
        action: 'userService.delete.confirmationMismatch',
        data: { userId: user.id },
      }, 'Rejected delete due to email confirmation mismatch');
      throw new CodedError(
        'ACCOUNT_DELETE_CONFIRMATION_MISMATCH',
        'Delete confirmation email must match the account email',
      );
    }

    const outcome = await this.rejectingLastRootAdmin('delete', user.id, async () => {
      // Belt and braces with the disable gate: a root admin who went inactive before that rule
      // existed can still reach delete, and that must not be the path that empties the
      // root-admin set. Their locks come before the account's, as every account write takes them.
      const isLastRootAdmin = await isLastRootAdminUnderLock(this.users, user);
      // Counted behind the account's row lock, which a join or a seat for the account waits for
      // (#3561): one that inserted first is counted, so the delete is refused, not failed.
      const hold = await this.users.holdForDelete(user.id, DELETABLE_USER_STATUSES);
      if (hold !== 'HELD') return hold;
      const counts = await this.countDeleteDependencies(user.id);
      this.requireDeletable(user.id, { status: user.status, isLastRootAdmin, hasLeagueRecords: hasUserDeleteDependencies(counts) });
      // The account's row is held first, then its sessions and links go, in the order a refresh
      // takes them (#1264): the other order deadlocks with a refresh under way.
      await this.refreshTokens.deleteAllOfUser(user.id);
      await this.passwordResetTokens.deleteAllOfUser(user.id);
      await this.users.deleteHeld(user.id, DELETABLE_USER_STATUSES);
      return 'DELETED' as const;
    });

    // Another delete of the account (its own, or a root admin's) ran first, behind the same locks:
    // the account is gone, as a delete sent after it would find it.
    if (outcome === 'GONE') {
      this.logger?.warn({
        action: 'userService.delete.alreadyDeleted',
        data: { userId: user.id, actorUserId: actor.userId },
      }, 'Another delete removed the account between this request\'s read and its delete');
      throw new CodedError('USER_NOT_FOUND', `User not found: ${user.id}`);
    }
    if (outcome === 'STATUS_CHANGED') {
      this.logger?.warn({
        action: 'userService.delete.lostRace',
        data: { userId: user.id, actorUserId: actor.userId },
      }, 'The account came back to active between this request\'s read and its delete');
      throw new CodedError(
        'ACCOUNT_STATUS_CHANGED',
        'This account\'s status changed while your request was in flight. Refresh and try again.',
      );
    }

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

    await this.rejectingLastRootAdmin('setRootAdmin', user.id, async () => {
      if (!nextValue) {
        await requireRootAdminLeft(this.users, user, 'Cannot remove the last remaining root admin.');
      }
      await this.users.setRootAdmin(user.id, nextValue);
      if (!nextValue) {
        // Demotion revokes sessions so the removed authority cannot be used until re-login.
        await this.refreshTokens.revokeAllOfUser(user.id, this.now(), null);
      }
    });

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
      if (err instanceof CodedError && err.code === 'ACCOUNT_LAST_ROOT_ADMIN') {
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
    return this.requireAccess(UserAccess.WRITE, actor, targetUserId);
  }

  /**
   * Leaving the site and coming back are the member's own (#2415): a root admin sets another
   * account's status with `setStatus`, so these refuse anyone else's account.
   */
  private async requireOwnAccount(actor: UserWriteActor, targetUserId: string): Promise<User> {
    return this.requireAccess(UserAccess.OWN_ACCOUNT, actor, targetUserId);
  }

  /** A6 again — reads of one user are the same two callers. */
  private async requireReadableUser(actor: UserWriteActor, targetUserId: string): Promise<User> {
    return this.requireAccess(UserAccess.READ, actor, targetUserId);
  }

  /** The account `actor` may have `access` to (`user-access.ts`), or its 403. */
  private async requireAccess(access: UserAccess, actor: UserWriteActor, targetUserId: string): Promise<User> {
    const refusal = userAccessRefusal(access, actor, targetUserId);
    if (refusal) {
      this.logger?.warn({
        action: 'userService.forbidden',
        data: { access, userId: targetUserId, actorUserId: actor.userId },
      }, 'Rejected a user operation by a caller who may not reach this account');
      throw refusal;
    }
    return this.requireUser(targetUserId);
  }

  private requireRootAdmin(actor: UserWriteActor, what: string): void {
    if (!actor.isRootAdmin) {
      throw new CodedError(
        'ROOT_ADMIN_ACCESS_REQUIRED',
        `Root-admin authority is required to ${what}.`,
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
      throw new CodedError('USER_NOT_FOUND', `User not found: ${userId}`);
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
    throw identifierTakenError(code);
  }

  /** Refuses a change to how an account signs in, its password or its email, unless it is sent with the current password. */
  private async requireCurrentPassword(userId: string, currentPassword: string | undefined): Promise<void> {
    if (currentPassword === undefined) {
      this.logger?.warn({
        action: 'userService.currentPassword.missing',
        data: { userId },
      }, 'Rejected an account change sent without the current password');
      throw new CodedError('CURRENT_PASSWORD_REQUIRED', 'Enter your current password.', { field: 'currentPassword' });
    }
    const credentials = await this.requireCredentials(userId);
    // Every account signs up with a password; provider sign-in, which would make one without, is
    // not built. A missing hash is a broken row (a 500), not a refusal a caller can get.
    if (!credentials.passwordHash) {
      throw new Error(`Account ${userId} has no password hash.`);
    }
    if (!await isPasswordOf(currentPassword, credentials.passwordHash)) {
      this.logger?.warn({
        action: 'userService.currentPassword.wrong',
        data: { userId },
      }, 'Rejected an account change sent with a wrong current password');
      throw new CodedError('INVALID_CURRENT_PASSWORD', 'Current password is incorrect.', { field: 'currentPassword' });
    }
  }

  /**
   * Revokes the user's live refresh tokens, all but the one `keepRefreshToken` names: the
   * caller's own, when they change their password or email or inactivate themselves and stay signed in.
   */
  private revokeSessions(userId: string, keepRefreshToken: string | null | undefined): Promise<number> {
    return this.refreshTokens.revokeAllOfUser(userId, this.now(), keepRefreshToken ? hashRefreshToken(keepRefreshToken) : null);
  }

  /** `passwordHash` is a secret `UserRepository` never returns; the password change compares against it. */
  private async requireCredentials(userId: string): Promise<UserCredentials> {
    const credentials = await this.userCredentials.findByUserId(userId);
    if (!credentials) {
      throw new CodedError('USER_NOT_FOUND', `User not found: ${userId}`);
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
    throw new CodedError('TIME_ZONE_UNKNOWN', `Unknown time zone: ${timezone}.`, { field: 'timezone' });
  }
  const locale = preferences.locale?.trim();
  if (locale && !isKnownLocale(locale)) {
    throw new CodedError('LOCALE_UNKNOWN', `Unknown locale: ${locale}.`, { field: 'locale' });
  }
}

function normalizeOptional(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
