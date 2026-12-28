import { inParts } from '../../support/fetch-then-write';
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
import { BackgroundJobStatus, BackgroundJobType, calendarWeek, ProviderEventIdKind, SeasonSlotStatus, gameOverdueExpectedEnd, JobTrigger, OVERDUE_AFTER_MS, ProviderCode, ProviderGameState, ProviderSyncKind, SportEventStatus, type ProviderDateSpan, StartPrecision } from '@poolmaster/shared/domain';
import { expectDefined } from '../../support/expect-defined';
import { PrismaSportEventRepository, PrismaSportLeagueRepository } from '../../../packages/core-api/src/adapters';
import { PrismaPlayerRatingRepository } from '../../../packages/core-api/src/adapters/prisma-player-rating-repository';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { PrismaSportLeagueSeasonRepository } from '../../../packages/core-api/src/adapters/prisma-sport-league-season-repository';
import { LeagueEventsSync } from '../../../packages/core-api/src/modules/events/league-events-sync';
import { regularSeasonPlays } from '../../../packages/core-api/src/modules/events/rating-window-weeks';
import type { ProviderEventDetailSummary } from '../../../packages/core-api/src/modules/events/provider-season-schedule-reader';
import type { ProviderRegularSeasonGame, ProviderScheduledGame } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { OPENER_2026, OPENER_2027, TIME_ZONE, weeklyLeague } from '../../support/weekly-league';
import { asJobUnit,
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
  endJobAnswer, providerRowIdOf,
  integrationAdapters,
  integrationEventDerivations, integrationJobUnitOfWork,
  integrationOwners,
} from '../helpers';
import { publishLiveScoreUpdate } from '../../../packages/core-api/src/modules/ingestion/core/score-publisher';
import { headToHeadScoringFamily } from '../../../packages/core-api/src/modules/scoring-families/head-to-head';
import { PrismaSyncDueWorkReader } from '../../../packages/core-api/src/adapters/prisma-sync-due-work-reader';
import { testDomainEvents } from '../../support/domain-events';
import { viaJobHandler } from '../../support/in-memory-background-jobs';
import { recordStatements } from '../statement-log';
import { expectSameStatementCountBesidePerRowWrite } from '../query-scaling';
import { FetchingJobRunMarks, ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { SyncLeagueEventsOf } from '../../../packages/core-api/src/modules/events/league-events-sync-job';
import { timed } from '../../support/timed-starts';
import { rowLocksOver } from '../../support/lock-code';
import { fakeLogger } from '../../support/fake-logger';
import type { FastifyBaseLogger } from 'fastify';
import { expectSecondRunWritesNothing } from '../run-twice';
import { NO_WEEK_POLLS } from '../../support/week-polls';

/** The seeded BALLDONTLIE Provider row the syncs' findings are raised under (#3406), read once the database is set up. */
let PROVIDER_ROW_ID: string;

beforeAll(async () => { await setupIntegrationTests(); PROVIDER_ROW_ID = await providerRowIdOf(ProviderCode.BALLDONTLIE); });
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;
/** A league's typical game length, which the overdue wait adds to a kickoff (#2013). */
const TYPICAL_GAME_MINUTES = 180;
/**
 * The jobs a rating week's finals queue (#3278): the rating its completed slot is for, and the
 * follow-ups of any completed Game and slot, which read the contests and cups covering them. An
 * unreleased event has none, so they change nothing a member sees. No release, no email job.
 */
const RATING_WEEK_FOLLOW_UPS: readonly string[] = ['CROWN_DUE_CUPS', 'RATE_LEAGUE_PLAYERS', 'SETTLE_GAME_CONTESTS', 'SETTLE_SLOT_CONTESTS'];
/** Mid-week 4 of the 2027 Season: weeks 1 to 3 have ended. */
const NOW = new Date('2026-11-12T12:00:00Z');

/** Two games of a week, two days and four days after its Monday. */
function gamesOf(week: ProviderDateSpan): ProviderRegularSeasonGame[] {
  return [
    { providerGameId: '801', startsAt: new Date(week.startsAt.getTime() + 2 * DAY), startsAtPrecision: StartPrecision.DATE_TIME, completed: true, teams: ['11', '12'] },
    { providerGameId: '802', startsAt: new Date(week.startsAt.getTime() + 4 * DAY), startsAtPrecision: StartPrecision.DATE_TIME, completed: true, teams: ['13', '14'] },
  ];
}

/** A Season's slate as its feed lists it: `games` of its regular season, under the provider's id for the Season. */
function slateOf(providerSeasonId: string, games: readonly ProviderRegularSeasonGame[]): ProviderEventDetailSummary & { externalId: string } {
  const [first] = games;
  return { externalId: providerSeasonId, idKind: ProviderEventIdKind.SEASON_SLATE, name: null, venue: null, location: null, startDate: first.startsAt, end: null, providerSlots: regularSeasonPlays(games) };
}

/**
 * The league's events sync over a provider listing `games` in any week asked for, with `named` the
 * slot a rating window names, and each Season's slate by the provider's id for it (none unless given).
 */
function buildSync(named: RatingWeekSlot, games: ProviderRegularSeasonGame[], slates: Readonly<Record<string, readonly ProviderRegularSeasonGame[]>> = {}) {
  const prisma = getAppPrisma();
  const asked: Array<[string, ProviderDateSpan]> = [];
  const seasonsRead: string[] = [];
  // One ledger marks the run and records its outcome, as the app wires it.
  const runLedger = new ProviderSyncRunLedger(integrationOwners(prisma).ingestion.providerSyncRuns, () => new Date(), undefined, integrationSyncFindings(prisma));
  const sync = new LeagueEventsSync({
    years: integrationAdapters().championshipYears,
    sportLeagues: new PrismaSportLeagueRepository(prisma, rowLocksOver(prisma)),
    seasons: new PrismaSportLeagueSeasonRepository(prisma),
    seasonSchedule: {
      listSeasonEvents: async (_sportLeagueId, providerSeasonId) => { seasonsRead.push(providerSeasonId); return providerSeasonId in slates ? [slateOf(providerSeasonId, slates[providerSeasonId])] : []; },
      listLeagueTeams: async () => [],
      listRegularSeasonGames: async (_sportLeagueId, providerSeasonId, span) => { asked.push([providerSeasonId, span]); return games; },
      listTimedStarts: async () => [],
      readSeasonScheduleState: async () => null,
    },
    firstGames: { read: async () => [], write: async () => [] },
    // No feed here states whether a Season's schedule is whole (#2644).
    seasonScheduleStates: { fromFeed: async () => null },
    ratingWindow: { windowSlotsNeeded: async () => [named] },
    slotStatuses: integrationSlotStatuses(prisma),
    seasonTeams: integrationSeasonTeams(prisma),
    scopeLocks: integrationAdapters(prisma).scopeLocks,
    runMarks: new FetchingJobRunMarks(runLedger, integrationJobUnitOfWork(prisma)),
    findings: integrationSyncFindings(prisma),
    sportEvents: integrationSportEventServices(prisma).sportEvents,
    runLedger,
    weekPolls: NO_WEEK_POLLS,
    jobs: integrationBackgroundJobs(prisma).queue,
    now: () => NOW,
  });
  return { sync, asked, seasonsRead };
}

const runSync = (sync: LeagueEventsSync, sportLeagueId: string) =>
  endJobAnswer(() => inParts(sync.parts({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId }, { jobId: randomUUID(), attempt: 1, renewLease: async () => true, trigger: JobTrigger.SCHEDULE }), integrationJobUnitOfWork(getAppPrisma())));

/** The event on a Season slot, with its slot's dates. */
async function eventOnSlot(seasonSlotId: string) {
  const slot = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({
    where: { id: seasonSlotId },
    select: { startsAt: true, endsAt: true, eventSlot: { select: { sportEvent: { select: { id: true, name: true, status: true, sportLeagueSeasonId: true } } } } },
  });
  return { startsAt: slot.startsAt, endsAt: slot.endsAt, event: slot.eventSlot?.sportEvent ?? null };
}

/** The week's teams on the event's field, each mapped to its provider id, as the field load writes them before the games. */
async function fieldTeams(sportLeagueId: string, sportEventId: string, teamIds: readonly string[]): Promise<void> {
  for (const teamId of [...new Set(teamIds)]) {
    const team = await getPrisma().sportLeagueParticipant.create({ data: { sportLeagueId, name: `Team ${teamId} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' } });
    await getPrisma().sportLeagueParticipantProviderMapping.create({ data: { participantId: team.id, sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: teamId } });
    await getPrisma().sportEventParticipant.create({ data: { sportEventId, participantId: team.id } });
  }
}

/** The feed's listing of a week's games: each one game, its first team at home. */
const slateOfGames = (games: readonly ProviderRegularSeasonGame[]): ProviderScheduledGame[] =>
  games.map((game) => ({ games: [{ providerGameId: game.providerGameId, gameNumber: 1 }], teams: { homeExternalId: game.teams[0], awayExternalId: game.teams[1] }, scheduledAt: timed(game.startsAt) }));

/** A week of three games (#3265): team 11 plays all three, and 11 and 12 meet twice, two days apart. */
function busyWeekOf(week: ProviderDateSpan): ProviderRegularSeasonGame[] {
  return [
    { providerGameId: '801', startsAt: new Date(week.startsAt.getTime() + 1 * DAY), startsAtPrecision: StartPrecision.DATE_TIME, completed: true, teams: ['11', '12'] },
    { providerGameId: '802', startsAt: new Date(week.startsAt.getTime() + 2 * DAY), startsAtPrecision: StartPrecision.DATE_TIME, completed: true, teams: ['11', '13'] },
    { providerGameId: '803', startsAt: new Date(week.startsAt.getTime() + 3 * DAY), startsAtPrecision: StartPrecision.DATE_TIME, completed: true, teams: ['12', '11'] },
  ];
}

/**
 * A week's games played (#2030): the feed's scores batch for the event, every game final, written
 * as the scores sync writes it (#3278). Each game is listed with its first team at home.
 */
async function publishFinals(sportEventId: string, finals: ReadonlyArray<{ game: ProviderRegularSeasonGame; scores: readonly [number, number]; state?: ProviderGameState }>, logger?: FastifyBaseLogger) {
  const { queue } = integrationBackgroundJobs();
  return viaJobHandler(() => asJobUnit(() => publishLiveScoreUpdate(
    {
      category: 'GAME',
      games: finals.map(({ game, scores, state }) => ({
        providerGameId: game.providerGameId, homeTeamExternalId: game.teams[0], awayTeamExternalId: game.teams[1], state: state ?? ProviderGameState.FINAL, homeScore: scores[0], awayScore: scores[1],
      })),
    },
    { sportEventId },
    {
      years: integrationAdapters().championshipYears,
      now: () => NOW,
      ports: integrationAdapters(),
      providerCode: ProviderCode.BALLDONTLIE,
      providerRowId: PROVIDER_ROW_ID,
      domainEvents: testDomainEvents({ queue }),
      scoringFamilyForEvent: () => headToHeadScoringFamily,
      findings: integrationSyncFindings(),
      derivations: integrationEventDerivations(),
      ...(logger && { logger }),
    },
  )));
}

/** Each of the event's Games, by the provider id it holds: its match's teams by provider id and its final score by side. */
async function gamesByProviderId(sportEventId: string) {
  const rows = await getPrisma().sportEventRoundMatchGame.findMany({
    where: { sportEventId },
    select: {
      status: true,
      providerMappings: { select: { externalId: true } },
      sideResults: { select: { score: true, side: { select: { sideNumber: true, sportEventParticipant: { select: { participant: { select: { providerMappings: { select: { externalId: true } } } } } } } } } },
    },
  });
  return new Map(rows.map((row) => [row.providerMappings.map((mapping) => mapping.externalId).join(','), {
    status: row.status,
    scores: Object.fromEntries(row.sideResults.map((result) => [result.side.sportEventParticipant?.participant.providerMappings[0]?.externalId ?? '-', result.score])),
  }]));
}

/** An event's shown name as the API reads it (#2314): a week event stores none and reads as its league and week. */
async function weekNameOf(sportEventId: string) {
  return ((await new PrismaSportEventRepository(getAppPrisma()).findContestEvents([sportEventId])).at(0))?.weekName;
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
    const named = await new PrismaPlayerRatingRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findUnfilledWeekSlots(league.id, current);
    expect(named.map((each) => each.seasonSlotId)).not.toContain(seasonSlotId);
    expect(named.map((each) => each.seasonSlotId)).toContain(weeks[2026].get(25));
  });

  it('cancels an ended week of the current Season the feed lists no game in and dates a later week from the same slate, in one sync, whatever day it runs (#4065)', async () => {
    const { league, current, weeks } = await weeklyLeague(getPrisma(), { weeks: 7 });
    // Week 3 has ended with no game; the slate the same sync reads lists week 5's games, still to come.
    const [empty, coming] = [calendarWeek(OPENER_2027, TIME_ZONE, 3), calendarWeek(OPENER_2027, TIME_ZONE, 5)];
    const emptySlotId = weeks[2027].get(3) ?? '';
    const games = gamesOf(coming);
    const { sync } = buildSync({ seasonSlotId: emptySlotId, sportLeagueSeasonId: current, week: empty, event: null }, [], { 2026: games });

    await runSync(sync, league.id);

    const stored = await getPrisma().sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: [emptySlotId, weeks[2027].get(5) ?? ''] } }, select: { id: true, status: true, startsAt: true } });
    expect(new Map(stored.map((slot) => [slot.id, { status: slot.status, startsAt: slot.startsAt }]))).toEqual(new Map([
      [emptySlotId, { status: SeasonSlotStatus.CANCELLED, startsAt: null }],
      [weeks[2027].get(5), { status: SeasonSlotStatus.SCHEDULED, startsAt: games[0].startsAt }],
    ]));
  });

  it('gives a made week event its slot\'s week in its feed scope, which reads it by no place, and a rating window names its slot with the event, which has no Game yet', async () => {
    const { league, current, weeks } = await weeklyLeague(getPrisma(), { weeks: 4 });
    const week = calendarWeek(OPENER_2027, TIME_ZONE, 2);
    const seasonSlotId = weeks[2027].get(2) ?? '';
    await runSync(buildSync({ seasonSlotId, sportLeagueSeasonId: current, week, event: null }, gamesOf(week)).sync, league.id);
    const made = (await eventOnSlot(seasonSlotId)).event;

    const scope = await new PrismaSportEventRepository(getAppPrisma()).findFeedScope(made?.id ?? '', ProviderCode.BALLDONTLIE, ProviderSyncKind.EVENTS);
    const unfilled = await new PrismaPlayerRatingRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findUnfilledWeekSlots(league.id, current);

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
      const team = await getPrisma().sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: `Team ${teamId} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' } });
      await getPrisma().sportLeagueParticipantProviderMapping.create({ data: { participantId: team.id, sportLeagueId: league.id, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: teamId } });
      await getPrisma().sportEventParticipant.create({ data: { sportEventId, participantId: team.id } });
    }
    const slate: ProviderScheduledGame[] = games.map((game) => ({ games: [{ providerGameId: game.providerGameId, gameNumber: 1 }], teams: { homeExternalId: game.teams[0], awayExternalId: game.teams[1] }, scheduledAt: timed(game.startsAt) }));
    const { providerGames } = integrationSportEventServices(getAppPrisma());

    await expect(providerGames.syncGames({ sportEventId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, externalId: '2026', games: slate }))
      .resolves.toMatchObject({ outcome: 'LOADED', sportEventId, matchCount: 2 });

    const loaded = await getPrisma().sportEventRoundMatchGame.findMany({
      where: { sportEventId },
      select: { scheduledDate: true, eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } }, providerMappings: { select: { externalId: true } } },
      orderBy: { scheduledDate: 'asc' },
    });
    expect(loaded).toEqual(games.map((game) => ({ scheduledDate: game.startsAt, eventSlot: { sportLeagueSeasonCompetitionSlotId: seasonSlotId }, providerMappings: [{ externalId: game.providerGameId }] })));
    const { result: unfilled, statements } = await recordStatements(() => new PrismaPlayerRatingRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findUnfilledWeekSlots(league.id, current));
    expect(unfilled.find((slot) => slot.seasonSlotId === seasonSlotId)?.event).toEqual({ sportEventId, hasGames: true });
    // Whether a week has Games is read from its own slot's Games, never by counting every Game row.
    expect(statements.map((statement) => statement.sql).filter((sql) => sql.includes('FROM "public"."sport_event_round_match_games" WHERE 1=1'))).toEqual([]);
  });

  /** The rating week event on week 2 of the 2027 Season, with `games`' teams on its field. */
  async function busyWeekEvent(games: readonly ProviderRegularSeasonGame[]) {
    const { league, current, weeks, mappingId } = await weeklyLeague(getPrisma(), { weeks: 3 });
    const week = calendarWeek(OPENER_2027, TIME_ZONE, 2);
    const seasonSlotId = weeks[2027].get(2) ?? '';
    await runSync(buildSync({ seasonSlotId, sportLeagueSeasonId: current, week, event: null }, [...games]).sync, league.id);
    const sportEventId = (await eventOnSlot(seasonSlotId)).event?.id ?? '';
    await fieldTeams(league.id, sportEventId, games.flatMap((game) => game.teams));
    return { league, week, seasonSlotId, sportEventId, mappingId, weeks, current };
  }

  it('loads a rating week in which a team plays three games and two teams meet twice as one match per feed game, each Game holding its own provider game id with that game\'s two teams, so the box scores read each game on its own Game (#3265)', async () => {
    const week = calendarWeek(OPENER_2027, TIME_ZONE, 2);
    const games = busyWeekOf(week);
    const { league, sportEventId, seasonSlotId } = await busyWeekEvent(games);
    const { providerGames } = integrationSportEventServices(getAppPrisma());

    await expect(providerGames.syncGames({ sportEventId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, externalId: '2026', games: slateOfGames(games) }))
      .resolves.toMatchObject({ outcome: 'LOADED', sportEventId, matchCount: 3 });
    // Synced again, the week is as the feed lists it: nothing reloads, nothing is added.
    await expect(providerGames.syncGames({ sportEventId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, externalId: '2026', games: slateOfGames(games) }))
      .resolves.toMatchObject({ outcome: 'UNCHANGED', sportEventId });

    expect(await getPrisma().sportEventRoundMatch.count({ where: { sportEventId } })).toBe(3);
    expect(Object.fromEntries(await gamesByProviderId(sportEventId))).toEqual({
      801: { status: 'SCHEDULED', scores: { 11: null, 12: null } },
      802: { status: 'SCHEDULED', scores: { 11: null, 13: null } },
      803: { status: 'SCHEDULED', scores: { 12: null, 11: null } },
    });
    const unfilled = await new PrismaPlayerRatingRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findUnfilledWeekSlots(league.id, (await eventOnSlot(seasonSlotId)).event?.sportLeagueSeasonId ?? '');
    expect(unfilled.find((slot) => slot.seasonSlotId === seasonSlotId)?.event).toEqual({ sportEventId, hasGames: true });
  });

  it('refuses at the write, with SPORT_EVENT_TAKES_NO_SCORES, a correction the publisher let through just before the completed event\'s correction window closed, every Game of it decided, and keeps the result it had (#3278, #3786)', async () => {
    const week = calendarWeek(OPENER_2027, TIME_ZONE, 2);
    const [first, second] = busyWeekOf(week);
    const { sportEventId } = await busyWeekEvent([first, second]);
    const { providerGames } = integrationSportEventServices(getAppPrisma());
    await providerGames.syncGames({ sportEventId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, externalId: '2026', games: slateOfGames([first, second]) });
    await publishFinals(sportEventId, [{ game: first, scores: [70, 60] }, { game: second, scores: [80, 90] }], fakeLogger());
    const decided = (await gamesByProviderId(sportEventId)).get('802');
    // The event ended an hour before the publisher's clock: inside its provider's correction window
    // by that clock. The result writer judges the window again at the write by the system clock,
    // weeks later, so the window has closed between the publisher's check and the write. Every Game
    // of it is decided, so no Game still to be played keeps its scores taken (#3786).
    await getPrisma().sportEvent.update({ where: { id: sportEventId }, data: { status: SportEventStatus.COMPLETED, endDate: new Date(NOW.getTime() - 60 * 60 * 1000), endDatePrecision: StartPrecision.DATE_TIME } });
    const logger = fakeLogger();

    await expect(publishFinals(sportEventId, [{ game: second, scores: [88, 90] }], logger)).resolves.toMatchObject({ updatesPersisted: 0 });

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'liveScore.game.refused', data: expect.objectContaining({ sportEventId, code: 'SPORT_EVENT_TAKES_NO_SCORES' }) }),
      expect.any(String),
    );
    expect(decided?.status).toBe('COMPLETED');
    expect((await gamesByProviderId(sportEventId)).get('802')).toEqual(decided);
  });

  it('queues the week\'s scores read with the load that places its Games days after they were played, so they are read at once (#3278)', async () => {
    const week = calendarWeek(OPENER_2027, TIME_ZONE, 2);
    const games = busyWeekOf(week);
    const { sportEventId } = await busyWeekEvent(games);
    const { providerGames } = integrationSportEventServices(getAppPrisma());

    await providerGames.syncGames({ sportEventId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, externalId: '2026', games: slateOfGames(games) });

    const scoresJobs = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.SYNC_EVENT_SCORES, status: BackgroundJobStatus.QUEUED }, select: { payload: true } });
    expect(scoresJobs).toEqual([{ payload: { of: 'OWN_RUN', sportEventId } }]);
  });

  // The rule's statement (architecture ruling on #3278): a draft week none of whose games is played is
  // placed again whole when the feed adds a game, so its Games are placed anew. That load says so, the
  // week's scores are read at once, and the overdue wait runs from that load.
  it('places a draft week\'s Games again when the feed adds a game while none is played: new rows, a scores read queued with that load, and no GAME_OVERDUE until the wait has run from it (#3278)', async () => {
    const week = calendarWeek(OPENER_2027, TIME_ZONE, 2);
    const games = busyWeekOf(week);
    const { league, sportEventId, mappingId } = await busyWeekEvent(games);
    const { providerGames } = integrationSportEventServices(getAppPrisma());
    const sync = (listed: readonly ProviderRegularSeasonGame[]) => providerGames.syncGames({ sportEventId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, externalId: '2026', games: slateOfGames(listed) });
    const rows = async () => new Map((await getPrisma().sportEventRoundMatchGame.findMany({ where: { sportEventId }, select: { id: true, createdAt: true, providerMappings: { select: { externalId: true } } } }))
      .map((row) => [row.providerMappings.map((mapping) => mapping.externalId).join(','), row] as const));
    await sync(games.slice(0, 2));
    const before = await rows();
    const scoresJobs = { type: BackgroundJobType.SYNC_EVENT_SCORES, payload: { path: ['sportEventId'], equals: sportEventId } };
    await getPrisma().backgroundJob.deleteMany({ where: scoresJobs });

    await sync(games);

    const after = await rows();
    expect(after.get('801')?.id).not.toBe(before.get('801')?.id);
    expect(await getPrisma().backgroundJob.findMany({ where: { ...scoresJobs, status: BackgroundJobStatus.QUEUED }, select: { payload: true } })).toEqual([{ payload: { of: 'OWN_RUN', sportEventId } }]);
    const placedAt = expectDefined(after.get('801'), 'game 801').createdAt;
    const overdueAt = async (now: Date) => (await new PrismaSyncDueWorkReader(getAppPrisma()).findOverdueGames({ leagues: [{ sportLeagueId: league.id, sportLeagueProviderMappingId: mappingId ?? '' }], now }))
      .filter((game) => game.sportEventId === sportEventId && gameOverdueExpectedEnd(game, TYPICAL_GAME_MINUTES, now) !== null);
    expect(await overdueAt(new Date(placedAt.getTime() + OVERDUE_AFTER_MS - MINUTE))).toEqual([]);
    expect(await overdueAt(new Date(placedAt.getTime() + OVERDUE_AFTER_MS + MINUTE))).toHaveLength(3);
  });

  it('keeps a Game the feed moved into a draft week linked to the week\'s Game holding its provider id when the week is placed again whole, so it still reads as moved (#3575)', async () => {
    const week = calendarWeek(OPENER_2027, TIME_ZONE, 2);
    const games = busyWeekOf(week);
    const { league, sportEventId, weeks, current } = await busyWeekEvent(games);
    const { providerGames } = integrationSportEventServices(getAppPrisma());
    const sync = (eventId: string, listed: readonly ProviderRegularSeasonGame[]) => providerGames.syncGames({ sportEventId: eventId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, externalId: '2026', games: slateOfGames(listed) });
    const prisma = getPrisma();
    // The feed first lists game 801 in week 1, with the same two teams.
    const weekOne = calendarWeek(OPENER_2027, TIME_ZONE, 1);
    const firstListed: ProviderRegularSeasonGame = { ...games[0], startsAt: new Date(weekOne.startsAt.getTime() + DAY) };
    const weekOneSlotId = weeks[2027].get(1) ?? '';
    await runSync(buildSync({ seasonSlotId: weekOneSlotId, sportLeagueSeasonId: current, week: weekOne, event: null }, [firstListed]).sync, league.id);
    const fromEventId = (await eventOnSlot(weekOneSlotId)).event?.id ?? '';
    const teams = await prisma.sportLeagueParticipant.findMany({ where: { sportLeagueId: league.id, providerMappings: { some: { externalId: { in: [...firstListed.teams] } } } }, select: { id: true } });
    await prisma.sportEventParticipant.createMany({ data: teams.map((team) => ({ sportEventId: fromEventId, participantId: team.id })) });
    await sync(fromEventId, [firstListed]);
    const moved = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: fromEventId, providerMappings: { some: { externalId: '801' } } }, select: { id: true } });
    // Then it lists 801 in week 2: the week's Game for it holds no id while week 1's does, and the
    // scores read, finding 801 there, moves the id to it and links week 1's Game (GAME_MOVED).
    await sync(sportEventId, games.slice(0, 2));
    await publishFinals(sportEventId, [{ game: games[0], scores: [0, 0], state: ProviderGameState.SCHEDULED }]);
    const gameOf = async (externalId: string) => prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId, providerMappings: { some: { externalId } } }, select: { id: true } });
    const linkOf = async () => (await prisma.sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: moved.id }, select: { movedToGameId: true } })).movedToGameId;
    const placedFirst = await gameOf('801');
    const linkBefore = await linkOf();

    await sync(sportEventId, games);
    const placedAgain = await gameOf('801');
    const linkAfterReload = await linkOf();
    await publishFinals(sportEventId, [{ game: games[0], scores: [101, 99] }]);

    expect(linkBefore).toBe(placedFirst.id);
    expect(placedAgain.id).not.toBe(placedFirst.id);
    expect(linkAfterReload).toBe(placedAgain.id);
    expect(await linkOf()).toBe(placedAgain.id);
  });

  it('[run-twice] the scores read a late load queues, run again on the week its first run completed, writes nothing (#3278)', async () => {
    const week = calendarWeek(OPENER_2027, TIME_ZONE, 2);
    const games = busyWeekOf(week);
    const { sportEventId } = await busyWeekEvent(games);
    const { providerGames } = integrationSportEventServices(getAppPrisma());
    await providerGames.syncGames({ sportEventId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, externalId: '2026', games: slateOfGames(games) });
    const finals = [{ game: games[0], scores: [101, 99] as const }, { game: games[1], scores: [88, 90] as const }, { game: games[2], scores: [95, 97] as const }];
    await publishFinals(sportEventId, finals);

    await expectSecondRunWritesNothing(() => publishFinals(sportEventId, finals));
  });

  it('keeps a draft week\'s finished Games and their final scores when the feed adds a game to it, adding the game as a new mapped match (#3265)', async () => {
    const week = calendarWeek(OPENER_2027, TIME_ZONE, 2);
    const [first, second, third] = busyWeekOf(week);
    const { sportEventId } = await busyWeekEvent([first, second, third]);
    const { providerGames } = integrationSportEventServices(getAppPrisma());
    const sync = (games: readonly ProviderRegularSeasonGame[]) => providerGames.syncGames({ sportEventId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, externalId: '2026', games: slateOfGames(games) });
    await sync([first, second]);
    await publishFinals(sportEventId, [{ game: first, scores: [101, 99] }, { game: second, scores: [88, 90] }]);

    const playedIds = (await getPrisma().sportEventRoundMatchGame.findMany({ where: { sportEventId }, select: { id: true } })).map((game) => game.id).sort();

    await expect(sync([first, second, third])).resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId, matches: [{ roundNumber: 1, matchNumber: 3 }] });

    expect(Object.fromEntries(await gamesByProviderId(sportEventId))).toEqual({
      801: { status: 'COMPLETED', scores: { 11: 101, 12: 99 } },
      802: { status: 'COMPLETED', scores: { 11: 88, 13: 90 } },
      803: { status: 'SCHEDULED', scores: { 12: null, 11: null } },
    });
    // The played Games are the same rows, never rebuilt: what their box scores hang on stays.
    expect((await getPrisma().sportEventRoundMatchGame.findMany({ where: { id: { in: playedIds } }, select: { id: true } })).map((game) => game.id).sort()).toEqual(playedIds);
    expect(await getPrisma().sportEventRoundMatch.count({ where: { sportEventId } })).toBe(3);
  });
  it('completes a rating week from the feed\'s finals while it stays a draft (#3278): each Game takes its score, the week\'s slot completes, the window stops naming it and no Game is overdue, and nothing a member sees moves (no release, no email, no contest)', async () => {
    const week = calendarWeek(OPENER_2027, TIME_ZONE, 2);
    const games = busyWeekOf(week);
    const { league, sportEventId, seasonSlotId, mappingId } = await busyWeekEvent(games);
    const { providerGames } = integrationSportEventServices(getAppPrisma());
    await providerGames.syncGames({ sportEventId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, externalId: '2026', games: slateOfGames(games) });
    const jobsBefore = new Set((await getPrisma().backgroundJob.findMany({ select: { id: true } })).map((job) => job.id));
    const emailsBefore = await getPrisma().emailMessage.count();

    const published = await publishFinals(sportEventId, [
      { game: games[0], scores: [101, 99] },
      { game: games[1], scores: [88, 90] },
      { game: games[2], scores: [95, 97] },
    ]);

    expect(published).toMatchObject({ updatesReturned: 3, updatesPersisted: 3, updatesSkipped: 0 });
    expect(Object.fromEntries(await gamesByProviderId(sportEventId))).toEqual({
      801: { status: 'COMPLETED', scores: { 11: 101, 12: 99 } },
      802: { status: 'COMPLETED', scores: { 11: 88, 13: 90 } },
      803: { status: 'COMPLETED', scores: { 12: 95, 11: 97 } },
    });
    const slot = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { status: true } });
    expect(slot.status).toBe('COMPLETED');
    const event = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { status: true, sportLeagueSeasonId: true } });
    expect(event.status).toBe(SportEventStatus.DRAFT);
    const unfilled = await new PrismaPlayerRatingRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findUnfilledWeekSlots(league.id, event.sportLeagueSeasonId);
    expect(unfilled.map((each) => each.seasonSlotId)).not.toContain(seasonSlotId);
    const overdue = await new PrismaSyncDueWorkReader(getAppPrisma()).findOverdueGames({ leagues: [{ sportLeagueId: league.id, sportLeagueProviderMappingId: mappingId ?? '' }], now: NOW });
    expect(overdue.filter((game) => game.sportEventId === sportEventId)).toEqual([]);
    // Nothing a member sees: no email, and no job but the rating's own follow-ups of a completed slot.
    expect(await getPrisma().emailMessage.count()).toBe(emailsBefore);
    const queued = (await getPrisma().backgroundJob.findMany({ select: { id: true, type: true } })).filter((job) => !jobsBefore.has(job.id));
    expect([...new Set(queued.map((job) => job.type))].sort()).toEqual(RATING_WEEK_FOLLOW_UPS);
    // No contest covers the week, so the settle and crown jobs find nothing to move.
    expect(await getPrisma().contestSeasonSlot.count({ where: { sportLeagueSeasonCompetitionSlotId: seasonSlotId } })).toBe(0);
  });
});

