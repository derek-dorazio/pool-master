/**
 * A saved result or quarter score never takes a contest live (#2914, #3078): the write commits with
 * no contest moved and no go-live job of its own. The contest goes live by its lock, through the
 * ACTIVATE_EVENT_CONTESTS job its lock time queued; a settle that finds that job lost raises a finding.
 */
import { recordFinal } from '../../support/match-rows';
import { TEST_DATA_SOURCE, FED_FACTS } from '../../support/fed-facts';
import { expect } from '@jest/globals';
import { BackgroundJobStatus, BackgroundJobType, ContestStatus, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ContestType, MatchStatus, SeasonSlotStatus, SportEventStatus, matchPlaceOf, PeriodKind } from '@poolmaster/shared/domain';
import { PrismaSportEventRoundMatchRepository } from '../../../packages/core-api/src/adapters';
import { createMatchResultService } from '../../../packages/core-api/src/modules/events/wiring';
import { expectDefined } from '../../support/expect-defined';
import { testDomainEvents } from '../../support/domain-events';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { contestOnEvents, contestTemplateId } from '../../support/contest-rows';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { squaresGameCreate } from '../../support/squares-game-row';
import { cleanupTestData, createTestUser, drainBackgroundJobs, integrationAdminSlotStatuses, getAppPrisma, getPrisma, integrationBackgroundJobs, integrationEventLifecycle, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests, integrationAdapters, integrationEventDerivations, viaRootAdminWriteRoute , viaJobUnit, asWriteRoute } from '../helpers';
import { calledVia } from '../../support/in-memory-background-jobs';
import { HOUR, seedFootballWeek, seedLeagueWithTeams } from '../list-route-seeds';
import { enqueueOne } from '../../support/enqueue-one';
import { gameLocksAt } from '../event-locks';
import { expectSecondRunWritesNothing } from '../run-twice';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** An OPEN squares contest on a game that kicked off an hour ago (or kicks off at `kickoff`), its event not yet moved by the sync. */
async function seedSquaresPastKickoff(kickoff = new Date(Date.now() - HOUR)) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(1);
  const { event, games: [game] } = await seedFootballWeek({ games: 1, startDate: kickoff, status: SportEventStatus.SCHEDULED });
  const contest = await prisma.contest.create({
    data: {
      leagueId: seeded.league.id,
      ...(await contestOnEvents(prisma, [event.id])),
      squaresGame: await squaresGameCreate(prisma, expectDefined(game).id),
      name: `Squares ${seeded.suffix}`,
      status: ContestStatus.OPEN,
      contestType: ContestType.SQUARES,
    },
  });
  const templateId = await contestTemplateId(prisma, contest.id);
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await templateScoringConfigurationId(prisma, templateId),
      contestId: contest.id,
      templateId,
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }),
    },
  });
  // The game as the app reads it, which names its place in the event.
  const [match] = await new PrismaSportEventRoundMatchRepository(getAppPrisma()).findBySportEvent(event.id);
  return { event, game: expectDefined(match), contest };
}

/** The app's Match result writer, its follow-up jobs written to the job table with the write. */
function matchResults() {
  // A side's quarter score as a root admin enters it (#3284), and a result as the feed's sync job records it.
  return calledVia(createMatchResultService(integrationAdapters(), testDomainEvents({ queue: integrationBackgroundJobs().queue }), integrationSyncFindings(), integrationEventDerivations(), () => new Date()), { saveSideLine: viaRootAdminWriteRoute, recordResults: viaJobUnit });
}

async function contestStatus(contestId: string) {
  return (await getPrisma().contest.findUniqueOrThrow({ where: { id: contestId }, select: { status: true } })).status;
}

/** The event's go-live jobs on the job table: what the write queued with it. */
function activationJobs(sportEventId: string) {
  return getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS, payload: { path: ['sportEventId'], equals: sportEventId } }, select: { payload: true } });
}

