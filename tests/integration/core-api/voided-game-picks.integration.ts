/**
 * Picks on a game that will not be played in its week are voided (#2016), end to end against real
 * Postgres: the provider's write that postpones a game, or moves it to another week, raises
 * `GAMES_POSTPONED_OR_MOVED` in its own transaction, its `VOID_UNPLAYED_GAME_PICKS` job runs, and
 * the pick is voided with its reason. A pick'em week voided short before kickoff is a draft again;
 * a survivor entry's voided team is free to pick again. No mocks.
 */
import { expect } from '@jest/globals';
import {
  BackgroundJobType,
  ContestEntryStatus,
  ContestStatus,
  ContestType,
  PickEmMode,
  PredictionVoidReason,
  ProviderGameState,
  SportEventStatus,
  contestEntrySlotStatus,
  } from '@poolmaster/shared/domain';
import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import { slotLabel } from '@poolmaster/shared/display-strings';
import { PrismaContestEntryRepository, PrismaContestRepository, PrismaSportEventRoundMatchRepository } from '../../../packages/core-api/src/adapters';
import { publishLiveScoreUpdate } from '../../../packages/core-api/src/modules/ingestion/core/score-publisher';
import { headToHeadScoringFamily } from '../../../packages/core-api/src/modules/scoring-families/head-to-head';
import { createEventLifecycleService } from '../../../packages/core-api/src/modules/events/wiring';
import { createPredictionService } from '../../../packages/core-api/src/modules/selections/wiring';
import { voidUnplayedGamePicksJobHandler } from '../../../packages/core-api/src/modules/selections/void-game-picks-job';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { contestOnEvents, contestTemplateId, entrySlotOfEventInFixture } from '../../support/contest-rows';
import { testDomainEvents } from '../../support/domain-events';
import { NO_SETTLE_JOBS } from '../../support/event-settlement';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { rowSideId, rowSideTeam } from '../../support/match-rows';
import {
  cleanupTestData,
  getAppPrisma,
  getPrisma,
  integrationBackgroundJobs,
  integrationSyncFindings,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { seedFootballWeek, seedLeagueWithTeams } from '../list-route-seeds';
import { expectSameStatementCount } from '../query-scaling';
import { expectSecondRunWritesNothing } from '../run-twice';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';

/** Two weeks of one season far ahead, so no pick has locked. */
const WEEK_1 = new Date('2099-10-04T17:00:00.000Z');
const WEEK_2 = new Date('2099-10-11T17:00:00.000Z');

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const PROVIDER = 'balldontlie';

type Week = Awaited<ReturnType<typeof seedFootballWeek>>;
type Game = Week['games'][number];

/** A two-game NFL week of a season still to come, whose teams the provider knows by id, as a synced week's are. */
async function providerWeek(startDate: Date) {
  const prisma = getPrisma();
  const week = await seedFootballWeek({ games: 2, startDate, status: SportEventStatus.SCHEDULED });
  const field = await prisma.sportEventParticipant.findMany({ where: { sportEventId: week.event.id }, select: { id: true, participantId: true } });
  const { sportLeagueId } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: week.event.id }, select: { sportLeagueId: true } });
  await prisma.participantProviderMapping.createMany({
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
        ? { contestType, mode: PickEmMode.CONFIDENCE }
        : { contestType }),
    },
  });
  const stored = expectDefined(await new PrismaContestRepository(getAppPrisma()).findById(contest.id));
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
    expectDefined(await new PrismaContestEntryRepository(getAppPrisma()).findByIdWithSquad(entry.id)),
    slotOf(week),
  );
  const picksOf = (game: Game) => prisma.contestEntryRoundMatchPrediction.findMany({
    where: { contestEntryId: entry.id, sportEventRoundMatchId: game.id }, select: { voidedAt: true, voidReason: true },
  });
  const viewOf = (week: Week) => ({ contestId: contest.id, entryId: entry.id, sportEventId: week.event.id, contestSeasonSlotId: slotOf(week), actorUserId: owner.userId });
  return { weekStatus, picksOf, viewOf };
}

/** The provider's games written as the app writes them, for the week the scores job is about. */
function publish(sportEventId: string, games: GameScoreUpdate[]) {
  const { queue } = integrationBackgroundJobs();
  const domainEvents = testDomainEvents({ queue });
  return publishLiveScoreUpdate(
    { category: 'GAME', games },
    { sportEventId },
    {
      prisma: getAppPrisma(),
      providerId: PROVIDER,
      domainEvents,
      contestActivation: createEventLifecycleService(getAppPrisma(), { domainEvents, ...NO_SETTLE_JOBS, findings: integrationSyncFindings() }),
      scoringFamilyForEvent: () => headToHeadScoringFamily,
      findings: integrationSyncFindings(),
    },
  );
}

