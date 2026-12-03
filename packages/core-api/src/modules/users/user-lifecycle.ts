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
 * extraction settles silently. `assertNotLastRootAdmin` is exported so the callers that
 * lack it can adopt it.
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
import type { UserRepository } from '@poolmaster/shared/db';
import { isActiveAccount, type User } from '@poolmaster/shared/domain';
import { hashRefreshToken } from '../auth/refresh-token-hash';
import { lockMemberRow } from '../../adapters';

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
 */
export async function revokeUserSessions(
  prisma: PrismaLike,
  userId: string,
  keepToken?: string | null,
): Promise<number> {
  const result = await prisma.refreshToken.updateMany({
    where: { userId, revokedAt: null, ...(keepToken ? { NOT: { tokenHash: hashRefreshToken(keepToken) } } : {}) },
    data: { revokedAt: new Date() },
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
 * True when no OTHER active root admin would be left to administer the platform.
 *
 * The guard keeps at least one active root admin, so administering the platform never depends
 * on someone first reactivating an account. Only active root admins count; the user under test is
 * subtracted when they are themselves active, so the question is the same for disabling or
 * demoting an active admin and for deleting an inactive one. It was
 * written inline three times in `admin/user-service.ts` — on disable, on demotion and on
 * delete — as `prisma.user.count({ where: { isRootAdmin: true } })`, and a fourth time here
 * for the self-service path, which re-read the user to get `isRootAdmin`.
 *
 * It takes the already-loaded user rather than an id because every caller has one: they all
 * had to read the user to get this far, and re-reading it was the only reason this needed a
 * `PrismaClient` at all.
 */
export async function isLastRootAdmin(
  users: UserRepository,
  user: Pick<User, 'isRootAdmin' | 'status'>,
): Promise<boolean> {
  if (user.isRootAdmin !== true) {
    return false;
  }
  const otherActiveRootAdmins = (await users.countActiveRootAdmins()) - (isActiveAccount(user) ? 1 : 0);
  return otherActiveRootAdmins < 1;
}
