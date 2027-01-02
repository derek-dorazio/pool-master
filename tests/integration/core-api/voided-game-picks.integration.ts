import { refusedFieldOf } from '@poolmaster/contract/error-details';
import type { ErrorEnvelope } from '@poolmaster/shared/dto';
import { expectCountsWithin, recordStatements, statementCounts } from '../statement-log';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
/**
 * Picks on a game that will not be played in its week are voided (#2016), end to end against real
 * Postgres: the provider's write that postpones a game, or moves it to another week, raises
 * `GAMES_POSTPONED_OR_MOVED` in its own transaction, its `VOID_UNPLAYED_GAME_PICKS` job runs, and
 * the pick is voided with its reason. A pick'em week voided short before kickoff is a draft again;
 * a survivor entry's voided team is free to pick again. A game a root admin calls off on a synced
 * week (#3284) is held against the feed until the feed agrees or the admin removes it. No mocks.
 */
import { viaJobHandler } from '../../support/in-memory-background-jobs';
import { expect } from '@jest/globals';
import {
  BackgroundJobType,
  SeasonSlotStatus,
  ContestEntryStatus,
  ContestStatus,
  ContestType,
  PickEmMode,
  PredictionVoidReason,
  ProviderGameState,
  SportEventStatus,
  contestEntrySlotStatus,
  ProviderCode,
  AdminEntryReach,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideRemoval,
  AdminOverrideStatus,
  JobTrigger,
  MatchStatus,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  ProviderSyncKind,
  GameSidePickRefusal,
} from '@poolmaster/shared/domain';
import { zProviderSyncFindingCountsResponse } from '@poolmaster/contract/sdk/schemas';
import { sideLineBody } from '../../support/match-requests';
import type { AdminOverrideResponse, CallOffEventRoundResponse, EnterGameStatusResponse, GameScoreUpdate, RoundCallOffResponse } from '@poolmaster/shared/dto';
import { slotLabel } from '@poolmaster/shared/display-strings';
import { publishLiveScoreUpdate } from '../../../packages/core-api/src/modules/ingestion/core/score-publisher';
import { headToHeadScoringFamily } from '../../../packages/core-api/src/modules/scoring-families/head-to-head';
import { reopenVoidedEntryWeeksJobHandler, voidUnplayedGamePicksJobHandler } from '../../../packages/core-api/src/modules/selections/void-game-picks-job';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { contestOnEvents, contestTemplateId, entrySlotOfEventInFixture } from '../../support/contest-rows';
import { squaresGameCreate } from '../../support/squares-game-row';
import { testDomainEvents } from '../../support/domain-events';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { rowSideId, rowSideTeam } from '../../support/match-rows';
import { asJobUnit,
  cleanupTestData,
  getAppPrisma,
  getPrisma,
  integrationBackgroundJobs,
  integrationSyncFindings,
  setupIntegrationTests,
  teardownIntegrationTests, integrationAdapters, integrationPredictionService,
  integrationEventDerivations, holdingBackgroundJobs, providerRowIdOf, createTestUser, getApp, getProviderRegistry, integrationOwners, } from '../helpers';
import { fakeSportDataProvider } from '../../support/fake-sport-data-provider';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { selectSyncProvider } from '../../support/league-sync';
import { mapEventToProvider } from '../../support/event-edition';
import { seedFootballWeek, seedLeagueWithTeams } from '../list-route-seeds';
import { expectSameStatementCount } from '../query-scaling';
import { expectSecondRunWritesNothing } from '../run-twice';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { resultsVersionsSince } from '../results-version';

/** The seeded BALLDONTLIE Provider row the syncs' findings are raised under (#3406), read once the database is set up. */
let PROVIDER_ROW_ID: string;

/** Weeks of one season far ahead, so no pick has locked. */
const WEEK_1 = new Date('2099-10-04T17:00:00.000Z');
const HOUR_MS = 60 * 60_000;
const WEEK_2 = new Date('2099-10-11T17:00:00.000Z');
const WEEK_3 = new Date('2099-10-18T17:00:00.000Z');

beforeAll(async () => { await setupIntegrationTests(); PROVIDER_ROW_ID = await providerRowIdOf(ProviderCode.BALLDONTLIE); });
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const PROVIDER = ProviderCode.BALLDONTLIE;

type Week = Awaited<ReturnType<typeof seedFootballWeek>>;
type Game = Week['games'][number];

/** A two-game NFL week of a season still to come, whose teams the provider knows by id, as a synced week's are. */
async function providerWeek(startDate: Date, { undatedRound = false, games = 2 }: { undatedRound?: boolean; games?: number } = {}) {
  const prisma = getPrisma();
  const week = await seedFootballWeek({ games, startDate, status: SportEventStatus.SCHEDULED, undatedRound, championshipYear: startDate.getUTCFullYear() });
  const field = await prisma.sportEventParticipant.findMany({ where: { sportEventId: week.event.id }, select: { id: true, participantId: true } });
  const { sportLeagueId } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: week.event.id }, select: { sportLeagueId: true } });
  await prisma.sportLeagueParticipantProviderMapping.createMany({
    data: field.map((row) => ({ participantId: row.participantId, sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: `team-${row.participantId}` })),
  });
  const participantOf = (sportEventParticipantId: string | null) => expectDefined(field.find((row) => row.id === sportEventParticipantId), 'field row').participantId;
  /** The provider's id of the team on the game's side. */
  const teamId = (game: Game, sideNumber: number) => `team-${participantOf(rowSideTeam(game, sideNumber))}`;
  /** The provider's id of the game's Game 1. */
  const providerGameId = async (game: Game) => (await prisma.sportEventRoundMatchGameProviderMapping.findFirstOrThrow({
    where: { game: { sportEventRoundMatchId: game.id, gameNumber: 1 } }, select: { externalId: true },
  })).externalId;
  return { ...week, teamId, providerGameId, participantOf };
}

/**
 * An OPEN contest over the weeks with one entry, its first week SUBMITTED with the home team
 * picked in every game: a confidence pick'em pool, each pick's value its game number, or a
 * survivor pool picking week 1's first game.
 */
async function enteredContest(contestType: typeof ContestType.PICK_EM | typeof ContestType.SURVIVOR, weeks: readonly Week[]) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(1);
  const squad = expectDefined(seeded.squads[0]);
  const [first] = weeks;
  const firstWeek = expectDefined(first);
  const contest = await prisma.contest.create({
    data: {
      leagueId: seeded.league.id,
      ...(await contestOnEvents(prisma, weeks.map((week) => week.event.id))),
      name: `Voids ${seeded.suffix}`,
      status: ContestStatus.OPEN,
      contestType,
    },
  });
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)),
      contestId: contest.id,
      templateId: await contestTemplateId(prisma, contest.id),
      rulesConfigurationId: await newRulesConfigurationId(prisma, contestType === ContestType.PICK_EM
        ? { contestType, mode: PickEmMode.CONFIDENCE, rankedTopN: null }
        : { contestType, lives: 1, reuseTeamsOnceAllUsed: true }),
    },
  });
  const stored = expectDefined(await integrationAdapters().contests.findWithDrawById(contest.id));
  const slotOf = (week: Week) => expectDefined(entrySlotOfEventInFixture(stored, week.event.id));
  const entry = await prisma.contestEntry.create({
    data: {
      contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name,
      slots: { create: weeks.map((week, index) => ({ contestSeasonSlotId: slotOf(week), ...(index === 0 ? { status: 'SUBMITTED', submittedAt: new Date(), tiebreakerValue: 41 } : {}) })) },
    },
  });
  const picked = contestType === ContestType.PICK_EM ? firstWeek.games : firstWeek.games.slice(0, 1);
  await prisma.contestEntryRoundMatchPrediction.createMany({
    data: picked.map((game, index) => ({
      contestEntryId: entry.id,
      sportEventRoundMatchId: game.id,
      sportEventParticipantId: expectDefined(rowSideTeam(game, HOME_SIDE) ?? undefined),
      sportEventRoundMatchSideId: rowSideId(game, HOME_SIDE),
      confidence: contestType === ContestType.PICK_EM ? index + 1 : null,
      pickedAt: new Date(),
    })),
  });
  const owner = await prisma.squadMembership.findFirstOrThrow({ where: { squadId: squad.id } });
  const weekStatus = async (week: Week) => contestEntrySlotStatus(
    expectDefined(await integrationAdapters().entriesWithSquads.findByIdWithSquad(entry.id)),
    slotOf(week),
  );
  const picksOf = (game: Game) => prisma.contestEntryRoundMatchPrediction.findMany({
    where: { contestEntryId: entry.id, sportEventRoundMatchId: game.id }, select: { voidedAt: true, voidReason: true },
  });
  const viewOf = (week: Week) => ({ contestId: contest.id, entryId: entry.id, sportEventId: week.event.id, contestSeasonSlotId: slotOf(week), actorUserId: owner.userId });
  return { contestId: contest.id, weekStatus, picksOf, viewOf };
}

/** The provider's games written as the app writes them, for the week the scores job is about. */
function publish(sportEventId: string, games: GameScoreUpdate[]) {
  const { queue } = integrationBackgroundJobs();
  const domainEvents = testDomainEvents({ queue });
  return viaJobHandler(() => asJobUnit(() => publishLiveScoreUpdate(
    { category: 'GAME', unreadGames: [], games },
    { sportEventId },
    {
      years: integrationAdapters().championshipYears,
      now: () => new Date(),
      ports: integrationAdapters(),
      providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID,
      domainEvents,
      scoringFamilyForEvent: () => headToHeadScoringFamily,
      findings: integrationSyncFindings(),
      derivations: integrationEventDerivations(),
    },
  )));
}

