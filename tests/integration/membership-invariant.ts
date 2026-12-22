/**
 * The league and team membership invariant (#218, #3024, #3503), read straight from the database:
 *
 *   Every ACTIVE LeagueMembership has exactly one ACTIVE SquadMembership in that league, every
 *   ACTIVE SquadMembership belongs to an ACTIVE LeagueMembership, and sits on an ACTIVE squad.
 */
import { getPrisma } from './helpers';

/**
 * Reads the invariant straight from the database for one league and returns every violation.
 * An empty array is the only passing result.
 */
export async function findInvariantViolations(leagueId: string): Promise<string[]> {
  const prisma = getPrisma();
  const [leagueMemberships, squadMemberships] = await Promise.all([
    prisma.leagueMembership.findMany({ where: { leagueId, status: 'ACTIVE' } }),
    prisma.squadMembership.findMany({ where: { leagueId, status: 'ACTIVE' }, include: { squad: { select: { status: true } } } }),
  ]);

  const activeSquadsByUser = new Map<string, number>();
  for (const membership of squadMemberships) {
    activeSquadsByUser.set(membership.userId, (activeSquadsByUser.get(membership.userId) ?? 0) + 1);
  }

  const violations: string[] = [];
  for (const membership of leagueMemberships) {
    const count = activeSquadsByUser.get(membership.userId) ?? 0;
    if (count !== 1) {
      violations.push(
        `active league member ${membership.userId} has ${count} active squad memberships, expected 1`,
      );
    }
  }
  // The other direction: an active squad membership for somebody who is not an active member.
  for (const [userId] of activeSquadsByUser) {
    if (!leagueMemberships.some((membership) => membership.userId === userId)) {
      violations.push(`user ${userId} owns an active squad without an active league membership`);
    }
  }
  for (const membership of squadMemberships) {
    if (membership.squad.status !== 'ACTIVE') {
      violations.push(`user ${membership.userId} holds an active seat on team ${membership.squadId}, which is ${membership.squad.status}`);
    }
  }
  return violations;
}
