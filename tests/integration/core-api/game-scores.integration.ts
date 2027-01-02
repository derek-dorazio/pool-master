import { refusedFieldOf } from '@poolmaster/contract/error-details';
import type { ErrorEnvelope } from '@poolmaster/shared/dto';
import type { SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { fetchThenWrite } from '../../support/fetch-then-write';
import { whileTableRefuses } from '../refused-writes';
import { PrismaUnitOfWork } from '../../../packages/core-api/src/adapters/prisma-unit-of-work';
import { expect } from '@jest/globals';
import { automaticResettlesDueNow } from '../../support/automatic-resettle';
import { testDomainEvents } from '../../support/domain-events';
import { randomUUID } from 'node:crypto';
import { resultsVersionsSince } from '../results-version';
import { JobStartedAs, AdminOverrideRemoval, BackgroundJobStatus, BackgroundJobType, ContestStatus, SportEventStatus, HomeAway, JobTrigger, MatchStatus, PeriodKind, PeriodUnit, ProviderCode, ProviderGameState, ProviderSyncFindingAction, ProviderSyncFindingKind, ProviderSyncFindingReason, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, ProviderSyncKind, ProviderSyncRunStatus, SeasonSlotStatus, ContestType, Sport, StartPrecision, SportStat } from '@poolmaster/shared/domain';
import type { SportDataProvider } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { ProviderRateLimitedError } from '../../../packages/core-api/src/modules/ingestion/core/provider-call-policy';
import { INGESTION_SCHEDULE_SETTINGS } from '../../../packages/core-api/src/modules/platform/ingestion-config-service';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';
import type { AdminOverrideActionResponse, AdminOverrideResponse, GameScoreUpdate, FindingsListResponse, SlotResettlePreviewResponse } from '@poolmaster/shared/dto';
import { zEventResultsResponse, zSaveGameSideLineResponse } from '@poolmaster/contract/sdk/schemas';
import { SquaresService } from '../../../packages/core-api/src/modules/selections/squares-service';
import { drawSquaresBoardJobHandler } from '../../../packages/core-api/src/modules/selections/squares-draw-job-handler';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { fakeLogger } from '../../support/fake-logger';
import { publishLiveScoreUpdate } from '../../../packages/core-api/src/modules/ingestion/core/score-publisher';
import { headToHeadScoringFamily } from '../../../packages/core-api/src/modules/scoring-families/head-to-head';
import { expectDefined } from '../../support/expect-defined';
import { createFieldRows } from '../../support/field-row-seeds';
import { createRoundRows, createSportEventRow } from '../../support/sport-event-rows';
import { createGameResultsReader } from '../../../packages/core-api/src/modules/events/wiring';
import { asWriteRouteCalls, asJobUnit, integrationJobUnitOfWork, integrationLockTimes, cleanupTestData, createTestUser, drainBackgroundJobs, getApp, getAppPrisma, getPrisma, getProviderRegistry, holdingBackgroundJobs, integrationBackgroundJobs, integrationEventLifecycle, integrationEventSyncJobs, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests, integrationAdapters, integrationEventDerivations, asWriteRoute, providerRowIdOf, integrationOwners } from '../helpers';
import { holdSportEventLock, waitsBehind } from '../contest-lock';
import { expectConstantQueries, expectFixedQueries } from '../query-scaling';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../../../packages/core-api/src/modules/admin-overrides/fact-policies';
import { expectAtMostStatements, expectCountsWithin, recordStatements, statementCounts } from '../statement-log';
import { buildProviderAdapters } from '../../../packages/core-api/src/modules/ingestion/core/provider-wiring';
import type { EventDerivations } from '../../../packages/core-api/src/modules/events/event-derivations';
import { expectJobQueuedAgainWritesNothing, expectSecondRunWritesNothing, SYNC_RUN_PER_TRY } from '../run-twice';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportRowKeys } from '../../support/sport-rows';
import { eventRoundSlots, feedScopeOf, mapEventToProvider, fixtureSeasonId, type TestRoundSlot } from '../../support/event-edition';
import { sportPlay } from '../../support/sport-play';
import { AWAY_SIDE, HOME_SIDE, homeAwayOf, MatchSide } from '../../support/match-sides';
import { contestOnEvents, contestTemplateId } from '../../support/contest-rows';
import { squaresGameCreate } from '../../support/squares-game-row';
import { sideLineBody } from '../../support/match-requests';
import { zAdminOverrideSubjectRowResponse, zAdminOverrideTogetherResponse, zFindingsListResponse, zProviderSyncFindingCountsResponse } from '@poolmaster/contract/sdk/schemas';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { mapGameAtProvider } from '../../support/game-provider-mappings';
import { Prisma } from '@prisma/client';
import { adminOverrideSubjectKeyOf, AdminOverrideCloseReason, AdminOverrideFact, AdminOverrideKind, AdminOverrideStatus, AdminOverrideSubject, FindingsRowSource, type AdminOverrideKey, type AdminOverrideSyncEffect } from '@poolmaster/shared/domain';
import { EventSyncOf } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { testCurrentJobStart, withTestJobStart, viaJobHandler } from '../../support/in-memory-background-jobs';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { enqueueOneReturning } from '../../support/enqueue-one';
import { selectSyncProvider } from '../../support/league-sync';
import { beginClosingYearOf } from '../../support/championship-years';
import { feedWrite } from '../../support/feed-bracket-load';
import { JOB_UNIT_OF_WORK, TEST_PROVIDER_CALL_TUNING } from '../../support/system-config';
import type { ProviderLiveScores } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { syncFindingsIn } from '../../support/findings-rows';

/** The seeded BALLDONTLIE Provider row the syncs' findings are raised under (#3406), read once the database is set up. */
let PROVIDER_ROW_ID: string;

// A provider's game scores written into a linked bracket against real Postgres (#1496): the
// head-to-head family's GAME writer, through the admin's result path, with the teams' provider
// mappings deciding which side won. A provider game is the Game its id is mapped to (#2007). No mocks.

beforeAll(async () => { await setupIntegrationTests(); PROVIDER_ROW_ID = await providerRowIdOf(ProviderCode.BALLDONTLIE); });
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const PROVIDER = ProviderCode.BALLDONTLIE;

/**
 * An in-progress four-team bracket on the provider, its two semifinals linked to games g1 and
 * g2: basketball's, or soccer's, whose level knockout games a shoot-out settles. Its sport league
 * is the NCAA men's, which plays single games, unless another is named (the NBA plays series).
 */
async function linkedBracket(sportOf: typeof Sport.BASKETBALL | typeof Sport.SOCCER = Sport.BASKETBALL, league?: string, seriesRounds?: readonly TestRoundSlot[], mapGames = true, syncedSlots = false) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: sportOf },
    create: { sport: sportOf, ...sportRowKeys(sportOf) },
    update: {},
  });
  const leagueName = league ?? (sportOf === Sport.SOCCER ? 'FIFA World Cup' : 'NCAA Men\'s Basketball');
  const sportLeague = await prisma.sportLeague.upsert({
    where: { sportId_name: { sportId: sport.id, name: leagueName } },
    create: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: leagueName },
    update: {},
  });
  const events = asWriteRouteCalls(integrationOwners().events.sportEvents);
  const externalId = `scope-${randomUUID()}`;
  const event = await createSportEventRow(events, {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2027),
    name: 'Final Four',
    startDate: new Date('2027-04-03T22:00:00.000Z'),
    status: 'IN_PROGRESS',
    autoLifecycleEnabled: false,
  });
  // Under the league's own provider league, so a seeded league (the NBA) gains no second mapping
  // that outlives the test.
  // The seeded NBA has its BALLDONTLIE mapping without a selection, so the league's own mapping
  // counts too; a second mapping would outlive the test and show in the seeded mapping checks.
  const selected = await prisma.sportLeagueProviderMapping.findFirst({
    where: { sportLeagueId: sportLeague.id },
    orderBy: { createdAt: 'asc' },
    select: { providerLeague: { select: { code: true } } },
  });
  await mapEventToProvider(prisma, event.id, { providerCode: PROVIDER, externalId }, selected?.providerLeague.code ?? (sportOf === Sport.SOCCER ? 'worldcup' : 'ncaab'));
  const schedule = [
    { roundNumber: 1, scheduledDate: new Date('2027-04-03T22:00:00.000Z') },
    { roundNumber: 2, scheduledDate: new Date('2027-04-05T01:00:00.000Z') },
  ];
  if (seriesRounds) {
    // Each round in a slot of its own, whose series length the round plays.
    const eventSlotIds = await eventRoundSlots(prisma, event.id, seriesRounds, { isTestData: !syncedSlots });
    const eventSlots = await prisma.sportEventSlot.findMany({ where: { id: { in: eventSlotIds } }, select: { id: true, sportLeagueSeasonCompetitionSlotId: true } });
    await asWriteRouteCalls(integrationOwners().events.sportEventRounds).createMany(schedule.map((round, index) => ({
      sportEventId: event.id, ...round,
      seasonSlotId: expectDefined(eventSlots.find((eventSlot) => eventSlot.id === eventSlotIds[index]), 'round slot').sportLeagueSeasonCompetitionSlotId,
    })));
  } else {
    await createRoundRows(getPrisma(), asWriteRouteCalls(integrationOwners().events.sportEventRounds), event, schedule);
  }
  const names = ['Duke', 'Houston', 'Auburn', 'Florida'];
  const teams = await Promise.all(names.map((name) => prisma.sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name, participantType: 'TEAM' } })));
  await prisma.sportLeagueParticipantProviderMapping.createMany({
    data: teams.map((team, index) => ({ participantId: team.id, sportLeagueId: sportLeague.id, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: `${externalId}-team-${String(index + 1)}` })),
  });
  const field = asWriteRouteCalls(integrationOwners().events.sportEventParticipants);
  await createFieldRows(field, event.id, teams.map((team, index) => ({ participantId: team.id, seedNumber: index + 1 })));
  const entries = await field.findBySportEvent(event.id);
  const entryOf = (name: string) => expectDefined(entries.find((entry) => entry.participantId === teams.find((team) => team.name === name)?.id), name);
  const teamId = (name: string) => `${externalId}-team-${String(names.indexOf(name) + 1)}`;

  const matches = integrationOwners().events.sportEventRoundMatches;
  const finalId = randomUUID();
  const bracket = [
    // Each side's team as the sync writes it: Houston and Florida on side 1, Duke and Auburn on side 2.
    { id: randomUUID(), roundNumber: 1, matchNumber: 1, sides: neutralSides(entryOf('Houston').id, entryOf('Duke').id), isNeutralSite: true, scheduledDate: null, scheduledDatePrecision: null, advancesToMatchId: finalId, advancesToSideNumber: HOME_SIDE, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null, gameOneLock: null },
    { id: randomUUID(), roundNumber: 1, matchNumber: 2, sides: neutralSides(entryOf('Florida').id, entryOf('Auburn').id), isNeutralSite: true, scheduledDate: null, scheduledDatePrecision: null, advancesToMatchId: finalId, advancesToSideNumber: AWAY_SIDE, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null, gameOneLock: null },
    { id: finalId, roundNumber: 2, matchNumber: 3, sides: neutralSides(null, null), isNeutralSite: true, scheduledDate: null, scheduledDatePrecision: null, advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null, gameOneLock: null },
  ];
  await asWriteRoute(() => matches.replaceBracket(event.id, feedWrite(bracket)));
  // Mapped directly here; the sync maps games itself, which the auto-linking test covers.
  if (mapGames) {
    await mapGameOne(event.id, 1, 1, 'g1');
    await mapGameOne(event.id, 1, 2, 'g2');
  }
  return { event, externalId, entryOf, teamId, matches, bracket };
}

/** A neutral-site match's two sides, side 1's team first. */
function neutralSides(sideOne: string | null, sideTwo: string | null) {
  return [
    { sideNumber: 1, sportEventParticipantId: sideOne, homeAway: HomeAway.NONE },
    { sideNumber: 2, sportEventParticipantId: sideTwo, homeAway: HomeAway.NONE },
  ] as const;
}

/** The event's matches read in home and away: side 2 the home side, side 1 the away side, as the sync places them. */
async function viewsOf(matches: SportEventRoundMatchRepository, sportEventId: string) {
  return (await matches.findResultsBySportEvent(sportEventId)).map(homeAwayOf);
}

/** Maps the provider's game id to the Game 1 of the match at this place. */
async function mapGameOne(sportEventId: string, roundNumber: number, matchNumber: number, providerGameId: string) {
  const prisma = getPrisma();
  const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId, gameNumber: 1, match: { matchNumber, sportEventRound: { roundNumber } } }, select: { id: true, sportEventId: true } });
  await mapGameAtProvider(prisma, game, providerGameId);
}

/** The id of a match's Game 1, the Game a squares contest on that match is played on here. */
async function gameOneId(sportEventRoundMatchId: string): Promise<string> {
  return (await squaresGameCreate(getPrisma(), sportEventRoundMatchId)).create.sportEventRoundMatchGameId;
}

/** Takes every provider id off the event's Games, as before any sync mapped them. */
function unmapGames(sportEventId: string) {
  return getPrisma().sportEventRoundMatchGameProviderMapping.deleteMany({ where: { game: { sportEventId } } });
}

/** The event's Games by round, match and game number, with each one's provider id and score. */
async function gamesOf(sportEventId: string) {
  const rows = await getPrisma().sportEventRoundMatchGame.findMany({
    where: { sportEventId },
    select: {
      id: true, gameNumber: true, status: true, movedToGameId: true,
      sideResults: { select: { score: true, side: { select: { sideNumber: true } } } },
      match: { select: { matchNumber: true, sportEventRound: { select: { roundNumber: true } } } },
      providerMappings: { select: { externalId: true } },
    },
  });
  const scoreOf = (row: (typeof rows)[number], sideNumber: number) => row.sideResults.find((result) => result.side.sideNumber === sideNumber)?.score ?? null;
  return rows
    .map((row) => {
      const [homeScore, awayScore] = [scoreOf(row, HOME_SIDE), scoreOf(row, AWAY_SIDE)];
      const decided = row.status === MatchStatus.COMPLETED && homeScore !== null && awayScore !== null && homeScore !== awayScore;
      return {
        id: row.id,
        place: [row.match.sportEventRound.roundNumber, row.match.matchNumber, row.gameNumber],
        providerGameId: row.providerMappings[0]?.externalId ?? null,
        status: row.status,
        // The side with more points in a final game: the home side is side 2.
        winnerSide: decided ? (homeScore > awayScore ? MatchSide.HOME : MatchSide.AWAY) : null,
        homeScore, awayScore, movedToGameId: row.movedToGameId,
      };
    })
    .sort((left, right) => left.place.join('.').localeCompare(right.place.join('.'), undefined, { numeric: true }));
}

/**
 * An OPEN squares contest played on one of the event's games, in a league of its own. A squares
 * Game locks at its kickoff and goes live only once that lock passes, never on the feed's status
 * (#3078): the game these tests score kicked off an hour ago, and takes its lock, and the contest
 * its go-live job, from the lock-time writer.
 */
async function squaresContestOn(sportEventId: string, sportEventRoundMatchId: string): Promise<string> {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const league = await prisma.league.create({
    data: { cupName: 'Test Cup', leagueCode: `GSQ${suffix.toUpperCase()}`, name: `Game Squares ${suffix}`, iconKey: 'TROPHY' },
  });
  const contest = await prisma.contest.create({
    data: {
      leagueId: league.id,
      ...(await contestOnEvents(prisma, [sportEventId])),
      squaresGame: await squaresGameCreate(prisma, sportEventRoundMatchId),
      name: `Squares ${suffix}`,
      status: ContestStatus.OPEN,
      contestType: ContestType.SQUARES,
    },
  });
  await prisma.contestConfiguration.create({
    data: { scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)), contestId: contest.id, templateId: await contestTemplateId(prisma, contest.id), rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 })},
  });
  // The feed moves the kickoff an hour back, and the lock-time step of its write moves the
  // Game's lock with it and queues the contest's go-live for that lock (CONTEST_LOCKS_MOVED).
  await prisma.sportEventRoundMatch.update({ where: { id: sportEventRoundMatchId }, data: { scheduledDate: new Date(Date.now() - 60 * 60 * 1000), scheduledDatePrecision: StartPrecision.DATE_TIME } });
  await integrationLockTimes().refreshHeldEventLocks([sportEventId], []);
  return contest.id;
}

/**
 * Publishes a provider's games as the app does: through the app's handler map onto the job table,
 * and the app's event lifecycle, which queues a contest's "Contest is live" job as it goes live.
 */
async function publish(externalId: string, games: GameScoreUpdate[], scope?: { sportEventId: string }, derivations: EventDerivations = integrationEventDerivations()) {
  return publishResult({ category: 'GAME', unreadGames: [], games }, scope ?? await feedScopeOf(getPrisma(), { providerCode: PROVIDER, externalId }), derivations);
}

/** A scores job queued by the system for the event, as the scores sweep queues one. */
function queuedScoresJob(sportEventId: string) {
  return asJobUnit(() => withTestJobStart({ trigger: JobTrigger.SYSTEM }, () => enqueueOneReturning(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: integrationOwners().jobQueue.backgroundJobs, currentStart: testCurrentJobStart }), BackgroundJobType.SYNC_EVENT_SCORES, { of: EventSyncOf.OWN_RUN, sportEventId }, { dedupeKey: null })));
}

/** A provider's live scores written as the app writes them, for the event a scores job is about. */
async function publishResult(result: ProviderLiveScores, scope: { sportEventId: string }, derivations: EventDerivations = integrationEventDerivations(), from: { providerCode: ProviderCode; providerRowId: string } = { providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID }) {
  const { queue } = integrationBackgroundJobs();
  const domainEvents = testDomainEvents({ queue });
  return viaJobHandler(() => asJobUnit(() => publishLiveScoreUpdate(
    result,
    scope,
    {
      years: integrationAdapters().championshipYears,
      now: () => new Date(),
      ports: integrationAdapters(),
      ...from,
      domainEvents,
      scoringFamilyForEvent: () => headToHeadScoringFamily,
      findings: integrationSyncFindings(),
      derivations,
    },
  )));
}

/** The event's status as the publish left it: its slots and the event move in the publish's own write (#3111), with no refresh job run. */
async function eventStatus(sportEventId: string) {
  return (await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { status: true } })).status;
}

