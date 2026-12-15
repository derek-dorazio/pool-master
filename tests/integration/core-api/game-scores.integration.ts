import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { whileTableRefuses } from '../refused-writes';
import { expect } from '@jest/globals';
import { automaticResettlesDueNow } from '../../support/automatic-resettle';
import { testDomainEvents } from '../../support/domain-events';
import { randomUUID } from 'node:crypto';
import { BackgroundJobType, ContestStatus, SportEventStatus, HomeAway, JobTrigger, MatchStatus, PeriodKind, PeriodUnit, ProviderCode, ProviderGameState, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, ProviderSyncKind, SeasonSlotStatus, ContestType, Sport, StartPrecision } from '@poolmaster/shared/domain';
import type { SportDataProvider } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { ProviderRateLimitedError } from '../../../packages/core-api/src/modules/ingestion/core/provider-call-policy';
import { INGESTION_SCHEDULE_SETTINGS } from '../../../packages/core-api/src/modules/platform/ingestion-config-service';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';
import type { GameScoreUpdate, LiveScoreResult } from '@poolmaster/shared/dto';
import { PrismaContestConfigurationRepository, PrismaContestEntryRepository, PrismaContestEntryStandingRepository, PrismaContestRepository, PrismaLeagueMembershipRepository, PrismaParticipantRepository, PrismaSportEventRoundMatchRepository, PrismaSportEventParticipantRepository, PrismaSportEventRepository, PrismaSportEventRoundRepository, PrismaSquadMembershipRepository, PrismaSquaresRepository, PrismaBackgroundJobRepository } from '../../../packages/core-api/src/adapters';
import { SquaresService } from '../../../packages/core-api/src/modules/selections/squares-service';
import { drawSquaresBoardJobHandler } from '../../../packages/core-api/src/modules/selections/squares-draw-job-handler';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { fakeLogger } from '../../support/fake-logger';
import { publishLiveScoreUpdate } from '../../../packages/core-api/src/modules/ingestion/core/score-publisher';
import { headToHeadScoringFamily } from '../../../packages/core-api/src/modules/scoring-families/head-to-head';
import { expectDefined } from '../../support/expect-defined';
import { createRoundRows, createSportEventRow } from '../../support/sport-event-rows';
import { integrationLockTimes, cleanupTestData, createTestUser, drainBackgroundJobs, getApp, getAppPrisma, getPrisma, holdingBackgroundJobs, integrationBackgroundJobs, integrationEventLifecycle, integrationEventSyncJobs, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests, integrationAdapters, leagueMembershipCache, integrationEventDerivations } from '../helpers';
import { recordStatements, statementCounts } from '../statement-log';
import { expectJobQueuedAgainWritesNothing, expectSecondRunWritesNothing, SYNC_RUN_PER_TRY } from '../run-twice';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportRowKeys } from '../../support/sport-rows';
import { eventRoundSlots, feedScopeOf, mapEventToProvider, fixtureSeasonId, type TestRoundSlot } from '../../support/event-edition';
import { sportPlay } from '../../support/sport-play';
import { AWAY_SIDE, HOME_SIDE, homeAwayOf, MatchSide } from '../../support/match-sides';
import { contestOnEvents, contestTemplateId } from '../../support/contest-rows';
import { squaresGameCreate } from '../../support/squares-game-row';
import { periodBody } from '../../support/match-requests';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { mapGameAtProvider } from '../../support/game-provider-mappings';
import { PrismaSportEventRoundMatchGameRepository } from '../../../packages/core-api/src/adapters/prisma-match-repositories';
import { EventSyncOf } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { testCurrentJobStart } from '../../support/in-memory-background-jobs';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { enqueueOneReturning } from '../../support/enqueue-one';