describe('a week\'s finals cost the same statements for 2 Games as for 20', () => {
  /** A rating week of `rows` games, each between two teams of its own, loaded as the events and field syncs load it, its games ids of this seed's own. */
  async function weekOfGames(rows: number) {
    const { league, current, weeks } = await weeklyLeague(getPrisma(), { weeks: 3 });
    const week = calendarWeek(OPENER_2027, TIME_ZONE, 2);
    const seed = randomUUID().slice(0, 6);
    const games: ProviderRegularSeasonGame[] = Array.from({ length: rows }, (_unused, index) => ({
      providerGameId: `${seed}-${String(index)}`,
      startsAt: new Date(week.startsAt.getTime() + DAY + index * MINUTE),
      startsAtPrecision: StartPrecision.DATE_TIME,
      completed: true,
      teams: [String(100 + 2 * index), String(101 + 2 * index)],
    }));
    const seasonSlotId = weeks[2027].get(2) ?? '';
    await runSync(buildSync({ seasonSlotId, sportLeagueSeasonId: current, week, event: null }, games).sync, league.id);
    const sportEventId = (await eventOnSlot(seasonSlotId)).event?.id ?? '';
    await fieldTeams(league.id, sportEventId, games.flatMap((game) => game.teams));
    await integrationSportEventServices(getAppPrisma()).providerGames.syncGames({ sportEventId, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, externalId: '2026', games: slateOfGames(games) });
    return { sportEventId, games };
  }

  // One batch for the event's finals (#3800). Each side result's score is its own UPDATE until #2834
  // batches writes that put a different value on each row, so the case names that write and its count.
  it('SYNC_EVENT_SCORES writes the finals of a week of 2 Games and of 20 in the same statements but one score UPDATE per side: its Games, side results and follow-up jobs are read and written in batches', async () => {
    await expectSameStatementCountBesidePerRowWrite({
      perRowWrite: { table: 'sport_event_round_match_game_side_results', perRow: 2, waitsOn: '#2834' },
      seed: weekOfGames,
      call: async ({ sportEventId, games }) => {
        await publishFinals(sportEventId, games.map((game, index) => ({ game, scores: [80 + index, 70] as const })));
        return getPrisma().sportEventRoundMatchGame.count({ where: { sportEventId, status: 'COMPLETED' } });
      },
      rowsShown: (finals) => finals,
    });
  });
});