describe('game scores from a provider', () => {
  it('completes each linked match the provider calls final and sends its winner on, and shows a live game\'s score, scoring the side each team plays', async () => {
    const { event, externalId, entryOf, teamId, matches } = await linkedBracket();

    const result = await publish(externalId, [
      // Listed Houston at home, though the match has Duke at home.
      { providerGameId: 'g1', homeTeamExternalId: teamId('Houston'), awayTeamExternalId: teamId('Duke'), state: ProviderGameState.FINAL, homeScore: 67, awayScore: 70 },
      { providerGameId: 'g2', homeTeamExternalId: teamId('Auburn'), awayTeamExternalId: teamId('Florida'), state: ProviderGameState.IN_PROGRESS, homeScore: 40, awayScore: 38 },
    ]);

    expect(result).toMatchObject({ updatesReturned: 2, updatesPersisted: 2, updatesSkipped: 0 });
    const [first, second, final] = await viewsOf(matches, event.id);
    expect(first).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 70, awayScore: 67 });
    // A live score decides nothing: no winner, no result source.
    expect(second).toMatchObject({ status: MatchStatus.IN_PROGRESS, winnerSide: null, homeScore: 40, awayScore: 38 });
    expect(final.homeSportEventParticipantId).toBe(entryOf('Duke').id);
  });

  it('takes a squares contest on a game the provider calls final live through the go-live job its lock queued, with its "Contest is live" job, and writes the job that settles it, as an admin\'s result does', async () => {
    const { event, externalId, teamId, matches } = await linkedBracket();
    const [game] = await viewsOf(matches, event.id);
    const contestId = await squaresContestOn(event.id, expectDefined(game, 'g1').id);
    const statusOf = async () => (await getPrisma().contest.findUniqueOrThrow({ where: { id: contestId }, select: { status: true } })).status;

    await publish(externalId, [
      { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 70, awayScore: 67 },
    ]);

    // The result moves no contest itself: the go-live job its lock queued waits for the runner.
    expect(await statusOf()).toBe(ContestStatus.OPEN);
    const followUps = () => getPrisma().backgroundJob.findMany({ where: { type: { in: [BackgroundJobType.ACTIVATE_EVENT_CONTESTS, BackgroundJobType.CONTEST_STARTED_EMAILS, BackgroundJobType.SETTLE_GAME_CONTESTS] } }, select: { type: true, payload: true } });
    expect(await followUps()).toEqual(expect.arrayContaining([
      { type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS, payload: { sportEventId: event.id } },
      { type: BackgroundJobType.SETTLE_GAME_CONTESTS, payload: expect.objectContaining({ sportEventId: event.id, sportEventRoundMatchGameId: await gameOneId(expectDefined(game, 'g1').id) }) },
    ]));

    // The go-live job, run as the runner runs it.
    await integrationEventLifecycle().activateEventContests({ sportEventId: event.id });

    expect(await statusOf()).toBe(ContestStatus.ACTIVE);
    const jobs = await followUps();
    expect(jobs).toEqual(expect.arrayContaining([
      { type: BackgroundJobType.CONTEST_STARTED_EMAILS, payload: expect.objectContaining({ contestId, sportEventId: event.id }) },
    ]));
    expect(jobs).toHaveLength(3);
  });

  it('completes a match that was showing a live score once a later sync calls its game final, and sends the winner on as the provider\'s result', async () => {
    const { event, externalId, entryOf, teamId, matches } = await linkedBracket();
    const game = { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston') };
    await publish(externalId, [{ ...game, state: ProviderGameState.IN_PROGRESS, homeScore: 40, awayScore: 44 }]);
    const live = (await viewsOf(matches, event.id)).at(0);

    const result = await publish(externalId, [{ ...game, state: ProviderGameState.FINAL, homeScore: 66, awayScore: 71 }]);

    expect(live).toMatchObject({ status: MatchStatus.IN_PROGRESS, homeScore: 40, awayScore: 44, winnerSide: null });
    expect(result).toMatchObject({ updatesPersisted: 1, updatesSkipped: 0 });
    const [first, , final] = await viewsOf(matches, event.id);
    expect(first).toMatchObject({ status: MatchStatus.COMPLETED, homeScore: 66, awayScore: 71, winnerSide: MatchSide.AWAY });
    expect(final.homeSportEventParticipantId).toBe(entryOf('Houston').id);
  });

  it('completes a soccer knockout match level after extra time as its shoot-out\'s winner, keeping the shoot-out apart, and writes nothing when it arrives again (#1532)', async () => {
    const { event, externalId, entryOf, teamId, matches } = await linkedBracket(Sport.SOCCER);
    // Listed Houston at home, though the match has Duke at home: Houston won the shoot-out 4-2.
    const final = { providerGameId: 'g1', homeTeamExternalId: teamId('Houston'), awayTeamExternalId: teamId('Duke'), state: ProviderGameState.FINAL, homeScore: 1, awayScore: 1, homeShootoutScore: 4, awayShootoutScore: 2 };

    const first = await publish(externalId, [final]);
    const again = await publish(externalId, [final]);

    expect(first).toMatchObject({ updatesPersisted: 1, updatesSkipped: 0 });
    expect(again).toMatchObject({ updatesPersisted: 0, updatesSkipped: 1 });
    const [semifinal, , theFinal] = await viewsOf(matches, event.id);
    expect(semifinal).toMatchObject({
      status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 1, awayScore: 1, homeShootoutScore: 2, awayShootoutScore: 4,
    });
    expect(theFinal.homeSportEventParticipantId).toBe(entryOf('Houston').id);
  });

  it('decides a soccer knockout match level after extra time by a root admin\'s corrected shoot-out on the side\'s line, over the feed\'s shoot-out, and sends that side on (#3284)', async () => {
    const { event, externalId, entryOf, teamId, matches } = await linkedBracket(Sport.SOCCER);
    const admin = await createTestUser({ isRootAdmin: true });
    const [semifinal] = await viewsOf(matches, event.id);
    const gameId = await gameOneId(expectDefined(semifinal).id);
    const game = { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston') };
    await publish(externalId, [{ ...game, state: ProviderGameState.IN_PROGRESS, homeScore: 1, awayScore: 1 }]);
    // The official scoresheet has Duke winning the shoot-out 5-4; the feed will send Houston 4-2.
    const line = await getApp().inject({
      method: 'PUT', url: `/api/v1/events/${event.id}/games/${gameId}/sides/${String(HOME_SIDE)}/line`, headers: admin.headers,
      payload: sideLineBody({ final: { score: 1, shootoutScore: 5 }, note: 'The official scoresheet.' }),
    });

    await publish(externalId, [{ ...game, state: ProviderGameState.FINAL, homeScore: 1, awayScore: 1, homeShootoutScore: 2, awayShootoutScore: 4 }]);

    expect(line.statusCode).toBe(200);
    const [decided, , theFinal] = await viewsOf(matches, event.id);
    expect(decided).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 1, awayScore: 1, homeShootoutScore: 5, awayShootoutScore: 4 });
    expect(theFinal.homeSportEventParticipantId).toBe(entryOf('Duke').id);
  });

  it('clears the event pages for a final that sends its winner on, and not for a corrected score that keeps the winner, which fills no side a page reads (#3913)', async () => {
    const { externalId, teamId } = await linkedBracket();
    const clears = () => getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.CLEAR_EVENT_PAGES } });
    const final = (awayScore: number) => ({ providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 70, awayScore });
    await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.CLEAR_EVENT_PAGES } });

    await publish(externalId, [final(67)]);
    const sentOn = await clears();
    await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.CLEAR_EVENT_PAGES } });
    await publish(externalId, [final(60)]);

    expect([sentOn, await clears()]).toEqual([1, 0]);
  });

  it('writes nothing when the same final arrives again', async () => {
    const { event, externalId, teamId, matches } = await linkedBracket();
    const final = { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 70, awayScore: 67 };
    await publish(externalId, [final]);
    const written = expectDefined((await matches.findResultsBySportEvent(event.id)).at(0), 'match 1');

    const again = await publish(externalId, [final]);

    expect(again).toMatchObject({ updatesPersisted: 0, updatesSkipped: 1 });
    expect(again.writeDiagnostics.summary).toMatchObject({ total: 1, unchanged: 1 });
    // The match and its Games as they were, each Game unwritten since.
    expect((await matches.findResultsBySportEvent(event.id)).at(0)).toEqual(written);
  });

  it('overwrites a result an admin wrote earlier with the provider\'s final: the feed is the only writer on a synced event', async () => {
    const { event, externalId, teamId, matches } = await linkedBracket();
    const final = { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 70, awayScore: 67 };
    await publish(externalId, [final]);
    const fromProvider = (await viewsOf(matches, event.id)).at(0);
    // A correction an admin wrote before results came only from the feed: Houston's (side 1's) score.
    await getPrisma().sportEventRoundMatchGameSideResult.updateMany({ where: { game: { sportEventId: event.id, gameNumber: 1, match: { matchNumber: 1 } }, side: { sideNumber: AWAY_SIDE } }, data: { score: 68 } });

    const again = await publish(externalId, [final]);

    expect(fromProvider).toMatchObject({ homeScore: 70, awayScore: 67 });
    expect(again).toMatchObject({ updatesPersisted: 1 });
    expect((await viewsOf(matches, event.id)).at(0)).toMatchObject({ homeScore: 70, awayScore: 67 });
  });

  it('links each game nobody linked to the match its teams play, records the final, and keeps the link for the next sync', async () => {
    const { event, externalId, entryOf, teamId, matches } = await linkedBracket();
    await unmapGames(event.id);

    const result = await publish(externalId, [
      { providerGameId: 'p-1', homeTeamExternalId: teamId('Houston'), awayTeamExternalId: teamId('Duke'), state: ProviderGameState.FINAL, homeScore: 67, awayScore: 70 },
      { providerGameId: 'p-2', homeTeamExternalId: teamId('Auburn'), awayTeamExternalId: teamId('Florida'), state: ProviderGameState.SCHEDULED, homeScore: null, awayScore: null },
    ]);

    expect(result).toMatchObject({ updatesPersisted: 1 });
    const [first, second, final] = await viewsOf(matches, event.id);
    expect(first).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 70, awayScore: 67 });
    expect(second).toMatchObject({ status: MatchStatus.SCHEDULED });
    expect(final).toMatchObject({ homeSportEventParticipantId: entryOf('Duke').id });
    // Each Game holds its provider id and its own score; the final's away side is still to be decided, so nothing maps to it yet.
    expect((await gamesOf(event.id)).map(({ place, providerGameId, status, homeScore, awayScore }) => ({ place, providerGameId, status, homeScore, awayScore }))).toEqual([
      { place: [1, 1, 1], providerGameId: 'p-1', status: MatchStatus.COMPLETED, homeScore: 70, awayScore: 67 },
      { place: [1, 2, 1], providerGameId: 'p-2', status: MatchStatus.SCHEDULED, homeScore: null, awayScore: null },
      { place: [2, 3, 1], providerGameId: null, status: MatchStatus.SCHEDULED, homeScore: null, awayScore: null },
    ]);
  });

  it('links the final\'s Game 1, loaded with the bracket before its teams were known, to the provider\'s game once both semifinals send their winners into it, and records its result', async () => {
    const { event, externalId, entryOf, teamId, matches } = await linkedBracket();
    await publish(externalId, [
      { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 70, awayScore: 67 },
      { providerGameId: 'g2', homeTeamExternalId: teamId('Auburn'), awayTeamExternalId: teamId('Florida'), state: ProviderGameState.FINAL, homeScore: 60, awayScore: 66 },
    ]);

    await publish(externalId, [
      { providerGameId: 'f1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Florida'), state: ProviderGameState.FINAL, homeScore: 75, awayScore: 72 },
    ]);

    // The final's own Game 1, there since the bracket was loaded, now holds the provider's game.
    expect((await gamesOf(event.id)).find((game) => game.place.join('.') === '2.3.1')).toMatchObject({ providerGameId: 'f1', status: MatchStatus.COMPLETED, homeScore: 75, awayScore: 72 });
    const [, , final] = await viewsOf(matches, event.id);
    expect(final).toMatchObject({ homeSportEventParticipantId: entryOf('Duke').id, awaySportEventParticipantId: entryOf('Florida').id, status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME });
  });

  describe('a competition whose field comes from its seats, whose feed marks no game as its own (10h.2d)', () => {
    const SEATED_AT = new Date('2027-03-16T00:00:00.000Z');

    /** A bracket of a league of its own, its competition's field from its seats, each first-round side set on Selection Sunday. */
    async function seatsFedBracket() {
      const prisma = getPrisma();
      const bracket = await linkedBracket(Sport.BASKETBALL, `Seats-fed ${randomUUID()}`, [{ slotKind: 'SEMIFINAL' }, { slotKind: 'FINAL' }], false);
      const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: bracket.event.id }, select: { seasonSlot: { select: { definition: { select: { sportLeagueCompetitionId: true } } } } } });
      await prisma.sportLeagueCompetition.update({ where: { id: slot.seasonSlot.definition.sportLeagueCompetitionId }, data: { fieldSource: 'SEATS' } });
      await prisma.sportEventRoundMatchSide.updateMany({ where: { sportEventId: bracket.event.id, sportEventParticipantId: { not: null } }, data: { teamSetAt: SEATED_AT } });
      return bracket;
    }

    it('links each semifinal to the game its teams play after their seats were set, never their earlier meeting, and the final to the game after its winners advanced, though the whole season loads today', async () => {
      const { event, externalId, entryOf, teamId, matches } = await seatsFedBracket();

      await publish(externalId, [
        { providerGameId: 'regular', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), scheduledAt: '2027-01-10T00:00:00.000Z', state: ProviderGameState.FINAL, homeScore: 50, awayScore: 60 },
        { providerGameId: 'semi-1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), scheduledAt: '2027-04-03T22:00:00.000Z', state: ProviderGameState.FINAL, homeScore: 70, awayScore: 67 },
        { providerGameId: 'semi-2', homeTeamExternalId: teamId('Auburn'), awayTeamExternalId: teamId('Florida'), scheduledAt: '2027-04-04T01:00:00.000Z', state: ProviderGameState.FINAL, homeScore: 60, awayScore: 66 },
      ]);
      await publish(externalId, [
        { providerGameId: 'final', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Florida'), scheduledAt: '2027-04-06T01:00:00.000Z', state: ProviderGameState.FINAL, homeScore: 75, awayScore: 72 },
      ]);

      expect((await gamesOf(event.id)).map(({ place, providerGameId }) => ({ place, providerGameId }))).toEqual([
        { place: [1, 1, 1], providerGameId: 'semi-1' },
        { place: [1, 2, 1], providerGameId: 'semi-2' },
        { place: [2, 3, 1], providerGameId: 'final' },
      ]);
      const [, , final] = await viewsOf(matches, event.id);
      expect(final).toMatchObject({ homeSportEventParticipantId: entryOf('Duke').id, awaySportEventParticipantId: entryOf('Florida').id, status: MatchStatus.COMPLETED });
      // The winners take the time their semifinal's sides were set, never the time their results were written.
      expect((await getPrisma().sportEventRoundMatchSide.findMany({ where: { sportEventRoundMatchId: final.id }, select: { teamSetAt: true } })).map((side) => side.teamSetAt)).toEqual([SEATED_AT, SEATED_AT]);
    });

    it('links neither of two games its teams play after their seats were set, and raises a GAME_MATCH_AMBIGUOUS warning for each', async () => {
      const { event, externalId, teamId } = await seatsFedBracket();

      await publish(externalId, [
        { providerGameId: 'listed', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), scheduledAt: '2027-04-03T22:00:00.000Z', state: ProviderGameState.SCHEDULED, homeScore: null, awayScore: null },
        { providerGameId: 'listed-again', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), scheduledAt: '2027-04-04T22:00:00.000Z', state: ProviderGameState.SCHEDULED, homeScore: null, awayScore: null },
      ]);

      expect((await gamesOf(event.id)).find((game) => game.place.join('.') === '1.1.1')).toMatchObject({ providerGameId: null });
      const findings = await getPrisma().providerSyncFinding.findMany({ where: { sportEventId: event.id, kind: ProviderSyncFindingKind.GAME_MATCH_AMBIGUOUS }, select: { providerValue: true } });
      expect(findings.map((finding) => finding.providerValue).sort((left, right) => (left ?? '').localeCompare(right ?? ''))).toEqual(['listed', 'listed-again']);
    });
  });

  it('holds each NBA series game at its own Game with its own score, completes a series at four from its Games and sends its winner on, and shows a series still on as its wins so far (#1545)', async () => {
    // The NBA's conference finals and Finals slots are best of seven, as its reference data says.
    const { event, externalId, entryOf, teamId, matches } = await linkedBracket(Sport.BASKETBALL, 'NBA', [{ slotKind: 'SEMIFINAL' }, { slotKind: 'FINAL' }]);
    await unmapGames(event.id);
    const final = (id: string, gameNumber: number, home: string, away: string, homeScore: number, awayScore: number): GameScoreUpdate =>
      ({ providerGameId: id, gameNumber, homeTeamExternalId: teamId(home), awayTeamExternalId: teamId(away), state: ProviderGameState.FINAL, homeScore, awayScore });
    const games: GameScoreUpdate[] = [
      final('a1', 1, 'Duke', 'Houston', 100, 90),
      final('a2', 2, 'Duke', 'Houston', 95, 99),
      final('a3', 3, 'Houston', 'Duke', 97, 101),
      final('a4', 4, 'Houston', 'Duke', 99, 104),
      final('a5', 5, 'Duke', 'Houston', 110, 102),
      final('b1', 1, 'Auburn', 'Florida', 88, 80),
      { providerGameId: 'b2', gameNumber: 2, homeTeamExternalId: teamId('Auburn'), awayTeamExternalId: teamId('Florida'), state: ProviderGameState.IN_PROGRESS, homeScore: 40, awayScore: 44 },
    ];

    const result = await publish(externalId, games);

    expect(result).toMatchObject({ updatesPersisted: 2 });
    const [first, second, nbaFinal] = await viewsOf(matches, event.id);
    expect(first).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 1 });
    expect(second).toMatchObject({ status: MatchStatus.IN_PROGRESS, winnerSide: null, homeScore: 1, awayScore: 0 });
    expect(nbaFinal).toMatchObject({ homeSportEventParticipantId: entryOf('Duke').id, awaySportEventParticipantId: null });
    // Not all at Game 1: each game is its own Game, scored from the match's sides.
    expect((await gamesOf(event.id)).map(({ place, providerGameId, status, winnerSide, homeScore, awayScore }) => [place.join('.'), providerGameId, status, winnerSide, homeScore, awayScore])).toEqual([
      ['1.1.1', 'a1', MatchStatus.COMPLETED, MatchSide.HOME, 100, 90],
      ['1.1.2', 'a2', MatchStatus.COMPLETED, MatchSide.AWAY, 95, 99],
      ['1.1.3', 'a3', MatchStatus.COMPLETED, MatchSide.HOME, 101, 97],
      ['1.1.4', 'a4', MatchStatus.COMPLETED, MatchSide.HOME, 104, 99],
      ['1.1.5', 'a5', MatchStatus.COMPLETED, MatchSide.HOME, 110, 102],
      ['1.2.1', 'b1', MatchStatus.COMPLETED, MatchSide.HOME, 88, 80],
      ['1.2.2', 'b2', MatchStatus.IN_PROGRESS, null, 40, 44],
      ['2.3.1', null, MatchStatus.SCHEDULED, null, null, null],
    ]);

    expect(await publish(externalId, games)).toMatchObject({ updatesPersisted: 0 });
  });

  it('counts a series\' games stored by earlier syncs, so a series is won by the sync that brings only its last game', async () => {
    const { event, externalId, teamId, matches } = await linkedBracket(Sport.BASKETBALL, 'NBA', [{ slotKind: 'SEMIFINAL' }, { slotKind: 'FINAL' }]);
    await unmapGames(event.id);
    const win = (gameNumber: number): GameScoreUpdate => ({ providerGameId: `c${gameNumber}`, gameNumber, homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 90, awayScore: 80 });

    await publish(externalId, [win(1), win(2), win(3)]);
    const onThree = (await viewsOf(matches, event.id))[0];
    await publish(externalId, [win(4)]);

    expect(onThree).toMatchObject({ status: MatchStatus.IN_PROGRESS, homeScore: 3, awayScore: 0 });
    expect((await viewsOf(matches, event.id))[0]).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 0 });
  });

  describe('a series whose Games, as the feed states them, do not fit it (#3656)', () => {
    /** Duke at home over Houston, 90-80, in each Game numbered; Houston 80-70 in each Game `houston` names. */
    const gamesOf = (teamId: (name: string) => string, gameNumbers: readonly number[], houston: readonly number[] = [], prefix = 'u') => gameNumbers.map((gameNumber): GameScoreUpdate => ({
      providerGameId: `${prefix}${String(gameNumber)}`, gameNumber, homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'),
      state: ProviderGameState.FINAL, homeScore: houston.includes(gameNumber) ? 70 : 90, awayScore: 80,
    }));
    /** A synced best-of-seven bracket, its Games mapped by the sync, and its first semifinal's match. */
    const seriesBracket = async () => {
      const linked = await linkedBracket(Sport.BASKETBALL, `Series League ${randomUUID().slice(0, 8)}`, [{ slotKind: 'SEMIFINAL', seriesGames: 7 }, { slotKind: 'FINAL', seriesGames: 7 }], true, true);
      await unmapGames(linked.event.id);
      const semifinal = expectDefined((await linked.matches.findResultsBySportEvent(linked.event.id)).find((match) => match.matchNumber === 1), 'semifinal');
      return { ...linked, semifinalId: semifinal.id };
    };
    const seriesFindings = async (sportEventId: string) => (await getPrisma().providerSyncFinding.findMany({
      where: { sportEventId, kind: ProviderSyncFindingKind.SERIES_GAMES_DO_NOT_FIT },
      select: { status: true, sportEventRoundMatchId: true, providerValue: true, reasonCount: true, severity: true, seenCount: true },
    }));

    it('keeps a swept series decided when the feed then gives its Game 4 to the other side, raises one warning on its match each sync that finds it so, and resolves it when the feed puts the Game back', async () => {
      const { event, externalId, teamId, matches, semifinalId } = await seriesBracket();
      await publish(externalId, gamesOf(teamId, [1, 2, 3, 4]));

      await publish(externalId, gamesOf(teamId, [4], [4]));
      await publish(externalId, gamesOf(teamId, [4], [4]));
      const afterCorrection = [(await viewsOf(matches, event.id))[0], await seriesFindings(event.id)];
      await publish(externalId, gamesOf(teamId, [4]));

      expect(afterCorrection).toEqual([
        expect.objectContaining({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME }),
        [{ status: ProviderSyncFindingStatus.OPEN, sportEventRoundMatchId: semifinalId, providerValue: null, reasonCount: 4, severity: ProviderSyncFindingSeverity.WARNING, seenCount: 2 }],
      ]);
      expect(await seriesFindings(event.id)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED, sportEventRoundMatchId: semifinalId })]);
      expect((await viewsOf(matches, event.id))[0]).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 0 });
    });

    it('raises the warning on a series the feed gives more decided games than it can have, decided or still in play, its result kept, and raises nothing on a series whose winner the feed turns, which takes the new result', async () => {
      const tooMany = await seriesBracket();
      await publish(tooMany.externalId, gamesOf(tooMany.teamId, [1, 2, 3, 4, 5], [2]));
      await publish(tooMany.externalId, gamesOf(tooMany.teamId, [2]));
      const inPlay = await seriesBracket();
      await publish(inPlay.externalId, gamesOf(inPlay.teamId, [1, 2], [], 'p'));
      await publish(inPlay.externalId, gamesOf(inPlay.teamId, [8], [], 'p'));
      const turned = await seriesBracket();
      await publish(turned.externalId, gamesOf(turned.teamId, [1, 2, 3, 4, 5, 6, 7], [4, 5, 6], 't'));
      await publish(turned.externalId, gamesOf(turned.teamId, [7], [7], 't'));

      expect(await seriesFindings(tooMany.event.id)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.OPEN, sportEventRoundMatchId: tooMany.semifinalId, reasonCount: 5 })]);
      // The Games are the feed's (a series' wins are read from them); the series keeps its result.
      expect((await viewsOf(tooMany.matches, tooMany.event.id))[0]).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME });
      // Two decided Games and an eighth past the series' length.
      expect(await seriesFindings(inPlay.event.id)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.OPEN, sportEventRoundMatchId: inPlay.semifinalId, reasonCount: 3 })]);
      expect((await viewsOf(inPlay.matches, inPlay.event.id))[0]).toMatchObject({ status: MatchStatus.IN_PROGRESS, homeScore: 2, awayScore: 0 });
      expect(await seriesFindings(turned.event.id)).toEqual([]);
      expect((await viewsOf(turned.matches, turned.event.id))[0]).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 3, awayScore: 4 });
    });

    it('keeps the finding through a bracket reload that keeps its match, and loses it with a reload that writes the match again, until a sync raises it on the new one', async () => {
      const { event, externalId, teamId, matches, bracket, semifinalId } = await seriesBracket();
      await publish(externalId, gamesOf(teamId, [1, 2, 3, 4, 5], [2]));
      await publish(externalId, gamesOf(teamId, [2]));
      const gameOneId = expectDefined((await getPrisma().sportEventRoundMatchGame.findFirst({ where: { sportEventRoundMatchId: semifinalId, gameNumber: 1 }, select: { id: true } })), 'game 1').id;

      await asWriteRoute(() => matches.replaceBracket(event.id, feedWrite(bracket), [], { kept: [{ id: semifinalId, gameOneId, keepsKickoff: false }], droppedOverrideIds: [], droppedTiebreakerSlotIds: [] }));
      const afterKeep = await seriesFindings(event.id);
      await asWriteRoute(() => matches.replaceBracket(event.id, feedWrite(bracket)));

      expect(afterKeep).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.OPEN, sportEventRoundMatchId: semifinalId })]);
      expect(await seriesFindings(event.id)).toEqual([]);
    });

    it('[leaves-others] PrismaProviderSyncFindingRepository.resolveOpenOfEventMatches resolves the event\'s open findings at the Provider about the matches given, leaving another match\'s and another event\'s', async () => {
      const one = await seriesBracket();
      const other = await seriesBracket();
      const findings = asWriteRouteCalls(integrationOwners().ingestion.providerSyncFindings);
      const [secondId, otherId] = [
        expectDefined((await one.matches.findResultsBySportEvent(one.event.id)).find((match) => match.matchNumber === 2), 'second semifinal').id,
        other.semifinalId,
      ];
      const raiseOn = (sportLeagueId: string, sportEventId: string, sportEventRoundMatchId: string) => ({
        kind: ProviderSyncFindingKind.SERIES_GAMES_DO_NOT_FIT, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId, sportEventId, sportEventRoundMatchId,
        providerId: BALLDONTLIE_TEST_PROVIDER_ID, providerValue: null, providerValueName: null, reasonCount: 8,
      });
      await findings.raise([raiseOn(one.event.sportLeagueId, one.event.id, one.semifinalId), raiseOn(one.event.sportLeagueId, one.event.id, secondId), raiseOn(other.event.sportLeagueId, other.event.id, otherId)], new Date());

      const changed = await findings.resolveOpenOfEventMatches({
        kind: ProviderSyncFindingKind.SERIES_GAMES_DO_NOT_FIT, sportLeagueId: one.event.sportLeagueId, sportEventId: one.event.id,
        provider: { id: BALLDONTLIE_TEST_PROVIDER_ID, code: PROVIDER }, sportEventRoundMatchIds: [one.semifinalId, otherId],
      }, new Date());

      expect(changed).toBe(1);
      const statusOf = async (sportEventId: string, sportEventRoundMatchId: string) => (await seriesFindings(sportEventId)).find((row) => row.sportEventRoundMatchId === sportEventRoundMatchId)?.status;
      expect([await statusOf(one.event.id, one.semifinalId), await statusOf(one.event.id, secondId), await statusOf(other.event.id, otherId)])
        .toEqual([ProviderSyncFindingStatus.RESOLVED, ProviderSyncFindingStatus.OPEN, ProviderSyncFindingStatus.OPEN]);
    });
  });

  describe('a fed final the results write refuses is raised on its match, never a log only (#3833)', () => {
    const notApplied = async (sportEventId: string) => (await getPrisma().providerSyncFinding.findMany({
      where: { sportEventId, kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED },
      select: { status: true, sportEventRoundMatchId: true, reason: true, severity: true, seenCount: true },
    }));
    /** The four semifinal teams' finals: Duke over Houston and Auburn over Florida, unless `houstonWins`. */
    const semifinals = (teamId: (name: string) => string, houstonWins = false): GameScoreUpdate[] => [
      { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: houstonWins ? 68 : 70, awayScore: houstonWins ? 72 : 67 },
      { providerGameId: 'g2', homeTeamExternalId: teamId('Auburn'), awayTeamExternalId: teamId('Florida'), state: ProviderGameState.FINAL, homeScore: 60, awayScore: 50 },
    ];
    /** A bracket whose semifinals and final the feed has decided: Duke beat Houston, then won the final. */
    const playedThrough = async (league?: string) => {
      const linked = await linkedBracket(Sport.BASKETBALL, league);
      await publish(linked.externalId, semifinals(linked.teamId));
      await mapGameOne(linked.event.id, 2, 3, 'g3');
      await publish(linked.externalId, [{ providerGameId: 'g3', homeTeamExternalId: linked.teamId('Duke'), awayTeamExternalId: linked.teamId('Auburn'), state: ProviderGameState.FINAL, homeScore: 80, awayScore: 70 }]);
      const semifinal = expectDefined((await linked.matches.findResultsBySportEvent(linked.event.id)).find((match) => match.matchNumber === 1), 'first semifinal');
      return { ...linked, semifinalId: semifinal.id };
    };

    it('raises one WARNING on the semifinal, its reason the result locked by the final its winner played, when the feed later gives it to the other team; the stored result stands and a resend bumps it', async () => {
      const { event, externalId, teamId, matches, semifinalId } = await playedThrough();
      const before = await viewsOf(matches, event.id);

      await publish(externalId, semifinals(teamId, true));
      await publish(externalId, semifinals(teamId, true));

      expect(await viewsOf(matches, event.id)).toEqual(before);
      expect(await notApplied(event.id)).toEqual([{
        status: ProviderSyncFindingStatus.OPEN, sportEventRoundMatchId: semifinalId, reason: ProviderSyncFindingReason.RESULT_LOCKED_BY_NEXT_MATCH, severity: ProviderSyncFindingSeverity.WARNING, seenCount: 2,
      }]);
    });

    it('raises nothing for a resend of the stored results, and resolves the semifinal\'s finding when the feed sends its stored result again', async () => {
      const { event, externalId, teamId } = await playedThrough();
      await publish(externalId, semifinals(teamId));
      const afterResend = await notApplied(event.id);

      await publish(externalId, semifinals(teamId, true));
      await publish(externalId, semifinals(teamId));

      expect(afterResend).toEqual([]);
      expect((await notApplied(event.id)).map(({ status, reason }) => [status, reason])).toEqual([[ProviderSyncFindingStatus.RESOLVED, ProviderSyncFindingReason.RESULT_LOCKED_BY_NEXT_MATCH]]);
    });

    it('raises one finding per refused match, each counted in the needs-action count, when the feed later gives both semifinals to the other teams', async () => {
      const { event, externalId, teamId } = await playedThrough();
      const admin = await createTestUser({ isRootAdmin: true });
      const needsAction = async () => zProviderSyncFindingCountsResponse.parse((await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/sync-findings/counts', headers: admin.headers })).json()).needsAction;
      const before = await needsAction();

      await publish(externalId, [
        { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 68, awayScore: 72 },
        { providerGameId: 'g2', homeTeamExternalId: teamId('Auburn'), awayTeamExternalId: teamId('Florida'), state: ProviderGameState.FINAL, homeScore: 50, awayScore: 60 },
      ]);

      expect((await notApplied(event.id)).map(({ status, reason }) => [status, reason])).toEqual([
        [ProviderSyncFindingStatus.OPEN, ProviderSyncFindingReason.RESULT_LOCKED_BY_NEXT_MATCH],
        [ProviderSyncFindingStatus.OPEN, ProviderSyncFindingReason.RESULT_LOCKED_BY_NEXT_MATCH],
      ]);
      expect(await needsAction()).toBe(before + 2);
    });

    it('resolves a refused final\'s finding when a later batch writes that match\'s final: a tied final is refused as invalid, then the feed\'s corrected score is written', async () => {
      const { event, externalId, teamId, matches } = await linkedBracket(Sport.BASKETBALL, `Tied Final League ${randomUUID().slice(0, 8)}`);
      const semifinal = (homeScore: number): GameScoreUpdate => ({ providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore, awayScore: 70 });

      await publish(externalId, [semifinal(70)]);
      const refused = await notApplied(event.id);
      await publish(externalId, [semifinal(72)]);

      expect(refused.map(({ status, reason }) => [status, reason])).toEqual([[ProviderSyncFindingStatus.OPEN, ProviderSyncFindingReason.MATCH_RESULT_INVALID]]);
      expect((await notApplied(event.id)).map(({ status }) => status)).toEqual([ProviderSyncFindingStatus.RESOLVED]);
      expect((await matches.findResultsBySportEvent(event.id)).find((match) => match.matchNumber === 1)?.status).toBe(MatchStatus.COMPLETED);
    });

    it('[leaves-others] PrismaProviderSyncFindingRepository.resolveOpenOfEventAndMatch resolves the event\'s open findings of the kind about the event alone or the match given, leaving another match\'s and another event\'s', async () => {
      const one = await playedThrough();
      // A league of its own, so its provider game ids are not the first bracket's.
      const other = await playedThrough(`Refused Final League ${randomUUID().slice(0, 8)}`);
      const findings = asWriteRouteCalls(integrationOwners().ingestion.providerSyncFindings);
      const secondId = expectDefined((await one.matches.findResultsBySportEvent(one.event.id)).find((match) => match.matchNumber === 2), 'second semifinal').id;
      const raiseOn = (sportLeagueId: string, sportEventId: string, sportEventRoundMatchId: string | null) => ({
        kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId, sportEventId, sportEventRoundMatchId,
        providerId: BALLDONTLIE_TEST_PROVIDER_ID, providerValue: null, providerValueName: null,
        reason: sportEventRoundMatchId === null ? ProviderSyncFindingReason.RESULTS_DIFFER_FROM_STORED : ProviderSyncFindingReason.RESULT_LOCKED_BY_NEXT_MATCH,
      });
      await findings.raise([
        raiseOn(one.event.sportLeagueId, one.event.id, null), raiseOn(one.event.sportLeagueId, one.event.id, one.semifinalId), raiseOn(one.event.sportLeagueId, one.event.id, secondId),
        raiseOn(other.event.sportLeagueId, other.event.id, other.semifinalId),
      ], new Date());

      const changed = await findings.resolveOpenOfEventAndMatch({
        kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED, sportLeagueId: one.event.sportLeagueId, sportEventId: one.event.id, sportEventRoundMatchId: one.semifinalId,
      }, new Date());

      expect(changed).toBe(2);
      const statusOf = async (sportEventId: string, sportEventRoundMatchId: string | null) => (await notApplied(sportEventId)).find((row) => row.sportEventRoundMatchId === sportEventRoundMatchId)?.status;
      expect([await statusOf(one.event.id, null), await statusOf(one.event.id, one.semifinalId), await statusOf(one.event.id, secondId), await statusOf(other.event.id, other.semifinalId)])
        .toEqual([ProviderSyncFindingStatus.RESOLVED, ProviderSyncFindingStatus.RESOLVED, ProviderSyncFindingStatus.OPEN, ProviderSyncFindingStatus.OPEN]);
    });
  });

  describe('a tie over two legs, decided on goals over both (#3839)', () => {
    // Each league's sync goes back to none after each test, so later files count no synced league of these.
    const syncedLeagueIds = new Set<string>();
    afterEach(async () => {
      for (const sportLeagueId of syncedLeagueIds) await selectSyncProvider(getPrisma(), sportLeagueId, null);
      syncedLeagueIds.clear();
    });
    /** A synced bracket whose semifinals are ties over two legs, and its first semifinal's match. */
    const tieBracket = async () => {
      const linked = await linkedBracket(Sport.SOCCER, `Tie League ${randomUUID().slice(0, 8)}`, [{ slotKind: 'SEMIFINAL', seriesGames: 2, seriesFormat: 'AGGREGATE', canEndTied: true }, { slotKind: 'FINAL' }], true, true);
      await unmapGames(linked.event.id);
      const semifinal = expectDefined((await linked.matches.findResultsBySportEvent(linked.event.id)).find((match) => match.matchNumber === 1), 'semifinal');
      return { ...linked, semifinalId: semifinal.id };
    };
    /** A leg of Duke and Houston, the home team first, as the feed states it. */
    const leg = (teamId: (name: string) => string, gameNumber: number, home: string, away: string, homeScore: number, awayScore: number, shootout: { home: number; away: number } | null = null, state: ProviderGameState = ProviderGameState.FINAL): GameScoreUpdate => ({
      providerGameId: `leg-${String(gameNumber)}`, gameNumber, homeTeamExternalId: teamId(home), awayTeamExternalId: teamId(away), state, homeScore, awayScore,
      ...(shootout === null ? {} : { homeShootoutScore: shootout.home, awayShootoutScore: shootout.away }),
    });

    it('leaves a tie in progress after its first leg however far ahead a side is, and decides a tie whose legs were split for the side with more goals over both, each side scored its goals, sending it on', async () => {
      const { event, externalId, teamId, matches, entryOf } = await tieBracket();

      await publish(externalId, [leg(teamId, 1, 'Duke', 'Houston', 3, 1)]);
      const afterFirst = (await viewsOf(matches, event.id))[0];
      await publish(externalId, [leg(teamId, 2, 'Houston', 'Duke', 3, 0)]);
      const [semifinal, , final] = await viewsOf(matches, event.id);

      expect(afterFirst).toMatchObject({ status: MatchStatus.IN_PROGRESS, winnerSide: null, homeScore: 3, awayScore: 1 });
      // Duke 3-1 at home, Houston 3-0 at home: Houston 4-3 on goals, though each side won a leg.
      expect(semifinal).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 3, awayScore: 4 });
      expect(final).toMatchObject({ homeSportEventParticipantId: entryOf('Houston').id });
    });

    it('leaves a tie level on goals after its last leg undecided until the feed states the last leg\'s shoot-out, then decides it for the shoot-out\'s winner, its scores still level', async () => {
      const { event, externalId, teamId, matches } = await tieBracket();
      await publish(externalId, [leg(teamId, 1, 'Duke', 'Houston', 1, 0)]);

      await publish(externalId, [leg(teamId, 2, 'Houston', 'Duke', 1, 0)]);
      const levelNoShootout = (await viewsOf(matches, event.id))[0];
      await publish(externalId, [leg(teamId, 2, 'Houston', 'Duke', 1, 0, { home: 5, away: 4 })]);

      expect(levelNoShootout).toMatchObject({ status: MatchStatus.IN_PROGRESS, winnerSide: null, homeScore: 1, awayScore: 1 });
      expect((await viewsOf(matches, event.id))[0]).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 1, awayScore: 1 });
    });

    /** A decided tie on a synced league, Duke 3-1 then Houston 3-0 (Houston 4-3), and a root admin's corrected final on Duke's side of a leg. */
    const decidedTie = async () => {
      const linked = await tieBracket();
      await publish(linked.externalId, [leg(linked.teamId, 1, 'Duke', 'Houston', 3, 1), leg(linked.teamId, 2, 'Houston', 'Duke', 3, 0)]);
      const mapping = await getPrisma().sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: linked.event.sportLeagueId }, select: { id: true } });
      await selectSyncProvider(getPrisma(), linked.event.sportLeagueId, mapping.id);
      syncedLeagueIds.add(linked.event.sportLeagueId);
      const admin = await createTestUser({ isRootAdmin: true });
      const correctDuke = async (gameNumber: number, score: number) => {
        const game = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: linked.event.id, gameNumber, match: { matchNumber: 1, sportEventRound: { roundNumber: 1 } } }, select: { id: true } });
        return getApp().inject({
          method: 'PUT', url: `/api/v1/events/${linked.event.id}/games/${game.id}/sides/${String(HOME_SIDE)}/line`, headers: admin.headers,
          payload: sideLineBody({ final: { score }, note: 'The league\'s official match report.' }),
        });
      };
      return { ...linked, correctDuke, views: () => viewsOf(linked.matches, linked.event.id) };
    };

    it('takes a root admin\'s corrected leg that moves the aggregate as the tie\'s new score, its winner kept, and gives the tie to the other side where the correction turns the aggregate', async () => {
      const { correctDuke, views, entryOf } = await decidedTie();

      const moved = await correctDuke(1, 2);
      const afterMove = (await views())[0];
      const turned = await correctDuke(1, 5);
      const [semifinal, , final] = await views();

      expect([moved.statusCode, turned.statusCode]).toEqual([200, 200]);
      expect(afterMove).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 2, awayScore: 4 });
      expect(semifinal).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 5, awayScore: 4 });
      expect(final).toMatchObject({ homeSportEventParticipantId: entryOf('Duke').id });
    });

    it('refuses 409 SERIES_RESULT_REOPENS a corrected leg that would leave a decided tie level on goals with no shoot-out, writing nothing', async () => {
      const { correctDuke, views } = await decidedTie();

      const refused = await correctDuke(1, 4);

      expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([409, 'SERIES_RESULT_REOPENS']);
      expect((await views())[0]).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 3, awayScore: 4 });
    });

    it('raises SERIES_GAMES_DO_NOT_FIT on a tie whose second leg the feed cancels, so it can never be decided, counting its one leg played, rather than leaving it in progress with nothing raised', async () => {
      const { event, externalId, teamId, semifinalId } = await tieBracket();
      await publish(externalId, [leg(teamId, 1, 'Duke', 'Houston', 2, 0)]);

      await publish(externalId, [leg(teamId, 2, 'Houston', 'Duke', 0, 0, null, ProviderGameState.CANCELLED)]);

      const findings = await getPrisma().providerSyncFinding.findMany({ where: { sportEventId: event.id, kind: ProviderSyncFindingKind.SERIES_GAMES_DO_NOT_FIT }, select: { status: true, sportEventRoundMatchId: true, reasonCount: true } });
      expect(findings).toEqual([{ status: 'OPEN', sportEventRoundMatchId: semifinalId, reasonCount: 1 }]);
    });
  });

  describe('a root admin\'s corrected final on a series Game counts the series again in the same write (#3284 F5)', () => {
    // Each league's sync goes back to none after each test, so later files count no synced league of these.
    const syncedLeagueIds = new Set<string>();
    afterEach(async () => {
      for (const sportLeagueId of syncedLeagueIds) await selectSyncProvider(getPrisma(), sportLeagueId, null);
      syncedLeagueIds.clear();
    });

    /** Duke at home over Houston in each Game named, 90-80; Houston's win where `houston` names the Game. */
    const seriesOf = async (gameNumbers: readonly number[], houston: readonly number[] = []) => {
      // Best-of-seven rounds in the Season's own slots of a league of its own, not test slots: a synced event, whose corrections are overrides.
      const linked = await linkedBracket(Sport.BASKETBALL, `Series League ${randomUUID().slice(0, 8)}`, [{ slotKind: 'SEMIFINAL', seriesGames: 7 }, { slotKind: 'FINAL', seriesGames: 7 }], true, true);
      await unmapGames(linked.event.id);
      const games = gameNumbers.map((gameNumber): GameScoreUpdate => ({
        providerGameId: `s${String(gameNumber)}`, gameNumber, homeTeamExternalId: linked.teamId('Duke'), awayTeamExternalId: linked.teamId('Houston'),
        state: ProviderGameState.FINAL, homeScore: houston.includes(gameNumber) ? 70 : 90, awayScore: 80,
      }));
      await publish(linked.externalId, games);
      // The league syncs its scores from the provider, as its settings Save does: a root admin's final is then an override the sync holds.
      const mapping = await getPrisma().sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: linked.event.sportLeagueId }, select: { id: true } });
      await selectSyncProvider(getPrisma(), linked.event.sportLeagueId, mapping.id);
      syncedLeagueIds.add(linked.event.sportLeagueId);
      const admin = await createTestUser({ isRootAdmin: true });
      /** Duke's line of the series' Game, with a final score. */
      const correct = async (gameNumber: number, score: number) => {
        const game = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: linked.event.id, gameNumber, match: { matchNumber: 1, sportEventRound: { roundNumber: 1 } } }, select: { id: true } });
        return getApp().inject({
          method: 'PUT', url: `/api/v1/events/${linked.event.id}/games/${game.id}/sides/${String(HOME_SIDE)}/line`, headers: admin.headers,
          payload: sideLineBody({ final: { score }, note: 'The league\'s official box score.' }),
        });
      };
      const views = () => viewsOf(linked.matches, linked.event.id);
      return { ...linked, admin, games, correct, views };
    };

    it('gives the event one new results version for a corrected final that decides the series, and none for the same final sent again (#3113)', async () => {
      const { event, correct } = await seriesOf([1, 2, 3, 4], [4]);
      const moved = await resultsVersionsSince([event.id]);

      expect((await correct(4, 91)).statusCode).toBe(200);
      const [afterEntry] = await moved();
      expect(afterEntry).toBeGreaterThan(0);
      const again = await correct(4, 91);

      expect(again.statusCode).toBe(409);
      await expect(moved()).resolves.toEqual([afterEntry]);
    });

    it('decides a series still on that the corrected Game wins, at four from its Games, and sends its winner on', async () => {
      const { correct, views, entryOf } = await seriesOf([1, 2, 3, 4], [4]);
      expect((await views())[0]).toMatchObject({ status: MatchStatus.IN_PROGRESS, homeScore: 3, awayScore: 1 });

      const saved = await correct(4, 91);

      expect(saved.statusCode).toBe(200);
      const [series, , nbaFinal] = await views();
      expect(series).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 0 });
      expect(nbaFinal.homeSportEventParticipantId).toBe(entryOf('Duke').id);
    });

    it('gives a decided series to the other side where the corrected Game turns its 4-3, and sends that side on in its place', async () => {
      const { correct, views, entryOf } = await seriesOf([1, 2, 3, 4, 5, 6, 7], [4, 5, 6]);
      expect((await views())[0]).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 3 });

      const saved = await correct(7, 79);

      expect(saved.statusCode).toBe(200);
      const [series, , nbaFinal] = await views();
      expect(series).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 3, awayScore: 4 });
      expect(nbaFinal.homeSportEventParticipantId).toBe(entryOf('Houston').id);
    });

    it('counts the series as the score sync then does: the feed sending its Games again leaves the corrected winner, the corrected Game held', async () => {
      const { externalId, games, correct, views } = await seriesOf([1, 2, 3, 4, 5, 6, 7], [4, 5, 6]);
      expect((await correct(7, 79)).statusCode).toBe(200);

      await publish(externalId, games);

      expect((await views())[0]).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 3, awayScore: 4 });
    });

    it('gives the series back to its first winner when the correction that turned it is removed, the feed\'s held score written back past the sync window', async () => {
      const { event, externalId, games, admin, correct, views, entryOf } = await seriesOf([1, 2, 3, 4, 5, 6, 7], [4, 5, 6]);
      expect((await correct(7, 79)).statusCode).toBe(200);
      // The feed sends its Game 7 again: the correction holds the feed's score out, which a removal writes back.
      await publish(externalId, games);
      const [overrideId] = (await getPrisma().adminOverride.findMany({ where: { fact: AdminOverrideFact.GAME_SIDE_SCORE, sideResult: { game: { sportEventId: event.id } } }, select: { id: true } })).map(({ id }) => id);
      // The event is past its correction window: the removal writes the feed's held score itself.
      await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.COMPLETED, endDate: new Date(Date.now() - 30 * 24 * 60 * 60_000), endDatePrecision: StartPrecision.DATE_TIME } });

      const removed = await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${expectDefined(overrideId)}/removal`, headers: { authorization: `Bearer ${admin.accessToken}` } });

      expect(removed.statusCode).toBe(200);
      const [series, , nbaFinal] = await views();
      expect(series).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 3 });
      expect(nbaFinal.homeSportEventParticipantId).toBe(entryOf('Duke').id);
    });

    it('refuses 409 SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED a correction that would turn a series once the match it sent its winner to has a result, writing nothing', async () => {
      const { externalId, teamId, correct, views } = await seriesOf([1, 2, 3, 4, 5, 6, 7], [4, 5, 6]);
      const sweep = (id: string, home: string, away: string) => [1, 2, 3, 4].map((gameNumber): GameScoreUpdate => ({
        providerGameId: `${id}${String(gameNumber)}`, gameNumber, homeTeamExternalId: teamId(home), awayTeamExternalId: teamId(away), state: ProviderGameState.FINAL, homeScore: 90, awayScore: 80,
      }));
      await publish(externalId, sweep('b', 'Auburn', 'Florida'));
      await publish(externalId, sweep('f', 'Duke', 'Auburn'));
      expect((await views())[2]).toMatchObject({ status: MatchStatus.COMPLETED });

      const refused = await correct(7, 79);

      expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([409, 'SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED']);
      expect((await views())[0]).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 3 });
    });

    it('refuses 409 SERIES_RESULT_REOPENS a corrected Game that would leave a decided series with no winner, writing nothing: nothing reopens a decided series', async () => {
      const { correct, views } = await seriesOf([1, 2, 3, 4]);

      const refused = await correct(4, 70);

      expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([409, 'SERIES_RESULT_REOPENS']);
      expect((await views())[0]).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 0 });
      expect(await getPrisma().adminOverride.count({ where: { sideResult: { game: { sportEventId: (await views())[0].sportEventId } } } })).toBe(0);
    });

    it('refuses 422 MATCH_RESULT_INVALID a corrected Game that would give a series more decided games than it can have, writing nothing', async () => {
      const { correct, views } = await seriesOf([1, 2, 3, 4, 5], [2]);

      const refused = await correct(2, 91);

      expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([422, 'MATCH_RESULT_INVALID']);
      expect((await views())[0]).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 1 });
    });
  });

  it('completes a series postseason only when its final slot\'s Match is decided, a stray game between two knocked-out teams changing nothing, and never from the games the feed lists', async () => {
    const { event, externalId, teamId } = await linkedBracket(Sport.BASKETBALL, 'NBA', [{ slotKind: 'SEMIFINAL' }, { slotKind: 'FINAL' }]);
    await unmapGames(event.id);
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { autoLifecycleEnabled: true } });
    const refresh = () => eventStatus(event.id);
    const sweep = (prefix: string, home: string, away: string): GameScoreUpdate[] => [1, 2, 3, 4].map((gameNumber) =>
      ({ providerGameId: `${prefix}${String(gameNumber)}`, gameNumber, homeTeamExternalId: teamId(home), awayTeamExternalId: teamId(away), state: ProviderGameState.FINAL, homeScore: 100, awayScore: 90 }));
    // Both semifinals swept, and a final game between the two knocked-out teams that no Match holds.
    const stray: GameScoreUpdate = { providerGameId: 'x1', gameNumber: 1, homeTeamExternalId: teamId('Houston'), awayTeamExternalId: teamId('Florida'), state: ProviderGameState.FINAL, homeScore: 80, awayScore: 70 };

    await publish(externalId, [...sweep('a', 'Duke', 'Houston'), ...sweep('b', 'Auburn', 'Florida'), stray]);
    expect(await refresh()).toBe(SportEventStatus.IN_PROGRESS);

    await publish(externalId, sweep('f', 'Duke', 'Auburn'));
    expect(await refresh()).toBe(SportEventStatus.COMPLETED);
  });

  it('completes a single-game tournament only when its championship slot\'s Match is decided, never because the championship game is listed', async () => {
    const { event, externalId, teamId } = await linkedBracket();
    await unmapGames(event.id);
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { autoLifecycleEnabled: true } });
    const refresh = () => eventStatus(event.id);
    const game = (id: string, home: string, away: string, state: ProviderGameState, homeScore: number | null, awayScore: number | null): GameScoreUpdate =>
      ({ providerGameId: id, homeTeamExternalId: teamId(home), awayTeamExternalId: teamId(away), state, homeScore, awayScore });

    await publish(externalId, [game('s1', 'Duke', 'Houston', ProviderGameState.FINAL, 70, 67), game('s2', 'Auburn', 'Florida', ProviderGameState.FINAL, 80, 75)]);
    await publish(externalId, [game('c1', 'Duke', 'Auburn', ProviderGameState.SCHEDULED, null, null)]);
    expect(await refresh()).toBe(SportEventStatus.IN_PROGRESS);

    await publish(externalId, [game('c1', 'Duke', 'Auburn', ProviderGameState.FINAL, 72, 70)]);
    expect(await refresh()).toBe(SportEventStatus.COMPLETED);
  });

  it('takes a batch back with its derivation when the derivation fails, so the next tick writes the final again and completes the event (#3111)', async () => {
    const { event, externalId, teamId } = await linkedBracket();
    await unmapGames(event.id);
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { autoLifecycleEnabled: true } });
    const game = (id: string, home: string, away: string, homeScore: number, awayScore: number): GameScoreUpdate =>
      ({ providerGameId: id, homeTeamExternalId: teamId(home), awayTeamExternalId: teamId(away), state: ProviderGameState.FINAL, homeScore, awayScore });
    await publish(externalId, [game('s1', 'Duke', 'Houston', 70, 67), game('s2', 'Auburn', 'Florida', 80, 75)]);
    // The derivation's last step, the event's own move, loses a deadlock after its slot moved.
    const eventLifecycle = integrationEventLifecycle();
    eventLifecycle.applySportEventStatusTransition = () => Promise.reject(new Error('the derivation lost a deadlock'));
    const failing = integrationEventDerivations(getAppPrisma(), { eventLifecycle });
    const final = [game('c1', 'Duke', 'Auburn', 72, 70)];

    await expect(publish(externalId, final, undefined, failing)).rejects.toThrow('the derivation lost a deadlock');
    expect((await gamesOf(event.id)).find((each) => each.providerGameId === 'c1')).toBeUndefined();
    expect(await eventStatus(event.id)).toBe(SportEventStatus.IN_PROGRESS);

    await publish(externalId, final);
    expect((await gamesOf(event.id)).find((each) => each.providerGameId === 'c1')).toMatchObject({ status: MatchStatus.COMPLETED });
    expect(await eventStatus(event.id)).toBe(SportEventStatus.COMPLETED);
  });

  it('takes a batch back when raising its findings fails, so no score of the batch is kept and the run fails to be tried again (#3069)', async () => {
    const { event, externalId, teamId } = await linkedBracket(Sport.BASKETBALL, `Refused Finding League ${randomUUID().slice(0, 8)}`);
    const reissued: GameScoreUpdate = { providerGameId: 'g1-reissued', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 70, awayScore: 67 };

    // In the scores job's own unit, as the runner runs it.
    const inJobUnit = () => new PrismaUnitOfWork(getAppPrisma(), JOB_UNIT_OF_WORK).run(() => publish(externalId, [reissued]));

    await expect(whileTableRefuses(getPrisma(), 'provider_sync_findings', 'INSERT', inJobUnit)).rejects.toThrow('test refuses INSERT on provider_sync_findings');
    expect((await gamesOf(event.id)).find((each) => each.providerGameId === 'g1-reissued')).toBeUndefined();
    expect((await gamesOf(event.id)).filter((each) => each.status === MatchStatus.COMPLETED)).toEqual([]);
    await expect(getPrisma().providerSyncFinding.count({ where: { sportEventId: event.id } })).resolves.toBe(0);

    await inJobUnit();
    expect((await gamesOf(event.id))[0]).toMatchObject({ providerGameId: 'g1-reissued', status: MatchStatus.COMPLETED, homeScore: 70, awayScore: 67 });
  });

  it('moves a re-issued game id to the Game its teams and game number place it at, scores that Game, and raises a GAME_ID_REISSUED finding', async () => {
    // A league of its own, so its test slot keeps no periods: a seeded slot that takes squares would hold a final with none (#2476).
    const { event, externalId, teamId, matches } = await linkedBracket(Sport.BASKETBALL, `Reissue League ${randomUUID().slice(0, 8)}`);

    await publish(externalId, [
      { providerGameId: 'g1-reissued', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 70, awayScore: 67 },
    ]);

    expect((await gamesOf(event.id))[0]).toMatchObject({ place: [1, 1, 1], providerGameId: 'g1-reissued', status: MatchStatus.COMPLETED, homeScore: 70, awayScore: 67 });
    expect((await viewsOf(matches, event.id))[0]).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME });
    expect(await getPrisma().providerSyncFinding.findMany({ where: { sportEventId: event.id }, select: { kind: true, severity: true, providerValue: true } }))
      .toEqual([{ kind: 'GAME_ID_REISSUED', severity: 'WARNING', providerValue: 'g1-reissued' }]);
  });

  it('marks a game the provider moved to another event moved, keeping the old Game, and moves its id to the Game it is played at now, with a GAME_MOVED finding', async () => {
    const week11 = await linkedBracket();
    const week12 = await linkedBracket(Sport.BASKETBALL, undefined, undefined, false);
    const [oldGame] = await gamesOf(week11.event.id);

    // The provider now lists g1 in week 12's games, between week 12's Duke and Houston.
    await publish(week12.externalId, [
      { providerGameId: 'g1', homeTeamExternalId: week12.teamId('Duke'), awayTeamExternalId: week12.teamId('Houston'), state: ProviderGameState.SCHEDULED, homeScore: null, awayScore: null },
    ]);

    const [newGame] = await gamesOf(week12.event.id);
    expect(newGame).toMatchObject({ place: [1, 1, 1], providerGameId: 'g1', movedToGameId: null });
    expect((await gamesOf(week11.event.id))[0]).toMatchObject({ id: expectDefined(oldGame, 'old Game').id, providerGameId: null, movedToGameId: expectDefined(newGame, 'new Game').id });
    expect(await getPrisma().providerSyncFinding.findMany({ where: { sportEventId: week12.event.id }, select: { kind: true, providerValue: true } }))
      .toEqual([{ kind: 'GAME_MOVED', providerValue: 'g1' }]);
  });

  it('refuses a second Game in one league mapped to a provider game id another Game of that league already holds', async () => {
    const { event } = await linkedBracket();

    await expect(mapGameOne(event.id, 2, 3, 'g1')).rejects.toThrow();
  });

  it('maps one provider game id in two leagues of the same provider, each to its own Game, and scores only the Game of the event a scores job is about', async () => {
    const own = await linkedBracket();
    const other = await linkedBracket(Sport.BASKETBALL, `Second league ${randomUUID()}`);

    await publish(other.externalId, [
      { providerGameId: 'g1', homeTeamExternalId: other.teamId('Duke'), awayTeamExternalId: other.teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 70, awayScore: 67 },
    ]);

    expect((await viewsOf(other.matches, other.event.id)).at(0)).toMatchObject({ status: MatchStatus.COMPLETED, homeScore: 70, awayScore: 67 });
    expect((await viewsOf(own.matches, own.event.id)).at(0)).toMatchObject({ status: MatchStatus.SCHEDULED, winnerSide: null });
  });

  it('reads a Game\'s id at its league\'s selected mapping after a same-provider switch, never the old mapping\'s stale id', async () => {
    const prisma = getPrisma();
    const { event } = await linkedBracket(Sport.BASKETBALL, `Switching league ${randomUUID()}`);
    const { sportLeagueId } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { sportLeagueId: true } });
    const gameOne = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: event.id, gameNumber: 1, match: { matchNumber: 1 } }, select: { id: true } });
    // The switched-to provider league of the same provider, to which a re-map copied the id and the new feed re-issued it.
    const nextProviderLeague = await prisma.providerLeague.findFirstOrThrow({ where: { provider: { code: ProviderCode.BALLDONTLIE }, code: 'nba' }, select: { id: true } });
    const next = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId, providerLeagueId: nextProviderLeague.id }, select: { id: true } });
    await prisma.sportEventRoundMatchGameProviderMapping.create({ data: { sportEventRoundMatchGameId: gameOne.id, sportLeagueId, sportLeagueProviderMappingId: next.id, externalId: 'g1-new' } });
    await selectSyncProvider(prisma, sportLeagueId, next.id);
    const games = integrationOwners().events.sportEventRoundMatchGames;

    const read = await games.findBySportEvent(event.id, ProviderCode.BALLDONTLIE);
    const byStaleId = await games.findGameIdsByProviderExternalIds(event.id, ProviderCode.BALLDONTLIE, ['g1']);
    const byNewId = await games.findGameIdsByProviderExternalIds(event.id, ProviderCode.BALLDONTLIE, ['g1-new']);

    expect(read.find((each) => each.game.id === gameOne.id)?.externalId).toBe('g1-new');
    expect(byStaleId).toEqual([]);
    expect(byNewId).toEqual([{ gameId: gameOne.id, externalId: 'g1-new' }]);
  });

  it('marks a match postponed, its live score taken off, when the provider postpones its game, and writes a batch of live scores in one statement each, with one more for each Game whose play starts (#3558)', async () => {
    const { event, externalId, teamId, matches } = await linkedBracket();
    const live = (gameId: string, home: string, away: string, homeScore: number, awayScore: number) => ({
      providerGameId: gameId, homeTeamExternalId: teamId(home), awayTeamExternalId: teamId(away), state: ProviderGameState.IN_PROGRESS, homeScore, awayScore,
    });

    const { statements } = await recordStatements(() => publish(externalId, [live('g1', 'Duke', 'Houston', 20, 18), live('g2', 'Auburn', 'Florida', 11, 9)], { sportEventId: event.id }));
    await publish(externalId, [{ ...live('g1', 'Duke', 'Houston', 0, 0), state: ProviderGameState.POSTPONED, homeScore: null, awayScore: null }]);

    // Pinned: the event's own reads, then one read of the matches, one of the sides, one of the
    // team mappings, and one update per live game and per side's score, with no result path; then, since matches went live, the event's one derivation (#3111): its statuses,
    // which read the event once more and stop there: this event's automatic lifecycle is off, so its
    // slot and its status hold. A match going live moves no lock (only a Game cancelled does, #3117),
    // so no lock is read. The live scores are results a board reads: the event's new results
    // version and its live standings job, one write each for the batch (#3113). Ceilings (§9B).
    expectCountsWithin(statementCounts(statements), [
      // The batch's shoot-outs taken off its side results (#2046), in one statement.
      ['DELETE sport_event_round_match_game_side_result_period_scores', 1],
      ['INSERT background_jobs', 1],
      // The standing overrides of the event's side scores and periods and of its Games' statuses (#3284), under its lock (#3501): one indexed read per subject, a Game side's and a Game's.
      ['SELECT admin_overrides', 2],
      // Whether the event's championship year still takes a change (#4017), read from the year itself (#3998).
      ['SELECT championship_years', 1],
      ['SELECT sport_league_participant_provider_mappings', 1],
      // The mappings' Provider rows, for their names (#2040): one read for the batch; and each of
      // the derivation's reads of the event names its provider ids' providers (#2004). The batch's
      // findings close under the Provider row the sync read, with no read of their own (#3406).
      ['SELECT providers', 1],
      // The event's own provider ids are joined into its read (#3290).
      ['SELECT sport_event_participants', 1],
      // The event's Games with their provider ids (#2007), read once for the batch.
      ['SELECT sport_event_round_match_game_provider_mappings', 1],
      // Each Game's side results with their periods (#2046): the matches' and the Games' reads,
      // and the batch's write reading its side results once.
      ['SELECT sport_event_round_match_game_side_result_period_scores', 2],
      ['SELECT sport_event_round_match_game_side_results', 3],
      // The batch's and the matches' read of the event's Games.
      ['SELECT sport_event_round_match_games', 2],
      ['SELECT sport_event_round_match_sides', 4],
      ['SELECT sport_event_round_matches', 1],
      ['SELECT sport_event_rounds', 1],
      // The rounds' slots (#2006), and the derivation's read of the event's slot definitions.
      ['SELECT sport_event_slots', 2],
      // The event's lock, taken first, before the event's status is read (#3005), and the event's read;
      // the batch's read of its standing overrides (#3501) asks for the lock again, which the unit
      // already holds, so that sends nothing (#3731).
      ['SELECT sport_events', 3],
      ['SELECT sport_league_competition_slots', 2],
      // The event's competition, whose field source says whether its games link by kickoff (10h.2d).
      ['SELECT sport_league_competitions', 1],
      // The field read looks for the event's Season seats, whose seeds a seated field reads (10h.2c.5); it has none.
      ['SELECT sport_league_season_competition_slot_bracket_seats', 1],
      ['SELECT sport_league_season_competition_slots', 2],
      ['SELECT sport_league_seasons', 1],
      ['SELECT sport_league_sync_providers', 1],
      ['SELECT sport_leagues', 1],
      // The event's sport, read through its league (#2042), to pick its scoring family's writer.
      ['SELECT sports', 1],
      // Each side's own score in its Game (#2046), one row each.
      ['UPDATE sport_event_round_match_game_side_results', 4],
      // Each game's own status on its Game (#2007), one row each, as for its match, and for each Game
      // going live the play start it takes then (#3558): two each, only on the move that starts play.
      ['UPDATE sport_event_round_match_games', 4],
      // The matches going live, in one statement for the status they share (#2831).
      ['UPDATE sport_event_round_matches', 1],
      ['UPDATE sport_events', 1],
    ]);
    const [first, second] = await viewsOf(matches, event.id);
    expect(first).toMatchObject({ status: MatchStatus.POSTPONED, homeScore: null, awayScore: null });
    expect(second).toMatchObject({ status: MatchStatus.IN_PROGRESS, homeScore: 11, awayScore: 9 });
  });

  it('postpones a Game only on the provider\'s POSTPONED: a scores job whose feed leaves the Game out, or that the provider turns away rate limited or with its circuit open, writes nothing and leaves it scheduled', async () => {
    // A league of its own, synced from the provider its event is mapped to, so its scores jobs run.
    const { event, externalId, teamId, matches } = await linkedBracket(Sport.BASKETBALL, `Postponement League ${randomUUID().slice(0, 8)}`);
    const mapping = await getPrisma().sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: event.sportLeagueId }, select: { id: true } });
    await selectSyncProvider(getPrisma(), event.sportLeagueId, mapping.id);
    const scheduledGame = { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), homeScore: null, awayScore: null };
    const scoresJob = async (getLiveScores: SportDataProvider['getLiveScores']) => {
      const provider = fakeSportDataProvider({ providerCode: PROVIDER, getLiveScores: jest.fn(getLiveScores) });
      const eventSyncJobs = integrationEventSyncJobs(registryWith(provider), {
        onEventDetail: () => Promise.reject(new Error('a scores job loads no event detail')),
        onLiveScores: (result, scope) => publishResult(result, scope),
      }, { schedule: { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults('test')) } });
      const job = await queuedScoresJob(event.id);
      return fetchThenWrite(eventSyncJobs.fetchScores({ of: EventSyncOf.OWN_RUN, sportEventId: event.id }, { jobId: job.id, attempt: 1, trigger: JobTrigger.SYSTEM }), integrationJobUnitOfWork());
    };
    const statuses = async () => (await viewsOf(matches, event.id)).map((view) => view.status);
    const before = await statuses();

    // The feed is silent on the Game: it answers, but without it.
    await scoresJob(async () => ({ category: 'GAME', externalEventId: externalId, unreadGames: [], games: [] }));
    expect(await statuses()).toEqual(before);
    for (const reason of ['still 429 after every retry', 'its circuit is open']) {
      await expect(scoresJob(() => Promise.reject(new ProviderRateLimitedError(PROVIDER, new Date(Date.now() + 60_000), reason)))).rejects.toBeInstanceOf(ProviderRateLimitedError);
      expect(await statuses()).toEqual(before);
    }
    expect(before[0]).toBe(MatchStatus.SCHEDULED);

    await scoresJob(async () => ({ category: 'GAME', externalEventId: externalId, unreadGames: [], games: [{ ...scheduledGame, state: ProviderGameState.POSTPONED }] }));
    expect((await statuses())[0]).toBe(MatchStatus.POSTPONED);
  });

  it('leaves an open NO_PROVIDER_LIVE_SCORES warning open after a scores run that brings no updates, and resolves it on the run that brings one (#2686)', async () => {
    const { event, externalId, teamId } = await linkedBracket(Sport.BASKETBALL, `Quiet League ${randomUUID().slice(0, 8)}`);
    const prisma = getPrisma();
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: event.sportLeagueId }, select: { id: true } });
    await selectSyncProvider(prisma, event.sportLeagueId, mapping.id);
    const providerRow = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE } });
    const findings = integrationSyncFindings(getAppPrisma());
    // The sync tick raised it (its raise is covered in sync-tick.integration.ts): the event has been in play with no word from the provider for its quiet wait.
    await findings.raiseOfProvider(providerRow, [{
      kind: ProviderSyncFindingKind.NO_PROVIDER_LIVE_SCORES, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: event.sportLeagueId, sportEventId: event.id, providerValue: null, providerValueName: null,
    }]);
    const scoresJob = async (games: GameScoreUpdate[]) => {
      const provider = fakeSportDataProvider({ providerCode: PROVIDER, getLiveScores: jest.fn(async () => ({ category: 'GAME' as const, externalEventId: externalId, unreadGames: [], games })) });
      const eventSyncJobs = integrationEventSyncJobs(registryWith(provider), {
        onEventDetail: () => Promise.reject(new Error('a scores job loads no event detail')),
        onLiveScores: (result, scope) => publishResult(result, scope),
      }, { schedule: { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults('test')) }, findings });
      const job = await queuedScoresJob(event.id);
      return fetchThenWrite(eventSyncJobs.fetchScores({ of: EventSyncOf.OWN_RUN, sportEventId: event.id }, { jobId: job.id, attempt: 1, trigger: JobTrigger.SYSTEM }), integrationJobUnitOfWork());
    };
    const quiet = () => prisma.providerSyncFinding.findMany({ where: { kind: ProviderSyncFindingKind.NO_PROVIDER_LIVE_SCORES, sportEventId: event.id }, select: { status: true } });

    await scoresJob([]);
    expect(await quiet()).toEqual([{ status: ProviderSyncFindingStatus.OPEN }]);

    await scoresJob([{ providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), homeScore: 12, awayScore: 9, state: ProviderGameState.IN_PROGRESS }]);
    expect(await quiet()).toEqual([{ status: ProviderSyncFindingStatus.RESOLVED }]);
  });

  it('writes a scores job\'s games into the event the job is about, never another event of a competition the same provider event reaches (#2154)', async () => {
    const { event, externalId, teamId, matches } = await linkedBracket(Sport.BASKETBALL, `Shared Id League ${randomUUID().slice(0, 8)}`);
    const prisma = getPrisma();
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: event.sportLeagueId }, select: { id: true, providerLeague: { select: { code: true } } } });
    await selectSyncProvider(prisma, event.sportLeagueId, mapping.id);
    // Another event of the Season holding the same provider id, its mapping older than the job's event's.
    const other = await createSportEventRow(asWriteRouteCalls(integrationOwners().events.sportEvents), {
      sportLeagueId: event.sportLeagueId,
      sportLeagueSeasonId: await fixtureSeasonId(prisma, event.sportLeagueId, 2027),
      name: 'Other competition',
      startDate: new Date('2027-04-03T22:00:00.000Z'),
      status: 'IN_PROGRESS',
      autoLifecycleEnabled: false,
    });
    await prisma.sportEventProviderMapping.deleteMany({ where: { sportEventId: event.id } });
    await mapEventToProvider(prisma, other.id, { providerCode: PROVIDER, externalId }, mapping.providerLeague.code);
    await mapEventToProvider(prisma, event.id, { providerCode: PROVIDER, externalId }, mapping.providerLeague.code);
    const provider = fakeSportDataProvider({
      providerCode: PROVIDER,
      getLiveScores: jest.fn(async () => ({
        category: 'GAME' as const,
        externalEventId: externalId,
        unreadGames: [],
        games: [{ providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), homeScore: null, awayScore: null, state: ProviderGameState.POSTPONED }],
      })),
    });
    const eventSyncJobs = integrationEventSyncJobs(registryWith(provider), {
      onEventDetail: () => Promise.reject(new Error('a scores job loads no event detail')),
      onLiveScores: (result, scope) => publishResult(result, scope),
    }, { schedule: { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults('test')) } });
    const job = await queuedScoresJob(event.id);

    await fetchThenWrite(eventSyncJobs.fetchScores({ of: EventSyncOf.OWN_RUN, sportEventId: event.id }, { jobId: job.id, attempt: 1, trigger: JobTrigger.SYSTEM }), integrationJobUnitOfWork());

    expect((await viewsOf(matches, event.id))[0].status).toBe(MatchStatus.POSTPONED);
  });

  it('gives the event a new results version with a batch of finals and queues no leaderboard job, and moves none with the same finals sent again on the next tick [run-twice] (#3113, #3114)', async () => {
    const { event, externalId, teamId } = await linkedBracket(Sport.BASKETBALL, `Version League ${randomUUID().slice(0, 8)}`);
    const finals = [
      { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 70, awayScore: 67 },
      { providerGameId: 'g2', homeTeamExternalId: teamId('Auburn'), awayTeamExternalId: teamId('Florida'), state: ProviderGameState.FINAL, homeScore: 80, awayScore: 70 },
    ];
    const since = await resultsVersionsSince([event.id]);

    await publish(externalId, finals, { sportEventId: event.id });
    const [batch] = await since();
    await publish(externalId, finals, { sportEventId: event.id });

    // Its results once for the batch, and once more with the event status the finals moved.
    expect(batch).toBeGreaterThan(0);
    expect(await since()).toEqual([batch]);
  });

  it('reads the event\'s matches, sides and team mappings once for a batch of finals, writes their results together, takes the event\'s lock once, and derives the event once for the batch', async () => {
    // A league of its own, so its test slot keeps no periods: a seeded slot that takes squares would hold a final with none (#2476).
    const { event, externalId, teamId } = await linkedBracket(Sport.BASKETBALL, `Batch League ${randomUUID().slice(0, 8)}`);

    const { statements } = await recordStatements(() => publish(externalId, [
      { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 70, awayScore: 67 },
      { providerGameId: 'g2', homeTeamExternalId: teamId('Auburn'), awayTeamExternalId: teamId('Florida'), state: ProviderGameState.FINAL, homeScore: 80, awayScore: 70 },
    ], { sportEventId: event.id }));

    // Pinned: a new statement here is a new cost on every sync of a live bracket. The finals are
    // written as one batch (#3800), their games' settling jobs in one insert with their results, and
    // the standings once, as new rows, so none is taken off first; the batch then derives the event once
    // (#3111), not once per final, and records the finals' results once for the batch with the
    // event's new results version and its boards' rebuild (#3113): its slots' tiebreaker
    // games worked out again in the same unit (#3117), reading the event's bracket once, then its
    // statuses. A final moves no lock (only a Game cancelled does), so no lock is read. Ceilings (§9B).
    expectCountsWithin(statementCounts(statements), [
      // The finals' Game 1 shoot-outs taken off (#2046), in one statement for the batch.
      ['DELETE sport_event_round_match_game_side_result_period_scores', 1],
      // Each final's settling job, and the results step's jobs, which carry the tiebreaker games'
      // changes with the finals', once (#3113).
      ['INSERT background_jobs', 3],
      ['INSERT sport_event_participant_standings', 2],
      // The standing overrides of the event's side scores and periods and of its Games' statuses (#3284), under its lock (#3501): one indexed read per subject, a Game side's and a Game's.
      ['SELECT admin_overrides', 2],
      // Whether the event's championship year still takes a change (#4017), read from the year itself (#3998).
      ['SELECT championship_years', 1],
      // Contests past cutoff go live in the job each result queues (#2914). The one read of contests is
      // the batch's settled-slot ask (#3766): the COMPLETED squares contests on the finals' Games, once for every final.
      ['SELECT contests', 1],
      ['SELECT sport_league_participant_provider_mappings', 1],
      // The mappings' Provider rows, for their names (#2040), in one read for the batch; and each
      // read of the event names its provider ids' providers (#2004), one more each. The batch's
      // findings close under the Provider row the sync read, with no read of their own (#3406).
      ['SELECT providers', 1],
      ['SELECT sport_event_participant_standings', 2],
      // The event reads join its provider ids into their own statements (#3290).
      ['SELECT sport_event_participants', 2],
      // The event's Games with their provider ids (#2007), read once for the batch.
      ['SELECT sport_event_round_match_game_provider_mappings', 1],
      // Each read of the matches reads their sides and their Games' side results (#2046), and each
      // result's write reads its Game 1's side results once; the tiebreaker step's read of the
      // bracket adds one of each.
      ['SELECT sport_event_round_match_game_side_result_period_scores', 4],
      ['SELECT sport_event_round_match_game_side_results', 6],
      ['SELECT sport_event_round_match_games', 5],
      ['SELECT sport_event_round_match_sides', 10],
      // The batch's settled-slot ask (#3766) reads the event's slots with their matches' statuses once: one more of each below.
      ['SELECT sport_event_round_matches', 5],
      // The batch's round reads, and each full read of the event counting its Round rows by event
      // id (#2008): a fixed cost per read, not per round.
      ['SELECT sport_event_rounds', 5],
      // Each full read of the event names its slot definitions (#2010), where templates are offered,
      // and each read of the rounds reads their slots (#2006): a fixed cost per read, not per round.
      ['SELECT sport_event_slots', 6],
      // The event's lock, taken first, before the event's status is read (#3005), and its reads. The
      // batch's read of its standing overrides (#3501) and each result (#3113) ask for the lock again:
      // the unit already holds it, so that sends nothing (#3731). The tiebreaker step takes none:
      // the batch's writer of results holds it (#3113).
      ['SELECT sport_events', 4],
      ['SELECT sport_league_competition_slots', 5],
      ['SELECT sport_league_competitions', 1],
      // The field read looks for the event's Season seats, whose seeds a seated field reads (10h.2c.5); it has none.
      ['SELECT sport_league_season_competition_slot_bracket_seats', 1],
      // The tiebreaker step reads the slots' poll ranks, which pick a slot's game (#2048).
      ['SELECT sport_league_season_competition_slot_poll_ranks', 1],
      ['SELECT sport_league_season_competition_slots', 6],
      ['SELECT sport_league_seasons', 2],
      ['SELECT sport_league_sync_providers', 2],
      ['SELECT sport_leagues', 2],
      ['SELECT sports', 1],
      // The finals the batch wrote close any FEED_RESULT_NOT_APPLIED on their matches (#3833), in one
      // write for the batch, however many finals.
      ['UPDATE provider_sync_findings', 1],
      // Each final's two side scores on its Game 1 (#2046), and the Game's status, one row each.
      ['UPDATE sport_event_round_match_game_side_results', 4],
      ['UPDATE sport_event_round_match_games', 2],
      // Each final's two side outcomes, and the side of the final its winner fills.
      ['UPDATE sport_event_round_match_sides', 6],
      ['UPDATE sport_event_round_matches', 2],
      // The slots' tiebreaker games, in one write.
      ['UPDATE sport_event_slots', 1],
      // The event's one new results version for the batch (#3113); the finals move no event status.
      ['UPDATE sport_events', 1],
    ]);
  });
});

describe('an event\'s called-off rounds (#3359)', () => {
  it('answers no called-off round for a bracket event whose matches are cancelled: only a FIELD round is called off', async () => {
    const { event } = await linkedBracket();
    await getPrisma().sportEventRoundMatchGame.updateMany({ where: { sportEventId: event.id, match: { sportEventRound: { roundNumber: 1 } } }, data: { status: MatchStatus.CANCELLED } });
    await getPrisma().sportEventRoundMatch.updateMany({ where: { sportEventId: event.id, sportEventRound: { roundNumber: 1 } }, data: { status: MatchStatus.CANCELLED } });

    expect((await integrationAdapters().fieldGames.findFieldRounds([event.id])).filter((round) => round.calledOff)).toEqual([]);
  });
});

describe('period scores from the feed (#2476)', () => {
  /**
   * A bracket whose slots play four quarters (#2047), as a football or women's basketball game does:
   * a synced event's, whose results come only from the feed.
   */
  /** A two-round bracket played in quarters; its slots take squares only when asked. */
  function quartersBracket(squaresEligible = false) {
    const quarters = { unit: PeriodUnit.QUARTER, count: 4 };
    return linkedBracket(Sport.BASKETBALL, `Quarters League ${randomUUID().slice(0, 8)}`, [
      { slotKind: 'SEMIFINAL', periods: quarters, squaresEligible },
      { slotKind: 'FINAL', periods: quarters, squaresEligible },
    ], true, true);
  }

  /** Each quarter's points, home first, as the feed sends a game's periods. */
  function quartersOf(points: ReadonlyArray<readonly [number, number]>) {
    return points.map(([home, away], index) => ({ kind: PeriodKind.REGULAR, periodNumber: index + 1, home, away }));
  }

  // Duke at home 7, 3, 14, 6 (30); Houston 0, 10, 7, 10 (27).
  const QUARTERS = [[7, 0], [3, 10], [14, 7], [6, 10]] as const;

  /** g1 final, Duke at home 30-27, with the given periods. */
  function finalWith(teamId: (name: string) => string, periodScores: ReturnType<typeof quartersOf>): GameScoreUpdate {
    return { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 30, awayScore: 27, periodScores };
  }

  /** The stored periods of the event's g1, as [side number, kind, period number, points], in order. */
  async function periodsOfGameOne(sportEventId: string) {
    const rows = await getPrisma().sportEventRoundMatchGameSideResultPeriodScore.findMany({
      where: { sideResult: { game: { sportEventId, providerMappings: { some: { externalId: 'g1' } } } } },
      select: { kind: true, periodNumber: true, score: true, updatedAt: true, sideResult: { select: { side: { select: { sideNumber: true } } } } },
    });
    return rows
      .map((row) => [row.sideResult.side.sideNumber, row.kind, row.periodNumber, row.score] as const)
      .sort((left, right) => left[0] - right[0] || left[2] - right[2]);
  }

  /** The event's PERIOD_SCORES_DISAGREE findings, as provider value and status. */
  async function disagreeFindings(sportEventId: string) {
    return getPrisma().providerSyncFinding.findMany({
      where: { sportEventId, kind: ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE },
      select: { providerValue: true, status: true },
    });
  }

  describe('DRAW_SQUARES_BOARD job', () => {
    /** The app's squares service with its clock at `now`, as index.ts wires it for the job. */
    const squaresAt = (now: Date) => {
      const prisma = getAppPrisma();
      return new SquaresService({
        contests: integrationAdapters().contests,
        configurations: integrationAdapters().contestConfigurations,
        entries: integrationAdapters(prisma).contestEntries,
        entriesWithSquads: integrationAdapters(prisma).entriesWithSquads,
        memberships: integrationAdapters(prisma).leagueMemberships,
        squadMemberships: integrationAdapters(prisma).squadMemberships,
        gameResults: createGameResultsReader(integrationAdapters(prisma)),
        field: integrationOwners(prisma).events.sportEventParticipants,
        participants: integrationOwners(prisma).participants.participants,
        squares: integrationOwners(prisma).contests.squares,
        standings: integrationOwners(prisma).contests.contestEntryStandings,
        logger: fakeLogger(),
        now: () => now,
      });
    };

    it('[run-twice] a second run after it drew an open board at its kickoff draws nothing again, submits nothing again and queues nothing', async () => {
      const { event, matches } = await quartersBracket(true);
      const [game] = await viewsOf(matches, event.id);
      const contestId = await squaresContestOn(event.id, expectDefined(game, 'g1').id);
      const handler = drawSquaresBoardJobHandler(squaresAt(new Date('2100-01-01T00:00:00.000Z')));
      await expect(handler({ contestId })).resolves.toEqual({ changedCount: 1, result: { outcome: 'drawn' } });

      await expect(expectSecondRunWritesNothing(() => handler({ contestId }))).resolves.toBe(DISCARD_BACKGROUND_JOB);
    });
  });

  /** An OPEN squares contest on g1's match with its digits drawn, 0 to 9 down and across. */
  async function drawnSquaresOnGameOne(sportEventId: string, matches: SportEventRoundMatchRepository): Promise<string> {
    const [game] = await viewsOf(matches, sportEventId);
    const contestId = await squaresContestOn(sportEventId, expectDefined(game, 'g1').id);
    // Digits in order, so the test knows which box each score lands in, recorded through the draw's
    // own writer; the draw itself shuffles them.
    await asWriteRoute(() => integrationAdapters().squares.recordDraw({ contestId, seed: 'period-scores', rowDigits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], columnDigits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], drawnByUserId: null, drawnAt: new Date() }));
    return contestId;
  }

  /** The contest's status and its frozen winners, period by period. */
  async function squaresOutcome(contestId: string) {
    const prisma = getPrisma();
    const [{ status }, winners] = await Promise.all([
      prisma.contest.findUniqueOrThrow({ where: { id: contestId }, select: { status: true } }),
      prisma.contestSquaresWinner.findMany({ where: { contestId }, select: { periodNumber: true, isFinal: true, rowIndex: true, columnIndex: true }, orderBy: { periodNumber: 'asc' } }),
    ]);
    return { status, winners };
  }

  // Running totals at the end of each quarter, the last the final score: home 7, 10, 24, 30; away 0, 10, 17, 27.
  // Each winner is a box (#2019): its row the away side's (side 1) last digit, its column the home side's, the digits drawn in order.
  const QUARTER_WINNERS = [
    { periodNumber: 1, isFinal: false, rowIndex: 0, columnIndex: 7 },
    { periodNumber: 2, isFinal: false, rowIndex: 0, columnIndex: 0 },
    { periodNumber: 3, isFinal: false, rowIndex: 7, columnIndex: 4 },
    { periodNumber: 4, isFinal: true, rowIndex: 7, columnIndex: 0 },
  ];

  // Side 2 is the home side (Duke), side 1 the away side (Houston).
  const STORED_QUARTERS = [
    [AWAY_SIDE, PeriodKind.REGULAR, 1, 0], [AWAY_SIDE, PeriodKind.REGULAR, 2, 10], [AWAY_SIDE, PeriodKind.REGULAR, 3, 7], [AWAY_SIDE, PeriodKind.REGULAR, 4, 10],
    [HOME_SIDE, PeriodKind.REGULAR, 1, 7], [HOME_SIDE, PeriodKind.REGULAR, 2, 3], [HOME_SIDE, PeriodKind.REGULAR, 3, 14], [HOME_SIDE, PeriodKind.REGULAR, 4, 6],
  ];

  it('settles a squares contest on a synced final with its quarters, with a winner for each quarter and the final score', async () => {
    const { event, externalId, teamId, matches } = await quartersBracket();
    const contestId = await drawnSquaresOnGameOne(event.id, matches);

    await publish(externalId, [finalWith(teamId, quartersOf(QUARTERS))]);
    await drainBackgroundJobs();

    await expect(squaresOutcome(contestId)).resolves.toEqual({ status: ContestStatus.COMPLETED, winners: QUARTER_WINNERS });
  });

  it('freezes no squares winners when completing the contest fails, since its settle job is one unit of work', async () => {
    const { event, externalId, teamId, matches } = await quartersBracket();
    const contestId = await drawnSquaresOnGameOne(event.id, matches);

    await holdingBackgroundJobs(() => publish(externalId, [finalWith(teamId, quartersOf(QUARTERS))]));
    await whileTableRefuses(getPrisma(), 'contests', 'UPDATE', () => drainBackgroundJobs(), "NEW.status = 'COMPLETED'");

    const outcome = await squaresOutcome(contestId);
    expect(outcome.status).not.toBe(ContestStatus.COMPLETED);
    expect(outcome.winners).toEqual([]);
  });

  it('moves a settled squares contest\'s frozen winners to the corrected quarters\' boxes when the slot re-settles by itself after the feed corrects them (18.B, #3060)', async () => {
    const { event, externalId, teamId, matches } = await quartersBracket();
    const contestId = await drawnSquaresOnGameOne(event.id, matches);
    await publish(externalId, [finalWith(teamId, quartersOf(QUARTERS))]);
    await drainBackgroundJobs();
    await expect(squaresOutcome(contestId)).resolves.toEqual({ status: ContestStatus.COMPLETED, winners: QUARTER_WINNERS });

    // The feed corrects Duke's quarters to 6, 3, 14, 7: the same 30-27 final, running totals 6, 9, 23, 30.
    await publish(externalId, [finalWith(teamId, quartersOf([[6, 0], [3, 10], [14, 7], [7, 10]]))]);
    await drainBackgroundJobs();
    await expect(automaticResettlesDueNow(getPrisma(), { sportEventId: event.id })).resolves.toBe(1);
    await drainBackgroundJobs();

    await expect(squaresOutcome(contestId)).resolves.toEqual({
      status: ContestStatus.COMPLETED,
      winners: [
        { periodNumber: 1, isFinal: false, rowIndex: 0, columnIndex: 6 },
        { periodNumber: 2, isFinal: false, rowIndex: 0, columnIndex: 9 },
        { periodNumber: 3, isFinal: false, rowIndex: 7, columnIndex: 3 },
        { periodNumber: 4, isFinal: true, rowIndex: 7, columnIndex: 0 },
      ],
    });
  });

  it('writes a final\'s quarters with its result, and writes nothing when the same final and quarters arrive again', async () => {
    const { event, externalId, teamId } = await quartersBracket();
    const final = finalWith(teamId, quartersOf(QUARTERS));

    const first = await publish(externalId, [final]);
    const again = await publish(externalId, [final]);

    expect(first).toMatchObject({ updatesPersisted: 1, updatesSkipped: 0 });
    expect(again).toMatchObject({ updatesPersisted: 0, updatesSkipped: 1 });
    expect(await periodsOfGameOne(event.id)).toEqual(STORED_QUARTERS);
    await expect(disagreeFindings(event.id)).resolves.toEqual([]);
  });

  it('clears the quarters a live game showed when its final\'s quarters do not add up to its score, raising PERIOD_SCORES_DISAGREE and keeping its squares contest waiting, until a sync whose quarters fit writes them, closes the finding and settles it', async () => {
    const { event, externalId, teamId, matches } = await quartersBracket();
    const contestId = await drawnSquaresOnGameOne(event.id, matches);
    const game = { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston') };
    await publish(externalId, [{ ...game, state: ProviderGameState.IN_PROGRESS, homeScore: 24, awayScore: 17, periodScores: quartersOf(QUARTERS.slice(0, 3)) }]);
    const live = await periodsOfGameOne(event.id);

    // Duke's third quarter one point short of the 30 the feed gives as its score.
    await publish(externalId, [finalWith(teamId, quartersOf([[7, 0], [3, 10], [13, 7], [6, 10]]))]);
    await drainBackgroundJobs();

    expect(live).toHaveLength(6);
    expect(await periodsOfGameOne(event.id)).toEqual([]);
    await expect(disagreeFindings(event.id)).resolves.toEqual([{ providerValue: 'g1', status: ProviderSyncFindingStatus.OPEN }]);
    await expect(squaresOutcome(contestId)).resolves.toEqual({ status: ContestStatus.ACTIVE, winners: [] });

    await publish(externalId, [finalWith(teamId, quartersOf(QUARTERS))]);
    await drainBackgroundJobs();

    expect(await periodsOfGameOne(event.id)).toEqual(STORED_QUARTERS);
    await expect(disagreeFindings(event.id)).resolves.toEqual([{ providerValue: 'g1', status: ProviderSyncFindingStatus.RESOLVED }]);
    await expect(squaresOutcome(contestId)).resolves.toEqual({ status: ContestStatus.COMPLETED, winners: QUARTER_WINNERS });
  });

  it('clears the quarters a live game showed when its final comes with no quarters at all on a slot that takes squares, raising PERIOD_SCORES_DISAGREE and keeping its squares contest waiting', async () => {
    const { event, externalId, teamId, matches } = await quartersBracket(true);
    const contestId = await drawnSquaresOnGameOne(event.id, matches);
    const game = { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston') };
    await publish(externalId, [{ ...game, state: ProviderGameState.IN_PROGRESS, homeScore: 24, awayScore: 17, periodScores: quartersOf(QUARTERS.slice(0, 3)) }]);

    await publish(externalId, [{ ...game, state: ProviderGameState.FINAL, homeScore: 30, awayScore: 27 }]);
    await drainBackgroundJobs();

    expect(await periodsOfGameOne(event.id)).toEqual([]);
    await expect(disagreeFindings(event.id)).resolves.toEqual([{ providerValue: 'g1', status: ProviderSyncFindingStatus.OPEN }]);
    await expect(squaresOutcome(contestId)).resolves.toEqual({ status: ContestStatus.ACTIVE, winners: [] });
  });

  it('counts a final with more periods of play than its slot\'s four quarters as not fitting, though they add up', async () => {
    const { event, externalId, teamId } = await quartersBracket();

    await publish(externalId, [finalWith(teamId, quartersOf([...QUARTERS, [0, 0]]))]);

    expect(await periodsOfGameOne(event.id)).toEqual([]);
    await expect(disagreeFindings(event.id)).resolves.toEqual([{ providerValue: 'g1', status: ProviderSyncFindingStatus.OPEN }]);
  });

  describe('a root admin\'s period scores on a synced game (#3281)', () => {
    const NOTE = 'The scoreboard showed it.';
    const [FEED_ONE, ADMIN_HOME, ADMIN_AWAY] = [[[3, 0]], [7, 3, 14], [0, 10, 7]] as const;

    /** A game in play on a quartered bracket, with what a test reads of its periods, overrides and findings. */
    async function gameInPlay(firstPublish: { periodScores?: ReturnType<typeof quartersOf> } = {}) {
      const { event, externalId, teamId, matches } = await quartersBracket();
      const admin = await createTestUser({ isRootAdmin: true });
      const game = { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston') };
      const live = (periodScores?: ReturnType<typeof quartersOf>, [homeScore, awayScore] = [24, 17]) => publish(externalId, [{ ...game, state: ProviderGameState.IN_PROGRESS, homeScore, awayScore, ...(periodScores ? { periodScores } : {}) }]);
      await live(firstPublish.periodScores, [0, 0]);
      const { id: gameOneId } = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: event.id, gameNumber: 1, match: { matchNumber: 1 } }, select: { id: true } });
      /** One side's line of Game 1 (#3284): its own points in each quarter, with a note. */
      const enter = (sideNumber: number, periods: readonly number[], note: string | null = NOTE) => getApp().inject({
        method: 'PUT', url: `/api/v1/events/${event.id}/games/${gameOneId}/sides/${String(sideNumber)}/line`, headers: admin.headers, payload: sideLineBody({ periods, note }),
      });
      /** The scoreboard's first three quarters, as the admin reads it: Houston's line, then Duke's. */
      const enterThreeQuarters = async () => {
        expect((await enter(HOME_SIDE, ADMIN_HOME)).statusCode).toBe(200);
        expect((await enter(AWAY_SIDE, ADMIN_AWAY)).statusCode).toBe(200);
      };
      const pointsOf = async (sideNumber: number) => (await periodsOfGameOne(event.id)).filter(([side]) => side === sideNumber).map(([, , , points]) => points);
      /** Each override of the Game's sides, oldest first: side, kind, status, why it closed, what it held at close, the feed's set held out. */
      const overrides = async () => (await getPrisma().adminOverride.findMany({
        where: { sideResult: { game: { sportEventId: event.id } } },
        select: { kind: true, status: true, closeReason: true, closedValue: true, heldFeedValue: true, sideResult: { select: { side: { select: { sideNumber: true } } } } },
        orderBy: [{ enteredAt: 'asc' }, { sideResult: { side: { sideNumber: 'asc' } } }],
      })).map((row) => ({ side: row.sideResult?.side.sideNumber, kind: row.kind, status: row.status, closeReason: row.closeReason, closed: pointsIn(row.closedValue), held: pointsIn(row.heldFeedValue) }));
      const overrideFindings = async () => (await getPrisma().providerSyncFinding.findMany({
        where: { sportEventId: event.id, adminOverrideId: { not: null } },
        select: { kind: true, status: true, seenCount: true, adminOverride: { select: { sideResult: { select: { side: { select: { sideNumber: true } } } } } } },
      })).map((row) => [row.adminOverride?.sideResult?.side.sideNumber, row.kind, row.status, row.seenCount] as const)
        // By side, then kind: two findings of one side come back in no set order.
        .sort((left, right) => (left[0] ?? 0) - (right[0] ?? 0) || left[1].localeCompare(right[1]));
      return { event, externalId, teamId, matches, admin, gameOneId, live, enter, enterThreeQuarters, pointsOf, overrides, overrideFindings };
    }
    /** A stored set of period scores as its points in period order; null for none. */
    const pointsIn = (stored: unknown) => (Array.isArray(stored) ? stored.map((period: { score: number }) => period.score) : null);
    const standing = (side: number, kind: string, held: readonly number[] | null = null) => ({ side, kind, status: 'OPEN', closeReason: null, closed: null, held });

    it('refuses a side\'s line with no note with 422 ADMIN_OVERRIDE_NOTE_REQUIRED, and one the feed already states with 409, writing no period and no override', async () => {
      const { event, live, enter, overrides } = await gameInPlay();
      await live(quartersOf([[7, 0]]));

      const [noNote, same] = [await enter(HOME_SIDE, [9], null), await enter(HOME_SIDE, [7])];

      expect([noNote, same].map((response) => [response.statusCode, response.json<{ error: { code: string } }>().error.code])).toEqual([[422, 'ADMIN_OVERRIDE_NOTE_REQUIRED'], [409, 'ADMIN_OVERRIDE_SAME_AS_FEED']]);
      expect(refusedFieldOf(noNote.json<ErrorEnvelope>().error)).toBe('note');
      expect(await periodsOfGameOne(event.id)).toHaveLength(2);
      expect(await overrides()).toEqual([]);
    });

    it('[run-twice] fills periods the feed has not sent, then takes the feed\'s own set over the fill, the same set sent twice: the side that differed closes carrying the admin\'s periods and is flagged once, the side that agreed closes quietly', async () => {
      const { live, enter, pointsOf, overrides, overrideFindings } = await gameInPlay();
      expect([(await enter(AWAY_SIDE, [0])).statusCode, (await enter(HOME_SIDE, [9])).statusCode]).toEqual([200, 200]);
      expect(await overrides()).toEqual([standing(AWAY_SIDE, 'FILL'), standing(HOME_SIDE, 'FILL')]);

      await live(quartersOf(FEED_ONE));
      await live(quartersOf(FEED_ONE));

      expect([await pointsOf(HOME_SIDE), await pointsOf(AWAY_SIDE)]).toEqual([[3], [0]]);
      expect(await overrides()).toEqual([
        { side: AWAY_SIDE, kind: 'FILL', status: 'CLOSED', closeReason: 'FEED_STATED', closed: null, held: null },
        { side: HOME_SIDE, kind: 'FILL', status: 'CLOSED', closeReason: 'FEED_STATED', closed: [9], held: null },
      ]);
      expect(await overrideFindings()).toEqual([[HOME_SIDE, ProviderSyncFindingKind.ADMIN_FILL_REPLACED, ProviderSyncFindingStatus.OPEN, 1]]);
    });

    it('keeps a correction of the feed\'s periods live and at a final whose quarters fit: the feed\'s set is held out on each side\'s override and flagged, and its squares contest settles on the admin\'s quarters with the feed\'s final score', async () => {
      const { event, externalId, teamId, matches, live, enterThreeQuarters, pointsOf, overrides, overrideFindings } = await gameInPlay({ periodScores: quartersOf(FEED_ONE) });
      const contestId = await drawnSquaresOnGameOne(event.id, matches);
      await enterThreeQuarters();
      expect(await overrides()).toEqual([standing(HOME_SIDE, 'CORRECTION'), standing(AWAY_SIDE, 'CORRECTION')]);

      await live(quartersOf(FEED_ONE));
      await publish(externalId, [finalWith(teamId, quartersOf([[3, 4], [7, 6], [14, 7], [6, 10]]))]);
      await drainBackgroundJobs();

      expect([await pointsOf(HOME_SIDE), await pointsOf(AWAY_SIDE)]).toEqual([ADMIN_HOME, ADMIN_AWAY]);
      expect((await overrides()).filter((override) => override.status === 'OPEN')).toEqual([standing(HOME_SIDE, 'CORRECTION', [3, 7, 14, 6]), standing(AWAY_SIDE, 'CORRECTION', [4, 6, 7, 10])]);
      expect(await overrideFindings()).toEqual([
        [AWAY_SIDE, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingStatus.OPEN, 2],
        [HOME_SIDE, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingStatus.OPEN, 2],
      ]);
      await expect(disagreeFindings(event.id)).resolves.toEqual([]);
      await expect(squaresOutcome(contestId)).resolves.toEqual({ status: ContestStatus.COMPLETED, winners: QUARTER_WINNERS });
    });

    it('keeps a correction against a final whose quarters do not fit the Game: the admin\'s periods are not cleared, the unfit set is recorded as the feed\'s held value, and PERIOD_SCORES_DISAGREE is still raised about the feed', async () => {
      const { event, externalId, teamId, enterThreeQuarters, pointsOf, overrides } = await gameInPlay({ periodScores: quartersOf(FEED_ONE) });
      await enterThreeQuarters();

      // Duke's quarters one point short of the 30 the feed gives as its score.
      await publish(externalId, [finalWith(teamId, quartersOf([[7, 0], [3, 10], [13, 7], [6, 10]]))]);

      expect([await pointsOf(HOME_SIDE), await pointsOf(AWAY_SIDE)]).toEqual([ADMIN_HOME, ADMIN_AWAY]);
      expect((await overrides()).filter((override) => override.status === 'OPEN')).toEqual([standing(HOME_SIDE, 'CORRECTION', [7, 3, 13, 6]), standing(AWAY_SIDE, 'CORRECTION', [0, 10, 7, 10])]);
      await expect(disagreeFindings(event.id)).resolves.toEqual([{ providerValue: 'g1', status: ProviderSyncFindingStatus.OPEN }]);
    });

    it('closes a correction as agreed, and resolves its finding, once the feed\'s whole set for the side is the admin\'s', async () => {
      const { live, enter, pointsOf, overrides, overrideFindings } = await gameInPlay({ periodScores: quartersOf(FEED_ONE) });
      expect((await enter(HOME_SIDE, [7])).statusCode).toBe(200);
      await live(quartersOf(FEED_ONE));
      expect(await overrideFindings()).toEqual([[HOME_SIDE, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingStatus.OPEN, 1]]);

      await live(quartersOf([[7, 0]]));

      expect(await pointsOf(HOME_SIDE)).toEqual([7]);
      expect(await overrides()).toEqual([{ side: HOME_SIDE, kind: 'CORRECTION', status: 'CLOSED', closeReason: 'FEED_AGREED', closed: null, held: [3] }]);
      expect(await overrideFindings()).toEqual([[HOME_SIDE, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingStatus.RESOLVED, 1]]);
    });

    it('keeps a correction standing after the league switches to another provider league that re-issues the Game\'s id, since the override is keyed to the side\'s own row and not to a provider id', async () => {
      const { event, teamId, live, enter, pointsOf, overrides, overrideFindings } = await gameInPlay({ periodScores: quartersOf(FEED_ONE) });
      expect((await enter(HOME_SIDE, [7])).statusCode).toBe(200);
      await live(quartersOf(FEED_ONE));
      const prisma = getPrisma();
      const { sportLeagueId } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { sportLeagueId: true } });
      const gameOne = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: event.id, gameNumber: 1, match: { matchNumber: 1 } }, select: { id: true } });
      const nextProviderLeague = await prisma.providerLeague.findFirstOrThrow({ where: { provider: { code: ProviderCode.BALLDONTLIE }, code: 'nba' }, select: { id: true } });
      const next = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId, providerLeagueId: nextProviderLeague.id }, select: { id: true } });
      await prisma.sportEventRoundMatchGameProviderMapping.create({ data: { sportEventRoundMatchGameId: gameOne.id, sportLeagueId, sportLeagueProviderMappingId: next.id, externalId: 'g1-new' } });
      await selectSyncProvider(prisma, sportLeagueId, next.id);

      await publish('', [{ providerGameId: 'g1-new', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.IN_PROGRESS, homeScore: 24, awayScore: 17, periodScores: quartersOf(FEED_ONE) }], { sportEventId: event.id });

      expect(await pointsOf(HOME_SIDE)).toEqual([7]);
      expect(await overrides()).toEqual([standing(HOME_SIDE, 'CORRECTION', [3])]);
      expect(await overrideFindings()).toEqual([[HOME_SIDE, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingStatus.OPEN, 2]]);
    });

    it('keeps one open finding for a correction after the league\'s scores move to a second provider, naming no provider and seen again, while the old provider\'s own findings close on the switch (#3349)', async () => {
      const { event, admin, live, enter, overrideFindings } = await gameInPlay({ periodScores: quartersOf(FEED_ONE) });
      expect((await enter(HOME_SIDE, [7])).statusCode).toBe(200);
      await live(quartersOf(FEED_ONE));
      const prisma = getPrisma();
      const { sportLeagueId } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { sportLeagueId: true } });
      // The league reads its events, field and scores from its first provider, as a synced league with no player picks does.
      const first = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId, providerLeague: { provider: { code: PROVIDER } } }, select: { id: true } });
      await selectSyncProvider(prisma, sportLeagueId, first.id, [ProviderSyncKind.EVENTS, ProviderSyncKind.FIELD, ProviderSyncKind.SCORES]);
      // A warning the old provider raised for the league: a switch away from it closes it.
      await integrationOwners().ingestion.providerSyncFindings.raise([{
        kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId, sportEventId: null, providerId: PROVIDER_ROW_ID, providerValue: 'unknown-team', providerValueName: null,
      }], new Date());
      // The second provider: the push provider, read as the app reads it, with a basketball league the league is mapped to, its teams and Game 1 under its own ids.
      for (const provider of buildProviderAdapters(integrationOwners().ingestion.providerDocuments, { balldontlieApiKey: null, tuning: TEST_PROVIDER_CALL_TUNING })) if (provider.providerCode === ProviderCode.POOLMASTER) getProviderRegistry().register(provider);
      const second = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
      const code = `switch-${randomUUID().slice(0, 12)}`;
      const added = await getApp().inject({ method: 'POST', url: `/api/v1/ingestion/provider-settings/${second.id}/leagues`, headers: admin.headers, payload: { code, name: `Switch ${code}`, sport: Sport.BASKETBALL, quietAfterMinutes: 240, typicalGameMinutes: 120, statCorrectionHours: 24 } });
      expect(added.statusCode).toBe(201);
      const providerLeagueId = added.json<{ league: { id: string } }>().league.id;
      const mapping = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId, providerLeagueId }, select: { id: true } });
      const teams = await prisma.sportLeagueParticipantProviderMapping.findMany({ where: { sportLeagueId, providerId: PROVIDER_ROW_ID }, select: { participantId: true, participantType: true, externalId: true } });
      await prisma.sportLeagueParticipantProviderMapping.createMany({ data: teams.map((team) => ({ ...team, sportLeagueId, providerId: second.id })) });
      const gameOne = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: event.id, gameNumber: 1, match: { matchNumber: 1 } }, select: { id: true } });
      await prisma.sportEventRoundMatchGameProviderMapping.create({ data: { sportEventRoundMatchGameId: gameOne.id, sportLeagueId, sportLeagueProviderMappingId: mapping.id, externalId: 'g1-second' } });
      // The re-map onto the second provider has run: test set-up, as the switch's preview waits on one.
      await prisma.backgroundJob.create({ data: { type: BackgroundJobType.REMAP_PROVIDER, status: BackgroundJobStatus.SUCCEEDED, sportLeagueId, payload: { sportLeagueId, sportLeagueProviderMappingId: mapping.id }, runAt: new Date(), completedAt: new Date(), trigger: JobTrigger.ADMIN, startedAs: 'FOLLOW_UP' } });

      const switched = await getApp().inject({ method: 'PUT', url: `/api/v1/sport-leagues/${sportLeagueId}/sync-providers`, headers: admin.headers, payload: { providerLeagueId } });
      const oldWarning = await prisma.providerSyncFinding.findFirstOrThrow({ where: { sportLeagueId, kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, providerValue: 'unknown-team' }, select: { status: true } });
      const afterSwitch = await overrideFindings();
      const homeTeam = expectDefined(teams.find((team) => team.externalId.endsWith('-team-1')), 'Duke').externalId;
      const awayTeam = expectDefined(teams.find((team) => team.externalId.endsWith('-team-2')), 'Houston').externalId;
      await publishResult({ category: 'GAME', unreadGames: [], games: [{ providerGameId: 'g1-second', homeTeamExternalId: homeTeam, awayTeamExternalId: awayTeam, state: ProviderGameState.IN_PROGRESS, homeScore: 24, awayScore: 17, periodScores: quartersOf(FEED_ONE) }] }, { sportEventId: event.id }, integrationEventDerivations(), { providerCode: ProviderCode.POOLMASTER, providerRowId: second.id });

      expect(switched.statusCode).toBe(200);
      expect(oldWarning.status).toBe(ProviderSyncFindingStatus.RESOLVED);
      expect(afterSwitch).toEqual([[HOME_SIDE, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingStatus.OPEN, 1]]);
      expect(await overrideFindings()).toEqual([[HOME_SIDE, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingStatus.OPEN, 2]]);
      const providers = await prisma.providerSyncFinding.findMany({ where: { sportEventId: event.id, adminOverrideId: { not: null } }, select: { providerId: true } });
      expect(providers).toEqual([{ providerId: null }]);
    });

    // An admin's entry and the feed's write of the same event never interleave (#3501): each takes
    // the event's lock first, so while another connection holds it, each waits, then finishes.
    it('waits for the event\'s lock with both a side\'s line and the feed\'s write of the Game\'s scores, each finishing once the lock is released', async () => {
      const { event, live, enter, pointsOf, overrides } = await gameInPlay();

      const entered = await waitsBehind(getPrisma(), holdSportEventLock(getPrisma(), event.id), () => enter(HOME_SIDE, [9]));
      expect(entered.statusCode).toBe(200);
      expect(await overrides()).toEqual([standing(HOME_SIDE, 'FILL')]);

      await waitsBehind(getPrisma(), holdSportEventLock(getPrisma(), event.id), () => live(quartersOf(FEED_ONE)));
      expect(await pointsOf(HOME_SIDE)).toEqual([3]);
    });

    // A unit that holds the event's lock longer than a route waits for one (#3739): the admin is
    // asked to try again, a refusal the client may repeat, never a 500.
    it('answers a side\'s line that waits past the route\'s lock limit behind the event\'s lock with 503 BUSY_TRY_AGAIN and Retry-After, and keeps no override', async () => {
      const { event, enter, overrides } = await gameInPlay();
      const holder = holdSportEventLock(getPrisma(), event.id);
      await holder.ready;

      try {
        const answered = await enter(HOME_SIDE, [9]);

        expect(answered.statusCode).toBe(503);
        expect(answered.headers['retry-after']).toBe('2');
        expect(answered.json()).toMatchObject({ error: { code: 'BUSY_TRY_AGAIN' } });
      } finally {
        await holder.release();
      }
      expect(await overrides()).toEqual([]);
    });

    describe('what the admin then does with the override', () => {
      type OverrideAnswer = AdminOverrideResponse['adminOverride'];
      /** The Game's overrides of a side in a status, oldest first, as their ids. */
      const overrideIds = async (eventId: string, sideNumber: number, status: AdminOverrideStatus) => (await getPrisma().adminOverride.findMany({
        where: { status, sideResult: { game: { sportEventId: eventId }, side: { sideNumber } } }, select: { id: true }, orderBy: { enteredAt: 'asc' },
      })).map((row) => row.id);
      const onlyOverride = async (eventId: string, sideNumber: number, status: AdminOverrideStatus) => expectDefined((await overrideIds(eventId, sideNumber, status)).at(-1), 'the side\'s override');
      const read = async (admin: { headers: Record<string, string> }, overrideId: string) => (await getApp().inject({ method: 'GET', url: `/api/v1/admin-overrides/${overrideId}`, headers: admin.headers })).json<AdminOverrideResponse>().adminOverride;
      const act = (admin: { headers: Record<string, string>; accessToken: string }, overrideId: string, action: 'removal' | 'keep' | 'put-back' | 'acknowledgement', note?: string) => getApp().inject({
        method: 'POST', url: `/api/v1/admin-overrides/${overrideId}/${action}`, ...(note === undefined ? { headers: { authorization: `Bearer ${admin.accessToken}` } } : { headers: admin.headers, payload: { note } }),
      });
      const consequenceOf = (override: OverrideAnswer, action: ProviderSyncFindingAction) => override.actions.find((each) => each.action === action);
      const scoresOf = (value: OverrideAnswer['value']) => (value?.fact === AdminOverrideFact.GAME_PERIOD_SCORES ? value.periods.map((period) => period.score) : null);
      /** Turns the event's league's sync on, as its settings Save does, with its provider running here: a removed correction queues that sync. */
      const syncItsLeague = async (sportLeagueId: string) => {
        getProviderRegistry().register(fakeSportDataProvider({ providerCode: PROVIDER }));
        const mapping = await getPrisma().sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId }, select: { id: true } });
        await selectSyncProvider(getPrisma(), sportLeagueId, mapping.id);
      };
      const scoreSyncsAsked = (eventId: string) => getPrisma().providerSyncRun.count({ where: { sportEventId: eventId, kind: ProviderSyncKind.SCORES, trigger: JobTrigger.ADMIN } });
      /**
       * Completes the event a month ago, past any correction window, so no sync of it runs again
       * (set-up only): every Game of it decided, since one still to be decided keeps its scores
       * taken (#3786); a Game without a final is cancelled.
       */
      const pastItsSyncWindow = async (eventId: string) => {
        const prisma = getPrisma();
        const undecided = { notIn: [MatchStatus.COMPLETED, MatchStatus.CANCELLED] };
        await prisma.sportEventRoundMatchGame.updateMany({ where: { eventSlot: { sportEventId: eventId }, status: undecided }, data: { status: MatchStatus.CANCELLED } });
        await prisma.sportEventRoundMatch.updateMany({ where: { sportEventId: eventId, status: undecided }, data: { status: MatchStatus.CANCELLED } });
        await prisma.sportEvent.update({ where: { id: eventId }, data: { status: SportEventStatus.COMPLETED, endDate: new Date(Date.now() - 30 * 24 * 60 * 60_000), endDatePrecision: StartPrecision.DATE_TIME } });
      };
      const findingChangers = async (eventId: string) => (await getPrisma().providerSyncFinding.findMany({ where: { sportEventId: eventId, adminOverrideId: { not: null } }, select: { statusChangedByUserId: true } })).map((row) => row.statusChangedByUserId);

      // An admin's action and the feed's write of the same event never interleave (#3501): the action
      // takes the event's lock before it reads the override it decides on.
      it('waits for the event\'s lock with a removal, then clears the fill and closes it once the lock is released', async () => {
        const { event, admin, enter, pointsOf } = await gameInPlay();
        expect((await enter(HOME_SIDE, [9])).statusCode).toBe(200);
        const overrideId = await onlyOverride(event.id, HOME_SIDE, AdminOverrideStatus.OPEN);

        const response = await waitsBehind(getPrisma(), holdSportEventLock(getPrisma(), event.id), () => act(admin, overrideId, 'removal'));

        expect(response.statusCode).toBe(200);
        expect(await pointsOf(HOME_SIDE)).toEqual([]);
        expect(await overrideIds(event.id, HOME_SIDE, AdminOverrideStatus.OPEN)).toEqual([]);
      });

      it('removes a fill by clearing the side\'s periods, closes the override carrying them, and answers the consequence its read gave', async () => {
        const { event, admin, enter, pointsOf, overrides } = await gameInPlay();
        expect([(await enter(AWAY_SIDE, [0])).statusCode, (await enter(HOME_SIDE, [9])).statusCode]).toEqual([200, 200]);
        const overrideId = await onlyOverride(event.id, HOME_SIDE, AdminOverrideStatus.OPEN);
        const before = await read(admin, overrideId);

        const response = await act(admin, overrideId, 'removal');

        expect(before.actions).toEqual([{ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.CLEARS_VALUE, contestCount: null, automaticResettle: null }]);
        expect(response.statusCode).toBe(200);
        expect(response.json<AdminOverrideActionResponse>()).toEqual({ adminOverrideId: overrideId, where: expect.objectContaining({ subject: AdminOverrideSubject.GAME_SIDE, sportEventId: event.id, sideNumber: HOME_SIDE }), consequence: before.actions[0], resettleQueued: null });
        expect([await pointsOf(HOME_SIDE), await pointsOf(AWAY_SIDE)]).toEqual([[], [0]]);
        expect(await overrides()).toEqual([
          standing(AWAY_SIDE, 'FILL'),
          { side: HOME_SIDE, kind: 'FILL', status: 'CLOSED', closeReason: 'RELEASED_BY_ADMIN', closed: [9], held: null },
        ]);
        expect((await read(admin, overrideId)).actions).toEqual([]);
        expect((await act(admin, overrideId, 'removal')).json<{ error: { code: string } }>().error.code).toBe('ADMIN_OVERRIDE_ACTION_NOT_OFFERED');
      });

      it('removes a correction by closing it, asking for the feed\'s scores sync and resolving its finding in the admin\'s name, so the feed\'s next set is written; not offered, and refused whole, on a league no provider syncs', async () => {
        const { event, admin, live, enter, pointsOf, overrides, overrideFindings } = await gameInPlay({ periodScores: quartersOf(FEED_ONE) });
        expect((await enter(HOME_SIDE, [7])).statusCode).toBe(200);
        await live(quartersOf(FEED_ONE));
        const overrideId = await onlyOverride(event.id, HOME_SIDE, AdminOverrideStatus.OPEN);
        const unsynced = await read(admin, overrideId);
        const notSynced = await act(admin, overrideId, 'removal');
        const afterRefusal = await overrides();
        await syncItsLeague(event.sportLeagueId);
        const before = await read(admin, overrideId);

        const response = await act(admin, overrideId, 'removal');
        const heldUntilSync = await pointsOf(HOME_SIDE);
        const asked = await scoreSyncsAsked(event.id);
        await live(quartersOf(FEED_ONE));

        expect(scoresOf(before.heldFeedValue)).toEqual([3]);
        expect(before.periodsDifferingFromFeed).toEqual([{ kind: PeriodKind.REGULAR, periodNumber: 1 }]);
        expect(consequenceOf(before, ProviderSyncFindingAction.REMOVE_OVERRIDE)).toMatchObject({ removal: AdminOverrideRemoval.SYNCS_FEED, automaticResettle: null });
        expect(response.statusCode).toBe(200);
        expect(response.json<AdminOverrideActionResponse>().consequence).toEqual(consequenceOf(before, ProviderSyncFindingAction.REMOVE_OVERRIDE));
        // A league no provider syncs has no feed to bring the value back: Remove is not offered, and the removal is refused whole.
        expect(consequenceOf(unsynced, ProviderSyncFindingAction.REMOVE_OVERRIDE)).toBeUndefined();
        expect([notSynced.statusCode, notSynced.json<{ error: { code: string } }>().error.code, afterRefusal]).toEqual([409, 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED', [standing(HOME_SIDE, 'CORRECTION', [3])]]);
        expect(asked).toBe(1);
        expect(heldUntilSync).toEqual([7]);
        expect(await pointsOf(HOME_SIDE)).toEqual([3]);
        expect(await overrides()).toEqual([{ side: HOME_SIDE, kind: 'CORRECTION', status: 'CLOSED', closeReason: 'RELEASED_BY_ADMIN', closed: [7], held: [3] }]);
        expect(await overrideFindings()).toEqual([[HOME_SIDE, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingStatus.RESOLVED, 1]]);
        expect(await findingChangers(event.id)).toEqual([admin.user.id]);
      });

      it('keeps a correction over the feed\'s set: its finding resolves and stays quiet while the feed repeats that set, and opens again when the feed sends another', async () => {
        const { event, admin, live, enter, pointsOf, overrides, overrideFindings } = await gameInPlay({ periodScores: quartersOf(FEED_ONE) });
        expect((await enter(HOME_SIDE, [7])).statusCode).toBe(200);
        await live(quartersOf(FEED_ONE));
        const overrideId = await onlyOverride(event.id, HOME_SIDE, AdminOverrideStatus.OPEN);
        // A synced league's event: its feed can still bring the value back, so Remove is offered beside Keep.
        await syncItsLeague(event.sportLeagueId);
        const offered = (await read(admin, overrideId)).actions.map((each) => each.action);
        const withoutNote = await act(admin, overrideId, 'keep', '  ');

        const kept = await act(admin, overrideId, 'keep', 'The league corrected its box score.');
        await live(quartersOf(FEED_ONE));
        const whileSame = [await overrides(), await overrideFindings()];
        await live(quartersOf([[5, 0]]));

        expect(offered).toEqual([ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.KEEP_OVERRIDE]);
        expect(withoutNote.statusCode).toBe(400);
        expect(kept.statusCode).toBe(200);
        expect(whileSame).toEqual([
          [{ side: HOME_SIDE, kind: 'CORRECTION', status: 'KEPT_OVER_FEED', closeReason: null, closed: null, held: [3] }],
          [[HOME_SIDE, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingStatus.RESOLVED, 1]],
        ]);
        expect(await pointsOf(HOME_SIDE)).toEqual([7]);
        expect(await overrides()).toEqual([standing(HOME_SIDE, 'CORRECTION', [5])]);
        expect(await overrideFindings()).toEqual([[HOME_SIDE, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingStatus.OPEN, 2]]);
        expect((await getPrisma().adminOverride.findUniqueOrThrow({ where: { id: overrideId }, select: { keptAgainstFeedValue: true, keptNote: true } }))).toEqual({ keptAgainstFeedValue: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 3 }], keptNote: 'The league corrected its box score.' });
      });

      it('replaces a fill of three quarters when the feed first states one, flags each side, and puts all three back as a correction for one side while the other is acknowledged', async () => {
        const { event, admin, live, enterThreeQuarters, pointsOf, overrides, overrideFindings } = await gameInPlay();
        await enterThreeQuarters();
        await live(quartersOf(FEED_ONE));
        const replaced = [await pointsOf(HOME_SIDE), await pointsOf(AWAY_SIDE), await overrideFindings()];
        const [homeId, awayId] = [await onlyOverride(event.id, HOME_SIDE, AdminOverrideStatus.CLOSED), await onlyOverride(event.id, AWAY_SIDE, AdminOverrideStatus.CLOSED)];
        const before = await read(admin, homeId);

        const putBack = await act(admin, homeId, 'put-back', 'The feed has only the first quarter.');
        const acknowledged = await act(admin, awayId, 'acknowledgement');
        const again = await act(admin, homeId, 'put-back', 'Twice.');
        await live(quartersOf(FEED_ONE));

        expect(replaced).toEqual([[3], [0], [
          [AWAY_SIDE, ProviderSyncFindingKind.ADMIN_FILL_REPLACED, ProviderSyncFindingStatus.OPEN, 1],
          [HOME_SIDE, ProviderSyncFindingKind.ADMIN_FILL_REPLACED, ProviderSyncFindingStatus.OPEN, 1],
        ]]);
        expect(before.actions.map((each) => each.action)).toEqual([ProviderSyncFindingAction.PUT_VALUE_BACK, ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]);
        expect([putBack.statusCode, acknowledged.statusCode, again.statusCode]).toEqual([200, 200, 409]);
        expect(putBack.json<AdminOverrideActionResponse>().consequence).toEqual(before.actions[0]);
        expect(again.json<{ error: { code: string } }>().error.code).toBe('ADMIN_OVERRIDE_ACTION_NOT_OFFERED');
        // The feed's one quarter no longer replaces Duke's three: they are a correction now, and the feed's set is held out.
        expect([await pointsOf(HOME_SIDE), await pointsOf(AWAY_SIDE)]).toEqual([ADMIN_HOME, [0]]);
        expect((await overrides()).filter((override) => override.status === 'OPEN')).toEqual([standing(HOME_SIDE, 'CORRECTION', [3])]);
        expect(await overrideFindings()).toEqual([
          [AWAY_SIDE, ProviderSyncFindingKind.ADMIN_FILL_REPLACED, ProviderSyncFindingStatus.RESOLVED, 1],
          [HOME_SIDE, ProviderSyncFindingKind.ADMIN_FILL_REPLACED, ProviderSyncFindingStatus.RESOLVED, 1],
          [HOME_SIDE, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingStatus.OPEN, 1],
        ]);
      });

      it('offers only acknowledging a replaced fill on its Findings row once a new entry stands on the side, as the override\'s own read does, and names no provider for the row', async () => {
        const { event, admin, live, enter, enterThreeQuarters } = await gameInPlay();
        await enterThreeQuarters();
        await live(quartersOf(FEED_ONE));
        const homeId = await onlyOverride(event.id, HOME_SIDE, AdminOverrideStatus.CLOSED);
        const rowOf = async () => expectDefined(syncFindingsIn((await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/findings/', headers: admin.headers })).json<FindingsListResponse>())
          .find((finding) => finding.adminOverride?.id === homeId), 'the replaced fill\'s finding');
        const before = await rowOf();

        expect((await enter(HOME_SIDE, [7])).statusCode).toBe(200);

        const after = await rowOf();
        expect(before.actions).toEqual([ProviderSyncFindingAction.PUT_VALUE_BACK, ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]);
        expect(after.actions).toEqual([ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]);
        expect((await read(admin, homeId)).actions.map((each) => each.action)).toEqual(after.actions);
        expect(after.provider).toBeNull();
      });

      /** The Season slot the event's one match is played in. */
      const slotOfGameOne = async (sportEventId: string, matches: SportEventRoundMatchRepository) => expectDefined((await matches.findResultsBySportEvent(sportEventId)).at(0), 'the match').slot.seasonSlotId;

      it('answers a removal\'s automatic Re-settle once the Game\'s squares contest has settled, counted as a Re-settle of its slot counts, the removal answering the same; none before it settled', async () => {
        const { event, externalId, teamId, matches, admin, enterThreeQuarters } = await gameInPlay({ periodScores: quartersOf(FEED_ONE) });
        const contestId = await drawnSquaresOnGameOne(event.id, matches);
        await enterThreeQuarters();
        const overrideId = await onlyOverride(event.id, HOME_SIDE, AdminOverrideStatus.OPEN);
        await syncItsLeague(event.sportLeagueId);
        const live = consequenceOf(await read(admin, overrideId), ProviderSyncFindingAction.REMOVE_OVERRIDE);

        await publish(externalId, [finalWith(teamId, quartersOf([[3, 4], [7, 6], [14, 7], [6, 10]]))]);
        await drainBackgroundJobs();
        const seasonSlotId = await slotOfGameOne(event.id, matches);
        const settled = await read(admin, overrideId);
        const preview = await getApp().inject({ method: 'GET', url: `/api/v1/events/${event.id}/slots/${seasonSlotId}/resettle`, headers: admin.headers });
        const removal = await act(admin, overrideId, 'removal');

        await expect(squaresOutcome(contestId)).resolves.toMatchObject({ status: ContestStatus.COMPLETED });
        expect(live).toMatchObject({ automaticResettle: null });
        expect(consequenceOf(settled, ProviderSyncFindingAction.REMOVE_OVERRIDE)).toEqual({
          action: ProviderSyncFindingAction.REMOVE_OVERRIDE,
          removal: AdminOverrideRemoval.SYNCS_FEED,
          feedValue: expect.anything(),
          automaticResettle: { seasonSlotId, resettles: { contests: 1, leagues: 1 } },
        });
        expect(settled.yearClosed).toBe(false);
        // The same counts a root admin's Re-settle of the slot answers: one filter, the Re-settle job's.
        expect(preview.json<SlotResettlePreviewResponse>().consequence).toMatchObject({ resettles: { contests: 1, leagues: 1 } });
        expect(removal.statusCode).toBe(200);
        // A correction's value changes when the feed's sync writes it, which queues its Re-settle then: the removal leaves none waiting.
        expect(removal.json<AdminOverrideActionResponse>()).toMatchObject({ consequence: consequenceOf(settled, ProviderSyncFindingAction.REMOVE_OVERRIDE), resettleQueued: null });
      });

      it('removes a correction on an event past its sync window by writing the feed\'s set it held: offered with that set, when the feed sent it and the Re-settle it causes; the removal writes it, closes the override, resolves its finding and queues that Re-settle, asking for no sync (#3502)', async () => {
        const { event, externalId, teamId, matches, admin, enterThreeQuarters, pointsOf, overrides, overrideFindings } = await gameInPlay({ periodScores: quartersOf(FEED_ONE) });
        const contestId = await drawnSquaresOnGameOne(event.id, matches);
        await enterThreeQuarters();
        const overrideId = await onlyOverride(event.id, HOME_SIDE, AdminOverrideStatus.OPEN);
        await publish(externalId, [finalWith(teamId, quartersOf([[3, 4], [7, 6], [14, 7], [6, 10]]))]);
        await drainBackgroundJobs();
        await syncItsLeague(event.sportLeagueId);
        await pastItsSyncWindow(event.id);
        const seasonSlotId = await slotOfGameOne(event.id, matches);
        const heldAt = (await getPrisma().adminOverride.findUniqueOrThrow({ where: { id: overrideId }, select: { heldFeedValueAt: true } })).heldFeedValueAt;
        const before = await read(admin, overrideId);

        const removal = await act(admin, overrideId, 'removal');

        await expect(squaresOutcome(contestId)).resolves.toMatchObject({ status: ContestStatus.COMPLETED });
        const offered = consequenceOf(before, ProviderSyncFindingAction.REMOVE_OVERRIDE);
        expect(scoresOf(before.heldFeedValue)).toEqual([3, 7, 14, 6]);
        expect(offered).toEqual({
          action: ProviderSyncFindingAction.REMOVE_OVERRIDE,
          removal: AdminOverrideRemoval.WRITES_HELD_FEED_VALUE,
          feedValue: before.heldFeedValue,
          feedValueAt: expectDefined(heldAt, 'when the feed sent the held set').toISOString(),
          automaticResettle: { seasonSlotId, resettles: { contests: 1, leagues: 1 } },
        });
        expect(removal.statusCode).toBe(200);
        const answer = removal.json<AdminOverrideActionResponse>();
        expect(answer.consequence).toEqual(offered);
        expect(await pointsOf(HOME_SIDE)).toEqual([3, 7, 14, 6]);
        expect((await overrides()).find((override) => override.side === HOME_SIDE)).toEqual({ side: HOME_SIDE, kind: 'CORRECTION', status: 'CLOSED', closeReason: 'RELEASED_BY_ADMIN', closed: ADMIN_HOME, held: [3, 7, 14, 6] });
        expect((await overrideFindings()).filter(([side]) => side === HOME_SIDE)).toEqual([[HOME_SIDE, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingStatus.RESOLVED, expect.any(Number)]]);
        expect(await scoreSyncsAsked(event.id)).toBe(0);
        const queued = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, status: 'QUEUED' }, select: { runAt: true, payload: true } });
        expect(queued).toEqual([{ runAt: new Date(expectDefined(answer.resettleQueued).dueAt), payload: expect.objectContaining({ seasonSlotId }) }]);
      });

      // One side's results as one row a root admin reads and acts on together (#3284 slices 7+8).
      describe('a side\'s periods and final as one row', () => {
        const FEED_FINAL = [[3, 4], [7, 6], [14, 7], [6, 10]] as const;
        // Pinned: one override's own read, and the row read of a side's two. The row reads its overrides
        // and their findings once, each settled slot's Re-settle once and each event's sync state once;
        // each value adds its own fact's read (the side's bracket) and the settled slot a change of it
        // leaves. A row holds one value of each fact of its subject, so asking each fact for its values
        // in one read is one read per value all the same. A side has two facts, so a side's row costs at most this.
        const ONE_VALUE_READ_STATEMENTS = 42;
        const ROW_READ_STATEMENTS = 72;
        /** A settled squares Game whose home side holds two corrections, its periods and its final, each with the feed's value held out and flagged. */
        async function sideWithTwoCorrections() {
          const played = await gameInPlay({ periodScores: quartersOf(FEED_ONE) });
          const { event, externalId, teamId, matches, admin, gameOneId } = played;
          const contestId = await drawnSquaresOnGameOne(event.id, matches);
          const line = await getApp().inject({
            method: 'PUT', url: `/api/v1/events/${event.id}/games/${gameOneId}/sides/${String(HOME_SIDE)}/line`, headers: admin.headers, payload: sideLineBody({ periods: ADMIN_HOME, final: { score: 26 }, note: NOTE }),
          });
          expect(line.statusCode).toBe(200);
          await publish(externalId, [finalWith(teamId, quartersOf(FEED_FINAL))]);
          await drainBackgroundJobs();
          const side = await getPrisma().sportEventRoundMatchGameSideResult.findFirstOrThrow({ where: { game: { id: gameOneId }, side: { sideNumber: HOME_SIDE } }, select: { id: true } });
          const corrections = await getPrisma().adminOverride.findMany({ where: { sportEventRoundMatchGameSideResultId: side.id, status: AdminOverrideStatus.OPEN }, select: { id: true, fact: true }, orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }] });
          expect(corrections.map(({ fact }) => fact).sort()).toEqual([AdminOverrideFact.GAME_PERIOD_SCORES, AdminOverrideFact.GAME_SIDE_SCORE]);
          const rowUrl = `/api/v1/admin-overrides/subjects/${AdminOverrideSubject.GAME_SIDE}/${side.id}`;
          const readRow = async () => getApp().inject({ method: 'GET', url: rowUrl, headers: admin.headers });
          const together = (action: 'removal' | 'keep', adminOverrideIds: readonly string[], note?: string) => getApp().inject({
            method: 'POST', url: `${rowUrl}/${action}`, headers: admin.headers, payload: { adminOverrideIds, ...(note === undefined ? {} : { note }) },
          });
          return { ...played, contestId, sideResultId: side.id, correctionIds: corrections.map(({ id }) => id), readRow, together };
        }
        const openCorrections = (sideResultId: string) => getPrisma().adminOverride.count({ where: { sportEventRoundMatchGameSideResultId: sideResultId, status: AdminOverrideStatus.OPEN } });
        const queuedResettles = () => getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, status: 'QUEUED' }, select: { runAt: true, payload: true } });

        it('reads the side as one row of its two corrections, each with its open finding and what it offers, naming both for Remove and for Keep, in a fixed number of statements; the Findings list shows the row once and counts it once', async () => {
          const { event, admin, sideResultId, correctionIds, readRow } = await sideWithTwoCorrections();
          await syncItsLeague(event.sportLeagueId);

          const res = await readRow();
          const findings = zFindingsListResponse.parse((await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/findings/', headers: admin.headers })).json()).rows;
          const counts = zProviderSyncFindingCountsResponse.parse((await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/sync-findings/counts', headers: admin.headers })).json());

          expect(res.statusCode).toBe(200);
          const row = zAdminOverrideSubjectRowResponse.parse(res.json());
          expect([row.subject, row.subjectId]).toEqual([AdminOverrideSubject.GAME_SIDE, sideResultId]);
          expect(row.where).toEqual({ subject: AdminOverrideSubject.GAME_SIDE, sportEventId: event.id, gameId: expect.any(String), sideNumber: HOME_SIDE });
          expect(row.values.map((value) => [value.id, value.status, value.openFindingId !== null, value.actions.map(({ action }) => action)])).toEqual(correctionIds.map((id) => [id, AdminOverrideStatus.OPEN, true, [ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.KEEP_OVERRIDE]]));
          expect(row.together).toEqual([
            { action: ProviderSyncFindingAction.REMOVE_OVERRIDE, adminOverrideIds: correctionIds },
            { action: ProviderSyncFindingAction.KEEP_OVERRIDE, adminOverrideIds: correctionIds },
          ]);
          await expectFixedQueries({
            route: 'GET /api/v1/admin-overrides/subjects/{subject}/{subjectId}',
            fixedBy: 'the facts of a row\'s subject (ADMIN_OVERRIDE_FACT_SUBJECTS): a Game side has two',
            call: readRow,
            rowsShown: (response) => zAdminOverrideSubjectRowResponse.parse(response.json()).values.length,
            statements: ROW_READ_STATEMENTS,
          });
          const single = await recordStatements(() => getApp().inject({ method: 'GET', url: `/api/v1/admin-overrides/${correctionIds[0] ?? ''}`, headers: admin.headers }));
          expectAtMostStatements(single.statements, ONE_VALUE_READ_STATEMENTS);
          const ofTheSide = findings.filter((each) => each.overrideRow?.subjectId === sideResultId || correctionIds.includes(each.finding?.adminOverride?.id ?? ''));
          expect(ofTheSide.map((each) => [each.source, each.needsAction, each.overrideRow?.findings.map((finding) => finding.adminOverride?.id).sort()])).toEqual([[FindingsRowSource.ADMIN_OVERRIDE_ROW, true, [...correctionIds].sort()]]);
          const leagueRows = findings.filter((each) => each.needsAction && (each.overrideRow?.findings[0] ?? each.finding)?.sportLeague.id === event.sportLeagueId).length;
          expect(counts.sportLeagues.find((league) => league.sportLeagueId === event.sportLeagueId)?.count).toBe(leagueRows);
        });

        it('removes both corrections together on an event past its sync window by writing the feed\'s values they held, with one automatic Re-settle of the slot and no sync, resolving both findings', async () => {
          const { event, matches, sideResultId, correctionIds, readRow, together, pointsOf, contestId } = await sideWithTwoCorrections();
          await syncItsLeague(event.sportLeagueId);
          await pastItsSyncWindow(event.id);
          const seasonSlotId = await slotOfGameOne(event.id, matches);
          const named = zAdminOverrideSubjectRowResponse.parse((await readRow()).json()).together.find(({ action }) => action === ProviderSyncFindingAction.REMOVE_OVERRIDE);

          const removed = await together('removal', expectDefined(named, 'the row\'s Remove').adminOverrideIds);

          await expect(squaresOutcome(contestId)).resolves.toMatchObject({ status: ContestStatus.COMPLETED });
          expect(removed.statusCode).toBe(200);
          const answer = zAdminOverrideTogetherResponse.parse(removed.json());
          expect(answer.results.map(({ adminOverrideId, consequence }) => [adminOverrideId, consequence.action === ProviderSyncFindingAction.REMOVE_OVERRIDE ? consequence.removal : null])).toEqual(correctionIds.map((id) => [id, AdminOverrideRemoval.WRITES_HELD_FEED_VALUE]));
          expect(answer.resettlesQueued).toEqual([{ seasonSlotId, dueAt: expect.any(String) }]);
          expect(await queuedResettles()).toEqual([{ runAt: new Date(expectDefined(answer.resettlesQueued[0], 'the Re-settle').dueAt), payload: expect.objectContaining({ seasonSlotId }) }]);
          expect(await pointsOf(HOME_SIDE)).toEqual([3, 7, 14, 6]);
          expect(await openCorrections(sideResultId)).toBe(0);
          expect(await getPrisma().providerSyncFinding.count({ where: { adminOverrideId: { in: correctionIds }, status: ProviderSyncFindingStatus.OPEN } })).toBe(0);
          expect(await scoreSyncsAsked(event.id)).toBe(0);
        });

        it('keeps both corrections over the feed together with one note, resolving both findings and queueing no Re-settle or sync', async () => {
          const { event, sideResultId, correctionIds, together } = await sideWithTwoCorrections();
          const before = await queuedResettles();

          const kept = await together('keep', correctionIds, 'The official scoresheet.');

          expect(kept.statusCode).toBe(200);
          expect(zAdminOverrideTogetherResponse.parse(kept.json()).resettlesQueued).toEqual([]);
          expect(await getPrisma().adminOverride.findMany({ where: { id: { in: correctionIds } }, select: { status: true, keptNote: true } })).toEqual([
            { status: AdminOverrideStatus.KEPT_OVER_FEED, keptNote: 'The official scoresheet.' }, { status: AdminOverrideStatus.KEPT_OVER_FEED, keptNote: 'The official scoresheet.' },
          ]);
          expect(await getPrisma().providerSyncFinding.count({ where: { adminOverrideId: { in: correctionIds }, status: ProviderSyncFindingStatus.OPEN } })).toBe(0);
          expect(await queuedResettles()).toEqual(before);
          expect(await scoreSyncsAsked(event.id)).toBe(0);
          expect(await openCorrections(sideResultId)).toBe(0);
        });

        it.each(['removal', 'keep'] as const)('refuses a %s together 409 ADMIN_OVERRIDE_ROW_CHANGED once the feed has come to agree with one of the values the read named, and changes nothing', async (action) => {
          const { event, externalId, teamId, sideResultId, correctionIds, readRow, together, pointsOf } = await sideWithTwoCorrections();
          await syncItsLeague(event.sportLeagueId);
          const offered = action === 'removal' ? ProviderSyncFindingAction.REMOVE_OVERRIDE : ProviderSyncFindingAction.KEEP_OVERRIDE;
          const named = zAdminOverrideSubjectRowResponse.parse((await readRow()).json()).together.find((each) => each.action === offered)?.adminOverrideIds;
          expect(named).toEqual(correctionIds);
          // Between the read and the action, the feed sends the admin's final: that correction closes as agreed.
          await publish(externalId, [{ ...finalWith(teamId, quartersOf(FEED_FINAL)), homeScore: 26 }]);
          await drainBackgroundJobs();
          const pointsBefore = await pointsOf(HOME_SIDE);

          const refused = await together(action, expectDefined(named, 'the named set'), action === 'keep' ? 'The official scoresheet.' : undefined);

          expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([409, 'ADMIN_OVERRIDE_ROW_CHANGED']);
          expect(await openCorrections(sideResultId)).toBe(1);
          expect(await getPrisma().adminOverride.count({ where: { id: { in: correctionIds }, status: AdminOverrideStatus.KEPT_OVER_FEED } })).toBe(0);
          expect(await pointsOf(HOME_SIDE)).toEqual(pointsBefore);
          expect(await scoreSyncsAsked(event.id)).toBe(0);
        });

        it('answers 404 ADMIN_OVERRIDE_ROW_NOT_FOUND for a row with nothing to act on, and 400 for a kind of row that is not one', async () => {
          const admin = await createTestUser({ isRootAdmin: true });
          const missing = await getApp().inject({ method: 'GET', url: `/api/v1/admin-overrides/subjects/${AdminOverrideSubject.GAME_SIDE}/${randomUUID()}`, headers: admin.headers });
          const notAKind = await getApp().inject({ method: 'GET', url: `/api/v1/admin-overrides/subjects/CONTEST/${randomUUID()}`, headers: admin.headers });

          expect([missing.statusCode, missing.json<{ error: { code: string } }>().error.code]).toEqual([404, 'ADMIN_OVERRIDE_ROW_NOT_FOUND']);
          expect(notAKind.statusCode).toBe(400);
        });
      });

      it('offers no Remove for a correction on an event past its sync window that holds no feed set, and refuses one 409 ADMIN_OVERRIDE_ACTION_NOT_OFFERED, changing nothing (#3502)', async () => {
        const { event, admin, enter, pointsOf, overrides } = await gameInPlay({ periodScores: quartersOf(FEED_ONE) });
        expect((await enter(HOME_SIDE, [7])).statusCode).toBe(200);
        await syncItsLeague(event.sportLeagueId);
        await pastItsSyncWindow(event.id);
        const overrideId = await onlyOverride(event.id, HOME_SIDE, AdminOverrideStatus.OPEN);

        const offered = (await read(admin, overrideId)).actions.map((each) => each.action);
        const removal = await act(admin, overrideId, 'removal');

        expect(offered).not.toContain(ProviderSyncFindingAction.REMOVE_OVERRIDE);
        expect([removal.statusCode, removal.json<{ error: { code: string } }>().error.code]).toEqual([409, 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED']);
        expect(await pointsOf(HOME_SIDE)).toEqual([7]);
        expect(await overrides()).toEqual([standing(HOME_SIDE, 'CORRECTION')]);
        expect(await scoreSyncsAsked(event.id)).toBe(0);
      });

      it('removes a fill on a Game whose squares contest settled with the automatic Re-settle its read named, counted as the slot\'s Re-settle preview counts, and answers that Re-settle queued at the waiting job\'s run time', async () => {
        const { event, externalId, teamId, matches, admin, enterThreeQuarters } = await gameInPlay();
        await drawnSquaresOnGameOne(event.id, matches);
        // The feed sends no quarters, so the admin's three are a fill on each side, and the final's score makes the fourth.
        await enterThreeQuarters();
        await publish(externalId, [{ providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 30, awayScore: 27 }]);
        await drainBackgroundJobs();
        const overrideId = await onlyOverride(event.id, HOME_SIDE, AdminOverrideStatus.OPEN);
        const seasonSlotId = await slotOfGameOne(event.id, matches);
        const before = await read(admin, overrideId);
        const preview = await getApp().inject({ method: 'GET', url: `/api/v1/events/${event.id}/slots/${seasonSlotId}/resettle`, headers: admin.headers });

        const removal = await act(admin, overrideId, 'removal');

        const offered = consequenceOf(before, ProviderSyncFindingAction.REMOVE_OVERRIDE);
        expect(offered).toEqual({
          action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.CLEARS_VALUE, contestCount: null,
          automaticResettle: { seasonSlotId, resettles: { contests: 1, leagues: 1 } },
        });
        expect(preview.json<SlotResettlePreviewResponse>().consequence).toMatchObject({ resettles: { contests: 1, leagues: 1 } });
        expect(removal.statusCode).toBe(200);
        const answer = removal.json<AdminOverrideActionResponse>();
        expect(answer.consequence).toEqual(offered);
        const queued = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, status: 'QUEUED' }, select: { runAt: true, payload: true } });
        expect(queued).toEqual([{ runAt: new Date(expectDefined(answer.resettleQueued).dueAt), payload: expect.objectContaining({ seasonSlotId }) }]);
        expect(answer.resettleQueued).toEqual({ seasonSlotId, dueAt: expect.any(String) });
      });

      it('refuses a removal its read offered before the championship year began to close with 409 CHAMPIONSHIP_YEAR_CLOSED, changing nothing and queueing no Re-settle', async () => {
        const { event, externalId, teamId, matches, admin, enterThreeQuarters, overrides } = await gameInPlay();
        await drawnSquaresOnGameOne(event.id, matches);
        await enterThreeQuarters();
        await publish(externalId, [{ providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 30, awayScore: 27 }]);
        await drainBackgroundJobs();
        const overrideId = await onlyOverride(event.id, HOME_SIDE, AdminOverrideStatus.OPEN);
        const offered = (await read(admin, overrideId)).actions.map((each) => each.action);
        const before = await overrides();
        await beginClosingYearOf(getPrisma(), event.id);

        const removal = await act(admin, overrideId, 'removal');

        expect(offered).toContain(ProviderSyncFindingAction.REMOVE_OVERRIDE);
        expect([removal.statusCode, removal.json<{ error: { code: string } }>().error.code]).toEqual([409, 'CHAMPIONSHIP_YEAR_CLOSED']);
        expect(await overrides()).toEqual(before);
        expect(await getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS } })).toBe(0);
      });

      it('offers no change of a value once its championship year has begun to close, on the override\'s read and its Findings row alike, and refuses one with 409 CHAMPIONSHIP_YEAR_CLOSED, changing nothing', async () => {
        const { event, externalId, teamId, matches, admin, enterThreeQuarters, overrides } = await gameInPlay({ periodScores: quartersOf(FEED_ONE) });
        await drawnSquaresOnGameOne(event.id, matches);
        await enterThreeQuarters();
        const overrideId = await onlyOverride(event.id, HOME_SIDE, AdminOverrideStatus.OPEN);
        await publish(externalId, [finalWith(teamId, quartersOf([[3, 4], [7, 6], [14, 7], [6, 10]]))]);
        await drainBackgroundJobs();
        await beginClosingYearOf(getPrisma(), event.id);
        const before = await overrides();

        const closed = await read(admin, overrideId);
        const row = expectDefined(syncFindingsIn((await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/findings/', headers: admin.headers })).json<FindingsListResponse>())
          .find((finding) => finding.adminOverride?.id === overrideId && finding.kind === ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE), 'the correction\'s finding');
        const removal = await act(admin, overrideId, 'removal');

        expect(closed.yearClosed).toBe(true);
        expect(closed.actions.map((each) => each.action)).toEqual([ProviderSyncFindingAction.KEEP_OVERRIDE]);
        expect(row.actions).toEqual(closed.actions.map((each) => each.action));
        expect([removal.statusCode, removal.json<{ error: { code: string } }>().error.code]).toEqual([409, 'CHAMPIONSHIP_YEAR_CLOSED']);
        expect(await overrides()).toEqual(before);
      });

      it('answers a side\'s line entered on a Game whose squares contest settled with the automatic Re-settle it is followed by, and that Re-settle queued at the waiting job\'s run time (#3284)', async () => {
        const { event, externalId, teamId, matches, enter } = await gameInPlay();
        await drawnSquaresOnGameOne(event.id, matches);
        await publish(externalId, [finalWith(teamId, quartersOf([[3, 4], [7, 6], [14, 7], [6, 10]]))]);
        await drainBackgroundJobs();
        const seasonSlotId = await slotOfGameOne(event.id, matches);

        const entered = await enter(HOME_SIDE, ADMIN_HOME);

        expect(entered.statusCode).toBe(200);
        const { entry } = zSaveGameSideLineResponse.parse(entered.json());
        expect(entry.automaticResettle).toEqual({ seasonSlotId, resettles: { contests: 1, leagues: 1 } });
        const queued = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, status: 'QUEUED' }, select: { runAt: true, payload: true } });
        expect(queued).toEqual([{ runAt: new Date(expectDefined(entry.resettleQueued).dueAt), payload: expect.objectContaining({ seasonSlotId }) }]);
      });

      it('takes a side\'s line on a settled Game of an event past its correction window, which bounds only the feed, answered with the automatic Re-settle it is followed by (#3798)', async () => {
        const { event, externalId, teamId, matches, enter } = await gameInPlay();
        await drawnSquaresOnGameOne(event.id, matches);
        await publish(externalId, [finalWith(teamId, quartersOf([[3, 4], [7, 6], [14, 7], [6, 10]]))]);
        await drainBackgroundJobs();
        const seasonSlotId = await slotOfGameOne(event.id, matches);
        await pastItsSyncWindow(event.id);

        const entered = await enter(HOME_SIDE, ADMIN_HOME);

        expect(entered.statusCode).toBe(200);
        const { entry } = zSaveGameSideLineResponse.parse(entered.json());
        expect(entry.automaticResettle).toEqual({ seasonSlotId, resettles: { contests: 1, leagues: 1 } });
        expect(await getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, status: 'QUEUED' } })).toBe(1);
      });

      it('refuses a side\'s line on an event past its correction window once its championship year has begun to close with 409 CHAMPIONSHIP_YEAR_CLOSED, the limit on a root admin\'s correction, writing nothing (#3798)', async () => {
        const { event, externalId, teamId, matches, enter, pointsOf, overrides } = await gameInPlay();
        await drawnSquaresOnGameOne(event.id, matches);
        await publish(externalId, [finalWith(teamId, quartersOf([[3, 4], [7, 6], [14, 7], [6, 10]]))]);
        await drainBackgroundJobs();
        await pastItsSyncWindow(event.id);
        await beginClosingYearOf(getPrisma(), event.id);
        const pointsBefore = await pointsOf(HOME_SIDE);

        const refused = await enter(HOME_SIDE, ADMIN_HOME);

        expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([409, 'CHAMPIONSHIP_YEAR_CLOSED']);
        expect(await pointsOf(HOME_SIDE)).toEqual(pointsBefore);
        expect(await overrides()).toEqual([]);
      });

      it('refuses a side\'s line on a settled Game once its championship year has begun to close with 409 CHAMPIONSHIP_YEAR_CLOSED, as removing an override is, writing nothing (#3284)', async () => {
        const { event, externalId, teamId, matches, enter, pointsOf, overrides } = await gameInPlay();
        await drawnSquaresOnGameOne(event.id, matches);
        await publish(externalId, [finalWith(teamId, quartersOf([[3, 4], [7, 6], [14, 7], [6, 10]]))]);
        await drainBackgroundJobs();
        await beginClosingYearOf(getPrisma(), event.id);
        const pointsBefore = await pointsOf(HOME_SIDE);

        const refused = await enter(HOME_SIDE, ADMIN_HOME);

        expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([409, 'CHAMPIONSHIP_YEAR_CLOSED']);
        expect(await pointsOf(HOME_SIDE)).toEqual(pointsBefore);
        expect(await overrides()).toEqual([]);
      });

      it('puts a replaced fill back on a Game whose squares contest settled with the automatic Re-settle its read named, and answers that Re-settle queued at the waiting job\'s run time, after the correction\'s quiet window', async () => {
        const { event, externalId, teamId, matches, admin, enterThreeQuarters } = await gameInPlay();
        await drawnSquaresOnGameOne(event.id, matches);
        await enterThreeQuarters();
        await publish(externalId, [finalWith(teamId, quartersOf([[3, 4], [7, 6], [14, 7], [6, 10]]))]);
        await drainBackgroundJobs();
        const overrideId = await onlyOverride(event.id, HOME_SIDE, AdminOverrideStatus.CLOSED);
        const seasonSlotId = await slotOfGameOne(event.id, matches);
        const before = await read(admin, overrideId);
        const at = Date.now();

        const putBack = await act(admin, overrideId, 'put-back', 'The feed has the wrong quarters.');

        const offered = consequenceOf(before, ProviderSyncFindingAction.PUT_VALUE_BACK);
        expect(offered).toMatchObject({ automaticResettle: { seasonSlotId, resettles: { contests: 1, leagues: 1 } } });
        expect(putBack.statusCode).toBe(200);
        const answer = putBack.json<AdminOverrideActionResponse>();
        expect(answer.consequence).toEqual(offered);
        const queued = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, status: 'QUEUED' }, select: { runAt: true, payload: true } });
        expect(queued).toEqual([{ runAt: new Date(expectDefined(answer.resettleQueued).dueAt), payload: expect.objectContaining({ seasonSlotId }) }]);
        expect(answer.resettleQueued).toEqual({ seasonSlotId, dueAt: expect.any(String) });
        // The correction's quiet window: due half an hour after the write.
        expect(new Date(expectDefined(answer.resettleQueued).dueAt).getTime() - at).toBeGreaterThanOrEqual(29 * 60_000);
      });

      it('raises the settled slot\'s correction for a root admin when an admin corrects a period score on a Game whose squares contest has settled, and raises nothing before the correction', async () => {
        const { event, externalId, teamId, matches, enter, enterThreeQuarters } = await gameInPlay({ periodScores: quartersOf(FEED_ONE) });
        const contestId = await drawnSquaresOnGameOne(event.id, matches);
        await enterThreeQuarters();
        await publish(externalId, [finalWith(teamId, quartersOf([[3, 4], [7, 6], [14, 7], [6, 10]]))]);
        await drainBackgroundJobs();
        const corrections = () => getPrisma().providerSyncFinding.findMany({
          where: { sportEventId: event.id, kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT },
          select: { status: true, seasonSlotId: true },
        });
        const settled = [await squaresOutcome(contestId), await corrections()];

        const corrected = await enter(HOME_SIDE, [6, 3, 14], 'The scoreboard had the first quarter wrong.');

        expect(settled).toEqual([expect.objectContaining({ status: ContestStatus.COMPLETED }), []]);
        expect(corrected.statusCode).toBe(200);
        const [first] = await viewsOf(matches, event.id);
        const gameOneSlot = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: expectDefined(first, 'the first match').id, gameNumber: 1 }, select: { eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } });
        expect(await corrections()).toEqual([{ status: ProviderSyncFindingStatus.OPEN, seasonSlotId: gameOneSlot.eventSlot.sportLeagueSeasonCompetitionSlotId }]);
      });

      it('reads a held correction, its two actions each with its consequence, in a fixed set of statements: the override with who entered it, and its event\'s bracket once for both the value and whether a change settles again', async () => {
        const { event, admin, live, enter } = await gameInPlay({ periodScores: quartersOf(FEED_ONE) });
        expect((await enter(HOME_SIDE, [7])).statusCode).toBe(200);
        await live(quartersOf(FEED_ONE));
        const overrideId = await onlyOverride(event.id, HOME_SIDE, AdminOverrideStatus.OPEN);
        await syncItsLeague(event.sportLeagueId);

        await expectFixedQueries({
          route: 'GET /api/v1/admin-overrides/{overrideId}',
          fixedBy: 'the actions an override offers, each a member of the finding action enum',
          call: () => getApp().inject({ method: 'GET', url: `/api/v1/admin-overrides/${overrideId}`, headers: admin.headers }),
          rowsShown: (response) => response.json<AdminOverrideResponse>().adminOverride.actions.length,
          // Two of them how a removal brings the feed's value back (#3502): the event's sync state, and
          // the feed scope Sync now's check reads the provider and the event's id there by, each one joined statement.
          // Two more whether the event's championship year still takes a change (#4017): what the override offers, and whether Sync now runs.
          statements: 19,
        });
      });

      it('answers 404 ADMIN_OVERRIDE_NOT_FOUND for no such override, and refuses a member', async () => {
        const { admin } = await gameInPlay();
        const member = await createTestUser();
        const missing = '00000000-0000-4000-8000-000000000000';

        const [unknown, forbidden] = [await act(admin, missing, 'removal'), await getApp().inject({ method: 'GET', url: `/api/v1/admin-overrides/${missing}`, headers: member.headers })];

        expect([unknown.statusCode, unknown.json<{ error: { code: string } }>().error.code, forbidden.statusCode]).toEqual([404, 'ADMIN_OVERRIDE_NOT_FOUND', 403]);
      });

      it('keeps the override standing and the periods as entered when resolving its finding fails, since a removal is one unit of work', async () => {
        const { event, admin, live, enter, pointsOf, overrides } = await gameInPlay({ periodScores: quartersOf(FEED_ONE) });
        expect((await enter(HOME_SIDE, [7])).statusCode).toBe(200);
        await live(quartersOf(FEED_ONE));
        const overrideId = await onlyOverride(event.id, HOME_SIDE, AdminOverrideStatus.OPEN);
        await syncItsLeague(event.sportLeagueId);

        const response = await whileTableRefuses(getPrisma(), 'provider_sync_findings', 'UPDATE', () => act(admin, overrideId, 'removal'));

        expect(response.statusCode).toBe(500);
        expect(await pointsOf(HOME_SIDE)).toEqual([7]);
        expect(await overrides()).toEqual([standing(HOME_SIDE, 'CORRECTION', [3])]);
      });
    });

    it('keeps neither a root admin\'s quarter nor its override when opening the override fails, since the entry is one unit of work', async () => {
      const { event, enter, overrides } = await gameInPlay();
      const before = await periodsOfGameOne(event.id);

      const response = await whileTableRefuses(getPrisma(), 'admin_overrides', 'INSERT', () => enter(HOME_SIDE, [9]));

      expect(response.statusCode).toBe(500);
      expect(await periodsOfGameOne(event.id)).toEqual(before);
      expect(await overrides()).toEqual([]);
    });

    describe('a root admin\'s side\'s line with a final score on a synced game (#3284)', () => {
      const NOTE = 'The official scoresheet.';
      /** Duke's line of Game 1, with the note. */
      const lineOf = (admin: { headers: Record<string, string> }, eventId: string, gameId: string, body: Parameters<typeof sideLineBody>[0]) => getApp().inject({
        method: 'PUT', url: `/api/v1/events/${eventId}/games/${gameId}/sides/${String(HOME_SIDE)}/line`, headers: admin.headers, payload: sideLineBody({ note: NOTE, ...body }),
      });
      /** Each of Duke's overrides, oldest first: fact, kind, status, why it closed, and the feed's value held out. */
      const sideOverrides = async (eventId: string) => (await getPrisma().adminOverride.findMany({
        where: { sideResult: { game: { sportEventId: eventId }, side: { sideNumber: HOME_SIDE } } },
        select: { fact: true, kind: true, status: true, closeReason: true, heldFeedValue: true, note: true },
        orderBy: [{ enteredAt: 'asc' }, { fact: 'asc' }],
      })).map((row) => [row.fact, row.kind, row.status, row.closeReason, row.heldFeedValue, row.note] as const);
      /** Duke's stored score in Game 1, and the match's stored winner and status. */
      const dukeScore = async (eventId: string) => {
        const side = await getPrisma().sportEventRoundMatchGameSideResult.findFirstOrThrow({ where: { game: { sportEventId: eventId, gameNumber: 1, match: { matchNumber: 1 } }, side: { sideNumber: HOME_SIDE } }, select: { score: true } });
        return side.score;
      };
      const sideFindings = async (eventId: string) => (await getPrisma().providerSyncFinding.findMany({
        where: { sportEventId: eventId, adminOverride: { fact: AdminOverrideFact.GAME_SIDE_SCORE } },
        select: { kind: true, status: true },
      })).map((row) => [row.kind, row.status] as const);

      it('saves a side\'s periods and final in one request with one note, opening one override per value; a line repeating a value the side holds is refused whole', async () => {
        const { event, admin, gameOneId, pointsOf } = await gameInPlay();

        const saved = await lineOf(admin, event.id, gameOneId, { periods: [7], final: { score: 9 } });
        const repeated = await lineOf(admin, event.id, gameOneId, { periods: [8], final: { score: 9 } });

        expect(saved.statusCode).toBe(200);
        expect([repeated.statusCode, repeated.json<{ error: { code: string } }>().error.code]).toEqual([409, 'ADMIN_OVERRIDE_SAME_AS_FEED']);
        expect([await pointsOf(HOME_SIDE), await dukeScore(event.id)]).toEqual([[7], 9]);
        // The feed stated a score of 0 while the game was played, so the final is a correction; it sent no periods, so they are a fill.
        expect(await sideOverrides(event.id)).toEqual([
          [AdminOverrideFact.GAME_PERIOD_SCORES, 'FILL', 'OPEN', null, null, NOTE],
          [AdminOverrideFact.GAME_SIDE_SCORE, 'CORRECTION', 'OPEN', null, null, NOTE],
        ]);
      });

      it('keeps a corrected final over the feed\'s final, decides the match by it, holds the feed\'s out and flags it, and raises no period finding when the feed\'s quarters fit the feed\'s own final', async () => {
        const { event, externalId, teamId, admin, gameOneId } = await gameInPlay();
        expect((await lineOf(admin, event.id, gameOneId, { final: { score: 26 } })).statusCode).toBe(200);

        await publish(externalId, [finalWith(teamId, quartersOf(QUARTERS))]);

        const match = await getPrisma().sportEventRoundMatch.findFirstOrThrow({ where: { sportEventId: event.id, matchNumber: 1 }, select: { status: true, sides: { select: { sideNumber: true, outcome: true }, orderBy: { sideNumber: 'asc' } } } });
        expect(await dukeScore(event.id)).toBe(26);
        // Houston's fed 27 beats Duke's corrected 26: the match is decided on the values that stand.
        expect(match).toEqual({ status: MatchStatus.COMPLETED, sides: [{ sideNumber: AWAY_SIDE, outcome: 'WON' }, { sideNumber: HOME_SIDE, outcome: 'LOST' }] });
        expect((await sideOverrides(event.id)).map(([fact, kind, status, , held]) => [fact, kind, status, held])).toEqual([[AdminOverrideFact.GAME_SIDE_SCORE, 'CORRECTION', 'OPEN', { score: 30, shootoutScore: null }]]);
        expect(await sideFindings(event.id)).toEqual([[ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingStatus.OPEN]]);
        await expect(disagreeFindings(event.id)).resolves.toEqual([]);
      });

      it('refuses re-entering, over a corrected final, the feed\'s final it holds out with 409 ADMIN_OVERRIDE_REMOVE_TO_RESTORE, leaving the correction standing and the admin\'s final in place: the way back is Remove (#3510)', async () => {
        const { event, externalId, teamId, admin, gameOneId } = await gameInPlay();
        expect((await lineOf(admin, event.id, gameOneId, { final: { score: 26 } })).statusCode).toBe(200);
        await publish(externalId, [finalWith(teamId, quartersOf(QUARTERS))]);

        const back = await lineOf(admin, event.id, gameOneId, { final: { score: 30 } });

        expect([back.statusCode, back.json<{ error: { code: string } }>().error.code]).toEqual([409, 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE']);
        expect(await dukeScore(event.id)).toBe(26);
        expect((await sideOverrides(event.id)).map(([fact, kind, status, , held]) => [fact, kind, status, held])).toEqual([[AdminOverrideFact.GAME_SIDE_SCORE, 'CORRECTION', 'OPEN', { score: 30, shootoutScore: null }]]);
      });

      it('closes a corrected final as agreed, and resolves its finding, once the feed sends the admin\'s final', async () => {
        const { event, externalId, teamId, admin, gameOneId } = await gameInPlay();
        expect((await lineOf(admin, event.id, gameOneId, { final: { score: 30 } })).statusCode).toBe(200);

        await publish(externalId, [{ ...finalWith(teamId, quartersOf(QUARTERS)), homeScore: 31 }]);
        await publish(externalId, [finalWith(teamId, quartersOf(QUARTERS))]);

        expect(await dukeScore(event.id)).toBe(30);
        expect((await sideOverrides(event.id)).map(([fact, kind, status, reason]) => [fact, kind, status, reason])).toEqual([[AdminOverrideFact.GAME_SIDE_SCORE, 'CORRECTION', 'CLOSED', 'FEED_AGREED']]);
        expect(await sideFindings(event.id)).toEqual([[ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingStatus.RESOLVED]]);
      });

      it('refuses a final on a Game not yet under way with 409 GAME_NOT_UNDER_WAY, writing nothing', async () => {
        const { event } = await quartersBracket();
        const { id: gameId } = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: event.id, gameNumber: 1, match: { matchNumber: 1 } }, select: { id: true } });
        const admin = await createTestUser({ isRootAdmin: true });

        const response = await lineOf(admin, event.id, gameId, { final: { score: 3 } });

        expect([response.statusCode, response.json<{ error: { code: string } }>().error.code]).toEqual([409, 'GAME_NOT_UNDER_WAY']);
        expect(await getPrisma().adminOverride.count({ where: { sideResult: { game: { id: gameId } } } })).toBe(0);
      });
    });
  });

  it('pays a fixed set of statements for a batch of finals\' quarters that fit, however many Games: one write of the periods and one finding close, beside the one read of the standing overrides every batch makes', async () => {
    const finals = (teamId: (name: string) => string, periods: boolean): GameScoreUpdate[] => [
      { ...finalWith(teamId, quartersOf(QUARTERS)), ...(periods ? {} : { periodScores: undefined }) },
      { providerGameId: 'g2', homeTeamExternalId: teamId('Auburn'), awayTeamExternalId: teamId('Florida'), state: ProviderGameState.FINAL, homeScore: 21, awayScore: 20, ...(periods ? { periodScores: quartersOf([[7, 0], [7, 10], [0, 7], [7, 3]]) } : {}) },
    ];

    const without = await quartersBracket();
    const base = await recordStatements(() => publish(without.externalId, finals(without.teamId, false), { sportEventId: without.event.id }));
    // Provider game ids are the provider's own: the second bracket takes them over.
    await unmapGames(without.event.id);
    const withQuarters = await quartersBracket();
    const added = await recordStatements(() => publish(withQuarters.externalId, finals(withQuarters.teamId, true), { sportEventId: withQuarters.event.id }));

    const baseCounts = new Map(statementCounts(base.statements));
    const extra = statementCounts(added.statements)
      .map(([statement, count]) => [statement, count - (baseCounts.get(statement) ?? 0)] as const)
      .filter(([, count]) => count !== 0);
    // Pinned: both Games' periods written together (their side results read once for their ids, one
    // delete, one insert), and the agreeing Games' PERIOD_SCORES_DISAGREE findings closed in one
    // statement, under the Provider row the sync read with no read of its own (#3406). The batch's
    // standing overrides are read once with periods or without: a final's side scores are a
    // correctable fact too (#3284).
    expect(extra).toEqual([
      ['DELETE sport_event_round_match_game_side_result_period_scores', 1],
      ['INSERT sport_event_round_match_game_side_result_period_scores', 1],
      ['SELECT sport_event_round_match_game_side_results', 1],
      ['SELECT sport_event_round_match_sides', 1],
      ['UPDATE provider_sync_findings', 1],
    ]);
  });

  it('raises RESULT_CHANGED_AFTER_SETTLEMENT when a final\'s quarters change after its slot completed, storing the feed\'s new quarters and leaving its settled squares winners frozen', async () => {
    const { event, externalId, teamId, matches } = await quartersBracket();
    const contestId = await drawnSquaresOnGameOne(event.id, matches);
    await publish(externalId, [finalWith(teamId, quartersOf(QUARTERS))]);
    await drainBackgroundJobs();
    const prisma = getPrisma();
    const slots = await prisma.sportEventSlot.findMany({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    await setSlotStatusByHand(prisma, slots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId), SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);

    // The feed moves a Duke field goal from the third quarter to the fourth; the score stands.
    await publish(externalId, [finalWith(teamId, quartersOf([[7, 0], [3, 10], [11, 7], [9, 10]]))]);
    await drainBackgroundJobs();

    await expect(squaresOutcome(contestId)).resolves.toEqual({ status: ContestStatus.COMPLETED, winners: QUARTER_WINNERS });
    const findings = await prisma.providerSyncFinding.findMany({ where: { sportEventId: event.id, kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT }, select: { status: true } });
    expect(findings).toEqual([{ status: ProviderSyncFindingStatus.OPEN }]);
    expect((await periodsOfGameOne(event.id)).filter(([sideNumber]) => sideNumber === HOME_SIDE).map(([, , , points]) => points)).toEqual([7, 3, 11, 9]);
  });

  it('queues the automatic Re-settle of a completed slot, started by no user, when the feed corrects a settled final\'s score inside its correction window', async () => {
    const { event, externalId, teamId, matches } = await quartersBracket();
    await drawnSquaresOnGameOne(event.id, matches);
    await publish(externalId, [finalWith(teamId, quartersOf(QUARTERS))]);
    await drainBackgroundJobs();
    const prisma = getPrisma();
    const seasonSlotId = expectDefined((await matches.findResultsBySportEvent(event.id)).at(0), 'the match').slot.seasonSlotId;
    await setSlotStatusByHand(prisma, [seasonSlotId], SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);

    // The feed corrects Duke's last quarter: 30-27 becomes 33-27, the winner unchanged.
    await publish(externalId, [{ ...finalWith(teamId, quartersOf([[7, 0], [3, 10], [14, 7], [9, 10]])), homeScore: 33 }]);
    await drainBackgroundJobs();

    await expect(prisma.backgroundJob.findMany({ where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS }, select: { status: true, startedByUserId: true, payload: true } }))
      .resolves.toEqual([{ status: BackgroundJobStatus.QUEUED, startedByUserId: null, payload: expect.objectContaining({ of: 'CORRECTION', seasonSlotId }) }]);
  });

  describe('SETTLE_GAME_CONTESTS job', () => {
    it('[run-twice] queued again for a Game whose squares contest settled, it queues no second contest job and settles nothing more', async () => {
      const { event, externalId, teamId, matches } = await quartersBracket();
      const contestId = await drawnSquaresOnGameOne(event.id, matches);
      await publish(externalId, [finalWith(teamId, quartersOf(QUARTERS))]);
      await drainBackgroundJobs();
      await expect(squaresOutcome(contestId)).resolves.toEqual({ status: ContestStatus.COMPLETED, winners: QUARTER_WINNERS });

      await expectJobQueuedAgainWritesNothing(BackgroundJobType.SETTLE_GAME_CONTESTS, {});
    });
  });

  describe('SETTLE_GAME_CONTEST job', () => {
    it('[run-twice] queued again for a squares contest it settled, it writes no second winner and sends no second results email', async () => {
      const { event, externalId, teamId, matches } = await quartersBracket();
      const contestId = await drawnSquaresOnGameOne(event.id, matches);
      await publish(externalId, [finalWith(teamId, quartersOf(QUARTERS))]);
      await drainBackgroundJobs();

      await expectJobQueuedAgainWritesNothing(BackgroundJobType.SETTLE_GAME_CONTEST, {});
      await expect(squaresOutcome(contestId)).resolves.toEqual({ status: ContestStatus.COMPLETED, winners: QUARTER_WINNERS });
    });
  });
});

describe('SportEventRoundMatchGameRepository notifications and provider ids', () => {
  /** The bracket's two semifinal Games, g1's and g2's. */
  async function semifinalGames() {
    const { event } = await linkedBracket();
    const games = await gamesOf(event.id);
    const gameOf = (providerGameId: string) => expectDefined(games.find((game) => game.providerGameId === providerGameId), providerGameId).id;
    return { event, g1: gameOf('g1'), g2: gameOf('g2') };
  }

  it('findGamesHeldElsewhere reads the Game and event that hold a provider id in the asking event\'s league, leaving out the Game the same id names in another league and the event\'s own', async () => {
    const { event, g1, g2 } = await semifinalGames();
    await linkedBracket(Sport.BASKETBALL, `Other id league ${randomUUID()}`);
    const asking = await linkedBracket(undefined, undefined, undefined, false);
    const games = integrationOwners().events.sportEventRoundMatchGames;

    const elsewhere = await games.findGamesHeldElsewhere(asking.event.id, ProviderCode.BALLDONTLIE, ['g1', 'g2', 'nobody']);

    expect([...elsewhere].sort((left, right) => left.providerGameId.localeCompare(right.providerGameId))).toEqual([
      { providerGameId: 'g1', sportEventRoundMatchGameId: g1, sportEventId: event.id },
      { providerGameId: 'g2', sportEventRoundMatchGameId: g2, sportEventId: event.id },
    ]);
    await expect(games.findGamesHeldElsewhere(event.id, ProviderCode.BALLDONTLIE, ['g1'])).resolves.toEqual([]);
    await expect(games.findGamesHeldElsewhere(asking.event.id, ProviderCode.BALLDONTLIE, [])).resolves.toEqual([]);
  });

  it('findNotifiedGames reads the Games a provider id names, each with its event, under the provider league a webhook names, and none under another provider league', async () => {
    const { event, g1 } = await semifinalGames();
    const { providerLeague } = await getPrisma().sportLeagueProviderMapping.findFirstOrThrow({
      where: { sportLeague: { sportEvents: { some: { id: event.id } } } },
      select: { providerLeague: { select: { code: true } } },
    });
    const games = integrationOwners().events.sportEventRoundMatchGames;

    const named = await games.findNotifiedGames(ProviderCode.BALLDONTLIE, providerLeague.code, 'g1');
    const elsewhere = await games.findNotifiedGames(ProviderCode.BALLDONTLIE, providerLeague.code === 'nfl' ? 'nba' : 'nfl', 'g1');

    expect(named).toContainEqual({ sportEventRoundMatchGameId: g1, sportEventId: event.id });
    expect(elsewhere.map((each) => each.sportEventRoundMatchGameId)).not.toContain(g1);
  });

  it('records a game\'s notification on the Games it names and leaves the event\'s other Games unmarked', async () => {
    const { event, g1, g2 } = await semifinalGames();
    const receivedAt = new Date('2027-04-03T23:00:00.000Z');

    await asWriteRouteCalls(integrationOwners().events.sportEventRoundMatchGames).recordProviderNotification([g1], receivedAt);

    const marked = await getPrisma().sportEventRoundMatchGame.findMany({ where: { sportEventId: event.id, id: { in: [g1, g2] } }, select: { id: true, lastProviderNotificationAt: true } });
    expect(new Map(marked.map((game) => [game.id, game.lastProviderNotificationAt]))).toEqual(new Map([[g1, receivedAt], [g2, null]]));
  });

  it('records an event\'s own notification on its Games in play and leaves a Game not yet due unmarked', async () => {
    const { event, g1, g2 } = await semifinalGames();
    const receivedAt = new Date('2027-04-03T23:00:00.000Z');
    await getPrisma().sportEventRoundMatchGame.update({ where: { id: g1 }, data: { status: MatchStatus.IN_PROGRESS } });
    await getPrisma().sportEventRoundMatchGame.update({ where: { id: g2 }, data: { status: MatchStatus.SCHEDULED, scheduledDate: new Date('2027-04-10T00:00:00.000Z'), scheduledDatePrecision: StartPrecision.DATE_TIME } });

    await asWriteRouteCalls(integrationOwners().events.sportEventRoundMatchGames).recordEventNotification([event.id], receivedAt);

    const marked = await getPrisma().sportEventRoundMatchGame.findMany({ where: { id: { in: [g1, g2] } }, select: { id: true, lastProviderNotificationAt: true } });
    expect(new Map(marked.map((game) => [game.id, game.lastProviderNotificationAt]))).toEqual(new Map([[g1, receivedAt], [g2, null]]));
  });

  it("records an event's own notification on a scheduled Game 1 by its Match's kickoff, not its own stale column: one whose Match kicked off is marked, one whose own column passed but Match is a week ahead is not (#2947)", async () => {
    const { event, g1, g2 } = await semifinalGames();
    const receivedAt = new Date('2027-04-03T23:00:00.000Z');
    const hourBefore = new Date(receivedAt.getTime() - 60 * 60 * 1000);
    const weekAhead = new Date(receivedAt.getTime() + 7 * 24 * 60 * 60 * 1000);
    const prisma = getPrisma();
    const games = await prisma.sportEventRoundMatchGame.findMany({ where: { id: { in: [g1, g2] } }, select: { id: true, gameNumber: true, sportEventRoundMatchId: true } });
    expect(games.map((game) => game.gameNumber)).toEqual([1, 1]);
    const matchOf = (id: string) => expectDefined(games.find((game) => game.id === id), id).sportEventRoundMatchId;
    const kickoffs = { [g1]: { match: hourBefore, own: weekAhead }, [g2]: { match: weekAhead, own: hourBefore } };
    for (const [gameId, kickoff] of Object.entries(kickoffs)) {
      await prisma.sportEventRoundMatch.update({ where: { id: matchOf(gameId) }, data: { scheduledDate: kickoff.match, scheduledDatePrecision: StartPrecision.DATE_TIME } });
      await prisma.sportEventRoundMatchGame.update({ where: { id: gameId }, data: { status: MatchStatus.SCHEDULED, scheduledDate: kickoff.own, scheduledDatePrecision: StartPrecision.DATE_TIME } });
    }

    await asWriteRouteCalls(integrationOwners().events.sportEventRoundMatchGames).recordEventNotification([event.id], receivedAt);

    const marked = await prisma.sportEventRoundMatchGame.findMany({ where: { id: { in: [g1, g2] } }, select: { id: true, lastProviderNotificationAt: true } });
    expect(new Map(marked.map((game) => [game.id, game.lastProviderNotificationAt]))).toEqual(new Map([[g1, receivedAt], [g2, null]]));
  });
});

describe('SYNC_EVENT_SCORES job', () => {
  it('[run-twice] a retry that reads the same scores writes no score, status, result or job again, only its own sync run', async () => {
    const { event, externalId, teamId, matches } = await linkedBracket(Sport.BASKETBALL, `Scores Twice League ${randomUUID().slice(0, 8)}`);
    const prisma = getPrisma();
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: event.sportLeagueId }, select: { id: true } });
    await selectSyncProvider(prisma, event.sportLeagueId, mapping.id);
    const games: GameScoreUpdate[] = [
      { providerGameId: 'g1', homeTeamExternalId: teamId('Houston'), awayTeamExternalId: teamId('Duke'), state: ProviderGameState.FINAL, homeScore: 67, awayScore: 70 },
      { providerGameId: 'g2', homeTeamExternalId: teamId('Auburn'), awayTeamExternalId: teamId('Florida'), state: ProviderGameState.IN_PROGRESS, homeScore: 40, awayScore: 38 },
    ];
    const provider = fakeSportDataProvider({ providerCode: PROVIDER, getLiveScores: jest.fn(async () => ({ category: 'GAME' as const, externalEventId: externalId, unreadGames: [], games })) });
    const eventSyncJobs = integrationEventSyncJobs(registryWith(provider), {
      onEventDetail: () => Promise.reject(new Error('a scores job loads no event detail')),
      onLiveScores: (result, scope) => publishResult(result, scope),
    }, { schedule: { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults('test')) }, findings: integrationSyncFindings() });
    const jobId = randomUUID();
    const run = (attempt: number) => fetchThenWrite(eventSyncJobs.fetchScores({ of: EventSyncOf.OWN_RUN, sportEventId: event.id }, { jobId, attempt, trigger: JobTrigger.SYSTEM }), integrationJobUnitOfWork());

    await run(1);
    const [first, second] = await viewsOf(matches, event.id);
    expect(first).toMatchObject({ status: MatchStatus.COMPLETED, homeScore: 70, awayScore: 67 });
    expect(second).toMatchObject({ status: MatchStatus.IN_PROGRESS, homeScore: 40, awayScore: 38 });

    await expectSecondRunWritesNothing(() => run(2), { addsOnly: SYNC_RUN_PER_TRY });
  });

  it('keeps no score, status or result when the run cannot be marked COMPLETED, the job\'s last write, and leaves the run FAILED so the next try writes them', async () => {
    const { event, externalId, teamId, matches } = await linkedBracket(Sport.BASKETBALL, `Scores Undone League ${randomUUID().slice(0, 8)}`);
    const prisma = getPrisma();
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: event.sportLeagueId }, select: { id: true } });
    await selectSyncProvider(prisma, event.sportLeagueId, mapping.id);
    const games: GameScoreUpdate[] = [
      { providerGameId: 'g1', homeTeamExternalId: teamId('Houston'), awayTeamExternalId: teamId('Duke'), state: ProviderGameState.FINAL, homeScore: 67, awayScore: 70 },
    ];
    const provider = fakeSportDataProvider({ providerCode: PROVIDER, getLiveScores: jest.fn(async () => ({ category: 'GAME' as const, externalEventId: externalId, unreadGames: [], games })) });
    const eventSyncJobs = integrationEventSyncJobs(registryWith(provider), {
      onEventDetail: () => Promise.reject(new Error('a scores job loads no event detail')),
      onLiveScores: (result, scope) => publishResult(result, scope),
    }, { schedule: { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults('test')) }, findings: integrationSyncFindings() });
    const jobId = randomUUID();
    const run = (attempt: number) => fetchThenWrite(eventSyncJobs.fetchScores({ of: EventSyncOf.OWN_RUN, sportEventId: event.id }, { jobId, attempt, trigger: JobTrigger.SYSTEM }), integrationJobUnitOfWork());
    const runStatuses = async () => (await prisma.providerSyncRun.findMany({ where: { sportEventId: event.id }, select: { status: true }, orderBy: { startedAt: 'asc' } })).map((each) => each.status);
    const before = await viewsOf(matches, event.id);

    await expect(whileTableRefuses(prisma, 'provider_sync_runs', 'UPDATE', () => run(1), 'NEW.status = \'COMPLETED\'')).rejects.toThrow('test refuses UPDATE on provider_sync_runs');

    expect(await viewsOf(matches, event.id)).toEqual(before);
    await expect(runStatuses()).resolves.toEqual([ProviderSyncRunStatus.FAILED]);

    await run(2);

    expect((await viewsOf(matches, event.id)).at(0)).toMatchObject({ status: MatchStatus.COMPLETED, homeScore: 70, awayScore: 67 });
    await expect(runStatuses()).resolves.toEqual([ProviderSyncRunStatus.FAILED, ProviderSyncRunStatus.COMPLETED]);
  });
});

describe('PrismaAdminOverrideRepository (#3281)', () => {
  const ENTERED_AT = new Date('2027-04-01T12:00:00.000Z');
  const HELD_AT = new Date('2027-04-02T12:00:00.000Z');
  const FEED_PERIODS = [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }];
  // A write runs as an admin's route; a read whose statements are counted runs bare, with no unit's own statements.
  const overrides = () => asWriteRouteCalls(integrationAdapters().adminOverrides);
  const overrideReads = () => integrationAdapters().adminOverrides;

  /** The two semifinal Games, each with its two side results, and a root admin. */
  async function gamesWithSides() {
    const { event } = await linkedBracket();
    const admin = (await createTestUser({ isRootAdmin: true })).user;
    const withSides = (await getPrisma().sportEventRoundMatchGame.findMany({
      where: { sportEventId: event.id, providerMappings: { some: {} } },
      select: { id: true, sideResults: { select: { id: true }, orderBy: { side: { sideNumber: 'asc' } } } },
      orderBy: { match: { matchNumber: 'asc' } },
    })).map((game) => ({ id: game.id, sideResultIds: game.sideResults.map((result) => result.id) }));
    const [first, second] = withSides;
    return { event, admin, first: expectDefined(first, 'first game'), second: expectDefined(second, 'second game') };
  }

  const kickoffOf = (gameId: string) => ({ fact: AdminOverrideFact.GAME_KICKOFF, subjectId: gameId }) as const;
  const periodsOf = (sideResultId: string) => ({ fact: AdminOverrideFact.GAME_PERIOD_SCORES, subjectId: sideResultId }) as const;
  const entryBy = (userId: string, subject: AdminOverrideKey, kind: AdminOverrideKind = AdminOverrideKind.CORRECTION) => ({ subject, kind, enteredByUserId: userId, enteredAt: ENTERED_AT, note: 'Scoring change announced by the league' });
  const rowOf = (id: string) => getPrisma().adminOverride.findUniqueOrThrow({ where: { id } });
  const applyEffects = (effects: readonly AdminOverrideSyncEffect[]) => asWriteRoute(() => integrationOwners().adminOverrides.syncEffects.applySyncEffects(effects, HELD_AT));

  it('reads one override by its id with its event, Game, side and what it held at close, standing or closed, and null for no such id', async () => {
    const { event, admin, first } = await gamesWithSides();
    const sideResultId = expectDefined(first.sideResultIds[1], 'side result');
    const opened = await overrides().open(entryBy(admin.id, periodsOf(sideResultId)));
    const standing = await overrides().find(opened.id);
    await overrides().closeByAdmin(opened.id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: HELD_AT, closedValue: FEED_PERIODS });

    expect(standing).toMatchObject({ id: opened.id, fact: AdminOverrideFact.GAME_PERIOD_SCORES, status: AdminOverrideStatus.OPEN, subjectId: sideResultId, where: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: event.id, gameId: first.id, sideNumber: 2 }, closeReason: null, closedValue: null });
    await expect(overrides().find(opened.id)).resolves.toMatchObject({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedValue: FEED_PERIODS });
    await expect(overrides().find(randomUUID())).resolves.toBeNull();
  });

  it('GET the match\'s results: each value with the feed or the admin who corrected it as its source, and why a value takes no entry, and refuses a match of another event, an unknown event and anyone but a root admin (#3284)', async () => {
    const { event, admin, first } = await gamesWithSides();
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const { sportEventRoundMatchId: matchId } = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: first.id }, select: { sportEventRoundMatchId: true } });
    const correction = await overrides().open(entryBy(admin.id, { fact: AdminOverrideFact.GAME_SIDE_SCORE, subjectId: expectDefined(first.sideResultIds[1]) }));
    const read = async (path: string, headers = rootAdmin.headers) => getApp().inject({ method: 'GET', url: `/api/v1/events/${path}`, headers });

    const response = await read(`${event.id}/matches/${matchId}/results`);

    expect(response.statusCode).toBe(200);
    const [game, ...otherGames] = zEventResultsResponse.parse(response.json()).games;
    expect(otherGames).toEqual([]);
    expect(game).toMatchObject({ gameId: first.id, gameNumber: 1 });
    // A bracket cannot lose a game, and it has no kickoff yet, so an admin may enter one.
    expect(expectDefined(game).values.map(({ fact, source, adminOverride, entryRefusal }) => ({ fact, source, adminOverride, entryRefusal }))).toEqual([
      { fact: 'GAME_KICKOFF', source: null, adminOverride: null, entryRefusal: null },
      { fact: 'GAME_STATUS', source: 'FEED', adminOverride: null, entryRefusal: 'MATCH_IN_BRACKET' },
    ]);
    const corrected = expectDefined(expectDefined(game).sides.find((side) => side.sideNumber === 2));
    expect(corrected.name).toBe('Duke');
    expect(expectDefined(corrected.values.find((value) => value.fact === 'GAME_SIDE_SCORE'))).toMatchObject({
      source: 'ADMIN', entryRefusal: 'GAME_NOT_UNDER_WAY',
      adminOverride: { id: correction.id, subject: 'GAME_SIDE', subjectId: first.sideResultIds[1], kind: 'CORRECTION', note: 'Scoring change announced by the league', enteredBy: { id: admin.id } },
    });

    const elsewhere = await linkedBracket(Sport.SOCCER);
    expect((await read(`${elsewhere.event.id}/matches/${matchId}/results`)).json()).toMatchObject({ error: { code: 'BRACKET_MATCH_NOT_FOUND' } });
    expect((await read(`${randomUUID()}/matches/${matchId}/results`)).json()).toMatchObject({ error: { code: 'EVENT_NOT_FOUND' } });
    expect((await read(`${event.id}/matches/${matchId}/results`, (await createTestUser()).headers)).statusCode).toBe(403);
  });

  it('GET the match\'s results: sends the same statements for a match of 2 games as for one of 20 (#3284)', async () => {
    const { headers } = await createTestUser({ isRootAdmin: true });
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}/matches/{matchId}/results',
      seed: async (games) => {
        const { event } = await linkedBracket(Sport.BASKETBALL, `Results League ${randomUUID().slice(0, 8)}`);
        const prisma = getPrisma();
        const place = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: event.id, gameNumber: 1 }, select: { sportEventId: true, sportEventRoundMatchId: true, sportEventSlotId: true } });
        await prisma.sportEventRoundMatchGame.createMany({ data: Array.from({ length: games - 1 }, (_, index) => ({ ...place, gameNumber: index + 2 })) });
        return { path: `${event.id}/matches/${place.sportEventRoundMatchId}/results` };
      },
      call: async ({ path }) => zEventResultsResponse.parse((await getApp().inject({ method: 'GET', url: `/api/v1/events/${path}`, headers })).json()),
      rowsShown: ({ games }) => games.length,
    });
  });

  it('answers the id of one side\'s result in the Game (findSideResultId), and null for a side number it has no result for and for no such Game', async () => {
    const { first, second } = await gamesWithSides();
    const games = integrationOwners().events.sportEventRoundMatchGames;

    expect(await Promise.all([games.findSideResultId(first.id, 1), games.findSideResultId(first.id, 2), games.findSideResultId(second.id, 1)])).toEqual([first.sideResultIds[0], first.sideResultIds[1], second.sideResultIds[0]]);
    await expect(games.findSideResultId(first.id, 9)).resolves.toBeNull();
    await expect(games.findSideResultId(randomUUID(), 1)).resolves.toBeNull();
  });

  it('[leaves-others] resolves the open findings of a kind about the overrides named (PrismaProviderSyncFindingRepository.resolveOpenOfOverrides), [by-sync] with no one named and [by-admin] in the admin\'s name, leaving another override\'s and another kind\'s open, and says whether an override has an open one (hasOpenOfOverride)', async () => {
    const { event, admin, first, second } = await gamesWithSides();
    const findings = asWriteRouteCalls(integrationOwners().ingestion.providerSyncFindings);
    const [bySync, byAdmin, other] = [
      await overrides().open(entryBy(admin.id, periodsOf(expectDefined(first.sideResultIds[0], 'side result')))),
      await overrides().open(entryBy(admin.id, periodsOf(expectDefined(first.sideResultIds[1], 'side result')))),
      await overrides().open(entryBy(admin.id, periodsOf(expectDefined(second.sideResultIds[0], 'side result')))),
    ];
    const raiseOf = (adminOverrideId: string, kind: ProviderSyncFindingKind) => ({
      kind, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: event.sportLeagueId, sportEventId: event.id, providerId: null, providerValue: null, providerValueName: null, adminOverrideId,
    });
    const disagrees = ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE;
    await findings.raise([raiseOf(bySync.id, disagrees), raiseOf(byAdmin.id, disagrees), raiseOf(other.id, disagrees), raiseOf(byAdmin.id, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)], ENTERED_AT);
    const openBefore = await findings.hasOpenOfOverride({ kind: disagrees, adminOverrideId: byAdmin.id });

    const counts = [
      await findings.resolveOpenOfOverrides({ kind: disagrees, adminOverrideIds: [bySync.id], resolvedByUserId: null }, HELD_AT),
      await findings.resolveOpenOfOverrides({ kind: disagrees, adminOverrideIds: [byAdmin.id], resolvedByUserId: admin.id }, HELD_AT),
      await findings.resolveOpenOfOverrides({ kind: disagrees, adminOverrideIds: [], resolvedByUserId: null }, HELD_AT),
    ];

    const rows = await getPrisma().providerSyncFinding.findMany({ where: { adminOverrideId: { in: [bySync.id, byAdmin.id, other.id] } }, select: { adminOverrideId: true, kind: true, status: true, statusChangedByUserId: true } });
    const stateOf = (adminOverrideId: string, kind: ProviderSyncFindingKind) => { const row = rows.find((each) => each.adminOverrideId === adminOverrideId && each.kind === kind); return [row?.status, row?.statusChangedByUserId]; };
    expect(counts).toEqual([1, 1, 0]);
    expect([stateOf(bySync.id, disagrees), stateOf(byAdmin.id, disagrees), stateOf(other.id, disagrees), stateOf(byAdmin.id, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)]).toEqual([
      ['RESOLVED', null], ['RESOLVED', admin.id], ['OPEN', null], ['OPEN', null],
    ]);
    expect([openBefore, await findings.hasOpenOfOverride({ kind: disagrees, adminOverrideId: byAdmin.id }), await findings.hasOpenOfOverride({ kind: ProviderSyncFindingKind.ADMIN_FILL_REPLACED, adminOverrideId: byAdmin.id })]).toEqual([true, false, true]);
  });

  it('keys each fact by the row its subject names (adminOverrideSubjectKeyOf), and the database refuses the fact under any other key (#3286, #3285, #3284)', async () => {
    const { event, first } = await gamesWithSides();
    const fieldRow = await getPrisma().sportEventParticipant.findFirstOrThrow({ where: { sportEventId: event.id, teamSportEventParticipantId: null }, select: { id: true, participantId: true } });
    const eventSlot = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true } });
    const valuation = await getPrisma().sportEventSlotParticipantValuation.create({ data: { sportEventId: event.id, sportEventSlotId: eventSlot.id, sportEventParticipantId: fieldRow.id }, select: { id: true } });
    // A box score stat row in the first Game, on its first side (#3284).
    const firstGame = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: first.id }, select: { sportEventRoundMatchId: true, match: { select: { sides: { select: { id: true }, orderBy: { sideNumber: 'asc' }, take: 1 } } } } });
    const statRow = await getPrisma().sportEventRoundMatchGamePlayerStat.create({ data: {
      sportLeagueId: event.sportLeagueId, sportEventRoundMatchId: firstGame.sportEventRoundMatchId, sportEventRoundMatchGameId: first.id,
      sportEventRoundMatchSideId: expectDefined(firstGame.match.sides[0], 'side').id, participantId: fieldRow.participantId, stat: SportStat.POINTS, value: 3,
    }, select: { id: true } });
    const subjectIds = {
      sportEventRoundMatchGameId: first.id,
      sportEventRoundMatchGameSideResultId: expectDefined(first.sideResultIds[0], 'side result'),
      sportEventRoundMatchGamePlayerStatId: statRow.id,
      sportEventParticipantId: fieldRow.id,
      sportEventSlotParticipantValuationId: valuation.id,
      sportLeagueSeasonId: (await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { sportLeagueSeasonId: true } })).sportLeagueSeasonId,
      seasonSlotId: (await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } })).sportLeagueSeasonCompetitionSlotId,
      participantId: fieldRow.participantId,
      sportEventId: event.id,
    };
    const base = { kind: AdminOverrideKind.CORRECTION, enteredAt: ENTERED_AT, note: 'A note' };
    for (const fact of Object.values(AdminOverrideFact)) {
      const itsKey = adminOverrideSubjectKeyOf(fact);
      // Each key once: a side's periods and its final share the side result's key (#3284).
      for (const key of new Set(Object.values(AdminOverrideFact).map(adminOverrideSubjectKeyOf))) {
        const write = getPrisma().adminOverride.create({ data: { ...base, fact, [key]: subjectIds[key] } });
        await (key === itsKey ? expect(write).resolves.toMatchObject({ fact }) : expect(write).rejects.toThrow(/admin_overrides_(kickoff|side_result|player_stat|field_row|season|season_slot|participant|valuation|event)_subject/));
      }
    }
    // A slot's override restricts the slot's delete: the event's cleanup does not reach it.
    await getPrisma().adminOverride.deleteMany({ where: { seasonSlotId: subjectIds.seasonSlotId } });
  });

  it('refuses a row with no subject, both subjects, a blank note, a kept row missing its kept fields, a kept fill, close fields that do not match its status, a held value on a fill or without its time, and a closed value on a standing row', async () => {
    const { first } = await gamesWithSides();
    const sideResultId = expectDefined(first.sideResultIds[0], 'side result');
    const kickoff = { fact: AdminOverrideFact.GAME_KICKOFF, kind: AdminOverrideKind.FILL, enteredAt: ENTERED_AT, note: 'A note', sportEventRoundMatchGameId: first.id };
    const periods = { fact: AdminOverrideFact.GAME_PERIOD_SCORES, kind: AdminOverrideKind.CORRECTION, enteredAt: ENTERED_AT, note: 'A note', sportEventRoundMatchGameSideResultId: sideResultId };
    const kept = { status: AdminOverrideStatus.KEPT_OVER_FEED, keptAt: HELD_AT, keptNote: 'The feed is wrong', keptAgainstFeedValue: FEED_PERIODS };
    const refused: Array<[string, Prisma.AdminOverrideUncheckedCreateInput]> = [
      // A row with no subject, or with both, breaks the count and its fact's pairing alike: either check refuses it.
      ['subject', { ...kickoff, sportEventRoundMatchGameId: null }],
      ['subject', { ...kickoff, sportEventRoundMatchGameSideResultId: sideResultId }],
      ['admin_overrides_note_required', { ...kickoff, note: '  ' }],
      ['admin_overrides_kept_fields', { ...periods, ...kept, keptNote: null }],
      ['admin_overrides_kept_fields', { ...periods, ...kept, keptAgainstFeedValue: Prisma.DbNull }],
      ['admin_overrides_kept_fields', { ...periods, ...kept, kind: AdminOverrideKind.FILL }],
      ['admin_overrides_closed_fields', { ...kickoff, status: AdminOverrideStatus.CLOSED, closedAt: HELD_AT }],
      ['admin_overrides_closed_fields', { ...kickoff, closeReason: AdminOverrideCloseReason.FEED_STATED }],
      ['admin_overrides_fill_holds_no_feed_value', { ...kickoff, heldFeedValue: FEED_PERIODS, heldFeedValueAt: HELD_AT }],
      ['admin_overrides_held_feed_value_at', { ...periods, heldFeedValue: FEED_PERIODS }],
      ['admin_overrides_closed_value_only_closed', { ...periods, closedValue: FEED_PERIODS }],
    ];
    for (const [constraint, data] of refused) {
      await expect(getPrisma().adminOverride.create({ data })).rejects.toThrow(constraint);
    }
    await expect(getPrisma().adminOverride.count()).resolves.toBe(0);
  });

  it('refuses a second standing override of one fact and subject, and opens a new one once the first is closed, keeping the closed row as history', async () => {
    const { admin, first } = await gamesWithSides();
    const opened = await overrides().open(entryBy(admin.id, kickoffOf(first.id), AdminOverrideKind.FILL));
    await expect(overrides().open(entryBy(admin.id, kickoffOf(first.id), AdminOverrideKind.FILL))).rejects.toThrow(/Unique constraint/);

    await expect(overrides().closeByAdmin(opened.id, { reason: AdminOverrideCloseReason.SUPERSEDED_BY_ADMIN, closedByUserId: admin.id, closedAt: HELD_AT, closedValue: { at: '2027-04-03T22:00:00.000Z', precision: 'DATE_TIME' } })).resolves.toBe(true);
    const next = await overrides().open(entryBy(admin.id, kickoffOf(first.id), AdminOverrideKind.FILL));

    expect(next.id).not.toBe(opened.id);
    await expect(rowOf(opened.id)).resolves.toMatchObject({
      status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.SUPERSEDED_BY_ADMIN, closedByUserId: admin.id, closedAt: HELD_AT,
      closedValue: { at: '2027-04-03T22:00:00.000Z', precision: 'DATE_TIME' },
    });
  });

  it('standingOverridesForGames reads a kickoff\'s override by its Game and a side\'s period scores\' override by the Game it is a side of, leaving out closed rows, other Games and facts not asked for', async () => {
    const { event, admin, first, second } = await gamesWithSides();
    const kickoff = await overrides().open(entryBy(admin.id, kickoffOf(first.id), AdminOverrideKind.FILL));
    const periods = await overrides().open(entryBy(admin.id, periodsOf(expectDefined(first.sideResultIds[1], 'side result'))));
    const closed = await overrides().open(entryBy(admin.id, periodsOf(expectDefined(first.sideResultIds[0], 'side result'))));
    await overrides().closeByAdmin(closed.id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: HELD_AT, closedValue: null });
    const elsewhere = await overrides().open(entryBy(admin.id, kickoffOf(second.id), AdminOverrideKind.FILL));
    const both = [AdminOverrideFact.GAME_KICKOFF, AdminOverrideFact.GAME_PERIOD_SCORES];

    const { result, statements } = await recordStatements(() => overrideReads().standingOverridesForGames([first.id], both));

    // The overrides with their Games, side results and sides joined in: one statement however many Games.
    expect(statements).toHaveLength(1);
    expect(new Map(result.map((each) => [each.id, [each.subjectId, each.where]]))).toEqual(new Map([
      [kickoff.id, [first.id, { subject: AdminOverrideSubject.GAME, sportEventId: event.id, gameId: first.id }]],
      [periods.id, [first.sideResultIds[1], { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: event.id, gameId: first.id, sideNumber: 2 }]],
    ]));
    expect((await overrides().standingOverridesForGames([first.id, second.id], [AdminOverrideFact.GAME_KICKOFF])).map((each) => each.id).sort()).toEqual([kickoff.id, elsewhere.id].sort());
    await expect(overrides().standingOverridesForGames([], both)).resolves.toEqual([]);
    await expect(overrides().standingOverridesForGames([first.id], [])).resolves.toEqual([]);
  });

  it('overridesOnGames reads every override on the Games asked, by its Game, a side result of it or a player\'s stat in it, closed ones included and other Games\' left out, in three statements (#3500, #3284)', async () => {
    const { admin, first, second } = await gamesWithSides();
    const kickoff = await overrides().open(entryBy(admin.id, kickoffOf(first.id), AdminOverrideKind.FILL));
    const periods = await overrides().open(entryBy(admin.id, periodsOf(expectDefined(first.sideResultIds[1], 'side result'))));
    const closed = await overrides().open(entryBy(admin.id, periodsOf(expectDefined(first.sideResultIds[0], 'side result'))));
    await overrides().closeByAdmin(closed.id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: HELD_AT, closedValue: null });
    await overrides().open(entryBy(admin.id, kickoffOf(second.id), AdminOverrideKind.FILL));

    const { result, statements } = await recordStatements(() => overrideReads().overridesOnGames([first.id]));

    // One read by the Game's key, one by its side results', one by its players' stat rows' (#3284): each by its own index.
    expectAtMostStatements(statements, 3);
    expect(result.map((each) => each.id).sort()).toEqual([kickoff.id, periods.id, closed.id].sort());
    await expect(overrides().overridesOnGames([])).resolves.toEqual([]);
  });

  it('standingOverridesOfLeague reads the standing overrides of the facts asked on the Games of the league\'s events, each located by its event and Game, leaving out closed rows, other facts and another league\'s (#3288)', async () => {
    const { event, admin, first, second } = await gamesWithSides();
    const { sportLeagueId } = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { sportLeagueId: true } });
    const kickoff = await overrides().open(entryBy(admin.id, kickoffOf(first.id), AdminOverrideKind.FILL));
    const periods = await overrides().open(entryBy(admin.id, periodsOf(expectDefined(second.sideResultIds[0], 'side result'))));
    const closed = await overrides().open(entryBy(admin.id, kickoffOf(second.id), AdminOverrideKind.FILL));
    await overrides().closeByAdmin(closed.id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: HELD_AT, closedValue: null });
    const both = [AdminOverrideFact.GAME_KICKOFF, AdminOverrideFact.GAME_PERIOD_SCORES];

    const { result, statements } = await recordStatements(() => overrideReads().standingOverridesOfLeague(sportLeagueId, both));

    // The overrides, then their Games, side results, sides and the side results' Games: a fixed number however many there are.
    expectAtMostStatements(statements, 5);
    expect(new Map(result.map((each) => [each.id, each.where]))).toEqual(new Map([
      [kickoff.id, { subject: AdminOverrideSubject.GAME, sportEventId: event.id, gameId: first.id }],
      [periods.id, { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: event.id, gameId: second.id, sideNumber: 1 }],
    ]));
    await expect(overrides().standingOverridesOfLeague(sportLeagueId, [AdminOverrideFact.GAME_PERIOD_SCORES])).resolves.toEqual([expect.objectContaining({ id: periods.id })]);
    await expect(overrides().standingOverridesOfLeague(randomUUID(), both)).resolves.toEqual([]);
    await expect(overrides().standingOverridesOfLeague(sportLeagueId, [])).resolves.toEqual([]);
  });

  it('standingOverride reads the one standing override of a fact and subject with who entered it and why, and none once it is closed', async () => {
    const { event, admin, first } = await gamesWithSides();
    const subject = periodsOf(expectDefined(first.sideResultIds[0], 'side result'));
    const opened = await overrides().open(entryBy(admin.id, subject));

    await expect(overrides().standingOverride(subject)).resolves.toEqual({
      id: opened.id, fact: AdminOverrideFact.GAME_PERIOD_SCORES, kind: AdminOverrideKind.CORRECTION, status: AdminOverrideStatus.OPEN, subjectId: subject.subjectId, where: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: event.id, gameId: first.id, sideNumber: 1 },
      enteredByUserId: admin.id, enteredAt: ENTERED_AT, note: 'Scoring change announced by the league', keptAgainstFeedValue: null, heldFeedValue: null, heldFeedValueAt: null,
    });
    await expect(overrides().standingOverride(kickoffOf(first.id))).resolves.toBeNull();
    await overrides().closeByAdmin(opened.id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: HELD_AT, closedValue: FEED_PERIODS });
    await expect(overrides().standingOverride(subject)).resolves.toBeNull();
  });

  it('findByIds reads the overrides of the ids asked, standing or closed, with their event, Game and side, and leaves out an id with no override', async () => {
    const { event, admin, first } = await gamesWithSides();
    const standingOne = await overrides().open(entryBy(admin.id, periodsOf(expectDefined(first.sideResultIds[0], 'side result'))));
    const closedOne = await overrides().open(entryBy(admin.id, kickoffOf(first.id), AdminOverrideKind.FILL));
    await overrides().closeByAdmin(closedOne.id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: HELD_AT, closedValue: null });
    const unasked = await overrides().open(entryBy(admin.id, periodsOf(expectDefined(first.sideResultIds[1], 'side result'))));

    const found = await overrides().findByIds([standingOne.id, closedOne.id, randomUUID()]);

    expect(found.map((row) => [row.id, row.status, 'gameId' in row.where ? row.where.gameId : null, 'sportEventId' in row.where ? row.where.sportEventId : null])).toEqual(expect.arrayContaining([
      [standingOne.id, AdminOverrideStatus.OPEN, first.id, event.id],
      [closedOne.id, AdminOverrideStatus.CLOSED, first.id, event.id],
    ]));
    expect(found).toHaveLength(2);
    expect(found.some((row) => row.id === unasked.id)).toBe(false);
    await expect(overrides().findByIds([])).resolves.toEqual([]);
  });

  it('standingOverridesOf reads the standing override of each subject asked, of either fact by its own key column, and leaves out a closed one and another subject\'s', async () => {
    const { admin, first, second } = await gamesWithSides();
    const sideOne = periodsOf(expectDefined(first.sideResultIds[0], 'side result'));
    const kickoff = kickoffOf(first.id);
    const periods = await overrides().open(entryBy(admin.id, sideOne));
    const kickoffFill = await overrides().open(entryBy(admin.id, kickoff, AdminOverrideKind.FILL));
    const closed = await overrides().open(entryBy(admin.id, kickoffOf(second.id), AdminOverrideKind.FILL));
    await overrides().closeByAdmin(closed.id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: HELD_AT, closedValue: null });
    const other = await overrides().open(entryBy(admin.id, periodsOf(expectDefined(second.sideResultIds[0], 'side result'))));

    const found = await overrides().standingOverridesOf([sideOne, kickoff, kickoffOf(second.id)]);

    expect(found.map((row) => row.id).sort()).toEqual([periods.id, kickoffFill.id].sort());
    expect(found.some((row) => row.id === other.id)).toBe(false);
    await expect(overrides().standingOverridesOf([])).resolves.toEqual([]);
  });

  it('GET the sync findings: the same statements for 2 replaced fills\' findings of each fact as for 20, each offering what its override offers now (#3349)', async () => {
    const kickoffStored = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF].toStored({ at: ENTERED_AT, precision: StartPrecision.DATE_TIME });
    const periodsStored = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES].toStored(FEED_PERIODS);
    const finalStored = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_SIDE_SCORE].toStored({ score: 21, shootoutScore: null });
    // One bracket for both runs: each run adds its own replaced fills, so the larger shows more rows.
    const { event, first, second } = await gamesWithSides();
    await expectConstantQueries({
      route: 'GET /api/v1/ingestion/findings/',
      seed: async (rows) => {
        const sides = [...first.sideResultIds, ...second.sideResultIds];
        // Every fact in turn: a kickoff, a side's period scores, a side's final score.
        const replacedFill = (index: number): Pick<Prisma.AdminOverrideUncheckedCreateInput, 'fact' | 'sportEventRoundMatchGameId' | 'sportEventRoundMatchGameSideResultId' | 'closedValue'> => {
          const side = expectDefined(sides[index % sides.length], 'side result');
          if (index % 3 === 0) return { fact: AdminOverrideFact.GAME_KICKOFF, sportEventRoundMatchGameId: index % 2 === 0 ? first.id : second.id, closedValue: kickoffStored as Prisma.InputJsonValue };
          return index % 3 === 1
            ? { fact: AdminOverrideFact.GAME_PERIOD_SCORES, sportEventRoundMatchGameSideResultId: side, closedValue: periodsStored as Prisma.InputJsonValue }
            : { fact: AdminOverrideFact.GAME_SIDE_SCORE, sportEventRoundMatchGameSideResultId: side, closedValue: finalStored as Prisma.InputJsonValue };
        };
        // A subject holds one standing override but any number closed: each closed fill is a replaced one.
        // `rows` of each fact, so both runs ask every fact.
        const fills = await Promise.all(Array.from({ length: rows * 3 }, (_, index) => getPrisma().adminOverride.create({
          data: { ...replacedFill(index), kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.CLOSED, enteredAt: ENTERED_AT, note: 'A note', closedAt: HELD_AT, closeReason: AdminOverrideCloseReason.FEED_STATED },
          select: { id: true },
        })));
        await integrationOwners().ingestion.providerSyncFindings.raise(fills.map(({ id }) => ({
          kind: ProviderSyncFindingKind.ADMIN_FILL_REPLACED, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: event.sportLeagueId, sportEventId: event.id, providerId: null, providerValue: null, providerValueName: null, adminOverrideId: id,
        })), HELD_AT);
        return createTestUser({ isRootAdmin: true });
      },
      call: (rootAdmin) => getApp().inject({ method: 'GET', url: '/api/v1/ingestion/findings/', headers: rootAdmin.headers }),
      rowsShown: (response) => syncFindingsIn(response.json<FindingsListResponse>()).filter((finding) => finding.actions.includes(ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL)).length,
    });
  });

  it('refuses a finding about an override that names a provider, and a second finding of one kind about one override (#3349)', async () => {
    const { event, admin, first } = await gamesWithSides();
    const opened = await overrides().open(entryBy(admin.id, periodsOf(expectDefined(first.sideResultIds[0], 'side result'))));
    const provider = await getPrisma().provider.findFirstOrThrow({ select: { id: true } });
    const row = { kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: event.sportLeagueId, sportEventId: event.id, adminOverrideId: opened.id, firstSeenAt: ENTERED_AT, lastSeenAt: ENTERED_AT, statusChangedAt: ENTERED_AT };

    await expect(getPrisma().providerSyncFinding.create({ data: { ...row, providerId: provider.id } })).rejects.toThrow('provider_sync_findings_override_kind_check');
    await expect(getPrisma().providerSyncFinding.create({ data: { ...row, kind: ProviderSyncFindingKind.ADMIN_FILL_REPLACED, adminOverrideId: null } })).rejects.toThrow('provider_sync_findings_override_kind_check');
    await getPrisma().providerSyncFinding.create({ data: row });
    await expect(getPrisma().providerSyncFinding.create({ data: { ...row, providerValue: 'another' } })).rejects.toThrow(/provider_sync_findings_one_per_override|Unique constraint/);
  });

  it('[leaves-others] keepEachOverFeed keeps an open correction with who, when, why and the feed value decided against, leaves another override as it was, and leaves out of its answer one already kept or closed', async () => {
    const { admin, first } = await gamesWithSides();
    const mine = await overrides().open(entryBy(admin.id, periodsOf(expectDefined(first.sideResultIds[0], 'side result'))));
    const other = await overrides().open(entryBy(admin.id, periodsOf(expectDefined(first.sideResultIds[1], 'side result'))));
    const otherBefore = await rowOf(other.id);
    const keep = { keptByUserId: admin.id, keptAt: HELD_AT, keptNote: 'The league confirmed the change' };

    await expect(overrides().keepEachOverFeed([{ overrideId: mine.id, keptAgainstFeedValue: FEED_PERIODS }], keep)).resolves.toEqual([mine.id]);

    await expect(rowOf(mine.id)).resolves.toMatchObject({ status: AdminOverrideStatus.KEPT_OVER_FEED, ...keep, keptAgainstFeedValue: FEED_PERIODS });
    await expect(rowOf(other.id)).resolves.toEqual(otherBefore);
    await expect(overrides().keepEachOverFeed([{ overrideId: mine.id, keptAgainstFeedValue: FEED_PERIODS }], { ...keep, keptNote: 'Again' })).resolves.toEqual([]);
    await overrides().closeByAdmin(other.id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: HELD_AT, closedValue: null });
    await expect(overrides().keepEachOverFeed([{ overrideId: other.id, keptAgainstFeedValue: FEED_PERIODS }], keep)).resolves.toEqual([]);
    await expect(rowOf(mine.id)).resolves.toMatchObject({ keptNote: 'The league confirmed the change' });
  });

  it('[leaves-others] closeByAdmin closes a standing override, open or kept, with its reason, who, when and what it held, leaves another override as it was, and answers false for one already closed', async () => {
    const { admin, first } = await gamesWithSides();
    const mine = await overrides().open(entryBy(admin.id, periodsOf(expectDefined(first.sideResultIds[0], 'side result'))));
    const other = await overrides().open(entryBy(admin.id, periodsOf(expectDefined(first.sideResultIds[1], 'side result'))));
    await overrides().keepEachOverFeed([{ overrideId: mine.id, keptAgainstFeedValue: FEED_PERIODS }], { keptByUserId: admin.id, keptAt: HELD_AT, keptNote: 'Kept' });
    const otherBefore = await rowOf(other.id);
    const close = { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: HELD_AT, closedValue: FEED_PERIODS };

    await expect(overrides().closeByAdmin(mine.id, close)).resolves.toBe(true);

    await expect(rowOf(mine.id)).resolves.toMatchObject({ status: AdminOverrideStatus.CLOSED, closeReason: close.reason, closedByUserId: admin.id, closedAt: HELD_AT, closedValue: FEED_PERIODS, keptNote: 'Kept' });
    await expect(rowOf(other.id)).resolves.toEqual(otherBefore);
    await expect(overrides().closeByAdmin(mine.id, { ...close, reason: AdminOverrideCloseReason.SUPERSEDED_BY_ADMIN })).resolves.toBe(false);
    await expect(rowOf(mine.id)).resolves.toMatchObject({ closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN });
  });

  it('[leaves-others] applyAdminOverrideSyncEffects records a held feed value on a standing correction without moving its status (writeHeldFeedValue), puts a kept one back to open, closes one the feed agreed with, and leaves an override it names no effect for as it was', async () => {
    const { admin, first, second } = await gamesWithSides();
    const [held, kept, agreed, untouched] = await Promise.all([...first.sideResultIds, ...second.sideResultIds].map((sideResultId) => overrides().open(entryBy(admin.id, periodsOf(sideResultId)))));
    const [heldId, keptId, agreedId, untouchedId] = [expectDefined(held, 'held').id, expectDefined(kept, 'kept').id, expectDefined(agreed, 'agreed').id, expectDefined(untouched, 'untouched').id];
    await overrides().keepEachOverFeed([{ overrideId: keptId, keptAgainstFeedValue: FEED_PERIODS }], { keptByUserId: admin.id, keptAt: ENTERED_AT, keptNote: 'Kept' });
    const untouchedBefore = await rowOf(untouchedId);
    const newer = [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 3 }];

    await applyEffects([
      { overrideId: heldId, effect: 'HOLD', heldFeedValue: FEED_PERIODS, reopens: false },
      { overrideId: keptId, effect: 'HOLD', heldFeedValue: newer, reopens: true },
      { overrideId: agreedId, effect: 'CLOSE', reason: AdminOverrideCloseReason.FEED_AGREED, closedValue: null },
    ]);

    await expect(rowOf(heldId)).resolves.toMatchObject({ status: AdminOverrideStatus.OPEN, heldFeedValue: FEED_PERIODS, heldFeedValueAt: HELD_AT });
    await expect(rowOf(keptId)).resolves.toMatchObject({ status: AdminOverrideStatus.OPEN, heldFeedValue: newer, heldFeedValueAt: HELD_AT, keptNote: 'Kept', keptAgainstFeedValue: FEED_PERIODS });
    await expect(rowOf(agreedId)).resolves.toMatchObject({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_AGREED, closedAt: HELD_AT, closedValue: null, closedByUserId: null });
    await expect(rowOf(untouchedId)).resolves.toEqual(untouchedBefore);
  });

  it('applyAdminOverrideSyncEffects leaves an override that closed before the sync wrote as it closed: no held value, no second close, and no reopening', async () => {
    const { admin, first } = await gamesWithSides();
    const opened = await overrides().open(entryBy(admin.id, periodsOf(expectDefined(first.sideResultIds[0], 'side result'))));
    await overrides().closeByAdmin(opened.id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: ENTERED_AT, closedValue: null });
    const closed = await rowOf(opened.id);

    await applyEffects([
      { overrideId: opened.id, effect: 'HOLD', heldFeedValue: FEED_PERIODS, reopens: false },
      { overrideId: opened.id, effect: 'HOLD', heldFeedValue: FEED_PERIODS, reopens: true },
      { overrideId: opened.id, effect: 'CLOSE', reason: AdminOverrideCloseReason.FEED_STATED, closedValue: FEED_PERIODS },
    ]);

    await expect(rowOf(opened.id)).resolves.toEqual(closed);
  });

  it('applyAdminOverrideSyncEffects does not reopen an open override that an effect meant for a kept one names: only a kept override goes back to open', async () => {
    const { admin, first } = await gamesWithSides();
    const opened = await overrides().open(entryBy(admin.id, periodsOf(expectDefined(first.sideResultIds[0], 'side result'))));
    const before = await rowOf(opened.id);

    await applyEffects([{ overrideId: opened.id, effect: 'HOLD', heldFeedValue: FEED_PERIODS, reopens: true }]);

    await expect(rowOf(opened.id)).resolves.toEqual(before);
  });
});