// A provider's game scores written into a linked bracket against real Postgres (#1496): the
// head-to-head family's GAME writer, through the admin's result path, with the teams' provider
// mappings deciding which side won. A provider game is the Game its id is mapped to (#2007). No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const PROVIDER = 'balldontlie';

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
  const events = new PrismaSportEventRepository(getAppPrisma());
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
    where: { OR: [{ selectedBy: { is: { id: sportLeague.id } } }, { sportLeagueId: sportLeague.id }] },
    orderBy: { createdAt: 'asc' },
    select: { providerLeague: { select: { code: true } } },
  });
  await mapEventToProvider(prisma, event.id, { providerId: PROVIDER, externalId }, selected?.providerLeague.code ?? (sportOf === Sport.SOCCER ? 'worldcup' : 'ncaab'));
  const schedule = [
    { roundNumber: 1, scheduledDate: new Date('2027-04-03T22:00:00.000Z') },
    { roundNumber: 2, scheduledDate: new Date('2027-04-05T01:00:00.000Z') },
  ];
  if (seriesRounds) {
    // Each round in a slot of its own, whose series length the round plays.
    const eventSlotIds = await eventRoundSlots(prisma, event.id, seriesRounds, { isTestData: !syncedSlots });
    const eventSlots = await prisma.sportEventSlot.findMany({ where: { id: { in: eventSlotIds } }, select: { id: true, sportLeagueSeasonCompetitionSlotId: true } });
    await new PrismaSportEventRoundRepository(getAppPrisma()).createMany(schedule.map((round, index) => ({
      sportEventId: event.id, ...round,
      seasonSlotId: expectDefined(eventSlots.find((eventSlot) => eventSlot.id === eventSlotIds[index]), 'round slot').sportLeagueSeasonCompetitionSlotId,
    })));
  } else {
    await createRoundRows(getPrisma(), new PrismaSportEventRoundRepository(getAppPrisma()), event, schedule);
  }
  const names = ['Duke', 'Houston', 'Auburn', 'Florida'];
  const teams = await Promise.all(names.map((name) => prisma.participant.create({ data: { sportLeagueId: sportLeague.id, name, participantType: 'TEAM' } })));
  await prisma.participantProviderMapping.createMany({
    data: teams.map((team, index) => ({ participantId: team.id, sportLeagueId: sportLeague.id, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: `${externalId}-team-${String(index + 1)}` })),
  });
  const field = new PrismaSportEventParticipantRepository(getAppPrisma());
  await field.createMany(event.id, teams.map((team, index) => ({ participantId: team.id, seedNumber: index + 1 })));
  const entries = await field.findBySportEvent(event.id);
  const entryOf = (name: string) => expectDefined(entries.find((entry) => entry.participantId === teams.find((team) => team.name === name)?.id), name);
  const teamId = (name: string) => `${externalId}-team-${String(names.indexOf(name) + 1)}`;

  const matches = new PrismaSportEventRoundMatchRepository(getAppPrisma());
  const finalId = randomUUID();
  await matches.replaceBracket(event.id, [
    // Each side's team as the sync writes it: Houston and Florida on side 1, Duke and Auburn on side 2.
    { id: randomUUID(), roundNumber: 1, matchNumber: 1, sides: neutralSides(entryOf('Houston').id, entryOf('Duke').id), isNeutralSite: true, scheduledDate: null, scheduledDatePrecision: null, advancesToMatchId: finalId, advancesToSideNumber: HOME_SIDE, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null },
    { id: randomUUID(), roundNumber: 1, matchNumber: 2, sides: neutralSides(entryOf('Florida').id, entryOf('Auburn').id), isNeutralSite: true, scheduledDate: null, scheduledDatePrecision: null, advancesToMatchId: finalId, advancesToSideNumber: AWAY_SIDE, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null },
    { id: finalId, roundNumber: 2, matchNumber: 3, sides: neutralSides(null, null), isNeutralSite: true, scheduledDate: null, scheduledDatePrecision: null, advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null },
  ]);
  // Mapped directly here; the sync maps games itself, which the auto-linking test covers.
  if (mapGames) {
    await mapGameOne(event.id, 1, 1, 'g1');
    await mapGameOne(event.id, 1, 2, 'g2');
  }
  return { event, externalId, entryOf, teamId, matches };
}

/** A neutral-site match's two sides, side 1's team first. */
function neutralSides(sideOne: string | null, sideTwo: string | null) {
  return [
    { sideNumber: 1, sportEventParticipantId: sideOne, homeAway: HomeAway.NONE },
    { sideNumber: 2, sportEventParticipantId: sideTwo, homeAway: HomeAway.NONE },
  ];
}

/** The event's matches read in home and away: side 2 the home side, side 1 the away side, as the sync places them. */
async function viewsOf(matches: PrismaSportEventRoundMatchRepository, sportEventId: string) {
  return (await matches.findBySportEvent(sportEventId)).map(homeAwayOf);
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
 * its go-live job, from the lock-time job.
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
  // The feed moves the kickoff an hour back, and the lock-time job its write queues moves the
  // Game's lock with it and queues the contest's go-live for that lock (CONTEST_LOCKS_MOVED).
  await prisma.sportEventRoundMatch.update({ where: { id: sportEventRoundMatchId }, data: { scheduledDate: new Date(Date.now() - 60 * 60 * 1000), scheduledDatePrecision: StartPrecision.DATE_TIME } });
  await integrationLockTimes().refreshEventLocks(sportEventId);
  return contest.id;
}

/**
 * Publishes a provider's games as the app does: through the app's handler map onto the job table,
 * and the app's event lifecycle, which queues a contest's "Contest is live" job as it goes live.
 */
async function publish(externalId: string, games: GameScoreUpdate[], scope?: { sportEventId: string }) {
  return publishResult({ category: 'GAME', games }, scope ?? await feedScopeOf(getPrisma(), { providerId: PROVIDER, externalId }));
}

/** A scores job queued by the system for the event, as the scores sweep queues one. */
function queuedScoresJob(sportEventId: string) {
  return enqueueOneReturning(new BackgroundJobQueue({ now: () => new Date(), jobs: new PrismaBackgroundJobRepository(getAppPrisma()), currentStart: testCurrentJobStart }), BackgroundJobType.SYNC_EVENT_SCORES, { of: EventSyncOf.OWN_RUN, sportEventId }, { dedupeKey: null, start: { trigger: JobTrigger.SYSTEM } });
}