/** Runs the queued void jobs as the app's runner does, answering any other job the write queued with no change. */
async function runVoidJobs() {
  const predictions = integrationPredictionService(getAppPrisma(), { logger: fakeLogger(), domainEvents: testDomainEvents({ queue: integrationBackgroundJobs().queue }) });
  const queued = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.VOID_UNPLAYED_GAME_PICKS }, select: { payload: true } });
  const others = await getPrisma().backgroundJob.findMany({ where: { type: { not: BackgroundJobType.VOID_UNPLAYED_GAME_PICKS } }, select: { type: true } });
  const runner = integrationBackgroundJobs().runWith({
    ...Object.fromEntries(others.map(({ type }) => [type, async () => ({ changedCount: 0 })])),
    VOID_UNPLAYED_GAME_PICKS: async (payload) => ({ changedCount: (await predictions.voidUnplayedGamePicks(payload.sportEventId)).voidedCount }),
    REOPEN_VOIDED_ENTRY_WEEKS: async (payload) => ({ changedCount: (await predictions.reopenVoidedEntryWeeks(payload.sportEventId, payload.contestId)).reopenedCount }),
  });
  await runner.drain();
  return queued.map(({ payload }) => payload);
}

describe('picks on a game the provider postpones or moves are voided (#2016)', () => {
  it('voids a pick\'em pick on the game the provider postpones, with its reason, and keeps the week submitted: the voided game keeps its value in the range', async () => {
    const week = await providerWeek(WEEK_1);
    const [postponed, played] = week.games.map((game) => expectDefined(game));
    const { weekStatus, picksOf } = await enteredContest(ContestType.PICK_EM, [week]);
    expect(await weekStatus(week)).toBe(ContestEntryStatus.SUBMITTED);

    await publish(week.event.id, [{
      providerGameId: await week.providerGameId(expectDefined(postponed)), homeTeamExternalId: week.teamId(expectDefined(postponed), HOME_SIDE), awayTeamExternalId: week.teamId(expectDefined(postponed), AWAY_SIDE),
      state: ProviderGameState.POSTPONED, homeScore: null, awayScore: null,
    }]);

    expect(await runVoidJobs()).toEqual([{ sportEventId: week.event.id }]);
    expect(await picksOf(expectDefined(postponed))).toEqual([{ voidedAt: expect.any(Date), voidReason: PredictionVoidReason.GAME_POSTPONED }]);
    expect(await picksOf(expectDefined(played))).toEqual([{ voidedAt: null, voidReason: null }]);
    // The game left keeps its 2, still within the week's 1 to 2: the postponed game's place stays in
    // the range, its voided pick keeps its value and scores 0 (#2674).
    expect(await weekStatus(week)).toBe(ContestEntryStatus.SUBMITTED);
  });

  it('voids a survivor pick on the game the provider moves to another week, with its reason and the week it moved to, and frees its team to be picked again', async () => {
    const week1 = await providerWeek(WEEK_1);
    const week2 = await providerWeek(WEEK_2);
    const moved = expectDefined(week1.games[0]);
    const { picksOf, viewOf } = await enteredContest(ContestType.SURVIVOR, [week1, week2]);
    const service = integrationPredictionService(getAppPrisma(), { logger: fakeLogger(), domainEvents: testDomainEvents() });
    const pickedTeam = week1.participantOf(rowSideTeam(moved, HOME_SIDE));
    // The team plays in week 2 too, so week 2's side says whether it has been used.
    await getPrisma().sportEventParticipant.update({ where: { id: expectDefined(rowSideTeam(expectDefined(week2.games[1]), HOME_SIDE)) }, data: { participantId: pickedTeam } });
    const usedInWeek2 = async () => (await service.getGamePicks(viewOf(week2))).games
      .flatMap((game) => game.sides.flatMap((side) => (side.pickRefusal === GameSidePickRefusal.TEAM_USED ? [side.predictedTeam?.participantId] : [])));
    expect(await usedInWeek2()).toEqual([pickedTeam]);

    // The provider now lists week 1's game in week 2, between week 2's first game's teams.
    const into = expectDefined(week2.games[0]);
    await publish(week2.event.id, [{
      providerGameId: await week1.providerGameId(moved), homeTeamExternalId: week2.teamId(into, HOME_SIDE), awayTeamExternalId: week2.teamId(into, AWAY_SIDE),
      state: ProviderGameState.SCHEDULED, homeScore: null, awayScore: null,
    }]);

    expect(await runVoidJobs()).toEqual([{ sportEventId: week1.event.id }]);
    expect(await picksOf(moved)).toEqual([{ voidedAt: expect.any(Date), voidReason: PredictionVoidReason.GAME_MOVED }]);
    expect(await usedInWeek2()).toEqual([]);
    // The voided pick names the week its game now plays in, as every screen names that slot.
    const week2Slot = expectDefined((await integrationOwners().events.sportEventRoundMatches.findResultsBySportEvent(week2.event.id)).at(0)).slot;
    expect((await service.getGamePicks(viewOf(week1))).voidedPicks).toEqual([
      expect.objectContaining({ sportEventRoundMatchId: moved.id, reason: PredictionVoidReason.GAME_MOVED, movedToSlotName: slotLabel(week2Slot) }),
    ]);
  });
});


describe('the slot a moved game went to, read for voided picks (#2016)', () => {
  it('names a series by the slot its earliest moved Game went to, whatever order its Games were stored in, and answers only the matches asked', async () => {
    const prisma = getPrisma();
    const matches = integrationOwners().events.sportEventRoundMatches;
    const from = await seedFootballWeek({ games: 2, startDate: WEEK_1, status: SportEventStatus.SCHEDULED, championshipYear: WEEK_1.getUTCFullYear() });
    const second = await seedFootballWeek({ games: 1, startDate: WEEK_2, status: SportEventStatus.SCHEDULED, championshipYear: WEEK_2.getUTCFullYear() });
    const third = await seedFootballWeek({ games: 1, startDate: WEEK_3, status: SportEventStatus.SCHEDULED, championshipYear: WEEK_3.getUTCFullYear() });
    const gameOf = async (sportEventId: string) => prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId } });
    const [series, other] = from.games;
    const gameOne = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: series.id } });
    // The series' Game 3 stored before its Game 2, and moved to a later week than Game 2; Game 1 not moved.
    const later = { sportEventId: gameOne.sportEventId, sportEventRoundMatchId: series.id, sportEventSlotId: gameOne.sportEventSlotId };
    await prisma.sportEventRoundMatchGame.create({ data: { ...later, gameNumber: 3, movedToGameId: (await gameOf(third.event.id)).id } });
    await prisma.sportEventRoundMatchGame.create({ data: { ...later, gameNumber: 2, movedToGameId: (await gameOf(second.event.id)).id } });
    // Another match of the week, moved too, and not asked for.
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: other.id }, data: { movedToGameId: (await gameOf(third.event.id)).id } });
    const secondWeekSlot = expectDefined((await matches.findResultsBySportEvent(second.event.id)).at(0)).slot;

    const slots = await matches.findMovedToSlots([series.id]);

    expect([...slots]).toEqual([[series.id, secondWeekSlot]]);
  });

  it('reads the slots of 2 and of 20 moved games in the same statements', async () => {
    const prisma = getPrisma();
    const matches = integrationOwners().events.sportEventRoundMatches;
    await expectSameStatementCount({
      seed: async (rows) => {
        const from = await seedFootballWeek({ games: rows, startDate: WEEK_1, status: SportEventStatus.SCHEDULED, championshipYear: WEEK_1.getUTCFullYear() });
        const to = await seedFootballWeek({ games: rows, startDate: WEEK_2, status: SportEventStatus.SCHEDULED, championshipYear: WEEK_2.getUTCFullYear() });
        const targets = await prisma.sportEventRoundMatchGame.findMany({ where: { sportEventId: to.event.id }, select: { id: true } });
        const sources = await prisma.sportEventRoundMatchGame.findMany({ where: { sportEventId: from.event.id }, select: { id: true } });
        await Promise.all(sources.map((game, index) => prisma.sportEventRoundMatchGame.update({ where: { id: game.id }, data: { movedToGameId: expectDefined(targets[index]).id } })));
        return from.games.map((game) => game.id);
      },
      call: (matchIds) => matches.findMovedToSlots(matchIds),
      rowsShown: (slots) => slots.size,
    });
  });
});

/** A survivor pool over weeks 1 and 2 whose entry's week 1 is SUBMITTED on week 1's first game, `count` of them. */
async function survivorPools(count: number, weeks: readonly Week[]) {
  const pools = [];
  for (let index = 0; index < count; index += 1) {
    pools.push(await enteredContest(ContestType.SURVIVOR, weeks));
  }
  return pools;
}

/** Postpones the game through the provider's write, as the feed does. */
async function postpone(week: Awaited<ReturnType<typeof providerWeek>>, game: Game) {
  await publish(week.event.id, [{
    providerGameId: await week.providerGameId(game), homeTeamExternalId: week.teamId(game, HOME_SIDE), awayTeamExternalId: week.teamId(game, AWAY_SIDE),
    state: ProviderGameState.POSTPONED, homeScore: null, awayScore: null,
  }]);
}

const predictionsOnApp = () => integrationPredictionService(getAppPrisma(), { logger: fakeLogger(), domainEvents: testDomainEvents({ queue: integrationBackgroundJobs().queue }) });

const reopenJobPayloads = async () => (await getPrisma().backgroundJob.findMany({
  where: { type: BackgroundJobType.REOPEN_VOIDED_ENTRY_WEEKS }, select: { payload: true }, orderBy: { createdAt: 'asc' },
})).map(({ payload }) => payload);

const ENTRY_LOCK = { contest_entries: { columns: ['updated_at'], reason: 'the week is read under the entry\'s row lock, which a stamp of updated_at takes' } };