describe('a saved result or quarter score takes no contest live; its lock does (#2914, #3078)', () => {
  it('commits a quarter score with the squares contest still open and no go-live job of its own, and the go-live job its lock queued takes it live (#3078)', async () => {
    const { event, game, contest } = await seedSquaresPastKickoff();

    await matchResults().saveSideLine(event.id, expectDefined(game.games[0]).id, HOME_SIDE, { periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }] }, TEST_DATA_SOURCE);

    expect(await contestStatus(contest.id)).toBe(ContestStatus.OPEN);
    expect(await activationJobs(event.id)).toEqual([]);
    // The go-live job the lock time queued, run as the runner runs it.
    await integrationEventLifecycle().activateEventContests({ sportEventId: event.id });
    expect(await contestStatus(contest.id)).toBe(ContestStatus.ACTIVE);
  });

  it('commits a game\'s result with the squares contest still open and no go-live job of its own, and the go-live job its lock queued takes it live (#3078)', async () => {
    const { event, game, contest } = await seedSquaresPastKickoff();

    await recordFinal(matchResults(), event.id, matchPlaceOf(game), { winnerSideNumber: HOME_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 17 }, { sideNumber: HOME_SIDE, score: 20 }] }, FED_FACTS);

    expect(await contestStatus(contest.id)).toBe(ContestStatus.OPEN);
    expect(await activationJobs(event.id)).toEqual([]);
    // The go-live job the lock time queued, run as the runner runs it.
    await integrationEventLifecycle().activateEventContests({ sportEventId: event.id });
    expect(await contestStatus(contest.id)).toBe(ContestStatus.ACTIVE);
  });

  it('raises CONTEST_NOT_LIVE_AT_SETTLE and settles the squares contest only after a go-live job took it live, with its "Contest is live" job, when the game\'s settle job finds its go-live job lost (#2927)', async () => {
    const { event, game, contest } = await seedSquaresPastKickoff();
    await recordFinal(matchResults(), event.id, matchPlaceOf(game), { winnerSideNumber: HOME_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 17 }, { sideNumber: HOME_SIDE, score: 20 }] }, FED_FACTS);
    // The go-live job is lost: the settle job runs with none waiting.
    await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS } });

    await drainBackgroundJobs();

    // Settling took nothing live: the go-live job the settle job queued did, and the settle job waits a minute.
    expect(await contestStatus(contest.id)).toBe(ContestStatus.ACTIVE);
    const waiting = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.SETTLE_GAME_CONTESTS, status: BackgroundJobStatus.QUEUED }, select: { id: true, runAt: true } });
    expect(waiting).toHaveLength(1);
    expect(expectDefined(waiting[0]).runAt.getTime()).toBeGreaterThan(Date.now());
    // A root admin is told a contest reached settlement not live, with no go-live job left (#2927).
    await expect(getPrisma().providerSyncFinding.findMany({ where: { sportEventId: event.id, kind: ProviderSyncFindingKind.CONTEST_NOT_LIVE_AT_SETTLE }, select: { severity: true } }))
      .resolves.toEqual([{ severity: ProviderSyncFindingSeverity.ERROR }]);

    // Its minute passes.
    await getPrisma().backgroundJob.update({ where: { id: expectDefined(waiting[0]).id }, data: { runAt: new Date() } });
    await drainBackgroundJobs();

    const prisma = getPrisma();
    expect(await contestStatus(contest.id)).toBe(ContestStatus.COMPLETED);
    const started = await prisma.backgroundJob.findMany({ where: { type: BackgroundJobType.CONTEST_STARTED_EMAILS, payload: { path: ['contestId'], equals: contest.id } }, select: { createdAt: true } });
    const settled = await prisma.backgroundJob.findMany({ where: { type: BackgroundJobType.SETTLE_GAME_CONTEST, payload: { path: ['contestId'], equals: contest.id } }, select: { createdAt: true } });
    expect(started).toHaveLength(1);
    expect(settled).toHaveLength(1);
    // Told it went live before its settlement was even queued.
    expect(expectDefined(started[0]).createdAt.getTime()).toBeLessThanOrEqual(expectDefined(settled[0]).createdAt.getTime());
  });

  it('leaves an OPEN squares contest out of its slot\'s settle job: the slot completed by hand, with the contest\'s go-live job lost, settles without waiting for it and raises no CONTEST_NOT_LIVE_AT_SETTLE, since the contest settles on its Game (#3300)', async () => {
    const { event, contest } = await seedSquaresPastKickoff();
    const prisma = getPrisma();
    const admin = await createTestUser({ displayName: 'Squares Slot Admin', isRootAdmin: true });
    const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });

    await integrationAdminSlotStatuses().setSlotStatus({ sportEventId: event.id, seasonSlotId, toStatus: SeasonSlotStatus.COMPLETED, actorUserId: admin.user.id });
    // The go-live job is lost: the slot's settle job runs with none waiting.
    await prisma.backgroundJob.deleteMany({ where: { type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS } });
    await drainBackgroundJobs();

    // The slot's settle job ran to its end: none waits a minute for a go-live, and none was queued for it.
    await expect(prisma.backgroundJob.count({ where: { type: BackgroundJobType.SETTLE_SLOT_CONTESTS, status: BackgroundJobStatus.QUEUED } })).resolves.toBe(0);
    await expect(prisma.backgroundJob.count({ where: { type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS } })).resolves.toBe(0);
    await expect(prisma.providerSyncFinding.count({ where: { sportEventId: event.id, kind: ProviderSyncFindingKind.CONTEST_NOT_LIVE_AT_SETTLE } })).resolves.toBe(0);
    // And it settled nothing of the squares contest, which waits for its Game.
    await expect(prisma.backgroundJob.count({ where: { type: BackgroundJobType.SETTLE_CONTEST, payload: { path: ['contestId'], equals: contest.id } } })).resolves.toBe(0);
    expect(await contestStatus(contest.id)).toBe(ContestStatus.OPEN);
  });

  it('settles an OPEN squares contest on a Game cancelled before its kickoff Final with no winners, raising no finding and queuing no go-live job (#2927)', async () => {
    const { event, game, contest } = await seedSquaresPastKickoff(new Date(Date.now() + 24 * HOUR));
    const gameId = expectDefined(game.games[0]).id;
    await getPrisma().sportEventRoundMatchGame.update({ where: { id: gameId }, data: { status: MatchStatus.CANCELLED } });
    await asWriteRoute(() => enqueueOne(integrationBackgroundJobs().queue, BackgroundJobType.SETTLE_GAME_CONTESTS, { sportEventId: event.id, sportEventRoundMatchGameId: gameId, completedAt: new Date().toISOString() }));

    await drainBackgroundJobs();

    const prisma = getPrisma();
    expect(await contestStatus(contest.id)).toBe(ContestStatus.COMPLETED);
    await expect(prisma.contestSquaresWinner.count({ where: { contestId: contest.id } })).resolves.toBe(0);
    await expect(prisma.providerSyncFinding.count({ where: { sportEventId: event.id, kind: ProviderSyncFindingKind.CONTEST_NOT_LIVE_AT_SETTLE } })).resolves.toBe(0);
    await expect(prisma.backgroundJob.count({ where: { type: { in: [BackgroundJobType.ACTIVATE_EVENT_CONTESTS, BackgroundJobType.SETTLE_GAME_CONTESTS] }, status: BackgroundJobStatus.QUEUED } })).resolves.toBe(0);
  });
});