/** A provider's live scores written as the app writes them, for the event a scores job is about. */
async function publishResult(result: LiveScoreResult, scope: { sportEventId: string }) {
  const { queue } = integrationBackgroundJobs();
  const domainEvents = testDomainEvents({ queue });
  return publishLiveScoreUpdate(
    result,
    scope,
    {
      now: () => new Date(),
      ports: integrationAdapters(),
      providerId: PROVIDER,
      domainEvents,
      scoringFamilyForEvent: () => headToHeadScoringFamily,
      findings: integrationSyncFindings(),
      derivations: integrationEventDerivations(),
    },
  );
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

  it('writes nothing when the same final arrives again', async () => {
    const { event, externalId, teamId, matches } = await linkedBracket();
    const final = { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 70, awayScore: 67 };
    await publish(externalId, [final]);
    const written = expectDefined((await matches.findBySportEvent(event.id)).at(0), 'match 1');

    const again = await publish(externalId, [final]);

    expect(again).toMatchObject({ updatesPersisted: 0, updatesSkipped: 1 });
    expect(again.writeDiagnostics.summary).toMatchObject({ total: 1, unchanged: 1 });
    // The match and its Games as they were, each Game unwritten since.
    expect((await matches.findBySportEvent(event.id)).at(0)).toEqual(written);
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
    await prisma.sportLeague.update({ where: { id: sportLeagueId }, data: { selectedProviderMappingId: next.id } });
    const games = new PrismaSportEventRoundMatchGameRepository(getAppPrisma());

    const read = await games.findBySportEvent(event.id, ProviderCode.BALLDONTLIE);
    const byStaleId = await games.findByProviderExternalIds(ProviderCode.BALLDONTLIE, { sportEventId: event.id }, ['g1']);
    const byNewId = await games.findByProviderExternalIds(ProviderCode.BALLDONTLIE, { sportEventId: event.id }, ['g1-new']);

    expect(read.find((each) => each.game.id === gameOne.id)?.externalId).toBe('g1-new');
    expect(byStaleId).toEqual([]);
    expect(byNewId.map((each) => [each.game.id, each.externalId])).toEqual([[gameOne.id, 'g1-new']]);
  });

  it('marks a match postponed, its live score taken off, when the provider postpones its game, and writes a batch of live scores in one statement each', async () => {
    const { event, externalId, teamId, matches } = await linkedBracket();
    const live = (gameId: string, home: string, away: string, homeScore: number, awayScore: number) => ({
      providerGameId: gameId, homeTeamExternalId: teamId(home), awayTeamExternalId: teamId(away), state: ProviderGameState.IN_PROGRESS, homeScore, awayScore,
    });

    const { statements } = await recordStatements(() => publish(externalId, [live('g1', 'Duke', 'Houston', 20, 18), live('g2', 'Auburn', 'Florida', 11, 9)], { sportEventId: event.id }));
    await publish(externalId, [{ ...live('g1', 'Duke', 'Houston', 0, 0), state: ProviderGameState.POSTPONED, homeScore: null, awayScore: null }]);

    // Pinned: the event's own reads, then one read of the matches, one of the sides, one of the
    // team mappings, and one update per live game and per side's score, with no result path and no
    // rebuild; then, since matches went live, the event's one derivation (#3111): its slot dates,
    // locks, tiebreakers and slot status, its own status and its competitions, each reading the
    // event once more. A tick that moves no status derives nothing.
    expect(statementCounts(statements)).toEqual([
      // The batch's shoot-outs taken off its side results (#2046), in one statement.
      ['DELETE sport_event_round_match_game_side_result_period_scores', 1],
      // The matches going live carry their locks' refresh; the tiebreaker game the derivation chose carries its notice.
      ['INSERT background_jobs', 2],
      ['SELECT participant_provider_mappings', 1],
      // The derivation's lock step reads the platform's lock profile.
      ['SELECT platform_lock_profiles', 1],
      // The mappings' Provider rows, for their names (#2040): one read for the batch; and each of
      // the derivation's reads of the event names its provider ids' providers (#2004).
      ['SELECT providers', 3],
      ['SELECT sport_event_participants', 2],
      ['SELECT sport_event_provider_mappings', 2],
      // The event's Games with their provider ids (#2007), read once for the batch.
      ['SELECT sport_event_round_match_game_provider_mappings', 1],
      // Each Game's side results with their periods (#2046): the matches' and the Games' reads,
      // and the batch's write reading its side results once.
      ['SELECT sport_event_round_match_game_side_result_period_scores', 2],
      ['SELECT sport_event_round_match_game_side_results', 3],
      ['SELECT sport_event_round_match_games', 5],
      ['SELECT sport_event_round_match_sides', 5],
      ['SELECT sport_event_round_matches', 4],
      ['SELECT sport_event_rounds', 4],
      // The rounds' slots (#2006), and each derivation step's read of the event's slots.
      ['SELECT sport_event_slots', 7],
      ['SELECT sport_events', 4],
      ['SELECT sport_league_competition_slots', 5],
      // The event's competition, whose field source says whether its games link by kickoff (10h.2d).
      ['SELECT sport_league_competitions', 3],
      ['SELECT sport_league_phases', 2],
      // The field read looks for the event's Season seats, whose seeds a seated field reads (10h.2c.5); it has none.
      ['SELECT sport_league_season_competition_slot_bracket_seats', 1],
      // The derivation's tiebreaker step reads the slot's poll ranks.
      ['SELECT sport_league_season_competition_slot_poll_ranks', 1],
      ['SELECT sport_league_season_competition_slots', 8],
      ['SELECT sport_league_seasons', 4],
      ['SELECT sport_leagues', 5],
      // The event's sport, read through its league (#2042), to pick its scoring family's writer.
      ['SELECT sports', 3],
      // Each side's own score in its Game (#2046), one row each.
      ['UPDATE sport_event_round_match_game_side_results', 4],
      // Each game's own status on its Game (#2007), one row each, as for its match.
      ['UPDATE sport_event_round_match_games', 2],
      // The matches going live, in one statement for the status they share (#2831).
      ['UPDATE sport_event_round_matches', 1],
      // The slot's tiebreaker game, which the derivation's tiebreaker step chose (this event's
      // automatic lifecycle is off, so its slot status holds).
      ['UPDATE sport_event_slots', 1],
    ]);
    const [first, second] = await viewsOf(matches, event.id);
    expect(first).toMatchObject({ status: MatchStatus.POSTPONED, homeScore: null, awayScore: null });
    expect(second).toMatchObject({ status: MatchStatus.IN_PROGRESS, homeScore: 11, awayScore: 9 });
  });

  it('postpones a Game only on the provider\'s POSTPONED: a scores job whose feed leaves the Game out, or that the provider turns away rate limited or with its circuit open, writes nothing and leaves it scheduled', async () => {
    // A league of its own, synced from the provider its event is mapped to, so its scores jobs run.
    const { event, externalId, teamId, matches } = await linkedBracket(Sport.BASKETBALL, `Postponement League ${randomUUID().slice(0, 8)}`);
    const mapping = await getPrisma().sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: event.sportLeagueId }, select: { id: true } });
    await getPrisma().sportLeague.update({ where: { id: event.sportLeagueId }, data: { selectedProviderMappingId: mapping.id } });
    const scheduledGame = { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), homeScore: null, awayScore: null };
    const scoresJob = async (getLiveScores: SportDataProvider['getLiveScores']) => {
      const provider = fakeSportDataProvider({ providerId: PROVIDER, getLiveScores: jest.fn(getLiveScores) });
      const eventSyncJobs = integrationEventSyncJobs(registryWith(provider), {
        onEventDetail: () => Promise.reject(new Error('a scores job loads no event detail')),
        onLiveScores: (result, scope) => publishResult(result, scope),
      }, { schedule: { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults({})) } });
      const job = await queuedScoresJob(event.id);
      return eventSyncJobs.run(ProviderSyncKind.SCORES, { of: EventSyncOf.OWN_RUN, sportEventId: event.id }, { jobId: job.id, attempt: 1, trigger: JobTrigger.SYSTEM });
    };
    const statuses = async () => (await viewsOf(matches, event.id)).map((view) => view.status);
    const before = await statuses();

    // The feed is silent on the Game: it answers, but without it.
    await scoresJob(async () => ({ category: 'GAME', externalEventId: externalId, games: [] }));
    expect(await statuses()).toEqual(before);
    for (const reason of ['still 429 after every retry', 'its circuit is open']) {
      await expect(scoresJob(() => Promise.reject(new ProviderRateLimitedError(PROVIDER, new Date(Date.now() + 60_000), reason)))).rejects.toBeInstanceOf(ProviderRateLimitedError);
      expect(await statuses()).toEqual(before);
    }
    expect(before[0]).toBe(MatchStatus.SCHEDULED);

    await scoresJob(async () => ({ category: 'GAME', externalEventId: externalId, games: [{ ...scheduledGame, state: ProviderGameState.POSTPONED }] }));
    expect((await statuses())[0]).toBe(MatchStatus.POSTPONED);
  });

  it('leaves an open NO_PROVIDER_LIVE_SCORES warning open after a scores run that brings no updates, and resolves it on the run that brings one (#2686)', async () => {
    const { event, externalId, teamId } = await linkedBracket(Sport.BASKETBALL, `Quiet League ${randomUUID().slice(0, 8)}`);
    const prisma = getPrisma();
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: event.sportLeagueId }, select: { id: true } });
    await prisma.sportLeague.update({ where: { id: event.sportLeagueId }, data: { selectedProviderMappingId: mapping.id } });
    const providerRow = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE } });
    const findings = integrationSyncFindings(getAppPrisma(), { all: () => [{ ...providerRow, leagues: [] }] });
    // The sync tick raised it (its raise is covered in sync-tick.integration.ts): the event has been in play with no word from the provider for its quiet wait.
    await findings.raiseOfSource(PROVIDER, [{
      kind: ProviderSyncFindingKind.NO_PROVIDER_LIVE_SCORES, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: event.sportLeagueId, sportEventId: event.id, providerValue: null, providerValueName: null,
    }]);
    const scoresJob = async (games: GameScoreUpdate[]) => {
      const provider = fakeSportDataProvider({ providerId: PROVIDER, getLiveScores: jest.fn(async () => ({ category: 'GAME' as const, externalEventId: externalId, games })) });
      const eventSyncJobs = integrationEventSyncJobs(registryWith(provider), {
        onEventDetail: () => Promise.reject(new Error('a scores job loads no event detail')),
        onLiveScores: (result, scope) => publishResult(result, scope),
      }, { schedule: { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults({})) }, findings });
      const job = await queuedScoresJob(event.id);
      return eventSyncJobs.run(ProviderSyncKind.SCORES, { of: EventSyncOf.OWN_RUN, sportEventId: event.id }, { jobId: job.id, attempt: 1, trigger: JobTrigger.SYSTEM });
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
    await prisma.sportLeague.update({ where: { id: event.sportLeagueId }, data: { selectedProviderMappingId: mapping.id } });
    // Another event of the Season holding the same provider id, its mapping older than the job's event's.
    const other = await createSportEventRow(new PrismaSportEventRepository(getAppPrisma()), {
      sportLeagueId: event.sportLeagueId,
      sportLeagueSeasonId: await fixtureSeasonId(prisma, event.sportLeagueId, 2027),
      name: 'Other competition',
      startDate: new Date('2027-04-03T22:00:00.000Z'),
      status: 'IN_PROGRESS',
      autoLifecycleEnabled: false,
    });
    await prisma.sportEventProviderMapping.deleteMany({ where: { sportEventId: event.id } });
    await mapEventToProvider(prisma, other.id, { providerId: PROVIDER, externalId }, mapping.providerLeague.code);
    await mapEventToProvider(prisma, event.id, { providerId: PROVIDER, externalId }, mapping.providerLeague.code);
    const provider = fakeSportDataProvider({
      providerId: PROVIDER,
      getLiveScores: jest.fn(async () => ({
        category: 'GAME' as const,
        externalEventId: externalId,
        games: [{ providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), homeScore: null, awayScore: null, state: ProviderGameState.POSTPONED }],
      })),
    });
    const eventSyncJobs = integrationEventSyncJobs(registryWith(provider), {
      onEventDetail: () => Promise.reject(new Error('a scores job loads no event detail')),
      onLiveScores: (result, scope) => publishResult(result, scope),
    }, { schedule: { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults({})) } });
    const job = await queuedScoresJob(event.id);

    await eventSyncJobs.run(ProviderSyncKind.SCORES, { of: EventSyncOf.OWN_RUN, sportEventId: event.id }, { jobId: job.id, attempt: 1, trigger: JobTrigger.SYSTEM });

    expect((await viewsOf(matches, event.id))[0].status).toBe(MatchStatus.POSTPONED);
  });

  it('reads the event\'s matches, sides and team mappings once for a batch of finals, pays only the result path for each, and derives the event once for the batch', async () => {
    // A league of its own, so its test slot keeps no periods: a seeded slot that takes squares would hold a final with none (#2476).
    const { event, externalId, teamId } = await linkedBracket(Sport.BASKETBALL, `Batch League ${randomUUID().slice(0, 8)}`);

    const { statements } = await recordStatements(() => publish(externalId, [
      { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.FINAL, homeScore: 70, awayScore: 67 },
      { providerGameId: 'g2', homeTeamExternalId: teamId('Auburn'), awayTeamExternalId: teamId('Florida'), state: ProviderGameState.FINAL, homeScore: 80, awayScore: 70 },
    ], { sportEventId: event.id }));

    // Pinned: a new statement here is a new cost on every sync of a live bracket. Each final writes
    // its follow-up jobs (the game's settling, the boards' rebuild) in one insert with its result;
    // the batch then derives the event once (#3111), not once per final.
    expect(statementCounts(statements)).toEqual([
      ['DELETE sport_event_participant_standings', 1],
      // Each final's Game 1 shoot-out taken off (#2046): one statement per result.
      ['DELETE sport_event_round_match_game_side_result_period_scores', 2],
      // Each final's jobs with its result, and the notice of the tiebreaker game the derivation chose.
      ['INSERT background_jobs', 3],
      ['INSERT sport_event_participant_standings', 2],
      // No contest is read: contests past cutoff go live in the job each result queues (#2914).
      ['SELECT participant_provider_mappings', 1],
      // The derivation's lock step reads the platform's lock profile.
      ['SELECT platform_lock_profiles', 1],
      // The mappings' Provider rows, for their names (#2040), in one read for the batch; and each
      // read of the event names its provider ids' providers (#2004), one more each.
      ['SELECT providers', 5],
      ['SELECT sport_event_participant_standings', 2],
      ['SELECT sport_event_participants', 2],
      ['SELECT sport_event_provider_mappings', 4],
      // The event's Games with their provider ids (#2007), read once for the batch.
      ['SELECT sport_event_round_match_game_provider_mappings', 1],
      // Each read of the matches reads their sides and their Games' side results (#2046), and each
      // result's write reads its Game 1's side results once.
      ['SELECT sport_event_round_match_game_side_result_period_scores', 4],
      ['SELECT sport_event_round_match_game_side_results', 6],
      ['SELECT sport_event_round_match_games', 7],
      ['SELECT sport_event_round_match_sides', 10],
      ['SELECT sport_event_round_matches', 6],
      // The batch's round reads, and each full read of the event counting its Round rows by event
      // id (#2008): a fixed cost per read, not per round.
      ['SELECT sport_event_rounds', 8],
      // Each full read of the event names its slot definitions (#2010), where templates are offered,
      // and each read of the rounds reads their slots (#2006): a fixed cost per read, not per round.
      ['SELECT sport_event_slots', 11],
      ['SELECT sport_events', 6],
      ['SELECT sport_league_competition_slots', 9],
      ['SELECT sport_league_competitions', 5],
      ['SELECT sport_league_phases', 4],
      // The field read looks for the event's Season seats, whose seeds a seated field reads (10h.2c.5); it has none.
      ['SELECT sport_league_season_competition_slot_bracket_seats', 1],
      // The derivation's tiebreaker step reads the slot's poll ranks.
      ['SELECT sport_league_season_competition_slot_poll_ranks', 1],
      ['SELECT sport_league_season_competition_slots', 12],
      ['SELECT sport_league_seasons', 6],
      ['SELECT sport_leagues', 7],
      ['SELECT sports', 5],
      // Each final's two side scores on its Game 1 (#2046), and the Game's status, one row each.
      ['UPDATE sport_event_round_match_game_side_results', 4],
      ['UPDATE sport_event_round_match_games', 2],
      // Each final's two side outcomes, and the side of the final its winner fills.
      ['UPDATE sport_event_round_match_sides', 6],
      ['UPDATE sport_event_round_matches', 2],
      // The slot's tiebreaker game, which the derivation's tiebreaker step chose (this event's
      // automatic lifecycle is off, so its slot status holds).
      ['UPDATE sport_event_slots', 1],
    ]);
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
        contests: new PrismaContestRepository(prisma),
        configurations: new PrismaContestConfigurationRepository(prisma),
        entries: new PrismaContestEntryRepository(prisma),
        memberships: new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache),
        squadMemberships: new PrismaSquadMembershipRepository(prisma),
        sportEvents: new PrismaSportEventRepository(prisma),
        matches: new PrismaSportEventRoundMatchRepository(prisma),
        field: new PrismaSportEventParticipantRepository(prisma),
        participants: new PrismaParticipantRepository(prisma),
        squares: new PrismaSquaresRepository(prisma),
        standings: new PrismaContestEntryStandingRepository(prisma),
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
  async function drawnSquaresOnGameOne(sportEventId: string, matches: PrismaSportEventRoundMatchRepository): Promise<string> {
    const [game] = await viewsOf(matches, sportEventId);
    const contestId = await squaresContestOn(sportEventId, expectDefined(game, 'g1').id);
    // poolmaster-allow-computed-write: digits in order, so the test knows which box each score lands in; the draw itself shuffles them
    await getPrisma().contestSquaresDraw.create({ data: { contestId, seed: 'period-scores', rowDigits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], columnDigits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] } });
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

  it('leaves a final\'s quarters as they are while a root admin\'s waiver of its PERIOD_SCORES_DISAGREE finding stands, raising nothing though the feed\'s do not fit', async () => {
    const { event, externalId, teamId } = await quartersBracket();
    await publish(externalId, [finalWith(teamId, quartersOf(QUARTERS))]);
    const prisma = getPrisma();
    const [{ sportLeagueId }, provider] = await Promise.all([
      prisma.sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { sportLeagueId: true } }),
      prisma.provider.findUniqueOrThrow({ where: { code: 'BALLDONTLIE' }, select: { id: true } }),
    ]);
    await prisma.providerSyncFinding.create({
      data: {
        kind: ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE, severity: ProviderSyncFindingSeverity.WARNING, status: ProviderSyncFindingStatus.WAIVED,
        sportLeagueId, sportEventId: event.id, providerId: provider.id, providerValue: 'g1', firstSeenAt: new Date(), lastSeenAt: new Date(), statusChangedAt: new Date(),
      },
    });

    await publish(externalId, [finalWith(teamId, quartersOf([[7, 0], [3, 10], [13, 7], [6, 10]]))]);

    expect(await periodsOfGameOne(event.id)).toEqual(STORED_QUARTERS);
    await expect(disagreeFindings(event.id)).resolves.toEqual([{ providerValue: 'g1', status: ProviderSyncFindingStatus.WAIVED }]);

  });

  it('keeps the quarters a root admin enters on a synced game, live and at a final whose quarters fit, under a waived PERIOD_SCORES_DISAGREE finding, and settles its squares contest on them with the feed\'s final score', async () => {
    const { event, externalId, teamId, matches } = await quartersBracket();
    const contestId = await drawnSquaresOnGameOne(event.id, matches);
    const admin = await createTestUser({ isRootAdmin: true });
    const game = { providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston') };
    await publish(externalId, [{ ...game, state: ProviderGameState.IN_PROGRESS, homeScore: 0, awayScore: 0 }]);

    // The scoreboard at the end of the first three quarters, as the admin reads it: running totals.
    for (const [periodNumber, homeScore, awayScore] of [[1, 7, 0], [2, 10, 10], [3, 24, 17]] as const) {
      const response = await getApp().inject({
        method: 'PUT', url: `/api/v1/events/${event.id}/bracket/rounds/1/matches/1/periods/${String(periodNumber)}`, headers: admin.headers, payload: periodBody({ homeScore, awayScore }),
      });
      expect(response.statusCode).toBe(200);
    }
    const entered = await periodsOfGameOne(event.id);
    // The feed's own first quarter, live, then quarters of its own that fit the final.
    await publish(externalId, [{ ...game, state: ProviderGameState.IN_PROGRESS, homeScore: 24, awayScore: 17, periodScores: quartersOf([[3, 0]]) }]);
    await publish(externalId, [finalWith(teamId, quartersOf([[3, 4], [7, 6], [14, 7], [6, 10]]))]);
    await drainBackgroundJobs();

    expect(entered.filter(([sideNumber]) => sideNumber === HOME_SIDE).map(([, , , points]) => points)).toEqual([7, 3, 14]);
    expect(await periodsOfGameOne(event.id)).toEqual(entered);
    const findings = await getPrisma().providerSyncFinding.findMany({
      where: { sportEventId: event.id, kind: ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE }, select: { providerValue: true, status: true, statusChangedByUserId: true, waiveNote: true },
    });
    expect(findings).toEqual([{ providerValue: 'g1', status: ProviderSyncFindingStatus.WAIVED, statusChangedByUserId: admin.user.id, waiveNote: expect.stringContaining('root admin') }]);
    await expect(squaresOutcome(contestId)).resolves.toEqual({ status: ContestStatus.COMPLETED, winners: QUARTER_WINNERS });
  });

  it('hands a synced game\'s quarters back to the feed once a root admin resolves the waived finding their entry left', async () => {
    const { event, externalId, teamId } = await quartersBracket();
    const admin = await createTestUser({ isRootAdmin: true });
    await publish(externalId, [{ providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.IN_PROGRESS, homeScore: 9, awayScore: 0 }]);
    const response = await getApp().inject({
      method: 'PUT', url: `/api/v1/events/${event.id}/bracket/rounds/1/matches/1/periods/1`, headers: admin.headers, payload: periodBody({ homeScore: 9, awayScore: 0 }),
    });
    expect(response.statusCode).toBe(200);
    await getPrisma().providerSyncFinding.updateMany({ where: { sportEventId: event.id, kind: ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE }, data: { status: ProviderSyncFindingStatus.RESOLVED } });

    await publish(externalId, [finalWith(teamId, quartersOf(QUARTERS))]);

    expect(await periodsOfGameOne(event.id)).toEqual(STORED_QUARTERS);
  });

  it('keeps neither a root admin\'s quarter nor its finding when waiving the finding fails, since the entry is one unit of work', async () => {
    const { event, externalId, teamId } = await quartersBracket();
    const admin = await createTestUser({ isRootAdmin: true });
    await publish(externalId, [{ providerGameId: 'g1', homeTeamExternalId: teamId('Duke'), awayTeamExternalId: teamId('Houston'), state: ProviderGameState.IN_PROGRESS, homeScore: 9, awayScore: 0 }]);
    const before = await periodsOfGameOne(event.id);

    const response = await whileTableRefuses(getPrisma(), 'provider_sync_findings', 'UPDATE', () => getApp().inject({
      method: 'PUT', url: `/api/v1/events/${event.id}/bracket/rounds/1/matches/1/periods/1`, headers: admin.headers, payload: periodBody({ homeScore: 9, awayScore: 0 }),
    }));

    expect(response.statusCode).toBe(500);
    expect(await periodsOfGameOne(event.id)).toEqual(before);
    expect(await getPrisma().providerSyncFinding.count({ where: { sportEventId: event.id, kind: ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE } })).toBe(0);
  });

  it('pays a fixed set of statements for a batch of finals\' quarters that fit, however many Games: one read of the waived findings, one write of the periods and one finding close', async () => {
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
    // statement; the batch's waived findings, whose Games' periods a root admin holds, read once.
    expect(extra).toEqual([
      ['DELETE sport_event_round_match_game_side_result_period_scores', 1],
      ['INSERT sport_event_round_match_game_side_result_period_scores', 1],
      ['SELECT provider_sync_findings', 1],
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

describe('PrismaSportEventRoundMatchGameRepository notifications and provider ids', () => {
  /** The bracket's two semifinal Games, g1's and g2's. */
  async function semifinalGames() {
    const { event } = await linkedBracket();
    const games = await gamesOf(event.id);
    const gameOf = (providerGameId: string) => expectDefined(games.find((game) => game.providerGameId === providerGameId), providerGameId).id;
    return { event, g1: gameOf('g1'), g2: gameOf('g2') };
  }

  it('[of-event] findByProviderExternalIds reads the Game a provider id names in the event\'s league, leaving out the Game the same id names in another league', async () => {
    const { event, g1 } = await semifinalGames();
    const other = await linkedBracket(Sport.BASKETBALL, `Other id league ${randomUUID()}`);
    const otherG1 = expectDefined((await gamesOf(other.event.id)).find((game) => game.providerGameId === 'g1'), 'g1').id;

    const found = await new PrismaSportEventRoundMatchGameRepository(getAppPrisma()).findByProviderExternalIds(ProviderCode.BALLDONTLIE, { sportEventId: event.id }, ['g1']);

    expect(found.map((each) => each.game.id)).toEqual([g1]);
    expect(found.map((each) => each.game.id)).not.toContain(otherG1);
  });

  it('[of-provider-league] findByProviderExternalIds reads the Games a provider id names under the provider league a webhook names, and none under another provider league', async () => {
    const { event, g1 } = await semifinalGames();
    const { providerLeague } = await getPrisma().sportLeagueProviderMapping.findFirstOrThrow({
      where: { sportLeague: { sportEvents: { some: { id: event.id } } } },
      select: { providerLeague: { select: { code: true } } },
    });
    const games = new PrismaSportEventRoundMatchGameRepository(getAppPrisma());

    const named = await games.findByProviderExternalIds(ProviderCode.BALLDONTLIE, { providerLeagueCode: providerLeague.code }, ['g1']);
    const elsewhere = await games.findByProviderExternalIds(ProviderCode.BALLDONTLIE, { providerLeagueCode: providerLeague.code === 'nfl' ? 'nba' : 'nfl' }, ['g1']);

    expect(named.map((each) => each.game.id)).toContain(g1);
    expect(elsewhere.map((each) => each.game.id)).not.toContain(g1);
  });

  it('reads the provider ids a Game is mapped to, and not another Game\'s', async () => {
    const { g1 } = await semifinalGames();

    await expect(new PrismaSportEventRoundMatchGameRepository(getAppPrisma()).findProviderIdsOfGame(g1))
      .resolves.toEqual([{ providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalId: 'g1' }]);
  });

  it('records a game\'s notification on the Games it names and leaves the event\'s other Games unmarked', async () => {
    const { event, g1, g2 } = await semifinalGames();
    const receivedAt = new Date('2027-04-03T23:00:00.000Z');

    await new PrismaSportEventRoundMatchGameRepository(getAppPrisma()).recordProviderNotification([g1], receivedAt);

    const marked = await getPrisma().sportEventRoundMatchGame.findMany({ where: { sportEventId: event.id, id: { in: [g1, g2] } }, select: { id: true, lastProviderNotificationAt: true } });
    expect(new Map(marked.map((game) => [game.id, game.lastProviderNotificationAt]))).toEqual(new Map([[g1, receivedAt], [g2, null]]));
  });

  it('records an event\'s own notification on its Games in play and leaves a Game not yet due unmarked', async () => {
    const { event, g1, g2 } = await semifinalGames();
    const receivedAt = new Date('2027-04-03T23:00:00.000Z');
    await getPrisma().sportEventRoundMatchGame.update({ where: { id: g1 }, data: { status: MatchStatus.IN_PROGRESS } });
    await getPrisma().sportEventRoundMatchGame.update({ where: { id: g2 }, data: { status: MatchStatus.SCHEDULED, scheduledDate: new Date('2027-04-10T00:00:00.000Z'), scheduledDatePrecision: StartPrecision.DATE_TIME } });

    await new PrismaSportEventRoundMatchGameRepository(getAppPrisma()).recordEventNotification([event.id], receivedAt);

    const marked = await getPrisma().sportEventRoundMatchGame.findMany({ where: { id: { in: [g1, g2] } }, select: { id: true, lastProviderNotificationAt: true } });
    expect(new Map(marked.map((game) => [game.id, game.lastProviderNotificationAt]))).toEqual(new Map([[g1, receivedAt], [g2, null]]));
  });
});

describe('SYNC_EVENT_SCORES job', () => {
  it('[run-twice] a retry that reads the same scores writes no score, status, result or job again, only its own sync run', async () => {
    const { event, externalId, teamId, matches } = await linkedBracket(Sport.BASKETBALL, `Scores Twice League ${randomUUID().slice(0, 8)}`);
    const prisma = getPrisma();
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: event.sportLeagueId }, select: { id: true } });
    await prisma.sportLeague.update({ where: { id: event.sportLeagueId }, data: { selectedProviderMappingId: mapping.id } });
    const games: GameScoreUpdate[] = [
      { providerGameId: 'g1', homeTeamExternalId: teamId('Houston'), awayTeamExternalId: teamId('Duke'), state: ProviderGameState.FINAL, homeScore: 67, awayScore: 70 },
      { providerGameId: 'g2', homeTeamExternalId: teamId('Auburn'), awayTeamExternalId: teamId('Florida'), state: ProviderGameState.IN_PROGRESS, homeScore: 40, awayScore: 38 },
    ];
    const provider = fakeSportDataProvider({ providerId: PROVIDER, getLiveScores: jest.fn(async () => ({ category: 'GAME' as const, externalEventId: externalId, games })) });
    const eventSyncJobs = integrationEventSyncJobs(registryWith(provider), {
      onEventDetail: () => Promise.reject(new Error('a scores job loads no event detail')),
      onLiveScores: (result, scope) => publishResult(result, scope),
    }, { schedule: { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults({})) }, findings: integrationSyncFindings() });
    const jobId = randomUUID();
    const run = (attempt: number) => eventSyncJobs.run(ProviderSyncKind.SCORES, { of: EventSyncOf.OWN_RUN, sportEventId: event.id }, { jobId, attempt, trigger: JobTrigger.SYSTEM });

    await run(1);
    const [first, second] = await viewsOf(matches, event.id);
    expect(first).toMatchObject({ status: MatchStatus.COMPLETED, homeScore: 70, awayScore: 67 });
    expect(second).toMatchObject({ status: MatchStatus.IN_PROGRESS, homeScore: 40, awayScore: 38 });

    await expectSecondRunWritesNothing(() => run(2), { addsOnly: SYNC_RUN_PER_TRY });
  });
});
