/**
 * Shared User lifecycle mechanics (#202 step 3.3).
 *
 * `admin/user-service.ts` and `account/service.ts` implemented the same User operations
 * twice, once per scope. The delete cascade was **byte-for-byte identical** in both — nine
 * statements across eight tables, for a destructive operation, so any divergence would mean
 * one path leaving orphans the other cleaned. The dependency-count guard was a near-copy,
 * and session revocation a third.
 *
 * This module owns those mechanics once. It deliberately owns the **mechanics only**, not
 * the guards: the two callers currently disagree about which guards apply, and reconciling
 * that changes behaviour, so it is a separate decision rather than something this
 * extraction settles silently. `requireRootAdminLeft` is the one last-root-admin rule every
 * removing write calls.
 *
 * This lives in `modules/users/` rather than under `admin/` or `account/` because it
 * belongs to neither scope. A user is a user; who may act on one is a permission. Step 3.4
 * collapses the route pairs into this module.
 *
 * The cross-table cascade stays on Prisma rather than moving behind a repository port, and
 * that is the correct boundary: a port owns one aggregate, and this spans five tables
 * inside one transaction. Reads and single-entity writes DO go through `UserRepository`.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import type { User } from '@poolmaster/shared/domain';
import { hashRefreshToken } from '../auth/refresh-token-hash';
import { lockActiveRootAdmins, lockMemberRow } from '../../adapters';
import { UserOperationError } from './user-errors';

/** The subset of Prisma usable inside or outside a transaction. */
type PrismaLike = PrismaClient | Prisma.TransactionClient;

export interface UserDeleteDependencyCounts {
  leagueCount: number;
  squadMembershipCount: number;
  createdSquadCount: number;
}

/**
 * Counts the league-scoped rows that block a hard delete.
 *
 * No `league.createdBy` count — #202 dropped that column, and every league creator holds a
 * COMMISSIONER `LeagueMembership`, which `leagueCount` already counts.
 */
export async function countUserDeleteDependencies(
  prisma: PrismaClient,
  userId: string,
): Promise<UserDeleteDependencyCounts> {
  const [leagueCount, squadMembershipCount, createdSquadCount] = await Promise.all([
    prisma.leagueMembership.count({ where: { userId } }),
    prisma.squadMembership.count({ where: { userId } }),
    prisma.squad.count({ where: { createdBy: userId } }),
  ]);
  return { leagueCount, squadMembershipCount, createdSquadCount };
}

export function hasUserDeleteDependencies(counts: UserDeleteDependencyCounts): boolean {
  return counts.leagueCount > 0
    || counts.squadMembershipCount > 0
    || counts.createdSquadCount > 0;
}

/**
 * Revokes every live refresh token for the user.
 *
 * Pass a transaction client when this must be atomic with the write that caused it —
 * disabling a user and leaving their sessions live is the failure this prevents.
 *
 * Returns how many were revoked, which the force-logout operation reports back.
 *
 * `keepToken` spares one refresh token: the caller's own, when they inactivate themselves and
 * stay signed in to reactivate (A9).
 *
 * Cases:
 * - every-session: every live refresh token of the user
 * - keep-one: every live refresh token but the one named by `keepToken`
 */
export async function revokeUserSessions(
  prisma: PrismaLike,
  userId: string,
  now: Date,
  keepToken?: string | null,
): Promise<number> {
  const result = await prisma.refreshToken.updateMany({
    where: { userId, revokedAt: null, ...(keepToken ? { NOT: { tokenHash: hashRefreshToken(keepToken) } } : {}) },
    data: { revokedAt: now },
  });
  return result.count;
}

/**
 * Cancels every open password reset link for the user (#847): a newer link, a reset or any
 * password change makes the old ones dead. `now` is the caller's clock, so a reset and its
 * cancels carry one instant.
 */
export async function cancelOpenPasswordResetTokens(
  prisma: PrismaLike,
  userId: string,
  now: Date,
): Promise<number> {
  const result = await prisma.passwordResetToken.updateMany({
    where: { userId, usedAt: null, cancelledAt: null },
    data: { cancelledAt: now },
  });
  return result.count;
}

/**
 * Deletes the user and everything that references them, in one transaction.
 *
 * Takes a transaction client because partial completion would leave orphan rows pointing at
 * a deleted user. The tables here are those with a `userId`-shaped column and no
 * cascade in the schema; league- and squad-scoped rows are NOT among them, which is why the
 * dependency guard above must run first and block.
 */
export async function deleteUserCascade(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  // The member's lock before their tokens, in the order a refresh takes them (#1264): the other
  // order deadlocks with a refresh under way.
  await lockMemberRow(tx, userId);
  await tx.refreshToken.deleteMany({ where: { userId } });
  await tx.passwordResetToken.deleteMany({ where: { userId } });
  // Invitations they sent or accepted outlive them (#2406): the schema clears the sender and the
  // accepter, so a shared join link and a still-pending email invite keep working.
  await tx.user.delete({ where: { id: userId } });
}

/**
 * Refuses a write that would leave the platform with no active root admin (#202, #2474), with
 * 409 `ACCOUNT_LAST_ROOT_ADMIN` and the caller's `refusal` message.
 *
 * The one home of the rule. Every write that can take a root admin out of ACTIVE or out of the
 * role (a status change, self-deactivation, demotion, account delete) calls it first inside its
 * own transaction. It locks the active root admins' rows in id order before it counts them, so
 * two root admins removing each other at the same moment take turns and the second is refused,
 * instead of both passing and leaving none. Only active root admins count, and the user under
 * test never counts for itself, so the question is the same for disabling or demoting an active
 * admin and for deleting an inactive one. Granting the role (`setRootAdmin(true)`) only adds a
 * root admin, so it needs neither the check nor the lock.
 */
export async function requireRootAdminLeft(
  tx: Prisma.TransactionClient,
  user: Pick<User, 'id' | 'isRootAdmin'>,
  refusal: string,
): Promise<void> {
  if (user.isRootAdmin !== true) {
    return;
  }
  const activeRootAdminIds = await lockActiveRootAdmins(tx);
  if (activeRootAdminIds.some((id) => id !== user.id)) {
    return;
  }
  throw new UserOperationError(refusal, 'ACCOUNT_LAST_ROOT_ADMIN', 409);
}
