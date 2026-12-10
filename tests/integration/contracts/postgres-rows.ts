/**
 * The rows a contract case's Postgres world seeds that the port under test does not write itself:
 * a league, a golf event on the fixture tour, a contest covering events. Each is a test league or
 * fixture-tour row, so `cleanupTestData` sweeps it after the file.
 */
import { randomUUID } from 'node:crypto';
import { ContestStatus, ContestType, SportEventStatus } from '@poolmaster/shared/domain';
import { contestOnEvents } from '../../support/contest-rows';
import { freshEventEdition } from '../../support/event-edition';
import { createTestUser, getPrisma } from '../helpers';

const DAY = 24 * 60 * 60 * 1000;

/** A league with a commissioner who is a test user, so cleanupTestData sweeps it. */
export async function seedLeague(label = 'Contract'): Promise<{ leagueId: string; commissionerId: string }> {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const commissioner = await createTestUser({ displayName: `${label} ${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `CTR${suffix}`, name: `${label} ${suffix}` } });
  await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: commissioner.user.id, role: 'COMMISSIONER', status: 'ACTIVE' } });
  return { leagueId: league.id, commissionerId: commissioner.user.id };
}

/** A fixture-tour golf event, starting `startDate` (a week out by default). */
export async function seedEvent(options: { startDate?: Date; status?: SportEventStatus; championshipYear?: number } = {}): Promise<string> {
  const prisma = getPrisma();
  const startDate = options.startDate ?? new Date(Date.now() + 7 * DAY);
  const event = await prisma.sportEvent.create({
    data: {
      ...(await freshEventEdition(prisma, { championshipYear: options.championshipYear })),
      name: `Contract Event ${randomUUID().slice(0, 8)}`,
      // poolmaster-allow-computed-write: the event's start is the contract case's given; the slot periods that compute it are not what the contract tests
      startDate,
      // poolmaster-allow-computed-write: as the start above
      endDate: new Date(startDate.getTime() + 3 * DAY),
      status: options.status ?? SportEventStatus.SCHEDULED,
    },
    select: { id: true },
  });
  return event.id;
}

/** A contest of the league covering the events whole (no configuration). */
export async function seedContest(
  leagueId: string,
  sportEventIds: readonly string[],
  options: { status?: ContestStatus; contestType?: ContestType; name?: string } = {},
): Promise<string> {
  const prisma = getPrisma();
  const contest = await prisma.contest.create({
    data: {
      leagueId,
      ...(await contestOnEvents(prisma, sportEventIds)),
      name: options.name ?? `Contract Contest ${randomUUID().slice(0, 8)}`,
      status: options.status ?? ContestStatus.OPEN,
      contestType: options.contestType ?? ContestType.TIERED,
    },
    select: { id: true },
  });
  return contest.id;
}
