/**
 * The Season slots a league's rating windows still need (#2030, slice 26.4), against real
 * Postgres: the rating store reads the calendar-week slots of the current and the previous Season
 * not yet completed or cancelled, each with its event and dated by the one global week rule from its
 * competition's fed first game,
 * in the same statements however many; and the rating service names them newest week first while
 * a roster row's window is short. No mocks.
 */
import { expect } from '@jest/globals';
import { createSportEventRow } from '../../support/sport-event-rows';
import { randomUUID } from 'node:crypto';
import { calendarWeek, ParticipantType, Sport, SeasonSlotStatus, SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaPlayerRatingRepository, PrismaSportEventRepository } from '../../../packages/core-api/src/adapters';
import { PlayerRatingService } from '../../../packages/core-api/src/modules/player-ratings/player-rating-service';
import { testDomainEvents } from '../../support/domain-events';
import { freshEventEdition } from '../../support/event-edition';
import { OPENER_2026, OPENER_2027, TIME_ZONE, weeklyLeague } from '../../support/weekly-league';
import { cleanupTestData, getAppPrisma, getPrisma, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests, createTestUser, asWriteRoute } from '../helpers';
import { recordStatements } from '../statement-log';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** Puts an event on a Season slot, as the events sync does once it makes one there. */
async function eventOn(sportLeagueId: string, sportLeagueSeasonId: string, seasonSlotId: string) {
  const prisma = getPrisma();
  const edition = await freshEventEdition(prisma, { sport: Sport.BASKETBALL, sportLeagueId, championshipYear: 2027 });
  // Made as the events sync makes one on a week the feed has not dated yet: its start is the feed's.
  const event = await asWriteRoute(() => createSportEventRow(new PrismaSportEventRepository(getAppPrisma()), { ...edition, sportLeagueSeasonId, name: `Week ${randomUUID().slice(0, 8)}`, startDate: OPENER_2027, status: SportEventStatus.SCHEDULED, autoLifecycleEnabled: true, seasonSlotIds: [seasonSlotId] }));
  return event.id;
}

describe('the rating store\'s unfilled calendar-week slots', () => {
  it('reads the current and previous Season\'s weeks a calendar-week mapping matches that are not completed, each dated by the global rule and with its event, leaving out a completed week and an unmapped week', async () => {
    const { league, current, weeks } = await weeklyLeague(getPrisma(), { weeks: 3 });
    const sportEventId = await eventOn(league.id, current, weeks[2027].get(1) ?? '');
    await setSlotStatusByHand(getPrisma(), [weeks[2026].get(2) ?? ''], SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);

    const slots = await new PrismaPlayerRatingRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findUnfilledWeekSlots(league.id, current);

    expect(slots.sort((left, right) => left.week.startsAt.getTime() - right.week.startsAt.getTime())).toEqual([
      { seasonSlotId: weeks[2026].get(1), sportLeagueSeasonId: expect.any(String), week: calendarWeek(OPENER_2026, TIME_ZONE, 1), event: null },
      { seasonSlotId: weeks[2027].get(1), sportLeagueSeasonId: current, week: calendarWeek(OPENER_2027, TIME_ZONE, 1), event: { sportEventId, hasGames: false } },
      { seasonSlotId: weeks[2027].get(2), sportLeagueSeasonId: current, week: calendarWeek(OPENER_2027, TIME_ZONE, 2), event: null },
    ]);
    // Week 1 of 2027 holds its opening night: Monday 2026-10-19, midnight Eastern.
    expect(calendarWeek(OPENER_2027, TIME_ZONE, 1).startsAt).toEqual(new Date('2026-10-19T04:00:00Z'));
  });

  it('reads none before a competition\'s first game is read, and none for a league no provider syncs', async () => {
    const unread = await weeklyLeague(getPrisma(), { weeks: 2, firstGameRead: false });
    const unsynced = await weeklyLeague(getPrisma(), { weeks: 2, synced: false });
    const repository = new PrismaPlayerRatingRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    await expect(repository.findUnfilledWeekSlots(unread.league.id, unread.current)).resolves.toEqual([]);
    await expect(repository.findUnfilledWeekSlots(unsynced.league.id, unsynced.current)).resolves.toEqual([]);
  });

  it('reads in the same statements for 2 weeks as for 20', async () => {
    const repository = new PrismaPlayerRatingRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const small = await weeklyLeague(getPrisma(), { weeks: 3 });
    const large = await weeklyLeague(getPrisma(), { weeks: 21 });

    const few = await recordStatements(() => repository.findUnfilledWeekSlots(small.league.id, small.current));
    const many = await recordStatements(() => repository.findUnfilledWeekSlots(large.league.id, large.current));

    expect([few.result.length, many.result.length]).toEqual([4, 40]);
    expect(many.statements.length).toBe(few.statements.length);
  });
});

describe('the rating service\'s window slots', () => {
  it('names the ended weeks newest first, reaching into the previous Season, while a rostered player\'s window has no Games', async () => {
    const prisma = getPrisma();
    const { league, current, weeks } = await weeklyLeague(getPrisma(), { weeks: 3 });
    const composite = await prisma.platformScoringProfile.findUniqueOrThrow({ where: { code: 'TRIPLE_THREAT' }, select: { id: true } });
    const standard = await prisma.platformRatingProfile.findUniqueOrThrow({ where: { code: 'STANDARD' }, select: { id: true } });
    await prisma.sportLeague.update({ where: { id: league.id }, data: { platformScoringProfileId: composite.id, platformRatingProfileId: standard.id } });
    const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'G', displayOrder: 1, isFieldEligible: true, baselineRating: 20 } });
    const [team, player] = await prisma.sportLeagueParticipant.createManyAndReturn({
      data: [{ sportLeagueId: league.id, name: 'Team', participantType: ParticipantType.TEAM }, { sportLeagueId: league.id, name: 'Guard', participantType: ParticipantType.INDIVIDUAL }],
    });
    const seasonTeam = await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: current, participantId: team.id } });
    await prisma.sportLeagueSeasonTeamRosterPlayer.create({
      data: { sportLeagueId: league.id, sportLeagueSeasonId: current, participantId: player.id, seasonTeamId: seasonTeam.id, sportLeaguePositionId: position.id, lastSeenAt: new Date() },
    });
    // Mid-week 2 of 2027: its week has not ended, so it is not named yet.
    const now = new Date('2026-10-28T12:00:00Z');
    const service = new PlayerRatingService({ ratings: new PrismaPlayerRatingRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), domainEvents: testDomainEvents(), findings: integrationSyncFindings(), now: () => now });

    const named = await service.windowSlotsNeeded(league.id);

    expect(named.map((slot) => slot.seasonSlotId)).toEqual([weeks[2027].get(1), weeks[2026].get(2), weeks[2026].get(1)]);
  });
});