describe('VOID_UNPLAYED_GAME_PICKS job', () => {
  it('voids the picks in every pool on the event in one write and queues one REOPEN_VOIDED_ENTRY_WEEKS job per pool it voided in, reopening no pool\'s week itself (#2916)', async () => {
    const week1 = await providerWeek(WEEK_1);
    const week2 = await providerWeek(WEEK_2);
    const [first, second] = await survivorPools(2, [week1, week2]);
    await postpone(week1, expectDefined(week1.games[0]));
    await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.VOID_UNPLAYED_GAME_PICKS } });

    await expect(voidUnplayedGamePicksJobHandler(predictionsOnApp())({ sportEventId: week1.event.id })).resolves.toEqual({ changedCount: 2, result: { contestCount: 2 } });

    expect(await reopenJobPayloads()).toEqual(expect.arrayContaining([
      { sportEventId: week1.event.id, contestId: expectDefined(first).contestId },
      { sportEventId: week1.event.id, contestId: expectDefined(second).contestId },
    ]));
    expect(await reopenJobPayloads()).toHaveLength(2);
    expect([await expectDefined(first).weekStatus(week1), await expectDefined(second).weekStatus(week1)]).toEqual([ContestEntryStatus.SUBMITTED, ContestEntryStatus.SUBMITTED]);
  });

  it('voids the picks of 2 and of 20 pools on the event, and queues their reopen jobs, in the same statements (#2916)', async () => {
    await expectSameStatementCount({
      seed: async (rows) => {
        const week1 = await providerWeek(WEEK_1);
        const week2 = await providerWeek(WEEK_2);
        await survivorPools(rows, [week1, week2]);
        await postpone(week1, expectDefined(week1.games[0]));
        return week1.event.id;
      },
      call: (sportEventId) => predictionsOnApp().voidUnplayedGamePicks(sportEventId),
      rowsShown: (result) => result.contestCount,
    });
  });

  it('[run-twice] a second run after the picks are voided voids nothing more and queues no second rebuild or reopen job', async () => {
    const week = await providerWeek(WEEK_1);
    const postponed = expectDefined(week.games[0]);
    const { picksOf } = await enteredContest(ContestType.PICK_EM, [week]);
    await postpone(week, postponed);
    const handler = voidUnplayedGamePicksJobHandler(predictionsOnApp());

    await expect(handler({ sportEventId: week.event.id })).resolves.toMatchObject({ changedCount: 1 });
    expect(await picksOf(postponed)).toEqual([{ voidedAt: expect.any(Date), voidReason: PredictionVoidReason.GAME_POSTPONED }]);

    await expect(expectSecondRunWritesNothing(() => handler({ sportEventId: week.event.id }))).resolves.toBe(DISCARD_BACKGROUND_JOB);
  });

  it('gives the event a new results version with a void, and none with a second run that voids nothing (#3113)', async () => {
    const week = await providerWeek(WEEK_1);
    await enteredContest(ContestType.PICK_EM, [week]);
    await postpone(week, expectDefined(week.games[0]));
    const handler = voidUnplayedGamePicksJobHandler(predictionsOnApp());
    const since = await resultsVersionsSince([week.event.id]);

    await handler({ sportEventId: week.event.id });
    const [voided] = await since();
    await handler({ sportEventId: week.event.id });

    expect(voided).toBe(1);
    expect(await since()).toEqual([1]);
  });

  it('[late-data] a second game postponed after the first void ran voids its picks and queues the pool\'s reopen job again, which reopens what the new void left short', async () => {
    const week1 = await providerWeek(WEEK_1);
    const week2 = await providerWeek(WEEK_2);
    const [firstGame, secondGame] = week1.games.map((game) => expectDefined(game));
    const pool = expectDefined((await survivorPools(1, [week1, week2]))[0]);
    const predictions = predictionsOnApp();
    // The pool's pick is on the second game; the first game's postponement voids nothing of it.
    await getPrisma().contestEntryRoundMatchPrediction.updateMany({
      where: { sportEventRoundMatchId: expectDefined(firstGame).id },
      data: { sportEventRoundMatchId: expectDefined(secondGame).id, sportEventParticipantId: expectDefined(rowSideTeam(expectDefined(secondGame), HOME_SIDE) ?? undefined), sportEventRoundMatchSideId: rowSideId(expectDefined(secondGame), HOME_SIDE) },
    });
    await postpone(week1, expectDefined(firstGame));
    await expect(predictions.voidUnplayedGamePicks(week1.event.id)).resolves.toEqual({ voidedCount: 0, contestCount: 0 });

    await postpone(week1, expectDefined(secondGame));
    await expect(predictions.voidUnplayedGamePicks(week1.event.id)).resolves.toEqual({ voidedCount: 1, contestCount: 1 });
    expect(await reopenJobPayloads()).toEqual([{ sportEventId: week1.event.id, contestId: pool.contestId }]);
    await expect(predictions.reopenVoidedEntryWeeks(week1.event.id, pool.contestId)).resolves.toEqual({ reopenedCount: 1 });
    expect(await pool.weekStatus(week1)).toBe(ContestEntryStatus.DRAFT);
  });
});

describe('REOPEN_VOIDED_ENTRY_WEEKS job', () => {
  it('sends back to draft only its own pool\'s week a void left short, before the week\'s first kickoff, leaving another pool on the event for its own job (#2916)', async () => {
    const week1 = await providerWeek(WEEK_1);
    const week2 = await providerWeek(WEEK_2);
    const [first, second] = (await survivorPools(2, [week1, week2])).map((pool) => expectDefined(pool));
    await postpone(week1, expectDefined(week1.games[0]));
    const predictions = predictionsOnApp();
    await predictions.voidUnplayedGamePicks(week1.event.id);
    const reopen = reopenVoidedEntryWeeksJobHandler(predictions);

    await expect(reopen({ sportEventId: week1.event.id, contestId: expectDefined(first).contestId })).resolves.toEqual({ changedCount: 1 });
    expect([await expectDefined(first).weekStatus(week1), await expectDefined(second).weekStatus(week1)]).toEqual([ContestEntryStatus.DRAFT, ContestEntryStatus.SUBMITTED]);
    await expect(reopen({ sportEventId: week1.event.id, contestId: expectDefined(second).contestId })).resolves.toEqual({ changedCount: 1 });
    expect(await expectDefined(second).weekStatus(week1)).toBe(ContestEntryStatus.DRAFT);
  });

  /** What a reopen reads of any pool's week, and the two rows it writes. */
  const REOPEN_CEILINGS = [
    ['SELECT contest_configurations', 1],
    ['SELECT contest_entries', 2],
    ['SELECT contest_entry_slots', 2],
    ['SELECT contests', 1],
    ['SELECT sport_league_competition_slots', 1],
    ['SELECT sport_league_competitions', 1],
    ['SELECT sport_league_phases', 1],
    ['SELECT sport_league_season_competition_slots', 1],
    ['UPDATE contest_entries', 1],
    ['UPDATE contest_entry_slots', 1],
  ] as const;

  it.each([
    [ContestType.PICK_EM, [
      ['SELECT contest_entry_round_match_predictions', 2],
      ['SELECT contest_season_slots', 1],
      ['SELECT sport_event_participants', 1],
      ['SELECT sport_event_round_matches', 3],
      ['SELECT sport_event_rounds', 1],
      ['SELECT sport_event_slots', 2],
      ['SELECT sport_events', 1],
    ]],
    // A survivor's check also reads its other weeks, and the field its used teams are told by.
    [ContestType.SURVIVOR, [
      ['SELECT contest_entry_round_match_predictions', 3],
      ['SELECT contest_season_slots', 2],
      ['SELECT sport_event_participants', 4],
      ['SELECT sport_event_round_matches', 4],
      ['SELECT sport_event_rounds', 2],
      ['SELECT sport_event_slots', 3],
      ['SELECT sport_events', 2],
      ['SELECT sport_league_season_competition_slot_bracket_seats', 1],
    ]],
  ] as const)('reopens a %s week reading only what its check does: the entry once, its picks under the lock, and no team name, member or scoring (#3989)', async (contestType, ceilings) => {
    const week1 = await providerWeek(WEEK_1);
    const week2 = await providerWeek(WEEK_2);
    const pool = await enteredContest(contestType, [week1, week2]);
    if (contestType === ContestType.PICK_EM) {
      // A week with its other game unpicked is short whatever the void does, so the reopen writes.
      await getPrisma().contestEntryRoundMatchPrediction.deleteMany({ where: { sportEventRoundMatchId: expectDefined(week1.games[1]).id } });
    }
    await postpone(week1, expectDefined(week1.games[0]));
    const predictions = predictionsOnApp();
    await predictions.voidUnplayedGamePicks(week1.event.id);

    const { result, statements } = await recordStatements(() => predictions.reopenVoidedEntryWeeks(week1.event.id, pool.contestId));

    expect(result).toEqual({ reopenedCount: 1 });
    expectCountsWithin(statementCounts(statements), [...REOPEN_CEILINGS, ...ceilings]);
    // No scoring is joined to the rules, and a pick'em's event is its own row, with no sport league.
    const sql = statements.map((statement) => statement.sql).join('\n');
    expect(sql).not.toContain('contest_scoring_finish_points');
    if (contestType === ContestType.PICK_EM) expect(sql).not.toContain('"sport_leagues"');
  });

  it('[run-twice] a second run after the pool\'s week went back to draft reopens nothing and writes nothing', async () => {
    const week1 = await providerWeek(WEEK_1);
    const week2 = await providerWeek(WEEK_2);
    const pool = expectDefined((await survivorPools(1, [week1, week2]))[0]);
    await postpone(week1, expectDefined(week1.games[0]));
    const predictions = predictionsOnApp();
    await predictions.voidUnplayedGamePicks(week1.event.id);
    const reopen = reopenVoidedEntryWeeksJobHandler(predictions);
    await expect(reopen({ sportEventId: week1.event.id, contestId: pool.contestId })).resolves.toEqual({ changedCount: 1 });

    await expect(expectSecondRunWritesNothing(() => reopen({ sportEventId: week1.event.id, contestId: pool.contestId }), { ignoreColumns: ENTRY_LOCK }))
      .resolves.toBe(DISCARD_BACKGROUND_JOB);
  });

  it('[late-data] reopens a week whose pick an earlier void run voided before it was lost, reading every voided pick of its pool on the games, not only a new void\'s', async () => {
    const week1 = await providerWeek(WEEK_1);
    const week2 = await providerWeek(WEEK_2);
    const pool = expectDefined((await survivorPools(1, [week1, week2]))[0]);
    const postponed = expectDefined(week1.games[0]);
    await postpone(week1, postponed);
    const predictions = predictionsOnApp();
    await predictions.voidUnplayedGamePicks(week1.event.id);
    // The event job ran again (its picks already voided) before the pool's job: nothing is voided again.
    await expect(predictions.voidUnplayedGamePicks(week1.event.id)).resolves.toEqual({ voidedCount: 0, contestCount: 0 });

    await expect(predictions.reopenVoidedEntryWeeks(week1.event.id, pool.contestId)).resolves.toEqual({ reopenedCount: 1 });
    expect(await pool.weekStatus(week1)).toBe(ContestEntryStatus.DRAFT);
  });
});

