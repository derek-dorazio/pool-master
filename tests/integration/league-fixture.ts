/**
 * A league whose commissioner is a test user (so cleanupTestData sweeps it), and a member added to
 * one: the rows the league, squad, invitation, payment and user repository tests start from.
 */
import { randomUUID } from 'node:crypto';
import { LeagueMembershipStatus, LeagueRole } from '@poolmaster/shared/domain';
import { createTestUser, getPrisma } from './helpers';

export async function createLeague(label: string) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const commissioner = await createTestUser({ displayName: `${label} ${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `LSQ${suffix}`, name: `${label} ${suffix}` } });
  await prisma.leagueMembership.create({
    data: { leagueId: league.id, userId: commissioner.user.id, role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE },
  });
  return { league, commissioner: commissioner.user };
}

export async function addMember(leagueId: string, userId: string, role: LeagueRole, status: LeagueMembershipStatus = LeagueMembershipStatus.ACTIVE) {
  return getPrisma().leagueMembership.create({ data: { leagueId, userId, role, status } });
}