/** Runs the queued void jobs as the app's runner does, answering any other job the write queued with no change. */
async function runVoidJobs() {
  const predictions = createPredictionService(getAppPrisma(), fakeLogger(), { domainEvents: testDomainEvents({ queue: integrationBackgroundJobs().queue }) });
  const queued = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.VOID_UNPLAYED_GAME_PICKS }, select: { payload: true } });
  const others = await getPrisma().backgroundJob.findMany({ where: { type: { not: BackgroundJobType.VOID_UNPLAYED_GAME_PICKS } }, select: { type: true } });
  const runner = integrationBackgroundJobs().runWith({
    ...Object.fromEntries(others.map(({ type }) => [type, async () => ({ changedCount: 0 })])),
    VOID_UNPLAYED_GAME_PICKS: async (payload, context) => ({ changedCount: (await predictions.voidUnplayedGamePicks(payload.sportEventId, context)).voidedCount }),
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
    const service = createPredictionService(getAppPrisma(), fakeLogger(), { domainEvents: testDomainEvents() });
    const pickedTeam = week1.participantOf(rowSideTeam(moved, HOME_SIDE));
    expect((await service.getGamePicks(viewOf(week2))).survivor?.usedTeams?.map((used) => used.participantId)).toEqual([pickedTeam]);

    // The provider now lists week 1's game in week 2, between week 2's first game's teams.
    const into = expectDefined(week2.games[0]);
    await publish(week2.event.id, [{
      providerGameId: await week1.providerGameId(moved), homeTeamExternalId: week2.teamId(into, HOME_SIDE), awayTeamExternalId: week2.teamId(into, AWAY_SIDE),
      state: ProviderGameState.SCHEDULED, homeScore: null, awayScore: null,
    }]);

    expect(await runVoidJobs()).toEqual([{ sportEventId: week1.event.id }]);
    expect(await picksOf(moved)).toEqual([{ voidedAt: expect.any(Date), voidReason: PredictionVoidReason.GAME_MOVED }]);
    expect((await service.getGamePicks(viewOf(week2))).survivor?.usedTeams).toEqual([]);
    // The voided pick names the week its game now plays in, as every screen names that slot.
    const week2Slot = expectDefined((await new PrismaSportEventRoundMatchRepository(getAppPrisma()).findBySportEvent(week2.event.id)).at(0)).slot;
    expect((await service.getGamePicks(viewOf(week1))).voidedPicks).toEqual([
      expect.objectContaining({ sportEventRoundMatchId: moved.id, reason: PredictionVoidReason.GAME_MOVED, movedToSlotName: slotLabel(week2Slot) }),
    ]);
  });
});


describe('the slot a moved game went to, read for voided picks (#2016)', () => {
  it('reads the slots of 2 and of 20 moved games in the same statements', async () => {
    const prisma = getPrisma();
    const matches = new PrismaSportEventRoundMatchRepository(getAppPrisma());
    await expectSameStatementCount({
      seed: async (rows) => {
        const from = await seedFootballWeek({ games: rows, startDate: WEEK_1, status: SportEventStatus.SCHEDULED });
        const to = await seedFootballWeek({ games: rows, startDate: WEEK_2, status: SportEventStatus.SCHEDULED });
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

describe('VOID_UNPLAYED_GAME_PICKS job', () => {
  it('[run-twice] a second run after the picks are voided voids nothing more, reopens no week and queues no second rebuild', async () => {
    const week = await providerWeek(WEEK_1);
    const postponed = expectDefined(week.games[0]);
    const { picksOf } = await enteredContest(ContestType.PICK_EM, [week]);
    await publish(week.event.id, [{
      providerGameId: await week.providerGameId(postponed), homeTeamExternalId: week.teamId(postponed, HOME_SIDE), awayTeamExternalId: week.teamId(postponed, AWAY_SIDE),
      state: ProviderGameState.POSTPONED, homeScore: null, awayScore: null,
    }]);
    const predictions = createPredictionService(getAppPrisma(), fakeLogger(), { domainEvents: testDomainEvents({ queue: integrationBackgroundJobs().queue }) });
    const handler = voidUnplayedGamePicksJobHandler(predictions);
    const lease = { renewLease: async () => true };

    await expect(handler({ sportEventId: week.event.id }, lease)).resolves.toMatchObject({ changedCount: 1 });
    expect(await picksOf(postponed)).toEqual([{ voidedAt: expect.any(Date), voidReason: PredictionVoidReason.GAME_POSTPONED }]);

    await expect(expectSecondRunWritesNothing(() => handler({ sportEventId: week.event.id }, lease), {
      ignoreColumns: { contest_entries: { columns: ['updated_at'], reason: 'the week is read under the entry\'s row lock, which a stamp of updated_at takes' } },
    })).resolves.toBe(DISCARD_BACKGROUND_JOB);
  });
});
