/**
 * Who may move an account to which status (#2415), and which accounts count as active. The one
 * owner of both: services, mappers and readers call these rather than comparing statuses.
 */
import { AccountDeleteRefusal, AccountLimit, UserStatus } from '@poolmaster/contract';
import type { AnyStatusMove, StatusMove, StatusMoves } from './status-moves';

/**
 * The declared moves of an account's status (#3160): any to any. Who may make which move is
 * `userStatusMoveAllowed`'s; the table says only that every move between two statuses is one.
 */
export const USER_STATUS_MOVES = {
  [UserStatus.ACTIVE]: [UserStatus.INACTIVE, UserStatus.SUSPENDED],
  [UserStatus.INACTIVE]: [UserStatus.ACTIVE, UserStatus.SUSPENDED],
  [UserStatus.SUSPENDED]: [UserStatus.ACTIVE, UserStatus.INACTIVE],
} as const satisfies StatusMoves<UserStatus>;

/** The status an account is created in. */
export const USER_INITIAL_STATUS = UserStatus.ACTIVE;

/** A declared move of an account's status: into `To`, or any declared move. */
export type UserStatusMove<To extends UserStatus = UserStatus> = To extends UserStatus
  ? ([To] extends [AnyStatusMove<typeof USER_STATUS_MOVES>['to']] ? StatusMove<typeof USER_STATUS_MOVES, To> : never)
  : never;

/** A member's own choices: they leave the site and come back, never suspend or unsuspend. */
const MEMBER_SETTABLE: ReadonlySet<UserStatus> = new Set([UserStatus.ACTIVE, UserStatus.INACTIVE]);

/**
 * Whether the account is active: shown in views and counted (access rule A9). INACTIVE and
 * SUSPENDED accounts are both left out wherever A9 filters, and neither counts as a root admin
 * keeping the platform administered.
 */
export function isActiveAccount(user: { status: UserStatus }): boolean {
  return user.status === UserStatus.ACTIVE;
}

/**
 * What the account is limited to, or null for one that is active (#4385): an account that is not
 * active is hidden from its leagues (access rule A9). It refuses no write.
 */
export function accountLimitOf(user: { status: UserStatus }): AccountLimit | null {
  return isActiveAccount(user) ? null : AccountLimit.HIDDEN_FROM_LEAGUES;
}

/** What decides whether an account may be permanently deleted. */
export interface AccountDeleteFacts {
  status: UserStatus;
  /** It is a root admin, and no other active one is left without it. */
  isLastRootAdmin: boolean;
  /** A league membership, a seat on a team or a team it created still names it. */
  hasLeagueRecords: boolean;
}

/**
 * Why an account cannot be permanently deleted now, the first reason that applies, or null when
 * the delete takes it (#4662). Its status gates only this write (access rule A9): any but active
 * may go. The deletion read answers this, and the delete refuses by it behind its locks.
 */
export function accountDeleteRefusal({ status, isLastRootAdmin, hasLeagueRecords }: AccountDeleteFacts): AccountDeleteRefusal | null {
  if (isActiveAccount({ status })) return AccountDeleteRefusal.ACCOUNT_ACTIVE;
  if (isLastRootAdmin) return AccountDeleteRefusal.LAST_ROOT_ADMIN;
  return hasLeagueRecords ? AccountDeleteRefusal.LEAGUE_RECORDS : null;
}

/** The statuses an account may be deleted from. The delete re-checks them behind the member's lock (#3048). */
export const DELETABLE_USER_STATUSES: readonly UserStatus[] = Object.values(UserStatus).filter((status) => accountDeleteRefusal({ status, isLastRootAdmin: false, hasLeagueRecords: false }) === null);

/**
 * Whether a move from `from` to `to` is allowed. A root admin may set any status on any account;
 * a member, on their own account, moves only between ACTIVE and INACTIVE, so a suspended member
 * cannot clear their own suspension.
 */
export function userStatusMoveAllowed(input: { byRootAdmin: boolean; from: UserStatus; to: UserStatus }): boolean {
  if (input.byRootAdmin) return true;
  return MEMBER_SETTABLE.has(input.from) && MEMBER_SETTABLE.has(input.to);
}

/**
 * Whether the account's own user may leave the site: it is active, and the move is one a member
 * makes. The write still refuses the platform's last active root admin.
 */
export function canInactivateOwnAccount(user: { status: UserStatus }): boolean {
  return isActiveAccount(user) && userStatusMoveAllowed({ byRootAdmin: false, from: user.status, to: UserStatus.INACTIVE });
}

/**
 * Whether the account's own user may bring it back to ACTIVE: it is not active, and the move is
 * one a member makes. A suspended account waits for a root admin.
 */
export function canReactivateOwnAccount(user: { status: UserStatus }): boolean {
  return !isActiveAccount(user) && userStatusMoveAllowed({ byRootAdmin: false, from: user.status, to: UserStatus.ACTIVE });
}

/** Whether a root admin has locked the account out: sessions revoked, sign-in and refresh refused. */
export function isSuspendedAccount(user: { status: UserStatus }): boolean {
  return user.status === UserStatus.SUSPENDED;
}