describe('the go-live job waits for a contest\'s cutoff and takes it live then, with no sweep (#2927)', () => {
  it('queues itself for the squares game\'s lock, five minutes before its kickoff, when run before it, and at that time takes the contest live with its "Contest is live" job (#3078)', async () => {
    const kickoff = new Date(Date.now() + HOUR);
    const { event, game, contest } = await seedSquaresPastKickoff(kickoff);
    const lock = expectDefined(await gameLocksAt(expectDefined(game.games[0]).id));
    expect(lock).toEqual(new Date(kickoff.getTime() - 5 * 60_000));

    // The job a cutoff being set queues to run now: nothing is due yet.
    await integrationEventLifecycle().activateEventContests({ sportEventId: event.id });

    expect(await contestStatus(contest.id)).toBe(ContestStatus.OPEN);
    const waiting = await getPrisma().backgroundJob.findMany({
      where: { type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS, sportEventId: event.id },
      select: { runAt: true, dedupeKey: true, status: true },
    });
    expect(waiting).toEqual([{ runAt: lock, dedupeKey: `ACTIVATE_EVENT_CONTESTS:${event.id}:${lock.toISOString()}`, status: 'QUEUED' }]);

    // The runner runs the waiting job at its time.
    await integrationEventLifecycle(undefined, () => lock).activateEventContests({ sportEventId: event.id });

    expect(await contestStatus(contest.id)).toBe(ContestStatus.ACTIVE);
    await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.CONTEST_STARTED_EMAILS, payload: { path: ['contestId'], equals: contest.id } } })).resolves.toBe(1);
  });

  it('[run-twice] takes the contest live once at its lock: the go-live job run again, as a second lock move\'s job would, moves no contest and queues no second "Contest is live" job (#3078)', async () => {
    const kickoff = new Date(Date.now() + HOUR);
    const { event, game, contest } = await seedSquaresPastKickoff(kickoff);
    const lock = expectDefined(await gameLocksAt(expectDefined(game.games[0]).id));
    const atLock = () => integrationEventLifecycle(undefined, () => lock).activateEventContests({ sportEventId: event.id });
    await atLock();
    expect(await contestStatus(contest.id)).toBe(ContestStatus.ACTIVE);

    await expectSecondRunWritesNothing(atLock);

    expect(await contestStatus(contest.id)).toBe(ContestStatus.ACTIVE);
    await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.CONTEST_STARTED_EMAILS, payload: { path: ['contestId'], equals: contest.id } } })).resolves.toBe(1);
  });
});
