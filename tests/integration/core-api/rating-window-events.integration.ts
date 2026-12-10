/**
 * Rating-window events (#2030, slice 26.4) against real Postgres: the events sync reads the week a
 * short rating window names, of the current or the previous Season, and the import makes that
 * calendar-week slot an unreleased event though no template lists it and its games have been
 * played, named for its week and dated by its games. Such an event is never an automatic release
 * candidate or a still-in-draft notice: its slot's games are over. The provider is a stub that
 * lists one week's regular-season games; the rating window is a stub that names one slot. The
 * event's feed reads its week (26.4d): its feed scope carries the week, its games load into its
 * slot by their starts, and the window names its slot until its Games are in and complete it.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { RatingWeekSlot } from '@poolmaster/shared/db';
import { calendarWeek, JobTrigger, ProviderCode, providerSourceIdOf, SportEventStatus, type ProviderDateSpan } from '@poolmaster/shared/domain';
import { PrismaProviderSyncRunRepository, PrismaSportEventRepository, PrismaSportLeagueRepository } from '../../../packages/core-api/src/adapters';
import { PrismaPlayerRatingRepository } from '../../../packages/core-api/src/adapters/prisma-player-rating-repository';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { PrismaSportLeagueSeasonRepository } from '../../../packages/core-api/src/adapters/prisma-sport-league-season-repository';
import { LeagueEventsSync } from '../../../packages/core-api/src/modules/events/league-events-sync';
import type { ProviderRegularSeasonGame, ProviderScheduledGame } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { OPENER_2026, OPENER_2027, TIME_ZONE, weeklyLeague } from '../../support/weekly-league';
import {
  cleanupTestData,
  getAppPrisma,
  getPrisma,
  integrationBackgroundJobs,
  integrationSeasonTeams,
  integrationSlotStatuses,
  integrationSportEventServices,
  integrationSyncFindings,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { recordStatements } from '../statement-log';
import { ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { SyncLeagueEventsOf } from '../../../packages/core-api/src/modules/events/league-events-sync-job';
import { timed } from '../../support/timed-starts';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const DAY = 24 * 60 * 60 * 1000;
/** Mid-week 4 of the 2027 Season: weeks 1 to 3 have ended. */
const NOW = new Date('2026-11-12T12:00:00Z');

/** Two games of a week, two days and four days after its Monday. */
function gamesOf(week: ProviderDateSpan): ProviderRegularSeasonGame[] {
  return [
    { providerGameId: '801', startsAt: new Date(week.startsAt.getTime() + 2 * DAY), completed: true, teams: ['11', '12'] },
    { providerGameId: '802', startsAt: new Date(week.startsAt.getTime() + 4 * DAY), completed: true, teams: ['13', '14'] },
  ];
}

/** The league's events sync over a provider listing `games` in any week asked for, with `named` the slot a rating window names. */
function buildSync(named: RatingWeekSlot, games: ProviderRegularSeasonGame[]) {
  const prisma = getAppPrisma();
  const asked: Array<[string, ProviderDateSpan]> = [];
  const seasonsRead: string[] = [];
  const sync = new LeagueEventsSync({
    sportLeagues: new PrismaSportLeagueRepository(prisma),
    seasons: new PrismaSportLeagueSeasonRepository(prisma),
    seasonSchedule: {
      listSeasonEvents: async (_sportLeagueId, providerSeasonId) => { seasonsRead.push(providerSeasonId); return []; },
      listLeagueTeams: async () => [],
      listRegularSeasonGames: async (_sportLeagueId, providerSeasonId, span) => { asked.push([providerSeasonId, span]); return games; },
    },
    firstGames: { readFirstGames: async () => [] },
    ratingWindow: { windowSlotsNeeded: async () => [named] },
    slotStatuses: integrationSlotStatuses(prisma),
    seasonTeams: integrationSeasonTeams(prisma),
    findings: integrationSyncFindings(prisma),
    sportEvents: integrationSportEventServices(prisma).sportEvents,
    runLedger: new ProviderSyncRunLedger(new PrismaProviderSyncRunRepository(prisma), () => new Date(), undefined, integrationSyncFindings(prisma)),
    jobs: integrationBackgroundJobs(prisma).queue,
    now: () => NOW,
  });
  return { sync, asked, seasonsRead };
}

const runSync = (sync: LeagueEventsSync, sportLeagueId: string) =>
  sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId }, { jobId: randomUUID(), attempt: 1, renewLease: async () => true, trigger: JobTrigger.SCHEDULE });

/** The event on a Season slot, with its slot's dates. */
async function eventOnSlot(seasonSlotId: string) {
  const slot = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({
    where: { id: seasonSlotId },
    select: { startsAt: true, endsAt: true, eventSlot: { select: { sportEvent: { select: { id: true, name: true, status: true, sportLeagueSeasonId: true } } } } },
  });
  return { startsAt: slot.startsAt, endsAt: slot.endsAt, event: slot.eventSlot?.sportEvent ?? null };
}

