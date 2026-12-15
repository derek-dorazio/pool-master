/**
 * A contest's covered slots read back in play order (#2016, #2287), against Postgres: one playoff
 * event over several slots, before the sync has built its rounds or scheduled any slot but the
 * final, comes back in the order of the slots' definitions, not by start or id. The survivor
 * weeks, the entry slot and the draw's dealt slot all read this order. No mocks.
 */
import { randomUUID } from 'node:crypto';
import { ContestType, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaContestRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { eventRoundSlots, freshEventEdition } from '../../support/event-edition';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { dateSyncedSlot } from '../../support/test-slots';
import { expectDefined } from '../../support/expect-defined';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const DAY = 24 * 60 * 60_000;

/** A football playoff event over four synced slots in play order (round of 16 to the final), with no rounds and no slot scheduled. */
async function unscheduledPlayoff() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const startDate = new Date(Date.now() + 7 * DAY);
  const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Play Order League ${suffix}` },
  });
  const event = await prisma.sportEvent.create({
    // poolmaster-allow-computed-write: an event whose slots the sync has not dated yet, the case the read orders; the event write dates an event from its slots
    data: { ...(await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId: sportLeague.id })), name: `Play Order Playoffs ${suffix}`, startDate, status: SportEventStatus.SCHEDULED },
  });
  const eventSlotIds = await eventRoundSlots(prisma, event.id, [{ slotKind: 'ROUND_OF_16' }, { slotKind: 'QUARTERFINAL' }, { slotKind: 'SEMIFINAL' }, { slotKind: 'FINAL' }], { isTestData: false });
  return { event, eventSlotIds };
}

/** A survivor contest in Set up on the event's Season, covering the Season slots in the order given. */
async function survivorCovering(event: { sportLeagueSeasonId: string }, seasonSlotIds: readonly string[]) {
  const prisma = getPrisma();
  const season = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: event.sportLeagueSeasonId }, select: { championshipYear: true } });
  const league = await prisma.league.create({ data: { cupName: 'Order Cup', leagueCode: `PO${randomUUID().slice(0, 6).toUpperCase()}`, name: 'Play Order League' } });
  return prisma.contest.create({
    data: {
      leagueId: league.id, sportLeagueSeasonId: event.sportLeagueSeasonId, championshipYear: season.championshipYear,
      name: 'Playoff survivor', status: 'DRAFT', contestType: ContestType.SURVIVOR,
      seasonSlots: { create: seasonSlotIds.map((sportLeagueSeasonCompetitionSlotId) => ({ sportLeagueSeasonCompetitionSlotId })) },
    },
  });
}

describe('ContestRepository covered slots in play order', () => {
  it('reads a playoff with no rounds built yet, whose final alone has a start, back in the order its slots are played, the final last in all three covered lists (#2287)', async () => {
    const prisma = getPrisma();
    const { event, eventSlotIds } = await unscheduledPlayoff();
    const inPlay = await Promise.all(eventSlotIds.map(async (id) => (await prisma.sportEventSlot.findUniqueOrThrow({ where: { id }, select: { sportLeagueSeasonCompetitionSlotId: true } })).sportLeagueSeasonCompetitionSlotId));
    const definitionIds = await Promise.all(inPlay.map(async (id) => (await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id }, select: { sportLeagueCompetitionSlotId: true } })).sportLeagueCompetitionSlotId));
    // The final's date is known long before the sync schedules the earlier rounds.
    await dateSyncedSlot(prisma, expectDefined(inPlay.at(-1)), { startsAt: new Date(event.startDate.getTime() + 21 * DAY), endsAt: null });
    const contest = await survivorCovering(event, [...inPlay].reverse());

    const read = await new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findById(contest.id);

    expect(read?.coveredSeasonSlotIds).toEqual(inPlay);
    expect(read?.coveredSlots.map((slot) => slot.seasonSlotId)).toEqual(inPlay);
    expect(read?.coveredSlotDefinitionIds).toEqual(definitionIds);
  });
});
