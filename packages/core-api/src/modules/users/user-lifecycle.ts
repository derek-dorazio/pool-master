/**
 * The two account rules every removing write shares (#202 step 3.3): what blocks a hard delete,
 * and that the platform keeps an active root admin. Both decide on what the owners' ports
 * answer; the reads, the locks and the deletes themselves are theirs (#3004, #3997).
 */
import type { UserRepository } from '@poolmaster/shared/db';
import type { User } from '@poolmaster/shared/domain';
import { CodedError } from '@poolmaster/shared/domain';

/**
 * The league-scoped rows that block a hard delete of a user. There is no count of leagues
 * created: every league creator holds a COMMISSIONER membership, which `leagueCount` counts.
 */
export interface UserDeleteDependencyCounts {
  leagueCount: number;
  squadMembershipCount: number;
  createdSquadCount: number;
}

/** Whether any league-scoped row still names the user, which blocks a hard delete. */
export function hasUserDeleteDependencies(counts: UserDeleteDependencyCounts): boolean {
  return counts.leagueCount > 0
    || counts.squadMembershipCount > 0
    || counts.createdSquadCount > 0;
}

/**
 * Refuses a write that would leave the platform with no active root admin (#202, #2474), with
 * 409 `ACCOUNT_LAST_ROOT_ADMIN` and the caller's `refusal` message.
 *
 * The one home of the rule. Every write that can take a root admin out of ACTIVE or out of the
 * role (a status change, self-deactivation, demotion, account delete) calls it first, inside its
 * unit of work. It locks the active root admins' rows in id order before it counts them, so
 * two root admins removing each other at the same moment take turns and the second is refused,
 * instead of both passing and leaving none. Only active root admins count, and the user under
 * test never counts for itself, so the question is the same for disabling or demoting an active
 * admin and for deleting an inactive one. Granting the role (`setRootAdmin(true)`) only adds a
 * root admin, so it needs neither the check nor the lock.
 */
export async function requireRootAdminLeft(
  users: Pick<UserRepository, 'lockActiveRootAdmins'>,
  user: Pick<User, 'id' | 'isRootAdmin'>,
  refusal: string,
): Promise<void> {
  if (await isLastRootAdminUnderLock(users, user)) throw new CodedError('ACCOUNT_LAST_ROOT_ADMIN', refusal);
}

/** Whether no other active root admin is left without this user, counted behind the active root admins' locks. */
export async function isLastRootAdminUnderLock(
  users: Pick<UserRepository, 'lockActiveRootAdmins'>,
  user: Pick<User, 'id' | 'isRootAdmin'>,
): Promise<boolean> {
  if (user.isRootAdmin !== true) return false;
  const activeRootAdminIds = await users.lockActiveRootAdmins();
  return !activeRootAdminIds.some((id) => id !== user.id);
}