/** An event's shown name as the API reads it (#2314): a week event stores none and reads as its league and week. */
async function weekNameOf(sportEventId: string) {
  return (await new PrismaSportEventRepository(getAppPrisma()).findById(sportEventId))?.weekName;
}

describe('the events sync\'s rating-window events', () => {
  it('makes the current Season\'s named week an unreleased event, storing no name and read as its league and week (#2314), dated by its games, though no template lists it and its games are over, asking the provider for that week alone', async () => {
    const { league, current, weeks } = await weeklyLeague(getPrisma(), { weeks: 4 });
    const week = calendarWeek(OPENER_2027, TIME_ZONE, 2);
    const games = gamesOf(week);
    const { sync, asked } = buildSync({ seasonSlotId: weeks[2027].get(2) ?? '', sportLeagueSeasonId: current, week, event: null }, games);

    await runSync(sync, league.id);

    expect(asked).toEqual([['2026', week]]);
    const made = await eventOnSlot(weeks[2027].get(2) ?? '');
    expect(made).toEqual({
      startsAt: games[0].startsAt,
      endsAt: games[1].startsAt,
      event: { id: expect.any(String), name: null, status: SportEventStatus.DRAFT, sportLeagueSeasonId: current },
    });
    await expect(weekNameOf(made.event?.id ?? '')).resolves.toEqual({ league: league.name, weekNumber: 2 });
    // The week the window did not name gets nothing.
    expect((await eventOnSlot(weeks[2027].get(1) ?? '')).event).toBeNull();
  });

  it('makes a named week of the previous Season its event from that week\'s games alone, reading no slate of that Season', async () => {
    const { league, previous, weeks } = await weeklyLeague(getPrisma(), { weeks: 3 });
    const week = calendarWeek(OPENER_2026, TIME_ZONE, 1);
    const { sync, asked, seasonsRead } = buildSync({ seasonSlotId: weeks[2026].get(1) ?? '', sportLeagueSeasonId: previous, week, event: null }, gamesOf(week));

    await runSync(sync, league.id);

    expect(asked).toEqual([['2025', week]]);
    expect(seasonsRead).not.toContain('2025');
    const { event } = await eventOnSlot(weeks[2026].get(1) ?? '');
    expect(event).toEqual({ id: expect.any(String), name: null, status: SportEventStatus.DRAFT, sportLeagueSeasonId: previous });
    await expect(weekNameOf(event?.id ?? '')).resolves.toEqual({ league: league.name, weekNumber: 1 });
  });

  it('never offers a rating-window event for automatic release or a still-in-draft notice, as its week\'s games are over', async () => {
    const { league, current, weeks } = await weeklyLeague(getPrisma(), { weeks: 3 });
    await getPrisma().sportLeague.update({ where: { id: league.id }, data: { autoReleaseDaysBeforeStart: 7 } });
    const week = calendarWeek(OPENER_2027, TIME_ZONE, 2);
    const { sync } = buildSync({ seasonSlotId: weeks[2027].get(2) ?? '', sportLeagueSeasonId: current, week, event: null }, gamesOf(week));
    await runSync(sync, league.id);
    const made = (await eventOnSlot(weeks[2027].get(2) ?? '')).event;
    const events = new PrismaSportEventRepository(getAppPrisma());

    const candidates = await events.findAutoReleaseCandidates(NOW, new Date(NOW.getTime() + 30 * DAY));
    const drafts = await events.findDraftsWithSlotStartingWithin(NOW, new Date(NOW.getTime() + 14 * DAY));

    expect(made).not.toBeNull();
    expect(candidates.map((candidate) => candidate.id)).not.toContain(made?.id);
    expect(drafts.map((draft) => draft.id)).not.toContain(made?.id);
  });

  it('cancels the previous Season\'s Week 26, which falls after its regular season ends and the feed lists no game in, so the window names the week before it next, and makes no event', async () => {
    const { league, current, previous, weeks } = await weeklyLeague(getPrisma(), { weeks: 27 });
    // Week 26 of the 2026 Season is Monday April 13 to Sunday April 19, after its last regular-season game.
    const week = calendarWeek(OPENER_2026, TIME_ZONE, 26);
    const seasonSlotId = weeks[2026].get(26) ?? '';
    const { sync, asked } = buildSync({ seasonSlotId, sportLeagueSeasonId: previous, week, event: null }, []);

    await runSync(sync, league.id);

    expect(asked).toEqual([['2025', week]]);
    const slot = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { status: true, eventSlot: { select: { id: true } } } });
    expect(slot).toEqual({ status: 'CANCELLED', eventSlot: null });
    const named = await new PrismaPlayerRatingRepository(getAppPrisma()).findUnfilledWeekSlots(league.id, current);
    expect(named.map((each) => each.seasonSlotId)).not.toContain(seasonSlotId);
    expect(named.map((each) => each.seasonSlotId)).toContain(weeks[2026].get(25));
  });

  it('gives a made week event its slot\'s week in its feed scope, which reads it by no place, and a rating window names its slot with the event, which has no Game yet', async () => {
    const { league, current, weeks } = await weeklyLeague(getPrisma(), { weeks: 4 });
    const week = calendarWeek(OPENER_2027, TIME_ZONE, 2);
    const seasonSlotId = weeks[2027].get(2) ?? '';
    await runSync(buildSync({ seasonSlotId, sportLeagueSeasonId: current, week, event: null }, gamesOf(week)).sync, league.id);
    const made = (await eventOnSlot(seasonSlotId)).event;

    const scope = await new PrismaSportEventRepository(getAppPrisma()).findFeedScope(made?.id ?? '', providerSourceIdOf(ProviderCode.BALLDONTLIE));
    const unfilled = await new PrismaPlayerRatingRepository(getAppPrisma()).findUnfilledWeekSlots(league.id, current);

    expect(scope).toMatchObject({ providerSeasonId: '2026', slotPlaces: [], weeks: [{ seasonSlotId, week }] });
    expect(unfilled.filter((slot) => slot.sportLeagueSeasonId === current).map((slot) => [slot.week.weekNumber, slot.event]).sort(([left], [right]) => Number(left) - Number(right))).toEqual([
      [1, null],
      [2, { sportEventId: made?.id, hasGames: false }],
      [3, null],
    ]);
  });

  it('loads a week event\'s games, which the feed names no place for, into its week\'s slot as one-game matches by their starts, each mapped to its provider game, and the window then sees its Games', async () => {
    const { league, current, weeks } = await weeklyLeague(getPrisma(), { weeks: 3 });
    const week = calendarWeek(OPENER_2027, TIME_ZONE, 2);
    const seasonSlotId = weeks[2027].get(2) ?? '';
    const games = gamesOf(week);
    await runSync(buildSync({ seasonSlotId, sportLeagueSeasonId: current, week, event: null }, games).sync, league.id);
    const made = (await eventOnSlot(seasonSlotId)).event;
    const sportEventId = made?.id ?? '';
    // The field load writes the week's teams before its games; here they are written as it would.
    for (const teamId of games.flatMap((game) => game.teams)) {
      // poolmaster-allow-query-in-loop: a test fixture's teams
      const team = await getPrisma().participant.create({ data: { sportLeagueId: league.id, name: `Team ${teamId} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' } });
      // poolmaster-allow-query-in-loop: a test fixture's teams
      await getPrisma().participantProviderMapping.create({ data: { participantId: team.id, sportLeagueId: league.id, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: teamId } });
      // poolmaster-allow-query-in-loop: a test fixture's teams
      await getPrisma().sportEventParticipant.create({ data: { sportEventId, participantId: team.id } });
    }
    const slate: ProviderScheduledGame[] = games.map((game) => ({ games: [{ providerGameId: game.providerGameId, gameNumber: 1 }], homeTeamExternalId: game.teams[0], awayTeamExternalId: game.teams[1], scheduledAt: timed(game.startsAt) }));
    const { providerGames } = integrationSportEventServices(getAppPrisma());

    await expect(providerGames.syncGames({ sportEventId, providerId: providerSourceIdOf(ProviderCode.BALLDONTLIE), externalId: '2026', games: slate }))
      .resolves.toEqual({ outcome: 'LOADED', sportEventId, matchCount: 2 });

    const loaded = await getPrisma().sportEventRoundMatchGame.findMany({
      where: { sportEventId },
      select: { scheduledDate: true, eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } }, providerMappings: { select: { externalId: true } } },
      orderBy: { scheduledDate: 'asc' },
    });
    expect(loaded).toEqual(games.map((game) => ({ scheduledDate: game.startsAt, eventSlot: { sportLeagueSeasonCompetitionSlotId: seasonSlotId }, providerMappings: [{ externalId: game.providerGameId }] })));
    const { result: unfilled, statements } = await recordStatements(() => new PrismaPlayerRatingRepository(getAppPrisma()).findUnfilledWeekSlots(league.id, current));
    expect(unfilled.find((slot) => slot.seasonSlotId === seasonSlotId)?.event).toEqual({ sportEventId, hasGames: true });
    // Whether a week has Games is read from its own slot's Games, never by counting every Game row.
    expect(statements.map((statement) => statement.sql).filter((sql) => sql.includes('FROM "public"."sport_event_round_match_games" WHERE 1=1'))).toEqual([]);
  });
});
