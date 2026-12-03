/**
 * Who may move an account to which status (#2415), and which accounts count as active. The one
 * owner of both: services, mappers and readers call these rather than comparing statuses.
 */
import { UserStatus } from './enums';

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
 * Whether a move from `from` to `to` is allowed. A root admin may set any status on any account;
 * a member, on their own account, moves only between ACTIVE and INACTIVE, so a suspended member
 * cannot clear their own suspension.
 */
export function userStatusMoveAllowed(input: { byRootAdmin: boolean; from: UserStatus; to: UserStatus }): boolean {
  if (input.byRootAdmin) return true;
  return MEMBER_SETTABLE.has(input.from) && MEMBER_SETTABLE.has(input.to);
}

/** Whether a root admin has locked the account out: sessions revoked, sign-in and refresh refused. */
export function isSuspendedAccount(user: { status: UserStatus }): boolean {
  return user.status === UserStatus.SUSPENDED;
}
