/**
 * A contest's covered slots read back in play order (#2016), against Postgres: one playoff event
 * over several slots, none scheduled yet, comes back in the order of the rounds played in them,
 * not the order of the slots' ids. The survivor weeks, the entry slot and the draw's dealt slot all
 * read this order. No mocks.
 */
import { randomUUID } from 'node:crypto';
import { ContestType, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaContestRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { eventRoundSlots, freshEventEdition } from '../../support/event-edition';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const DAY = 24 * 60 * 60_000;

/**
 * A football playoff of four rounds on four test slots, none scheduled, whose rounds are numbered
 * against the slots' id order: the slot with the highest id plays round 1. Answers the event and
 * its Season slot ids in play order.
 */
async function playoffAgainstIdOrder() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const startDate = new Date(Date.now() + 7 * DAY);
  const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Play Order League ${suffix}` },
  });
  const event = await prisma.sportEvent.create({
    data: { ...(await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId: sportLeague.id })), name: `Play Order Playoffs ${suffix}`, startDate, status: SportEventStatus.SCHEDULED },
  });
  const eventSlotIds = await eventRoundSlots(prisma, event.id, [{ slotKind: 'ROUND_OF_16' }, { slotKind: 'QUARTERFINAL' }, { slotKind: 'SEMIFINAL' }, { slotKind: 'FINAL' }]);
  const slots = await prisma.sportEventSlot.findMany({ where: { id: { in: eventSlotIds } }, select: { id: true, sportLeagueSeasonCompetitionSlotId: true } });
  const againstIds = [...slots].sort((left, right) => right.sportLeagueSeasonCompetitionSlotId.localeCompare(left.sportLeagueSeasonCompetitionSlotId));
  for (const [index, slot] of againstIds.entries()) {
    await prisma.sportEventRound.create({ data: { sportEventId: event.id, sportEventSlotId: slot.id, roundNumber: index + 1, scheduledDate: new Date(startDate.getTime() + index * 7 * DAY) } });
  }
  return { event, seasonSlotIds: againstIds.map((slot) => slot.sportLeagueSeasonCompetitionSlotId) };
}

describe('ContestRepository covered slots in play order (#2016)', () => {
  it('reads a survivor contest on one playoff event over four unscheduled slots back in the order of their rounds, though their ids sort the other way', async () => {
    const prisma = getPrisma();
    const { event, seasonSlotIds } = await playoffAgainstIdOrder();
    const season = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: event.sportLeagueSeasonId }, select: { championshipYear: true } });
    const league = await prisma.league.create({ data: { cupName: 'Order Cup', leagueCode: `PO${randomUUID().slice(0, 6).toUpperCase()}`, name: 'Play Order League' } });
    const contest = await prisma.contest.create({
      data: {
        leagueId: league.id, sportLeagueSeasonId: event.sportLeagueSeasonId, championshipYear: season.championshipYear,
        name: 'Playoff survivor', status: 'DRAFT', contestType: ContestType.SURVIVOR,
        seasonSlots: { create: [...seasonSlotIds].reverse().map((sportLeagueSeasonCompetitionSlotId) => ({ sportLeagueSeasonCompetitionSlotId })) },
      },
    });

    const read = await new PrismaContestRepository(getAppPrisma()).findById(contest.id);

    expect(read?.coveredSlots.map((slot) => slot.seasonSlotId)).toEqual(seasonSlotIds);
  });
});