// A root admin calls off a single game of a synced week the feed has not (#3284): the status is
// written through its owner's move with an AdminOverride on the Game, the score sync then leaves
// the game as entered until the feed says the same, and Remove puts the game back for the feed.
describe('a root admin\'s cancellation of a synced game (#3284)', () => {
  const NOTE = 'The league called it off for weather.';

  /**
   * Turns the week's scores sync on, with its provider running here: the week's id at the provider,
   * and the league's mapping to the provider's NFL selected for its syncs, as its settings Save does.
   */
  // The week is the seeded league's, so its sync provider is put back to none after each test:
  // a later file counting the provider's synced leagues must not see this one's.
  const syncedLeagueIds = new Set<string>();
  afterEach(async () => {
    for (const sportLeagueId of syncedLeagueIds) await selectSyncProvider(getPrisma(), sportLeagueId, null);
    syncedLeagueIds.clear();
  });

  async function syncTheWeek(sportEventId: string) {
    getProviderRegistry().register(fakeSportDataProvider({ providerCode: PROVIDER }));
    const { sportLeagueId } = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { sportLeagueId: true } });
    syncedLeagueIds.add(sportLeagueId);
    await mapEventToProvider(getPrisma(), sportEventId, { providerCode: PROVIDER, externalId: `week-${sportEventId}` }, 'nfl');
    const mapping = await getPrisma().sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId, providerLeague: { code: 'nfl', provider: { code: PROVIDER } } }, select: { id: true } });
    await selectSyncProvider(getPrisma(), sportLeagueId, mapping.id);
  }

  /** A synced week with a pick'em pool on it, a root admin, and what a test reads of Game 1's status, overrides and findings. */
  async function cancellableWeek(startDate: Date = WEEK_1) {
    const week = await providerWeek(startDate);
    const [cancelled, played] = week.games.map((game) => expectDefined(game));
    const contest = await enteredContest(ContestType.PICK_EM, [week]);
    const admin = await createTestUser({ isRootAdmin: true });
    const { id: gameId } = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: expectDefined(cancelled).id, gameNumber: 1 }, select: { id: true } });
    const enter = (status: MatchStatus = MatchStatus.CANCELLED, note: string | null = NOTE) => getApp().inject({
      method: 'PUT', url: `/api/v1/events/${week.event.id}/games/${gameId}/status`, headers: admin.headers, payload: { status, note },
    });
    /** The provider's game of the cancelled match, in the state given. */
    const feedSays = async (state: ProviderGameState, [homeScore, awayScore]: readonly [number | null, number | null] = [null, null], game: Game = expectDefined(cancelled)) => publish(week.event.id, [{
      providerGameId: await week.providerGameId(game), homeTeamExternalId: week.teamId(game, HOME_SIDE), awayTeamExternalId: week.teamId(game, AWAY_SIDE),
      state, homeScore, awayScore,
    }]);
    const statusOf = async () => (await getPrisma().sportEventRoundMatch.findUniqueOrThrow({ where: { id: expectDefined(cancelled).id }, select: { status: true } })).status;
    const overrides = async () => (await getPrisma().adminOverride.findMany({
      where: { sportEventRoundMatchGameId: gameId }, select: { fact: true, kind: true, status: true, closeReason: true, note: true }, orderBy: { enteredAt: 'asc' },
    }));
    const findings = async () => (await getPrisma().providerSyncFinding.findMany({
      where: { sportEventId: week.event.id, adminOverrideId: { not: null } }, select: { kind: true, status: true, seenCount: true },
    })).map((row) => [row.kind, row.status, row.seenCount] as const);
    const onlyOverrideId = async () => (await getPrisma().adminOverride.findFirstOrThrow({ where: { sportEventRoundMatchGameId: gameId }, select: { id: true }, orderBy: { enteredAt: 'desc' } })).id;
    return { week, played: expectDefined(played), contest, admin, gameId, cancelledMatchId: expectDefined(cancelled).id, enter, feedSays, statusOf, overrides, findings, onlyOverrideId };
  }

  /** A synced week of `games` games with a pick'em pool on it, and a root admin's call-off of each game by number. */
  async function callOffWeek(games: number) {
    const week = await providerWeek(WEEK_1, { games });
    await enteredContest(ContestType.PICK_EM, [week]);
    const admin = await createTestUser({ isRootAdmin: true });
    const gameIds = await Promise.all(week.games.map(async (match) => (await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({
      where: { sportEventRoundMatchId: expectDefined(match).id, gameNumber: 1 }, select: { id: true },
    })).id));
    const callOff = (gameId: string) => getApp().inject({
      method: 'PUT', url: `/api/v1/events/${week.event.id}/games/${gameId}/status`, headers: admin.headers, payload: { status: MatchStatus.CANCELLED, note: NOTE },
    });
    return { week, gameIds, callOff };
  }

  // The route declares a query ceiling over the per-request budget (#3830): calling off a week's
  // last game moves its Season slot and the week in the same unit of work, and none of it grows
  // with the week's games.
  it('calls off the last game of a synced week of 2 games and of 20 in the same statements, though the call-off moves the week\'s slot and the week itself', async () => {
    await expectSameStatementCount({
      route: 'PUT /api/v1/events/{eventId}/games/{gameId}/status',
      seed: async (rows) => {
        const { gameIds, callOff } = await callOffWeek(rows);
        for (const gameId of gameIds.slice(0, -1)) expect((await callOff(gameId)).statusCode).toBe(200);
        return { last: expectDefined(gameIds.at(-1)), callOff };
      },
      call: ({ last, callOff }) => callOff(last),
      // The answer is the one match called off: the week's last, whose number is how many games the week has.
      rowsShown: (response) => {
        const { match } = response.json<EnterGameStatusResponse>();
        return match.status === MatchStatus.CANCELLED ? match.matchNumber : 0;
      },
    });
  });

  // The three levels a call-off reaches, each pinned per table (#3830). These count SQL statements,
  // a relation load being one of its own, while the route's queryCeiling counts Prisma operations
  // (one per repository call, its relation loads included): different units, so the totals here
  // (85, 99, 121) and the ceiling (36) are not meant to match, and neither is "fixed" to the other.
  it('sends a fixed set of statements per table at each level a synced week\'s call-off reaches: only its Game; the slot and its competition starting; the slot, the week and the competition ending', async () => {
    const { week, gameIds, callOff } = await callOffWeek(3);
    const measure = (gameId: string | undefined) => holdingBackgroundJobs(() => recordStatements(() => callOff(expectDefined(gameId))));

    const starts = await measure(gameIds[0]);
    const gameOnly = await measure(gameIds[1]);
    const ends = await measure(gameIds[2]);

    expect([starts.result.statusCode, gameOnly.result.statusCode, ends.result.statusCode]).toEqual([200, 200, 200]);
    expect((await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: week.event.id }, select: { status: true } })).status).toBe(SportEventStatus.CANCELLED);
    // Nothing above the Game moves: no competition or phase is read or written.
    expectCountsWithin(statementCounts(gameOnly.statements), [
      ['DELETE sport_event_participant_standings', 1],
      ['INSERT admin_overrides', 1],
      ['INSERT background_jobs', 3],
      ['INSERT sport_event_participant_standings', 1],
      ['SELECT admin_overrides', 2],
      // Whether the event's championship year still takes a change (#4017), read from the year itself (#3998).
      ['SELECT championship_years', 1],
      ['SELECT contest_configurations', 1],
      ['SELECT contest_draws', 1],
      ['SELECT contest_season_slots', 1],
      ['SELECT contest_squares_draws', 1],
      ['SELECT contest_squares_games', 1],
      ['SELECT contests', 2],
      ['SELECT leagues', 1],
      ['SELECT platform_lock_profiles', 1],
      ['SELECT sport_event_participant_standings', 1],
      ['SELECT sport_event_participants', 1],
      ['SELECT sport_event_round_match_game_side_result_period_scores', 2],
      ['SELECT sport_event_round_match_game_side_results', 2],
      ['SELECT sport_event_round_match_games', 7],
      ['SELECT sport_event_round_match_sides', 5],
      ['SELECT sport_event_round_matches', 5],
      ['SELECT sport_event_rounds', 4],
      ['SELECT sport_event_slots', 6],
      ['SELECT sport_events', 5],
      ['SELECT sport_league_competition_slots', 4],
      ['SELECT sport_league_competitions', 1],
      ['SELECT sport_league_phases', 1],
      ['SELECT sport_league_season_competition_slot_poll_ranks', 1],
      ['SELECT sport_league_season_competition_slots', 6],
      ['SELECT sport_league_seasons', 2],
      ['SELECT sport_league_sync_providers', 1],
      ['SELECT sport_leagues', 3],
      ['SELECT sports', 1],
      ['SELECT users', 1],
      ['UPDATE provider_sync_findings', 1],
      ['UPDATE sport_event_round_match_games', 1],
      ['UPDATE sport_event_round_match_sides', 1],
      ['UPDATE sport_event_round_matches', 1],
      ['UPDATE sport_events', 2],
      ['UPDATE sport_league_season_competition_slots', 1],
    ]);
    // The first call-off starts the week's Season slot, its competition and the competition's phase.
    expectCountsWithin(statementCounts(starts.statements), [
      ['INSERT admin_overrides', 1],
      ['INSERT background_jobs', 5], // the slot's and the event's status moves each write the event pages' clear (#3884)
      ['INSERT sport_event_participant_standings', 1],
      ['SELECT admin_overrides', 2],
      ['SELECT championship_years', 1],
      ['SELECT contest_configurations', 1],
      ['SELECT contest_draws', 1],
      ['SELECT contest_season_slots', 1],
      ['SELECT contest_squares_draws', 1],
      ['SELECT contest_squares_games', 1],
      ['SELECT contests', 2],
      ['SELECT leagues', 1],
      ['SELECT platform_lock_profiles', 1],
      ['SELECT sport_event_participant_standings', 1],
      ['SELECT sport_event_participants', 2],
      ['SELECT sport_event_round_match_game_side_result_period_scores', 2],
      ['SELECT sport_event_round_match_game_side_results', 2],
      ['SELECT sport_event_round_match_games', 7],
      ['SELECT sport_event_round_match_sides', 6],
      ['SELECT sport_event_round_matches', 6],
      ['SELECT sport_event_rounds', 5],
      ['SELECT sport_event_slots', 7],
      ['SELECT sport_events', 5],
      ['SELECT sport_league_competition_slots', 5],
      ['SELECT sport_league_competitions', 1],
      ['SELECT sport_league_phases', 1],
      ['SELECT sport_league_season_competition_slot_poll_ranks', 1],
      ['SELECT sport_league_season_competition_slots', 7],
      ['SELECT sport_league_season_competitions', 3], // the competition's lock before its read, as its slot moved (#3888), its read and its phase's competitions
      ['SELECT sport_league_season_phases', 3], // the competition's phase id, then the phase's lock and its read under it when the competition moves (#3888)
      ['SELECT sport_league_seasons', 2],
      ['SELECT sport_league_sync_providers', 1],
      ['SELECT sport_leagues', 3],
      ['SELECT sports', 1],
      ['SELECT users', 1],
      ['UPDATE provider_sync_findings', 1],
      ['UPDATE sport_event_round_match_games', 1],
      ['UPDATE sport_event_round_match_sides', 1],
      ['UPDATE sport_event_round_matches', 1],
      ['UPDATE sport_events', 3],
      ['UPDATE sport_league_season_competition_slots', 2],
      ['UPDATE sport_league_season_competitions', 1],
      ['UPDATE sport_league_season_phases', 1],
    ]);
    // The last ends the slot and the week, raising the week's finding, and ends the competition and its phase.
    expectCountsWithin(statementCounts(ends.statements), [
      ['DELETE sport_event_participant_standings', 1],
      ['INSERT admin_overrides', 1],
      ['INSERT background_jobs', 5], // with the event pages' clear the slot's and the event's status moves write (#3884)
      ['INSERT provider_sync_findings', 1],
      ['INSERT sport_event_participant_standings', 1],
      ['SELECT admin_overrides', 2],
      ['SELECT championship_years', 1],
      ['SELECT contest_configurations', 1],
      ['SELECT contest_draws', 2],
      ['SELECT contest_season_slots', 2],
      ['SELECT contest_squares_draws', 2],
      ['SELECT contest_squares_games', 2],
      ['SELECT contests', 3],
      ['SELECT leagues', 2],
      ['SELECT platform_lock_profiles', 1],
      ['SELECT provider_sync_findings', 1],
      ['SELECT sport_event_participant_standings', 1],
      ['SELECT sport_event_participants', 2],
      ['SELECT sport_event_round_match_game_side_result_period_scores', 2],
      ['SELECT sport_event_round_match_game_side_results', 2],
      ['SELECT sport_event_round_match_games', 7],
      ['SELECT sport_event_round_match_sides', 6],
      ['SELECT sport_event_round_matches', 6],
      ['SELECT sport_event_rounds', 5],
      ['SELECT sport_event_slots', 8],
      ['SELECT sport_events', 5],
      ['SELECT sport_league_competition_slots', 6],
      ['SELECT sport_league_competitions', 2],
      ['SELECT sport_league_phases', 2],
      ['SELECT sport_league_season_competition_slot_poll_ranks', 1],
      ['SELECT sport_league_season_competition_slots', 8],
      ['SELECT sport_league_season_competitions', 3], // the competition's lock before its read, as its slot moved (#3888), its read and its phase's competitions
      ['SELECT sport_league_season_phases', 3], // the competition's phase id, then the phase's lock and its read under it when the competition moves (#3888)
      ['SELECT sport_league_seasons', 3],
      ['SELECT sport_league_sync_providers', 1],
      ['SELECT sport_leagues', 4],
      ['SELECT sports', 2],
      ['SELECT users', 1],
      ['UPDATE provider_sync_findings', 2],
      ['UPDATE sport_event_round_match_games', 1],
      ['UPDATE sport_event_round_match_sides', 1],
      ['UPDATE sport_event_round_matches', 1],
      ['UPDATE sport_event_slots', 1],
      ['UPDATE sport_events', 3],
      ['UPDATE sport_league_season_competition_slots', 2],
      ['UPDATE sport_league_season_competitions', 1],
      ['UPDATE sport_league_season_phases', 1],
    ]);
  });

  it('cancels the game as the root admin\'s CORRECTION with the note, answering the pool and pick it reaches; the same status again is refused 409, a played status 422, and no note 422', async () => {
    const { enter, statusOf, overrides } = await cancellableWeek();

    const noNote = await enter(MatchStatus.CANCELLED, null);
    const played = await enter(MatchStatus.COMPLETED);
    const response = await enter();
    const again = await enter();

    expect([noNote.statusCode, noNote.json<{ error: { code: string } }>().error.code]).toEqual([422, 'ADMIN_OVERRIDE_NOTE_REQUIRED']);
    expect(refusedFieldOf(noNote.json<ErrorEnvelope>().error)).toBe('note');
    expect([played.statusCode, played.json<{ error: { code: string } }>().error.code]).toEqual([422, 'GAME_STATUS_INVALID']);
    expect(response.statusCode).toBe(200);
    expect(response.json<EnterGameStatusResponse>().entry).toEqual({ reach: AdminEntryReach.GAME_CANCELLED, pickContestCount: 1, pickCount: 1, squaresContestCount: 0 });
    expect([again.statusCode, again.json<{ error: { code: string } }>().error.code]).toEqual([409, 'ADMIN_OVERRIDE_SAME_AS_FEED']);
    expect(await statusOf()).toBe(MatchStatus.CANCELLED);
    expect(await overrides()).toEqual([{ fact: AdminOverrideFact.GAME_STATUS, kind: AdminOverrideKind.CORRECTION, status: AdminOverrideStatus.OPEN, closeReason: null, note: NOTE }]);
  });

  it('gives the week a new results version with the cancellation, none for the same status refused, none for a feed final held out, and one more when the removal puts the game back (#3113)', async () => {
    const { week, admin, enter, feedSays, onlyOverrideId } = await cancellableWeek();
    const moved = await resultsVersionsSince([week.event.id]);

    expect((await enter()).statusCode).toBe(200);
    const [cancelled] = await moved();
    expect(cancelled).toBeGreaterThan(0);
    expect((await enter()).statusCode).toBe(409);
    await feedSays(ProviderGameState.FINAL, [24, 17]);
    await expect(moved()).resolves.toEqual([cancelled]);

    await syncTheWeek(week.event.id);
    const removed = await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${await onlyOverrideId()}/removal`, headers: { authorization: `Bearer ${admin.accessToken}` } });
    expect(removed.statusCode).toBe(200);
    expect(expectDefined((await moved())[0])).toBeGreaterThan(expectDefined(cancelled));
  });

  it('holds the cancelled game against the feed\'s final, raising one FEED_DISAGREES_WITH_OVERRIDE warning it counts again on the next sync, and writes no score or result for it', async () => {
    const { enter, feedSays, statusOf, findings, overrides } = await cancellableWeek();
    expect((await enter()).statusCode).toBe(200);

    await feedSays(ProviderGameState.FINAL, [24, 17]);
    await feedSays(ProviderGameState.FINAL, [24, 17]);

    expect(await statusOf()).toBe(MatchStatus.CANCELLED);
    expect(await findings()).toEqual([[ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingStatus.OPEN, 2]]);
    expect((await overrides()).map(({ status }) => status)).toEqual([AdminOverrideStatus.OPEN]);
  });

  /** Game 1's lock of the cancelled match: when picks on it close, and where that came from. */
  const lockOf = async (gameId: string) => getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameId }, select: { locksAt: true, lockSource: true, status: true } });

  it('cancels a single game\'s match when the feed cancels the game with no root admin\'s entry, through the status owner, giving the week a new results version and leaving no override (#3748)', async () => {
    const { week, feedSays, statusOf, overrides } = await cancellableWeek();
    const moved = await resultsVersionsSince([week.event.id]);

    await feedSays(ProviderGameState.CANCELLED);

    expect(await statusOf()).toBe(MatchStatus.CANCELLED);
    expect(expectDefined((await moved())[0])).toBeGreaterThan(0);
    expect(await overrides()).toEqual([]);
  });

  it('puts a game the feed cancelled back on the schedule when the feed lists it scheduled again, its lock worked out from its start again, with a new results version (#3748)', async () => {
    const { week, gameId, feedSays, statusOf } = await cancellableWeek();
    const before = await lockOf(gameId);
    await feedSays(ProviderGameState.CANCELLED);
    // A cancelled game keeps the lock it had, which a game put back takes up again.
    expect(await lockOf(gameId)).toEqual({ ...before, status: MatchStatus.CANCELLED });
    const moved = await resultsVersionsSince([week.event.id]);

    await feedSays(ProviderGameState.SCHEDULED);

    expect(await statusOf()).toBe(MatchStatus.SCHEDULED);
    expect(await lockOf(gameId)).toEqual(before);
    expect(expectDefined((await moved())[0])).toBeGreaterThan(0);
  });

  it('raises RESULT_CHANGED_AFTER_SETTLEMENT, with its automatic Re-settle due, when the feed sends the final of a game cancelled when its week completed: the week settled without it (#3766)', async () => {
    const { week, feedSays, statusOf, findingKinds } = await completedWithoutTheCancelledGame();

    await feedSays(ProviderGameState.FINAL, [24, 17]);

    expect(await statusOf()).toBe(MatchStatus.COMPLETED);
    expect(await findingKinds()).toContain(ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT);
    const resettles = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, status: 'QUEUED' }, select: { payload: true } });
    const slots = await getPrisma().sportEventSlot.findMany({ where: { sportEventId: week.event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    expect(resettles).toEqual(slots.map((slot) => ({ payload: expect.objectContaining({ seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId }) })));
  });

  it('raises RESULT_CHANGED_AFTER_SETTLEMENT, with its automatic Re-settle due, when the feed lists a game cancelled when its week completed scheduled again and then sends its final: the week settled without it (#3766)', async () => {
    // Played an hour ago, so the event still takes its feed's scores once its week completes (its correction window).
    const { week, feedSays, statusOf, findingKinds } = await completedWithoutTheCancelledGame(new Date(Date.now() - 60 * 60_000));
    await syncTheWeek(week.event.id);
    await feedSays(ProviderGameState.SCHEDULED);
    expect(await findingKinds()).not.toContain(ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT);

    await feedSays(ProviderGameState.FINAL, [24, 17]);

    expect(await statusOf()).toBe(MatchStatus.COMPLETED);
    expect(await findingKinds()).toContain(ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT);
    await expectResettlesQueuedFor(week.event.id);
  });

  async function eventStatusOf(sportEventId: string) {
    return (await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { status: true } })).status;
  }

  /** That an automatic Re-settle is queued for each slot of the event, and no other. */
  async function expectResettlesQueuedFor(sportEventId: string) {
    const resettles = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, status: 'QUEUED' }, select: { payload: true } });
    const slots = await getPrisma().sportEventSlot.findMany({ where: { sportEventId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    expect(resettles).toEqual(slots.map((slot) => ({ payload: expect.objectContaining({ seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId }) })));
  }

  it('takes the feed\'s final of a game cancelled when its week completed, put back, and played once the event is past its correction window, raising RESULT_CHANGED_AFTER_SETTLEMENT and its automatic Re-settle (#3786)', async () => {
    const { week, admin, feedSays, statusOf, findingKinds } = await completedWithoutTheCancelledGame(new Date(Date.now() - 3 * HOUR_MS), { otherPlayed: true });
    await syncTheWeek(week.event.id);
    // Put back inside the window, so the game is the event's one Game not decided.
    await feedSays(ProviderGameState.SCHEDULED);
    expect(await statusOf()).toBe(MatchStatus.SCHEDULED);

    await withCorrectionWindowClosed(admin, async () => {
      expect(await feedSays(ProviderGameState.FINAL, [24, 17])).toMatchObject({ updatesSkipped: 0 });
    });

    expect(await statusOf()).toBe(MatchStatus.COMPLETED);
    expect(await findingKinds()).toContain(ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT);
    await expectResettlesQueuedFor(week.event.id);
    // Neither the event nor its slot is reopened: the result is let in, nothing more.
    expect(await eventStatusOf(week.event.id)).toBe(SportEventStatus.COMPLETED);
  });

  it('takes no scores on a completed event past its correction window once every Game of it is decided (#3786)', async () => {
    const { week, admin, played, feedSays, statusOf } = await completedWithoutTheCancelledGame(new Date(Date.now() - 3 * HOUR_MS), { otherPlayed: true });
    await syncTheWeek(week.event.id);

    await withCorrectionWindowClosed(admin, async () => {
      // A correction of the played game's final, and the cancelled game's final: neither is taken.
      expect(await feedSays(ProviderGameState.FINAL, [31, 3], played)).toMatchObject({ updatesPersisted: 0, updatesSkipped: 1 });
      expect(await feedSays(ProviderGameState.FINAL, [24, 17])).toMatchObject({ updatesPersisted: 0, updatesSkipped: 1 });
    });

    expect(await statusOf()).toBe(MatchStatus.CANCELLED);
  });

  describe('a late correction: the feed\'s final past the window, every Game decided (#3798)', () => {
    const lateCorrections = async (sportEventId: string) => (await getPrisma().providerSyncFinding.findMany({
      where: { sportEventId, kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED }, select: { status: true, severity: true, reasonCount: true, seenCount: true },
    }));
    const needsAction = async (admin: Awaited<ReturnType<typeof createTestUser>>) => zProviderSyncFindingCountsResponse.parse((await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/sync-findings/counts', headers: admin.headers })).json()).needsAction;
    const scoresOf = async (game: Game) => (await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: game.id, gameNumber: 1 }, select: { sideResults: { select: { sportEventRoundMatchSideId: true, score: true }, orderBy: { sportEventRoundMatchSideId: 'asc' } } } })).sideResults;

    it('raises one FEED_RESULT_NOT_APPLIED warning on the event for a final that differs from the stored one, counting the sides that differ in the latest batch, writing nothing, and moves the needs-action count', async () => {
      const { week, admin, played, feedSays } = await completedWithoutTheCancelledGame(new Date(Date.now() - 3 * HOUR_MS), { otherPlayed: true });
      await syncTheWeek(week.event.id);
      const stored = await scoresOf(played);
      const before = await needsAction(admin);

      await withCorrectionWindowClosed(admin, async () => {
        expect(await feedSays(ProviderGameState.FINAL, [31, 3], played)).toMatchObject({ updatesPersisted: 0 });
        expect(await lateCorrections(week.event.id)).toEqual([expect.objectContaining({ reasonCount: 1, seenCount: 1 })]);
        expect(await feedSays(ProviderGameState.FINAL, [31, 4], played)).toMatchObject({ updatesPersisted: 0 });
      });

      expect(await lateCorrections(week.event.id)).toEqual([{ status: ProviderSyncFindingStatus.OPEN, severity: ProviderSyncFindingSeverity.WARNING, reasonCount: 2, seenCount: 2 }]);
      expect(await scoresOf(played)).toEqual(stored);
      expect(await needsAction(admin)).toBe(before + 1);
    });

    it('raises nothing when the refused final repeats the stored one', async () => {
      const { week, admin, played, feedSays } = await completedWithoutTheCancelledGame(new Date(Date.now() - 3 * HOUR_MS), { otherPlayed: true });
      await syncTheWeek(week.event.id);

      await withCorrectionWindowClosed(admin, async () => {
        expect(await feedSays(ProviderGameState.FINAL, [30, 3], played)).toMatchObject({ updatesPersisted: 0 });
      });

      expect(await lateCorrections(week.event.id)).toEqual([]);
    });

    it('resolves once a root admin enters the feed\'s final, taken past the window, with no further batch of the feed, so it leaves the needs-action count, where the change of the settled final raises its own Re-settle finding', async () => {
      const { week, admin, played, feedSays } = await completedWithoutTheCancelledGame(new Date(Date.now() - 3 * HOUR_MS), { otherPlayed: true });
      await syncTheWeek(week.event.id);
      const { id: playedGameId } = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: played.id, gameNumber: 1 }, select: { id: true } });
      let raised = 0;

      await withCorrectionWindowClosed(admin, async () => {
        await feedSays(ProviderGameState.FINAL, [31, 3], played);
        raised = await needsAction(admin);
        const corrected = await getApp().inject({
          method: 'PUT', url: `/api/v1/events/${week.event.id}/games/${playedGameId}/sides/${String(HOME_SIDE)}/line`, headers: admin.headers, payload: sideLineBody({ final: { score: 31 }, note: NOTE }),
        });
        expect(corrected.statusCode).toBe(200);
      });

      expect(await lateCorrections(week.event.id)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED })]);
      expect(await scoresOf(played)).toEqual(expect.arrayContaining([expect.objectContaining({ score: 31 })]));
      // The late correction leaves the count; the admin's change of the settled final raises its own Re-settle finding in its place.
      expect(await getPrisma().providerSyncFinding.count({ where: { sportEventId: week.event.id, kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, status: ProviderSyncFindingStatus.OPEN } })).toBe(1);
      expect(await needsAction(admin)).toBe(raised - 1 + 1);
    });

    it('resolves on a later refused batch of the feed that agrees with the stored final, a root admin having corrected it past the window', async () => {
      const { week, admin, played, feedSays } = await completedWithoutTheCancelledGame(new Date(Date.now() - 3 * HOUR_MS), { otherPlayed: true });
      await syncTheWeek(week.event.id);
      const { id: playedGameId } = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: played.id, gameNumber: 1 }, select: { id: true } });

      await withCorrectionWindowClosed(admin, async () => {
        await feedSays(ProviderGameState.FINAL, [31, 3], played);
        const corrected = await getApp().inject({
          method: 'PUT', url: `/api/v1/events/${week.event.id}/games/${playedGameId}/sides/${String(HOME_SIDE)}/line`, headers: admin.headers, payload: sideLineBody({ final: { score: 31 }, note: NOTE }),
        });
        expect(corrected.statusCode).toBe(200);
        await feedSays(ProviderGameState.FINAL, [31, 3], played);
      });

      expect(await lateCorrections(week.event.id)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED })]);
    });
  });

  /**
   * Runs `act` with the synced week's provider league correcting its events for one hour only, as a
   * root admin sets it, so an event that ended three hours ago is past its window; then puts it back.
   */
  async function withCorrectionWindowClosed(admin: Awaited<ReturnType<typeof createTestUser>>, act: () => Promise<void>) {
    const league = await getPrisma().providerLeague.findFirstOrThrow({ where: { code: 'nfl', provider: { code: PROVIDER } }, select: { id: true, providerId: true, statCorrectionHours: true } });
    const set = async (statCorrectionHours: number) => {
      const response = await getApp().inject({ method: 'PATCH', url: `/api/v1/ingestion/provider-settings/${league.providerId}/leagues/${league.id}`, headers: admin.headers, payload: { statCorrectionHours } });
      expect(response.statusCode).toBe(200);
    };
    await set(1);
    try {
      await act();
    } finally {
      await set(league.statCorrectionHours);
    }
  }

  it('raises no RESULT_CHANGED_AFTER_SETTLEMENT when the feed puts back on the schedule a game cancelled when its week completed: there is no result to re-settle to (#3766)', async () => {
    const { feedSays, findingKinds } = await completedWithoutTheCancelledGame();

    await feedSays(ProviderGameState.SCHEDULED);

    expect(await findingKinds()).not.toContain(ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT);
  });

  it('locks and reads the event once for a sync\'s call-offs, however many games it calls off: one or two games cancelled read the same events (#3748)', async () => {
    const eventReads = async (calledOff: number) => {
      const week = await providerWeek(WEEK_1);
      await syncTheWeek(week.event.id);
      const games = await Promise.all(week.games.slice(0, calledOff).map(async (each) => {
        const game = expectDefined(each);
        return { providerGameId: await week.providerGameId(game), homeTeamExternalId: week.teamId(game, HOME_SIDE), awayTeamExternalId: week.teamId(game, AWAY_SIDE), state: ProviderGameState.CANCELLED, homeScore: null, awayScore: null };
      }));
      const { statements } = await recordStatements(() => publish(week.event.id, games));
      return statementCounts(statements).filter(([statement]) => statement === 'SELECT sport_events');
    };

    expect(await eventReads(2)).toEqual(await eventReads(1));
  });

  it('asks the settled slots once for a sync\'s finals, however many it writes: one or two finals read contests once (#3766)', async () => {
    const slotReads = async (finals: number) => {
      const week = await providerWeek(WEEK_1);
      await syncTheWeek(week.event.id);
      const games = await Promise.all(week.games.slice(0, finals).map(async (each) => {
        const game = expectDefined(each);
        return { providerGameId: await week.providerGameId(game), homeTeamExternalId: week.teamId(game, HOME_SIDE), awayTeamExternalId: week.teamId(game, AWAY_SIDE), state: ProviderGameState.FINAL, homeScore: 24, awayScore: 17 };
      }));
      const { statements } = await recordStatements(() => publish(week.event.id, games));
      // The settled-slot ask is the only read of contests a sync's finals make (the squares contests on their Games).
      return statementCounts(statements).filter(([statement]) => statement === 'SELECT contests');
    };

    expect(await slotReads(2)).toEqual(await slotReads(1));
  });

  it('keeps a game\'s lock that has passed when the feed cancels the game and then lists it scheduled again: picks on it stay closed (#3748)', async () => {
    const { gameId, feedSays, statusOf } = await cancellableWeek(new Date(Date.now() - 60 * 60_000));
    const before = await lockOf(gameId);
    expect(expectDefined(before.locksAt).getTime()).toBeLessThan(Date.now());

    await feedSays(ProviderGameState.CANCELLED);
    await feedSays(ProviderGameState.SCHEDULED);

    expect(await statusOf()).toBe(MatchStatus.SCHEDULED);
    expect(await lockOf(gameId)).toEqual(before);
  });

  it('puts a game the feed cancelled back under way, with its live score, when the feed lists it in progress (#3748)', async () => {
    const { feedSays, statusOf, gameId } = await cancellableWeek();
    await feedSays(ProviderGameState.CANCELLED);

    await feedSays(ProviderGameState.IN_PROGRESS, [7, 3]);

    expect(await statusOf()).toBe(MatchStatus.IN_PROGRESS);
    expect((await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameId }, select: { status: true } })).status).toBe(MatchStatus.IN_PROGRESS);
  });

  /** The week with the feed's cancel of its first game, and its slot completed without it. */
  async function completedWithoutTheCancelledGame(startDate: Date = WEEK_1, { otherPlayed = false }: { otherPlayed?: boolean } = {}) {
    const cancellable = await cancellableWeek(startDate);
    const prisma = getPrisma();
    await cancellable.feedSays(ProviderGameState.CANCELLED);
    // The week's other game played to its final, so the cancelled game is the only one left undecided once put back.
    if (otherPlayed) await cancellable.feedSays(ProviderGameState.FINAL, [30, 3], cancellable.played);
    const slots = await prisma.sportEventSlot.findMany({ where: { sportEventId: cancellable.week.event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    await setSlotStatusByHand(prisma, slots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId), SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);
    const findingKinds = async () => (await prisma.providerSyncFinding.findMany({ where: { sportEventId: cancellable.week.event.id, status: ProviderSyncFindingStatus.OPEN }, select: { kind: true } })).map(({ kind }) => kind);
    // A final the feed sends with no periods disagrees with the periods it lacks: the played game's own finding.
    expect(await findingKinds()).toEqual(otherPlayed ? [ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE] : []);
    return { ...cancellable, findingKinds };
  }

  it('raises SLOT_CHANGED_AFTER_COMPLETED when the feed puts back a game it cancelled on a week completed without it, as the feed\'s final reversing the cancel does (#3748)', async () => {
    const putBack = await completedWithoutTheCancelledGame();
    await putBack.feedSays(ProviderGameState.SCHEDULED);
    expect([await putBack.statusOf(), await putBack.findingKinds()]).toEqual([MatchStatus.SCHEDULED, [ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED]]);

    const final = await completedWithoutTheCancelledGame();
    await final.feedSays(ProviderGameState.FINAL, [24, 17]);
    expect(await final.statusOf()).toBe(MatchStatus.COMPLETED);
    expect(await final.findingKinds()).toContain(ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED);
  });

  it('keeps a root admin\'s cancellation while the feed lists the game scheduled or in progress, holding it against both (#3748)', async () => {
    const { enter, feedSays, statusOf, overrides } = await cancellableWeek();
    expect((await enter()).statusCode).toBe(200);

    await feedSays(ProviderGameState.SCHEDULED);
    expect(await statusOf()).toBe(MatchStatus.CANCELLED);
    await feedSays(ProviderGameState.IN_PROGRESS, [7, 3]);
    expect(await statusOf()).toBe(MatchStatus.CANCELLED);
    expect((await overrides()).map(({ status }) => status)).toEqual([AdminOverrideStatus.OPEN]);
  });

  it('closes the correction as the feed agreeing once the feed cancels the game too, resolving its warning, and the game stays cancelled', async () => {
    const { enter, feedSays, statusOf, findings, overrides } = await cancellableWeek();
    expect((await enter()).statusCode).toBe(200);
    await feedSays(ProviderGameState.FINAL, [24, 17]);

    await feedSays(ProviderGameState.CANCELLED);

    expect(await statusOf()).toBe(MatchStatus.CANCELLED);
    expect((await overrides()).map(({ status, closeReason }) => [status, closeReason])).toEqual([[AdminOverrideStatus.CLOSED, 'FEED_AGREED']]);
    expect(await findings()).toEqual([[ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingStatus.RESOLVED, 1]]);
  });

  it('removes the cancellation the feed disagrees with by putting the game back to scheduled and asking for the feed\'s scores sync, so the feed\'s final is written next', async () => {
    const { week, admin, enter, feedSays, statusOf, overrides, onlyOverrideId } = await cancellableWeek();
    expect((await enter()).statusCode).toBe(200);
    await feedSays(ProviderGameState.FINAL, [24, 17]);
    await syncTheWeek(week.event.id);
    const overrideId = await onlyOverrideId();
    const before = (await getApp().inject({ method: 'GET', url: `/api/v1/admin-overrides/${overrideId}`, headers: admin.headers })).json<AdminOverrideResponse>().adminOverride;

    const removed = await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${overrideId}/removal`, headers: { authorization: `Bearer ${admin.accessToken}` } });
    const afterRemoval = await statusOf();
    await feedSays(ProviderGameState.FINAL, [24, 17]);

    expect(before.actions.find(({ action }) => action === ProviderSyncFindingAction.REMOVE_OVERRIDE)).toMatchObject({ removal: AdminOverrideRemoval.WRITES_UNSTATED_VALUE, valueBecomes: { fact: AdminOverrideFact.GAME_STATUS, status: MatchStatus.SCHEDULED }, syncQueued: true });
    expect(removed.statusCode).toBe(200);
    expect(afterRemoval).toBe(MatchStatus.SCHEDULED);
    expect(await getPrisma().providerSyncRun.count({ where: { sportEventId: week.event.id, kind: ProviderSyncKind.SCORES, trigger: JobTrigger.ADMIN } })).toBe(1);
    expect((await overrides()).map(({ status, closeReason }) => [status, closeReason])).toEqual([[AdminOverrideStatus.CLOSED, 'RELEASED_BY_ADMIN']]);
    expect(await statusOf()).toBe(MatchStatus.COMPLETED);
  });

  it('offers no Remove once the cancellation ended a squares contest on the game, and refuses it 409 ADMIN_OVERRIDE_ACTION_NOT_OFFERED, keeping the game cancelled: putting it back would not reopen the contest', async () => {
    const { week, admin, enter, statusOf, overrides, onlyOverrideId, cancelledMatchId } = await cancellableWeek();
    expect((await enter()).statusCode).toBe(200);
    // The sync would run, so only the ended contest keeps Remove back.
    await syncTheWeek(week.event.id);
    // The cancellation's settling job ended the game's squares contest Final with no scores (set-up: the contest row as that job leaves it).
    const league = await getPrisma().league.create({ data: { cupName: 'Test Cup', leagueCode: `GSC${week.event.id.slice(0, 8).toUpperCase()}`, name: `Cancelled squares ${week.event.id.slice(0, 8)}`, iconKey: 'TROPHY' } });
    await getPrisma().contest.create({
      data: {
        leagueId: league.id, ...(await contestOnEvents(getPrisma(), [week.event.id])), squaresGame: await squaresGameCreate(getPrisma(), cancelledMatchId),
        name: 'Squares on the cancelled game', status: ContestStatus.COMPLETED, contestType: ContestType.SQUARES,
      },
    });
    const overrideId = await onlyOverrideId();

    const view = (await getApp().inject({ method: 'GET', url: `/api/v1/admin-overrides/${overrideId}`, headers: admin.headers })).json<AdminOverrideResponse>().adminOverride;
    const removed = await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${overrideId}/removal`, headers: { authorization: `Bearer ${admin.accessToken}` } });

    expect(view.actions.map(({ action }) => action)).not.toContain(ProviderSyncFindingAction.REMOVE_OVERRIDE);
    expect([removed.statusCode, removed.json<{ error: { code: string } }>().error.code]).toEqual([409, 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED']);
    expect(await statusOf()).toBe(MatchStatus.CANCELLED);
    expect((await overrides()).map(({ status }) => status)).toEqual([AdminOverrideStatus.OPEN]);
  });

  it('offers no Remove of a cancellation where the feed\'s scores sync cannot run to follow it, and refuses it 409 ADMIN_OVERRIDE_ACTION_NOT_OFFERED, keeping the game cancelled: a game put back with no feed to score it would mislead', async () => {
    const { admin, enter, statusOf, overrides, onlyOverrideId } = await cancellableWeek();
    expect((await enter()).statusCode).toBe(200);
    const overrideId = await onlyOverrideId();

    const removed = await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${overrideId}/removal`, headers: { authorization: `Bearer ${admin.accessToken}` } });

    expect([removed.statusCode, removed.json<{ error: { code: string } }>().error.code]).toEqual([409, 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED']);
    expect(await statusOf()).toBe(MatchStatus.CANCELLED);
    expect((await overrides()).map(({ status }) => status)).toEqual([AdminOverrideStatus.OPEN]);
  });
});

describe('a root admin\'s call-off of a synced week\'s round (#3700)', () => {
  const NOTE = 'The league called the week off.';
  const syncedLeagueIds = new Set<string>();
  afterEach(async () => {
    for (const sportLeagueId of syncedLeagueIds) await selectSyncProvider(getPrisma(), sportLeagueId, null);
    syncedLeagueIds.clear();
  });

  /**
   * A synced week of two games in round 1 and a game still to be dated in round 2, with a pick'em
   * pool on it, a root admin, and what a test reads of round 1's call-off. Round 2 keeps the week
   * going once round 1 is called off.
   */
  async function weekToCallOff() {
    const week = await providerWeek(WEEK_1, { undatedRound: true });
    const games = week.games.map((game) => expectDefined(game));
    await enteredContest(ContestType.PICK_EM, [week]);
    const admin = await createTestUser({ isRootAdmin: true });
    const url = `/api/v1/events/${week.event.id}/rounds/1/call-off`;
    const read = async () => (await getApp().inject({ method: 'GET', url, headers: admin.headers })).json<RoundCallOffResponse>();
    const callOff = (note: string | null = NOTE) => getApp().inject({ method: 'POST', url, headers: admin.headers, payload: { note } });
    /** The provider's games of the week, each in the state given. */
    const feedSays = async (state: ProviderGameState, [homeScore, awayScore]: readonly [number | null, number | null] = [null, null]) => publish(week.event.id, await Promise.all(games.map(async (game) => ({
      providerGameId: await week.providerGameId(game), homeTeamExternalId: week.teamId(game, HOME_SIDE), awayTeamExternalId: week.teamId(game, AWAY_SIDE), state, homeScore, awayScore,
    }))));
    const statuses = async () => (await getPrisma().sportEventRoundMatch.findMany({ where: { sportEventId: week.event.id, sportEventRound: { roundNumber: 1 } }, select: { status: true }, orderBy: { matchNumber: 'asc' } })).map(({ status }) => status);
    const overrides = async () => getPrisma().adminOverride.findMany({
      where: { game: { sportEventId: week.event.id } }, select: { id: true, fact: true, kind: true, status: true, closeReason: true, note: true }, orderBy: { enteredAt: 'asc' },
    });
    return { week, admin, read, callOff, feedSays, statuses, overrides };
  }

  it('offers the call-off with a note required, then cancels both games as one CORRECTION per Game with the note, answering the Games and the pool it reaches; once called off it is offered no more and refused 409', async () => {
    const { read, callOff, statuses, overrides } = await weekToCallOff();

    const offered = await read();
    const noNote = await callOff(null);
    const called = await callOff();
    const again = await callOff();

    expect(offered).toEqual({ roundNumber: 1, refusal: null, noteRequired: true, consequence: { reach: AdminEntryReach.ROUND_CALLED_OFF, gameCount: 2, contests: { contests: 1, leagues: 1 } } });
    expect(errorCodeOf(noNote)).toEqual([422, 'ADMIN_OVERRIDE_NOTE_REQUIRED']);
    expect(refusedFieldOf(noNote.json<ErrorEnvelope>().error)).toBe('note');
    expect([called.statusCode, called.json<CallOffEventRoundResponse>()]).toEqual([200, { roundNumber: 1, entry: offered.consequence }]);
    expect(errorCodeOf(again)).toEqual([409, 'ADMIN_OVERRIDE_SAME_AS_FEED']);
    expect((await read()).refusal).toBe('ADMIN_OVERRIDE_SAME_AS_FEED');
    expect(await statuses()).toEqual([MatchStatus.CANCELLED, MatchStatus.CANCELLED]);
    expect((await overrides()).map(({ fact, kind, status, note }) => [fact, kind, status, note])).toEqual([
      [AdminOverrideFact.GAME_STATUS, AdminOverrideKind.CORRECTION, AdminOverrideStatus.OPEN, NOTE],
      [AdminOverrideFact.GAME_STATUS, AdminOverrideKind.CORRECTION, AdminOverrideStatus.OPEN, NOTE],
    ]);
  });

  it('holds the called-off games against the feed\'s finals, then closes each correction as the feed agreeing once the feed calls the games off too', async () => {
    const { callOff, feedSays, statuses, overrides } = await weekToCallOff();
    expect((await callOff()).statusCode).toBe(200);

    await feedSays(ProviderGameState.FINAL, [24, 17]);
    const held = await statuses();
    await feedSays(ProviderGameState.CANCELLED);

    expect(held).toEqual([MatchStatus.CANCELLED, MatchStatus.CANCELLED]);
    expect(await statuses()).toEqual([MatchStatus.CANCELLED, MatchStatus.CANCELLED]);
    expect((await overrides()).map(({ status, closeReason }) => [status, closeReason])).toEqual([[AdminOverrideStatus.CLOSED, 'FEED_AGREED'], [AdminOverrideStatus.CLOSED, 'FEED_AGREED']]);
  });

  it('puts a called-off game back to scheduled when the admin removes its correction, leaving the other game called off', async () => {
    const { week, admin, callOff, statuses, overrides } = await weekToCallOff();
    expect((await callOff()).statusCode).toBe(200);
    await syncThe(week.event.id);
    const [first] = await overrides();

    const removed = await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${expectDefined(first).id}/removal`, headers: { authorization: `Bearer ${admin.accessToken}` } });

    expect(removed.statusCode).toBe(200);
    expect((await statuses()).sort()).toEqual([MatchStatus.CANCELLED, MatchStatus.SCHEDULED]);
    expect((await overrides()).map(({ status }) => status).sort()).toEqual([AdminOverrideStatus.CLOSED, AdminOverrideStatus.OPEN]);
  });

  async function syncThe(sportEventId: string) {
    getProviderRegistry().register(fakeSportDataProvider({ providerCode: PROVIDER }));
    const { sportLeagueId } = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { sportLeagueId: true } });
    syncedLeagueIds.add(sportLeagueId);
    await mapEventToProvider(getPrisma(), sportEventId, { providerCode: PROVIDER, externalId: `week-${sportEventId}` }, 'nfl');
    const mapping = await getPrisma().sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId, providerLeague: { code: 'nfl', provider: { code: PROVIDER } } }, select: { id: true } });
    await selectSyncProvider(getPrisma(), sportLeagueId, mapping.id);
  }
});

function errorCodeOf(response: { statusCode: number; json: () => unknown }) {
  return [response.statusCode, zErrorEnvelope.parse(response.json()).error.code];
}
