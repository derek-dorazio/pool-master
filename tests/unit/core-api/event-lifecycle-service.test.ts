import { legacyMatch, squaresGameOf } from '../../support/match-sides';
import { activateEventContestsJob } from '../../../packages/core-api/src/modules/events/event-contests-job-requests';
import { DISCARD_BACKGROUND_JOB, RunAgainLater, type BackgroundJobAnswer } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import type { ContestRepository, ContestStatusMoveWrite } from '@poolmaster/shared/db';
import {
  JobStartedAs,
  BackgroundJobType,
  ContestStatus,
  MatchFormat,
  MatchStatus,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  isDeclaredStatusMove,
  SPORT_EVENT_STATUS_MOVES,
  SeasonSlotStatus,
  ContestType,
  SlotKind,
  SportEventStatus,
  type Contest,
  type SportEvent,
  type SportEventRoundMatchResults, ProviderCode, BackgroundJobSubjectKind, JobTrigger, type BackgroundJobRequest, type JobItemRequest } from '@poolmaster/shared/domain';
import {
  EventLifecycleService,
  type EventLifecycleContestDeps,
  type FinishedSportEventSettlement,
} from '../../../packages/core-api/src/modules/events/event-lifecycle-service';
import { testDomainEvents } from '../../support/domain-events';
import type { SportEventChangedNotice } from '../../../packages/core-api/src/modules/notifications/contest-notices';
import { eventChangedJob, recordingSportEventChangedNotice } from '../../support/sport-event-changed-notice';
import { BackgroundJobQueue, JobItemQueues, JobItemWait, PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs';
import type { ContestSettlementService, ContestSettlementSummary } from '../../../packages/core-api/src/modules/contests/contest-settlement-service';
import { inMemoryBackgroundJobs, SYSTEM_START, testCurrentJobStart, calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { buildContest, buildCoveredSlot } from '../../factories';
import { InMemorySportEvents } from '../../support/in-memory-sport-events';
import { fakeContestRepo } from '../../support/repo-fakes';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { mockFn } from '../../support/mock-fn';
import { NO_SETTLE_JOBS } from '../../support/event-settlement';
import { slotOfRound } from '../../support/round-slots';
import { endOfAnswer } from '../../support/job-answers';
import { ofKind } from '../../support/slot-kind-definitions';
import { TEST_TUNING } from '../../support/system-config';


const STARTED_EVENT_START = new Date('2026-05-02T20:00:00.000Z');

const STARTED_CONTEST = buildContest({
  id: 'contest-1',
  leagueId: 'league-1',
  sportEventIds: ['sport-event-1'],
  name: 'Masters Pick 6',
  status: ContestStatus.OPEN,
});

/**
 * A contest repository's guarded status write: moves those of `ids` that `moves` keeps, and
 * writes the jobs the move asks for to `written`, as the adapter does in its transaction.
 */
function guardedMove(written: unknown[], moves: (ids: readonly string[], transition: ContestStatusMoveWrite) => string[] = (ids) => [...ids]) {
  return mockFn<ContestRepository['moveStatus']>(async (ids, transition) => {
    const moved = moves(ids, transition);
    if (moved.length > 0) written.push(...(transition.jobs?.(moved) ?? []));
    return moved;
  });
}

/** The contest ports a test builds; the go-live job's own queue is the test's job queue (#2927). */
type ContestPorts = Omit<EventLifecycleContestDeps, 'goLiveJobs'>;

/** The locks of the matches' Games, as the event games reader answers the Games a contest closes at. */
function locksOf(matches: readonly SportEventRoundMatchResults[]) {
  return matches.flatMap((match) => match.games.map((game) => ({ id: game.id, sportEventId: match.sportEventId, locksAt: game.locksAt })));
}

/**
 * The contest ports, empty by default. `startedContest` adds one OPEN contest on the event;
 * `transitioned` is whether the guarded write finds it still startable. `written` collects the
 * jobs each move writes with it.
 */
function contestDeps(options: { startedContest?: boolean; transitioned?: boolean; written?: unknown[] } = {}): ContestPorts {
  return {
    contests: fakeContestRepo({
      findBySportEvent: jest.fn().mockResolvedValue(options.startedContest ? [STARTED_CONTEST] : []),
      moveStatus: guardedMove(options.written ?? [], (ids) => (options.transitioned ?? true ? [...ids] : [])),
    }),
    eventGames: { gameLocks: jest.fn().mockResolvedValue([]), slotShapes: jest.fn().mockResolvedValue([]) },
    findings: { raise: jest.fn(), resolveOfEvent: jest.fn(async () => 0) },
  };
}

/** A real job queue, whose `queued` (the wake after commit) is watched. */
/** The job table behind each test queue: where the settle jobs read whether the go-live job is still to run (#3152). */
const jobTables = new WeakMap<BackgroundJobQueue, ReturnType<typeof inMemoryBackgroundJobs>>();

function startedJobs() {
  const table = inMemoryBackgroundJobs();
  const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: table, currentStart: testCurrentJobStart });
  jest.spyOn(queue, 'queued');
  jobTables.set(queue, table);
  return queue;
}

/** The job table a test queue writes to. */
const jobTableOf = (queue: BackgroundJobQueue) => expectDefined(jobTables.get(queue));

/** The moment the lifecycle's clock reads: a test sets the moment a job runs at, else the wall clock. */
let clockAt: Date | null = null;
afterEach(() => { clockAt = null; });

/**
 * The service under test, its follow-ups collected by the app's handler map over `jobs` (a fresh
 * queue when omitted, for a test about the service's own job-free behaviour), and the leagues told
 * of a change.
 */
function lifecycleService(
  contests: ContestPorts,
  sportEvents: ConstructorParameters<typeof EventLifecycleService>[1],
  logger: ReturnType<typeof fakeLogger>,
  jobs?: BackgroundJobQueue<typeof JobStartedAs.FOLLOW_UP>,
  settlement?: FinishedSportEventSettlement,
  notice?: SportEventChangedNotice,
  slotStatus: SeasonSlotStatus = SeasonSlotStatus.COMPLETED,
  resultsRevision = 0,
): EventLifecycleService {
  const queue = jobs ?? startedJobs();
  const domainEvents = testDomainEvents({ queue, sportEventChanged: notice });
  // Events move and their contests settle in the sync and settlement jobs (#3414).
  const service = calledVia(new EventLifecycleService({ ...contests, goLiveJobs: queue }, sportEvents, domainEvents, {
    contestSettlement: settlement ?? NO_SETTLE_JOBS.contestSettlement,
    jobs: queue,
    activeJobs: jobTableOf(queue),
    slots: { findSlots: async (asked) => [{ sportEventId: 'sport-event-1', seasonSlotId: 'season-slot-1', sportLeagueSeasonId: 'season-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1', status: slotStatus, isTestData: false }].filter((slot) => asked.some((each) => each.sportEventId === slot.sportEventId && each.seasonSlotId === slot.seasonSlotId)),
      findSettleState: async (seasonSlotId) => (seasonSlotId === 'season-slot-1' ? { status: slotStatus, resultsRevision } : null),
    },
  }, () => clockAt ?? new Date(), TEST_TUNING.checkEvery.fastMs, logger), viaJobHandler);
  // Each job as the runner ends it: the jobs it answers are written through the queue, in one insert.
  const ended = <Payload>(answer: (payload: Payload) => Promise<BackgroundJobAnswer>) =>
    async (payload: Payload) => endOfAnswer(await answer(payload), (requests) => queue.enqueueAll(requests));
  service.settleFinishedGameContests = ended(service.settleFinishedGameContests.bind(service));
  service.activateEventContests = ended(service.activateEventContests.bind(service));
  return service;
}

/** The "Contest is live" job one contest's move writes. */
function startedEmailsJob(contestId: string) {
  return {
    type: BackgroundJobType.CONTEST_STARTED_EMAILS,
    payload: { contestId, sportEventId: 'sport-event-1' },
    sportEventId: 'sport-event-1',
    runAt: undefined,
    start: SYSTEM_START, startedAs: JobStartedAs.FOLLOW_UP,
    dedupeKey: `CONTEST_STARTED_EMAILS:${contestId}`,
    subject: { kind: BackgroundJobSubjectKind.CONTEST, id: contestId },
  };
}

/** The go-live job (#1952): an event's start no longer writes it (#3078). */
const activateJob = {
  type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS,
  payload: { sportEventId: 'sport-event-1' },
  sportEventId: 'sport-event-1',
  runAt: undefined,
  start: SYSTEM_START, startedAs: JobStartedAs.FOLLOW_UP,
  dedupeKey: 'ACTIVATE_EVENT_CONTESTS:sport-event-1',
  subject: { kind: BackgroundJobSubjectKind.SPORT_EVENT, id: 'sport-event-1' },
};


function fakeSettlement() {
  const settled = async (contestId: string): Promise<ContestSettlementSummary> => ({ contestId, slotsSettled: 1, standingsUpserted: 2, completed: true, waiting: null, notLive: false, yearClosed: false, corrected: [] });
  return {
    contestsDueOnSlot: mockFn<ContestSettlementService['contestsDueOnSlot']>(async () => [{ id: 'contest-1', name: 'Contest One' }, { id: 'contest-2', name: 'Contest Two' }]),
    settleContest: mockFn<ContestSettlementService['settleContest']>(settled),
    settleContestOnceLive: mockFn<ContestSettlementService['settleContestOnceLive']>(settled),
    squaresContestsToSettleOnGame: jest.fn().mockResolvedValue({ contestIds: ['squares-1', 'squares-2'], gameCancelled: false }),
    settleGameContest: jest.fn().mockResolvedValue(true),
  };
}

/** An in-memory store holding the one event under test, and the port over it. */
function seededEvents(overrides: Partial<SportEvent> = {}) {
  const store = new InMemorySportEvents();
  store.addEvent({
    id: 'sport-event-1',
    providerRef: { providerCode: ProviderCode.BALLDONTLIE, externalId: 'provider-event-1' },
    name: 'Manual Test Golf Tournament',
    startDate: new Date('2026-05-02T20:00:00.000Z'),
    status: SportEventStatus.SCHEDULED,
    ...overrides,
  });
  return { sportEvents: store.sportEventRepo(), storedEvent: () => store.events[0], statusJobs: () => store.backgroundJobs };
}


const typesOf = (jobs: readonly { type: BackgroundJobType }[]) => jobs.map((job) => job.type);
/** Both waits of a slot's settle end a day on (`hasGoLiveWaitEnded`, `hasFinalBoxScoreWaitEnded`). */
const DAY_MS = 24 * 60 * 60 * 1000;

describe('SPORT_EVENT_STATUS_MOVES DRAFT moves (#431)', () => {
  it('lets a draft move only to SCHEDULED (its release) or CANCELLED', () => {
    expect(Object.values(SportEventStatus).filter((to) => isDeclaredStatusMove(SPORT_EVENT_STATUS_MOVES, SportEventStatus.DRAFT, to))).toEqual([
      SportEventStatus.SCHEDULED,
      SportEventStatus.CANCELLED,
    ]);
  });

  it('gives no status a way back to DRAFT', () => {
    for (const from of Object.values(SportEventStatus)) {
      expect(isDeclaredStatusMove(SPORT_EVENT_STATUS_MOVES, from, SportEventStatus.DRAFT)).toBe(false);
    }
  });
});

describe('EventLifecycleService release guard (#431)', () => {
  it('fails as a fault (a 500), leaving the draft unchanged, when a caller other than the release moves a draft to SCHEDULED', async () => {
    const { sportEvents, storedEvent } = seededEvents({ status: SportEventStatus.DRAFT });
    const service = lifecycleService(contestDeps(), sportEvents, fakeLogger());

    for (const actor of [{ type: 'ROOT_ADMIN' as const }, { type: 'SYSTEM' as const }]) {
      await expect(
        service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.SCHEDULED, actor }),
      ).rejects.toThrow(/only the release moves it to SCHEDULED/);
    }
    expect(storedEvent().status).toBe(SportEventStatus.DRAFT);
  });

  it('moves a draft to SCHEDULED when the release action asks', async () => {
    const { sportEvents, storedEvent } = seededEvents({ status: SportEventStatus.DRAFT });
    const service = lifecycleService(contestDeps(), sportEvents, fakeLogger());

    await service.applySportEventStatusTransition({
      sportEventId: 'sport-event-1',
      toStatus: SportEventStatus.SCHEDULED,
      actor: { type: 'ROOT_ADMIN' },
      release: { autoReleaseCheck: null },
    });

    expect(storedEvent().status).toBe(SportEventStatus.SCHEDULED);
  });

  it('records when a draft was released and clears its automatic release check with its release, and writes neither on any other move', async () => {
    const { sportEvents } = seededEvents({ status: SportEventStatus.DRAFT });
    const moveStatus = jest.spyOn(sportEvents, 'moveStatus');
    const service = lifecycleService(contestDeps(), sportEvents, fakeLogger());
    const before = Date.now();

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.SCHEDULED, actor: { type: 'ROOT_ADMIN' }, release: { autoReleaseCheck: null } });
    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'SYSTEM' } });

    const [release, start] = moveStatus.mock.calls.map(([, move]) => move);
    expect(release.release?.releasedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(release.release?.autoReleaseCheck).toBeNull();
    expect(start.release).toBeUndefined();
  });

  it('writes each status change\'s jobs with the change itself: the release builds its league\'s due player sets and rebuilds no board (#3114), the start also takes its contests live; the release queues no status catch-up, which its caller derives (#3117)', async () => {
    const store = new InMemorySportEvents();
    const event = store.addEvent({ id: 'sport-event-1', name: 'PGA Championship', startDate: new Date('2026-05-14T12:00:00.000Z'), status: SportEventStatus.DRAFT, sportLeagueSeasonId: 'season-2026' });
    const jobs = startedJobs();
    const service = lifecycleService(contestDeps(), store.sportEventRepo(), fakeLogger(), jobs);

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.SCHEDULED, actor: { type: 'ROOT_ADMIN' }, release: { autoReleaseCheck: null } });
    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'SYSTEM' } });

    // Each status change also clears the event pages, which show whether an offer opens (#3884).
    expect(store.backgroundJobs.map((job) => [job.type, job.payload])).toEqual([
      [BackgroundJobType.BUILD_PLAYER_TIER_SETS, { of: 'FIRST_SLOTS' as const, sportLeagueId: event.sportLeagueId }],
      [BackgroundJobType.CLEAR_EVENT_PAGES, { round: 'FIRST' }],
      [BackgroundJobType.CLEAR_EVENT_PAGES, { round: 'FIRST' }],
    ]);
    expect(jobs.queued).toHaveBeenCalledTimes(2);
  });

  it('starts from the event its caller holds without reading it again, and a held draft another caller released since moves nothing and answers the event as it now stands', async () => {
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'sport-event-1', name: 'PGA Championship', startDate: new Date('2026-05-14T12:00:00.000Z'), status: SportEventStatus.DRAFT });
    const repo = store.sportEventRepo();
    const held = structuredClone(expectDefined(await repo.findRowById('sport-event-1')));
    const findById = jest.spyOn(repo, 'findRowById');
    const service = lifecycleService(contestDeps(), repo, fakeLogger());

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.SCHEDULED, actor: { type: 'ROOT_ADMIN' }, release: { autoReleaseCheck: null }, held });
    // What the move wrote says where it left the event.
    expect(findById).not.toHaveBeenCalled();

    const moveStatus = jest.spyOn(repo, 'moveStatus');
    const result = await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.SCHEDULED, actor: { type: 'ROOT_ADMIN' }, release: { autoReleaseCheck: null }, held });
    expect(await moveStatus.mock.results[0]?.value).toEqual([]);
    expect(result.sportEvent.status).toBe(SportEventStatus.SCHEDULED);
  });

  it('writes no job when another caller released the event first, since that release wrote them', async () => {
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'sport-event-1', name: 'PGA Championship', startDate: new Date('2026-05-14T12:00:00.000Z'), status: SportEventStatus.DRAFT });
    const repo = store.sportEventRepo();
    const jobs = startedJobs();
    // The other release lands between this one's read and its write; the read is a copy, as a
    // database read is, so the release still sees the draft it read.
    const findById = repo.findRowById.bind(repo);
    jest.spyOn(repo, 'findRowById').mockImplementationOnce(async (id) => {
      const seen = structuredClone(await findById(id));
      await repo.moveStatus([id], { from: [SportEventStatus.DRAFT], to: SportEventStatus.SCHEDULED });
      return seen;
    });
    const service = lifecycleService(contestDeps(), repo, fakeLogger(), jobs);

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.SCHEDULED, actor: { type: 'ROOT_ADMIN' }, release: { autoReleaseCheck: null } });

    expect(store.backgroundJobs).toEqual([]);
    expect(jobs.queued).not.toHaveBeenCalled();
  });

  it('fails as a fault (a 500), leaving the draft unchanged, when a caller starts a draft that was never released', async () => {
    const { sportEvents, storedEvent } = seededEvents({ status: SportEventStatus.DRAFT });
    const service = lifecycleService(contestDeps(), sportEvents, fakeLogger());

    await expect(
      service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'SYSTEM' } }),
    ).rejects.toThrow(/cannot transition from DRAFT to IN_PROGRESS/);
    expect(storedEvent().status).toBe(SportEventStatus.DRAFT);
  });
});

describe('EventLifecycleService.applySportEventStatusTransition', () => {
  it('pool-master-g1z allows a declared transition for a ROOT_ADMIN actor', async () => {
    const { sportEvents, storedEvent } = seededEvents({ status: SportEventStatus.SCHEDULED });
    const contests = contestDeps();
    const service = lifecycleService(contests, sportEvents, fakeLogger());

    const result = await service.applySportEventStatusTransition({
      sportEventId: 'sport-event-1',
      toStatus: SportEventStatus.IN_PROGRESS,
      actor: { type: 'ROOT_ADMIN' },
    });

    expect(result.fromStatus).toBe(SportEventStatus.SCHEDULED);
    expect(result.toStatus).toBe(SportEventStatus.IN_PROGRESS);
    expect(storedEvent().status).toBe(SportEventStatus.IN_PROGRESS);
  });

  it('fails as a fault (a 500), changing nothing, when a ROOT_ADMIN caller asks for an undeclared transition', async () => {
    const { sportEvents, storedEvent } = seededEvents({ status: SportEventStatus.SCHEDULED });
    const contests = contestDeps();
    const service = lifecycleService(contests, sportEvents, fakeLogger());

    await expect(
      service.applySportEventStatusTransition({
        sportEventId: 'sport-event-1',
        // SCHEDULED -> COMPLETED skips IN_PROGRESS entirely; not declared.
        toStatus: SportEventStatus.COMPLETED,
        actor: { type: 'ROOT_ADMIN' },
      }),
    ).rejects.toThrow(/cannot transition from SCHEDULED to COMPLETED/);
    expect(storedEvent().status).toBe(SportEventStatus.SCHEDULED);
  });

  it('pool-master-g1z treats a same-status call as a no-op, never rejecting it', async () => {
    const { sportEvents } = seededEvents({ status: SportEventStatus.COMPLETED, endDate: new Date('2026-05-31T22:00:00.000Z') });
    const contests = contestDeps();
    const contestSettlement = fakeSettlement();
    const service = lifecycleService(
      contests,
      sportEvents,
      fakeLogger(),
      undefined,
      contestSettlement,
    );

    await expect(
      service.applySportEventStatusTransition({
        sportEventId: 'sport-event-1',
        toStatus: SportEventStatus.COMPLETED,
        actor: { type: 'ROOT_ADMIN' },
      }),
    ).resolves.toMatchObject({ fromStatus: SportEventStatus.COMPLETED, toStatus: SportEventStatus.COMPLETED });
  });

  it('pool-master-g1z sets endDate on completion only when it is not already set', async () => {
    const { sportEvents, storedEvent } = seededEvents({ status: SportEventStatus.IN_PROGRESS });
    const contests = contestDeps();
    const service = lifecycleService(contests, sportEvents, fakeLogger());

    await service.applySportEventStatusTransition({
      sportEventId: 'sport-event-1',
      toStatus: SportEventStatus.COMPLETED,
      actor: { type: 'SYSTEM' },
    });

    expect(storedEvent().status).toBe(SportEventStatus.COMPLETED);
    expect(storedEvent().endDate).toBeInstanceOf(Date);
  });

  it('pool-master-g1z leaves an already-set endDate alone on completion', async () => {
    const existingEndDate = new Date('2026-05-31T22:00:00.000Z');
    const { sportEvents, storedEvent } = seededEvents({ status: SportEventStatus.IN_PROGRESS, endDate: existingEndDate });
    const contests = contestDeps();
    const service = lifecycleService(contests, sportEvents, fakeLogger());

    await service.applySportEventStatusTransition({
      sportEventId: 'sport-event-1',
      toStatus: SportEventStatus.COMPLETED,
      actor: { type: 'SYSTEM' },
    });

    expect(storedEvent().status).toBe(SportEventStatus.COMPLETED);
    expect(storedEvent().endDate).toEqual(existingEndDate);
  });

  it('allows a declared transition for a SYSTEM actor, the lifecycle scheduler', async () => {
    const { sportEvents, storedEvent } = seededEvents({ status: SportEventStatus.SCHEDULED });
    const contests = contestDeps();
    const service = lifecycleService(contests, sportEvents, fakeLogger());

    const result = await service.applySportEventStatusTransition({
      sportEventId: 'sport-event-1',
      toStatus: SportEventStatus.IN_PROGRESS,
      actor: { type: 'SYSTEM' },
    });

    expect(result.toStatus).toBe(SportEventStatus.IN_PROGRESS);
    expect(storedEvent().status).toBe(SportEventStatus.IN_PROGRESS);
  });

  it('fails as a fault (a 500), changing nothing, when a SYSTEM caller asks for an undeclared transition, same as ROOT_ADMIN', async () => {
    const { sportEvents, storedEvent } = seededEvents({ status: SportEventStatus.SCHEDULED });
    const contests = contestDeps();
    const service = lifecycleService(contests, sportEvents, fakeLogger());

    await expect(
      service.applySportEventStatusTransition({
        sportEventId: 'sport-event-1',
        toStatus: SportEventStatus.COMPLETED,
        actor: { type: 'SYSTEM' },
      }),
    ).rejects.toThrow(/cannot transition from SCHEDULED to COMPLETED/);
    expect(storedEvent().status).toBe(SportEventStatus.SCHEDULED);
  });

  it('writes no job but the event pages\' clear when the event completes, no settle job and no board rebuild, since the completions of its slots settle its contests (18.A)', async () => {
    const settlement = fakeSettlement();
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'sport-event-1', name: 'Golf', startDate: new Date('2026-05-28T12:00:00.000Z'), endDate: new Date('2026-05-31T22:00:00.000Z'), status: SportEventStatus.IN_PROGRESS });
    const jobs = startedJobs();
    const service = lifecycleService(contestDeps(), store.sportEventRepo(), fakeLogger(), jobs, settlement);

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.COMPLETED, actor: { type: 'SYSTEM' } });

    // Only the event pages' clear, since a page shows whether the event's offers are still open (#3884).
    expect(typesOf(store.backgroundJobs)).toEqual([BackgroundJobType.CLEAR_EVENT_PAGES]);
    expect(settlement.contestsDueOnSlot).not.toHaveBeenCalled();
  });

  it('writes no job when another caller finished the event first, since that caller\'s move wrote its jobs', async () => {
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'sport-event-1', name: 'Golf', startDate: new Date('2026-05-28T12:00:00.000Z'), status: SportEventStatus.IN_PROGRESS });
    const repo = store.sportEventRepo();
    const jobs = startedJobs();
    // The other caller's move lands between this one's read and its write.
    const findById = repo.findRowById.bind(repo);
    jest.spyOn(repo, 'findRowById').mockImplementationOnce(async (id) => {
      const seen = await findById(id);
      await repo.moveStatus([id], { from: [SportEventStatus.IN_PROGRESS], to: SportEventStatus.COMPLETED });
      return seen;
    });
    const service = lifecycleService(contestDeps(), repo, fakeLogger(), jobs, fakeSettlement());

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.COMPLETED, actor: { type: 'SYSTEM' }, fromStatus: SportEventStatus.IN_PROGRESS });

    expect(store.backgroundJobs).toEqual([]);
    expect(jobs.queued).not.toHaveBeenCalled();
  });

});

describe('EventLifecycleService — the list of the job that settles a finished slot\'s contests (18.A, #4552)', () => {
  const settleAt = new Date('2026-05-31T22:00:00.000Z');
  const payload = () => ({ seasonSlotId: 'season-slot-1', sportEventId: 'sport-event-1', settleAt: settleAt.toISOString() });

  it('lists one item per contest the slot is due on at its results revision, each named from the one read, settling none itself', async () => {
    const settlement = fakeSettlement();
    const { sportEvents } = seededEvents({ status: SportEventStatus.IN_PROGRESS });

    const items = await lifecycleService(contestDeps(), sportEvents, fakeLogger(), startedJobs(), settlement).listSlotContestsToSettle(payload());

    expect(settlement.contestsDueOnSlot.mock.calls).toEqual([[{ seasonSlotId: 'season-slot-1', resultsRevision: 0, finished: true }]]);
    expect(items).toEqual([
      { subject: { kind: BackgroundJobSubjectKind.CONTEST, id: 'contest-1' }, name: 'Contest One' },
      { subject: { kind: BackgroundJobSubjectKind.CONTEST, id: 'contest-2' }, name: 'Contest Two' },
    ]);
    expect(settlement.settleContest).not.toHaveBeenCalled();
    expect(settlement.settleContestOnceLive).not.toHaveBeenCalled();
  });

  it('fails the job for good, listing nothing, when its slot is not found, or is still being played with no result ever corrected', async () => {
    const settlement = fakeSettlement();
    const { sportEvents } = seededEvents({ status: SportEventStatus.IN_PROGRESS, startDate: STARTED_EVENT_START });

    await expect(lifecycleService(contestDeps(), sportEvents, fakeLogger(), startedJobs(), settlement).listSlotContestsToSettle({ ...payload(), seasonSlotId: 'season-slot-gone' }))
      .rejects.toBeInstanceOf(PermanentBackgroundJobError);
    await expect(lifecycleService(contestDeps(), sportEvents, fakeLogger(), startedJobs(), settlement, undefined, SeasonSlotStatus.IN_PROGRESS).listSlotContestsToSettle(payload()))
      .rejects.toThrow('it is IN_PROGRESS, not settled');
    await expect(lifecycleService(contestDeps(), sportEvents, fakeLogger(), startedJobs(), settlement).listSlotContestsToSettle({ seasonSlotId: 'season-slot-9', settleAt: settleAt.toISOString() }))
      .rejects.toThrow('it was not found');

    expect(settlement.contestsDueOnSlot).not.toHaveBeenCalled();
  });

  it('lists by the slot\'s results revision as read when the job runs, whatever queued it: a corrected slot at its raised revision, and a slot still being played only where it was taken in before', async () => {
    const settlement = fakeSettlement();
    const { sportEvents } = seededEvents({ status: SportEventStatus.IN_PROGRESS });

    await lifecycleService(contestDeps(), sportEvents, fakeLogger(), startedJobs(), settlement, undefined, SeasonSlotStatus.COMPLETED, 3).listSlotContestsToSettle(payload());
    await lifecycleService(contestDeps(), sportEvents, fakeLogger(), startedJobs(), settlement, undefined, SeasonSlotStatus.IN_PROGRESS, 1).listSlotContestsToSettle(payload());

    expect(settlement.contestsDueOnSlot.mock.calls).toEqual([
      [{ seasonSlotId: 'season-slot-1', resultsRevision: 3, finished: true }],
      [{ seasonSlotId: 'season-slot-1', resultsRevision: 1, finished: false }],
    ]);
  });

  it('lets a failure to read the slot\'s contests throw from the list, so the runner retries it with nothing listed', async () => {
    const settlement = fakeSettlement();
    settlement.contestsDueOnSlot.mockRejectedValueOnce(new Error('connection reset'));
    const { sportEvents } = seededEvents({ status: SportEventStatus.COMPLETED });

    await expect(lifecycleService(contestDeps(), sportEvents, fakeLogger(), startedJobs(), settlement, undefined, SeasonSlotStatus.CANCELLED).listSlotContestsToSettle(payload()))
      .rejects.toThrow('connection reset');
  });
});

describe('EventLifecycleService — one contest\'s item of the job that settles a finished slot\'s contests (18.A, #4552)', () => {
  const settleAt = new Date('2026-05-31T22:00:00.000Z');
  const listedAt = new Date(settleAt.getTime() + 1_000);
  const payload = () => ({ seasonSlotId: 'season-slot-1', sportEventId: 'sport-event-1', settleAt: settleAt.toISOString() });
  const item = (id = 'contest-1'): JobItemRequest => ({ subject: { kind: BackgroundJobSubjectKind.CONTEST, id }, name: 'Contest One' });
  const NOT_LIVE = { contestId: 'contest-1', slotsSettled: 0, standingsUpserted: 0, completed: false, waiting: null, notLive: true, yearClosed: false, corrected: [] };
  const BOX_SCORE_READ: BackgroundJobRequest = { type: BackgroundJobType.SYNC_EVENT_BOX_SCORES, payload: {}, start: { trigger: JobTrigger.SYSTEM }, startedAs: JobStartedAs.FOLLOW_UP };
  const completedEvent = () => seededEvents({ status: SportEventStatus.COMPLETED }).sportEvents;

  it.each([
    ['a contest it completed', { slotsSettled: 1, standingsUpserted: 2, completed: true }, 2],
    ['a contest still waiting for another slot', { slotsSettled: 1, standingsUpserted: 0, completed: false }, 1],
    ['a contest with nothing left to settle', { slotsSettled: 0, standingsUpserted: 0, completed: false }, 0],
  ])('settles %s at the moment the slot finished, once it is live, and counts each slot it froze and the contest when it completed', async (_case, settled, changedCount) => {
    const settlement = fakeSettlement();
    settlement.settleContestOnceLive.mockResolvedValue({ contestId: 'contest-1', ...settled, waiting: null, notLive: false, yearClosed: false, corrected: [] });
    const jobs = startedJobs();
    const hasActiveJob = jest.spyOn(jobTableOf(jobs), 'hasActiveJob');

    await expect(lifecycleService(contestDeps(), completedEvent(), fakeLogger(), jobs, settlement).settleSlotContest(payload(), item(), { listedAt }))
      .resolves.toEqual({ changedCount });

    expect(settlement.settleContestOnceLive.mock.calls).toEqual([['contest-1', { settleAt }]]);
    expect(settlement.settleContest).not.toHaveBeenCalled();
    expect(hasActiveJob).not.toHaveBeenCalled();
  });

  it('settles nothing and takes no contest live while the contest has still to go live and the event\'s go-live job runs or is due: it looks again at once, after that job, raising no finding (#2927)', async () => {
    const settlement = fakeSettlement();
    settlement.settleContestOnceLive.mockResolvedValue(NOT_LIVE);
    const contests = contestDeps({ startedContest: true });
    const jobs = startedJobs();
    const hasActiveJob = jest.spyOn(jobTableOf(jobs), 'hasActiveJob').mockResolvedValue(true);
    const now = new Date(settleAt.getTime() + 5_000);

    clockAt = now;
    const answer = await lifecycleService(contests, completedEvent(), fakeLogger(), jobs, settlement).settleSlotContest(payload(), item(), { listedAt });

    expect(answer).toEqual(new JobItemWait(now, 'contest contest-1 is not live yet; its go-live job runs or is due', { endsAt: new Date(settleAt.getTime() + DAY_MS), failsWith: 'The contest never went live' }));
    expect(hasActiveJob.mock.calls).toEqual([[{ type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS, sportEventId: 'sport-event-1', now }]]);
    expect(settlement.settleContestOnceLive).toHaveBeenCalledTimes(1);
    expect(contests.contests.moveStatus).not.toHaveBeenCalled();
    expect(contests.findings.raise).not.toHaveBeenCalled();
  });

  it('raises CONTEST_NOT_LIVE_AT_SETTLE, queues the go-live job and looks again in a minute when the contest has still to go live and no go-live job is due, so a go-live job that cannot move it is not run again and again (#2927)', async () => {
    const settlement = fakeSettlement();
    settlement.settleContestOnceLive.mockResolvedValue(NOT_LIVE);
    const contests = contestDeps({ startedContest: true });
    const jobs = startedJobs();
    jest.spyOn(jobTableOf(jobs), 'hasActiveJob').mockResolvedValue(false);
    const now = new Date(settleAt.getTime() + 5_000);

    clockAt = now;
    const answer = await lifecycleService(contests, completedEvent(), fakeLogger(), jobs, settlement).settleSlotContest(payload(), item(), { listedAt });

    expect(answer).toEqual(new JobItemQueues([activateJob], new JobItemWait(new Date(now.getTime() + 60_000), 'contest contest-1 is not live yet', { endsAt: new Date(settleAt.getTime() + DAY_MS), failsWith: 'The contest never went live' })));
    expect(contests.contests.moveStatus).not.toHaveBeenCalled();
    expect(contests.findings.raise).toHaveBeenCalledWith([expect.objectContaining({
      kind: ProviderSyncFindingKind.CONTEST_NOT_LIVE_AT_SETTLE,
      severity: ProviderSyncFindingSeverity.ERROR,
      sportEventId: 'sport-event-1',
    })]);
  });

  it('settles a contest its go-live job took live between the first read and the look at the job table: it reads the contest again before it raises anything', async () => {
    const settlement = fakeSettlement();
    settlement.settleContestOnceLive
      .mockResolvedValueOnce(NOT_LIVE)
      .mockResolvedValueOnce({ contestId: 'contest-1', slotsSettled: 1, standingsUpserted: 2, completed: true, waiting: null, notLive: false, yearClosed: false, corrected: [] });
    const contests = contestDeps({ startedContest: true });
    const jobs = startedJobs();
    jest.spyOn(jobTableOf(jobs), 'hasActiveJob').mockResolvedValue(false);

    clockAt = new Date(settleAt.getTime() + 5_000);
    await expect(lifecycleService(contests, completedEvent(), fakeLogger(), jobs, settlement).settleSlotContest(payload(), item(), { listedAt }))
      .resolves.toEqual({ changedCount: 2 });

    expect(contests.findings.raise).not.toHaveBeenCalled();
  });

  it('states the end of its go-live wait, a day after the slot finished whenever it is asked, and the words the item fails with then, "The contest never went live" (#2927)', async () => {
    const settlement = fakeSettlement();
    settlement.settleContestOnceLive.mockResolvedValue(NOT_LIVE);
    const jobs = startedJobs();
    jest.spyOn(jobTableOf(jobs), 'hasActiveJob').mockResolvedValue(true);
    const service = lifecycleService(contestDeps(), completedEvent(), fakeLogger(), jobs, settlement);

    clockAt = new Date(settleAt.getTime() + 5_000);
    const early = await service.settleSlotContest(payload(), item(), { listedAt });
    clockAt = new Date(settleAt.getTime() + DAY_MS + 5_000);
    const late = await service.settleSlotContest(payload(), item(), { listedAt });

    // The runner holds the end (`JobItemWait`): the handler states it and never throws for it.
    expect([early, late].map((wait) => wait instanceof JobItemWait && wait.bound)).toEqual([{ endsAt: new Date(settleAt.getTime() + DAY_MS), failsWith: 'The contest never went live' }, { endsAt: new Date(settleAt.getTime() + DAY_MS), failsWith: 'The contest never went live' }]);
  });

  it('queues the box score reads it waits on and looks again when they are due, settling nothing, while a contest picking players waits on its Games\' final box scores (#2670)', async () => {
    const recheckAt = new Date('2026-05-31T22:02:00.000Z');
    const settlement = fakeSettlement();
    settlement.settleContestOnceLive.mockResolvedValue({ contestId: 'contest-1', slotsSettled: 0, standingsUpserted: 0, completed: false, waiting: { games: 1, recheckAt, readJobs: [BOX_SCORE_READ] }, notLive: false, yearClosed: false, corrected: [] });

    clockAt = new Date(listedAt.getTime() + 60_000);
    const answer = await lifecycleService(contestDeps(), completedEvent(), fakeLogger(), startedJobs(), settlement).settleSlotContest(payload(), item(), { listedAt });

    expect(answer).toEqual(new JobItemQueues([BOX_SCORE_READ], new JobItemWait(recheckAt, 'contest contest-1 waits on final box scores', { endsAt: new Date(listedAt.getTime() + DAY_MS), failsWith: 'Final box scores never arrived' })));
  });

  it('states the end of its box score wait, a day after the item was listed and not after the slot finished, and the words the item fails with then, "Final box scores never arrived" (#2670)', async () => {
    const settlement = fakeSettlement();
    settlement.settleContestOnceLive.mockResolvedValue({ contestId: 'contest-1', slotsSettled: 0, standingsUpserted: 0, completed: false, waiting: { games: 1, recheckAt: new Date('2026-06-01T22:00:00.000Z'), readJobs: [BOX_SCORE_READ] }, notLive: false, yearClosed: false, corrected: [] });
    const service = lifecycleService(contestDeps(), completedEvent(), fakeLogger(), startedJobs(), settlement);

    clockAt = new Date(listedAt.getTime() + DAY_MS + 5_000);
    const answer = await service.settleSlotContest(payload(), item(), { listedAt });

    expect(answer instanceof JobItemQueues && answer.end instanceof JobItemWait && answer.end.bound).toEqual({ endsAt: new Date(listedAt.getTime() + DAY_MS), failsWith: 'Final box scores never arrived' });
  });

  it('settles a contest covering a finished slot no event plays as it stands, live or still open, waiting on no go-live job, since none can take it live (#2644, #3625)', async () => {
    const settlement = fakeSettlement();
    const jobs = startedJobs();
    const hasActiveJob = jest.spyOn(jobTableOf(jobs), 'hasActiveJob');

    const answer = await lifecycleService(contestDeps({ startedContest: true }), completedEvent(), fakeLogger(), jobs, settlement)
      .settleSlotContest({ seasonSlotId: 'season-slot-1', settleAt: settleAt.toISOString() }, item(), { listedAt });

    expect(answer).toEqual({ changedCount: 2 });
    expect(settlement.settleContest.mock.calls).toEqual([['contest-1', { settleAt }]]);
    expect(settlement.settleContestOnceLive).not.toHaveBeenCalled();
    expect(hasActiveJob).not.toHaveBeenCalled();
  });

  it('waits on no go-live for a slot that reads as cancelled when the item runs, and settles its contest at once as it stands', async () => {
    const settlement = fakeSettlement();
    const contests = contestDeps({ startedContest: true });

    clockAt = settleAt;
    await expect(lifecycleService(contests, completedEvent(), fakeLogger(), startedJobs(), settlement, undefined, SeasonSlotStatus.CANCELLED).settleSlotContest(payload(), item(), { listedAt }))
      .resolves.toEqual({ changedCount: 2 });

    expect(settlement.settleContest.mock.calls).toEqual([['contest-1', { settleAt }]]);
    expect(settlement.settleContestOnceLive).not.toHaveBeenCalled();
    expect(contests.contests.moveStatus).not.toHaveBeenCalled();
  });

  it('fails the item for good, settling nothing, when its slot is no longer settled or it names no contest', async () => {
    const settlement = fakeSettlement();

    await expect(lifecycleService(contestDeps(), completedEvent(), fakeLogger(), startedJobs(), settlement, undefined, SeasonSlotStatus.IN_PROGRESS).settleSlotContest(payload(), item(), { listedAt }))
      .rejects.toThrow('it is IN_PROGRESS, not settled');
    await expect(lifecycleService(contestDeps(), completedEvent(), fakeLogger(), startedJobs(), settlement).settleSlotContest(payload(), { subject: { code: 'no-contest' }, name: 'Nameless' }, { listedAt }))
      .rejects.toBeInstanceOf(PermanentBackgroundJobError);

    expect(settlement.settleContest).not.toHaveBeenCalled();
    expect(settlement.settleContestOnceLive).not.toHaveBeenCalled();
  });

  it('lets a settlement that throws fail the item\'s try, so the runner retries that contest alone', async () => {
    const settlement = fakeSettlement();
    settlement.settleContestOnceLive.mockRejectedValueOnce(new Error('connection reset'));

    await expect(lifecycleService(contestDeps(), completedEvent(), fakeLogger(), startedJobs(), settlement).settleSlotContest(payload(), item(), { listedAt }))
      .rejects.toThrow('connection reset');
  });
});

describe('EventLifecycleService taking contests live', () => {
  // pool-master-9ya — relocated from ingestion-persistence.test.ts.
  it('pool-master-9ya writes no go-live job with an event\'s start (contests go live at their locks, #3078), and the go-live job activates its open contests with each one\'s contest-started email job, building no email itself', async () => {
    const { sportEvents, statusJobs } = seededEvents({ status: SportEventStatus.SCHEDULED });
    const written: unknown[] = [];
    const contests = contestDeps({ startedContest: true, written });
    const jobs = startedJobs();
    const service = lifecycleService(contests, sportEvents, fakeLogger(), jobs);

    await service.applySportEventStatusTransition({
      sportEventId: 'sport-event-1',
      toStatus: SportEventStatus.IN_PROGRESS,
      actor: { type: 'SYSTEM' },
    });

    // The status change moves no contest itself: its job does, once the change has committed (#1952).
    expect(contests.contests.moveStatus).not.toHaveBeenCalled();
    expect(statusJobs()).not.toContainEqual(activateJob);
    expect(await service.activateEventContests({ sportEventId: 'sport-event-1' })).toEqual({ changedCount: 1 });

    expect(contests.contests.findBySportEvent).toHaveBeenCalledWith('sport-event-1', [ContestStatus.OPEN, ContestStatus.DRAFT]);
    expect(contests.contests.moveStatus).toHaveBeenCalledWith(['contest-1'], expect.objectContaining({
      from: [ContestStatus.OPEN],
      to: ContestStatus.ACTIVE,
    }));
    expect(written).toEqual([startedEmailsJob('contest-1')]);
    // Once for the status change's event pages' clear (#3884), and once for the contest's job (#3114).
    expect(jobs.queued).toHaveBeenCalledTimes(2);
  });

  it('starts every contest going live at the event\'s start in one write, and writes an email job for each it moved, none for one already live', async () => {
    const { sportEvents } = seededEvents({ status: SportEventStatus.SCHEDULED });
    const second = buildContest({ ...STARTED_CONTEST, id: 'contest-2', leagueId: 'league-2' });
    const alreadyLive = buildContest({ ...STARTED_CONTEST, id: 'contest-3', leagueId: 'league-3' });
    const written: unknown[] = [];
    const contests = contestDeps();
    contests.contests.findBySportEvent = jest.fn().mockResolvedValue([STARTED_CONTEST, second, alreadyLive]);
    contests.contests.moveStatus = guardedMove(written, (ids) => ids.filter((id) => id !== alreadyLive.id));
    const jobs = startedJobs();
    const service = lifecycleService(contests, sportEvents, fakeLogger(), jobs);

    await service.applySportEventStatusTransition({
      sportEventId: 'sport-event-1',
      toStatus: SportEventStatus.IN_PROGRESS,
      actor: { type: 'SYSTEM' },
    });
    expect(await service.activateEventContests({ sportEventId: 'sport-event-1' })).toEqual({ changedCount: 2 });

    expect(contests.contests.moveStatus).toHaveBeenCalledTimes(1);
    expect(contests.contests.moveStatus).toHaveBeenCalledWith(['contest-1', 'contest-2', 'contest-3'], expect.objectContaining({ to: ContestStatus.ACTIVE }));
    expect(written).toEqual([startedEmailsJob('contest-1'), startedEmailsJob('contest-2')]);
    // Once for the status change's event pages' clear (#3884), and once for the contests' jobs (#3114).
    expect(jobs.queued).toHaveBeenCalledTimes(2);
  });

  it('still wakes the runner for the contests already live when a later start\'s write fails, since their jobs committed with them', async () => {
    const kickoff = new Date(STARTED_EVENT_START.getTime() + 60 * 60_000);
    const { sportEvents } = seededEvents({ status: SportEventStatus.IN_PROGRESS });
    const atStart = buildContest({ ...STARTED_CONTEST, id: 'contest-at-start' });
    const squares = buildContest({
      ...STARTED_CONTEST,
      id: 'contest-squares',
      leagueId: 'league-2',
      contestType: ContestType.SQUARES,
      squaresGame: squaresGameOf('game-1'),
    });
    const written: unknown[] = [];
    const contests = contestDeps();
    contests.contests.findBySportEvent = jest.fn().mockResolvedValue([atStart, squares]);
    contests.eventGames = {
      slotShapes: jest.fn().mockResolvedValue([]),
      gameLocks: jest.fn().mockResolvedValue(locksOf([
        legacyMatch({ id: 'game-1', sportEventId: 'sport-event-1', roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.IN_PROGRESS, scheduledDate: kickoff }),
      ])),
    };
    contests.contests.moveStatus = guardedMove(written, (ids) => {
      if (ids.includes('contest-squares')) throw new Error('database unavailable');
      return [...ids];
    });
    const jobs = startedJobs();
    const service = lifecycleService(contests, sportEvents, fakeLogger(), jobs);

    clockAt = new Date(kickoff.getTime() + 60_000);
    await expect(service.activateEventContests({ sportEventId: 'sport-event-1' }))
      .rejects.toThrow('database unavailable');

    expect(written).toEqual([startedEmailsJob('contest-at-start')]);
    expect(jobs.queued).toHaveBeenCalledTimes(1);
  });

  it('leaves a squares contest open while its game is still to kick off, starting only the contests that close at the event\'s start', async () => {
    const kickoff = new Date(STARTED_EVENT_START.getTime() + 60 * 60_000);
    const { sportEvents } = seededEvents({ status: SportEventStatus.IN_PROGRESS });
    const atStart = buildContest({ ...STARTED_CONTEST, id: 'contest-at-start' });
    const squares = buildContest({
      ...STARTED_CONTEST,
      id: 'contest-squares',
      leagueId: 'league-2',
      contestType: ContestType.SQUARES,
      squaresGame: squaresGameOf('game-1'),
    });
    const written: unknown[] = [];
    const contests = contestDeps();
    contests.contests.findBySportEvent = jest.fn().mockResolvedValue([atStart, squares]);
    contests.eventGames = {
      slotShapes: jest.fn().mockResolvedValue([]),
      gameLocks: jest.fn().mockResolvedValue(locksOf([
        legacyMatch({ id: 'game-1', sportEventId: 'sport-event-1', roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.SCHEDULED, scheduledDate: kickoff }),
      ])),
    };
    contests.contests.moveStatus = guardedMove(written, (ids) => [...ids]);
    const service = lifecycleService(contests, sportEvents, fakeLogger(), startedJobs());

    clockAt = new Date(kickoff.getTime() - 60_000);
    expect(await service.activateEventContests({ sportEventId: 'sport-event-1' })).toEqual({ changedCount: 1 });

    expect(contests.contests.moveStatus).toHaveBeenCalledTimes(1);
    expect(contests.contests.moveStatus).toHaveBeenCalledWith(['contest-at-start'], expect.objectContaining({ to: ContestStatus.ACTIVE }));
  });

  it('takes a squares contest live at its Game\'s lock though the game was postponed with no new date, as the lock is never cleared (#3078, #2701 reversed)', async () => {
    const kickoff = new Date(STARTED_EVENT_START.getTime() + 60 * 60_000);
    const { sportEvents } = seededEvents({ status: SportEventStatus.IN_PROGRESS });
    const squares = buildContest({
      ...STARTED_CONTEST,
      id: 'contest-squares',
      contestType: ContestType.SQUARES,
      squaresGame: squaresGameOf('game-1'),
    });
    const written: unknown[] = [];
    const contests = contestDeps();
    contests.contests.findBySportEvent = jest.fn().mockResolvedValue([squares]);
    contests.eventGames = {
      slotShapes: jest.fn().mockResolvedValue([]),
      gameLocks: jest.fn().mockResolvedValue(locksOf([
        legacyMatch({ id: 'game-1', sportEventId: 'sport-event-1', roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.POSTPONED, scheduledDate: kickoff }),
      ])),
    };
    contests.contests.moveStatus = guardedMove(written, (ids) => [...ids]);
    const service = lifecycleService(contests, sportEvents, fakeLogger(), startedJobs());

    clockAt = new Date(kickoff.getTime() + 2 * 60 * 60_000);
    expect(await service.activateEventContests({ sportEventId: 'sport-event-1' })).toEqual({ changedCount: 1 });

    expect(contests.contests.moveStatus).toHaveBeenCalledWith([squares.id], expect.objectContaining({ to: ContestStatus.ACTIVE }));
  });

  it('writes no contest-started email job when the contest is already active, leaves no job row for the go-live run that moved nothing, and wakes no runner, since the status change has no follow-up of its own left (#3114)', async () => {
    const { sportEvents } = seededEvents({ status: SportEventStatus.SCHEDULED });
    const written: unknown[] = [];
    const jobs = startedJobs();
    const service = lifecycleService(contestDeps({ startedContest: true, transitioned: false, written }), sportEvents, fakeLogger(), jobs);

    await service.applySportEventStatusTransition({
      sportEventId: 'sport-event-1',
      toStatus: SportEventStatus.IN_PROGRESS,
      actor: { type: 'SYSTEM' },
    });
    expect(await service.activateEventContests({ sportEventId: 'sport-event-1' })).toBe(DISCARD_BACKGROUND_JOB);

    expect(written).toEqual([]);
    // Only the status change's event pages' clear woke it (#3884); the go-live run wakes nothing.
    expect(jobs.queued).toHaveBeenCalledTimes(1);
  });

  it('starts the contest with its "Contest is live" job from the handler map, which needs no game-settlement queue wired', async () => {
    const { sportEvents } = seededEvents();
    const contests = contestDeps({ startedContest: true });

    const service = lifecycleService(contests, sportEvents, fakeLogger());
    await service.applySportEventStatusTransition({
      sportEventId: 'sport-event-1',
      toStatus: SportEventStatus.IN_PROGRESS,
      actor: { type: 'SYSTEM' },
    });
    await service.activateEventContests({ sportEventId: 'sport-event-1' });

    expect(contests.contests.moveStatus).toHaveBeenCalledWith(['contest-1'], expect.objectContaining({ to: ContestStatus.ACTIVE }));
    const jobsOf = expectDefined(jest.mocked(contests.contests.moveStatus).mock.calls[0]?.[1].jobs);
    expect(jobsOf(['contest-1']).map((job) => job.type)).toEqual([BackgroundJobType.CONTEST_STARTED_EMAILS]);
  });
});

describe('EventLifecycleService — the job that takes an event\'s contests live (#1952)', () => {
  it('takes no contest live once the event is cancelled or gone, leaving no job row, and still does for one already completed', async () => {
    const { sportEvents: cancelled } = seededEvents({ status: SportEventStatus.CANCELLED });
    const contests = contestDeps({ startedContest: true });
    expect(await lifecycleService(contests, cancelled, fakeLogger()).activateEventContests({ sportEventId: 'sport-event-1' })).toBe(DISCARD_BACKGROUND_JOB);
    expect(contests.contests.moveStatus).not.toHaveBeenCalled();
    expect(await lifecycleService(contestDeps({ startedContest: true }), new InMemorySportEvents().sportEventRepo(), fakeLogger())
      .activateEventContests({ sportEventId: 'sport-event-1' })).toBe(DISCARD_BACKGROUND_JOB);

    const { sportEvents } = seededEvents({ status: SportEventStatus.COMPLETED });
    expect(await lifecycleService(contestDeps({ startedContest: true }), sportEvents, fakeLogger()).activateEventContests({ sportEventId: 'sport-event-1' })).toEqual({ changedCount: 1 });
  });

  it('takes a scheduled event\'s contest live once the slot it covers reaches its posted start, before the feed or the event\'s own status follows, and none whose slot is still to start though the feed calls it under way, leaving no job row then (#2013, #3010)', async () => {
    const later = new Date(Date.now() + 7 * 24 * 60 * 60_000);
    const passed = new Date(Date.now() - 60_000);
    const { sportEvents } = seededEvents({ status: SportEventStatus.SCHEDULED, startDate: later });
    const onSlot = (status: SeasonSlotStatus, startsAt: Date) => buildContest({
      ...STARTED_CONTEST,
      coveredSlots: [buildCoveredSlot({ sportEventId: 'sport-event-1', status, startsAt })],
    });
    const contests = (status: SeasonSlotStatus, startsAt: Date) => {
      const deps = contestDeps({ startedContest: true });
      jest.mocked(deps.contests.findBySportEvent).mockResolvedValue([onSlot(status, startsAt)]);
      return deps;
    };

    expect(await lifecycleService(contests(SeasonSlotStatus.SCHEDULED, later), sportEvents, fakeLogger()).activateEventContests({ sportEventId: 'sport-event-1' })).toBe(DISCARD_BACKGROUND_JOB);
    expect(await lifecycleService(contests(SeasonSlotStatus.IN_PROGRESS, later), sportEvents, fakeLogger()).activateEventContests({ sportEventId: 'sport-event-1' })).toBe(DISCARD_BACKGROUND_JOB);
    expect(await lifecycleService(contests(SeasonSlotStatus.SCHEDULED, passed), sportEvents, fakeLogger()).activateEventContests({ sportEventId: 'sport-event-1' })).toEqual({ changedCount: 1 });
  });
});

describe('EventLifecycleService — the go-live job waits for the next cutoff (#2927)', () => {
  const start = new Date('2026-05-02T20:00:00.000Z');
  const before = new Date('2026-05-02T18:00:00.000Z');

  it('queues itself again at the event\'s start for an OPEN contest whose cutoff is still ahead, keyed by that time, and takes nothing live now', async () => {
    const { sportEvents } = seededEvents({ status: SportEventStatus.SCHEDULED, startDate: start });
    const contests = contestDeps({ startedContest: true });
    const jobs = startedJobs();
    const enqueueAll = jest.spyOn(jobs, 'enqueueAll');

    clockAt = before;
    const answer = await lifecycleService(contests, sportEvents, fakeLogger(), jobs).activateEventContests({ sportEventId: 'sport-event-1' });

    expect(answer).toBe(DISCARD_BACKGROUND_JOB);
    expect(contests.contests.moveStatus).not.toHaveBeenCalled();
    expect(enqueueAll.mock.calls).toEqual([[[expect.objectContaining({
      type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS,
      payload: { sportEventId: 'sport-event-1' },
      runAt: start,
      dedupeKey: `ACTIVATE_EVENT_CONTESTS:sport-event-1:${start.toISOString()}`,
      subject: { kind: BackgroundJobSubjectKind.SPORT_EVENT, id: 'sport-event-1' },
    })]]]);
  });

  it('queues nothing more once every OPEN contest\'s cutoff has passed, or when none is open', async () => {
    const { sportEvents } = seededEvents({ status: SportEventStatus.IN_PROGRESS, startDate: start });
    const jobs = startedJobs();
    const enqueueAll = jest.spyOn(jobs, 'enqueueAll');
    const after = new Date('2026-05-02T21:00:00.000Z');

    clockAt = after;
    await lifecycleService(contestDeps({ startedContest: true }), sportEvents, fakeLogger(), jobs).activateEventContests({ sportEventId: 'sport-event-1' });
    clockAt = before;
    await lifecycleService(contestDeps(), sportEvents, fakeLogger(), jobs).activateEventContests({ sportEventId: 'sport-event-1' });

    expect(enqueueAll).not.toHaveBeenCalled();
  });

  it('keeps one waiting go-live job per event and run time: a job for later never holds back one asked for now or for another time', () => {
    const jobs = startedJobs();
    const later = new Date('2026-05-03T20:00:00.000Z');
    const keys = viaJobHandler(() => [
      activateEventContestsJob(jobs, 'sport-event-1'),
      activateEventContestsJob(jobs, 'sport-event-1', start),
      activateEventContestsJob(jobs, 'sport-event-1', start),
      activateEventContestsJob(jobs, 'sport-event-1', later),
      activateEventContestsJob(jobs, 'sport-event-2', start),
    ].map((job) => job.dedupeKey));

    expect(new Set(keys).size).toBe(4);
    expect(keys[1]).toBe(keys[2]);
  });
});

describe('EventLifecycleService settling a decided Game\'s squares contests in a job', () => {
  const decidedAt = new Date('2026-05-02T23:30:00.000Z');
  const payload = { sportEventId: 'sport-event-1', sportEventRoundMatchGameId: 'game-1', completedAt: decidedAt.toISOString() };

  it('queues one settle job per squares contest on the Game, at the moment the Game was decided, settling none itself (#2691)', async () => {
    const settlement = fakeSettlement();
    const { sportEvents } = seededEvents({ status: SportEventStatus.IN_PROGRESS });
    const jobs = startedJobs();
    const enqueueAll = jest.spyOn(jobs, 'enqueueAll');

    const outcome = await lifecycleService(contestDeps(), sportEvents, fakeLogger(), jobs, settlement).settleFinishedGameContests(payload);

    expect(settlement.squaresContestsToSettleOnGame).toHaveBeenCalledWith('game-1');
    expect(settlement.settleGameContest).not.toHaveBeenCalled();
    const queued: unknown[] = ['squares-1', 'squares-2'].map((contestId): unknown => expect.objectContaining({
      type: BackgroundJobType.SETTLE_GAME_CONTEST,
      payload: { ...payload, contestId },
      dedupeKey: `SETTLE_GAME_CONTEST:${contestId}:game-1`,
    }));
    expect(enqueueAll.mock.calls).toEqual([[queued]]);
    expect(outcome).toEqual({ changedCount: 2 });
  });

  it('settles the squares contests on the Game already live and takes no contest live when one is still OPEN while its go-live job is due: it runs again at once, after that job (#2927)', async () => {
    const settlement = fakeSettlement();
    const contests = contestDeps();
    jest.mocked(contests.contests.findSquaresOnGames).mockResolvedValue([{ id: 'squares-1', sportEventRoundMatchGameId: 'game-1' }]);
    const jobs = startedJobs();
    jest.spyOn(jobTableOf(jobs), 'hasActiveJob').mockResolvedValue(true);
    const enqueueAll = jest.spyOn(jobs, 'enqueueAll');
    const now = new Date(decidedAt.getTime() + 5_000);

    clockAt = now;
    const answer = await lifecycleService(contests, seededEvents({ status: SportEventStatus.IN_PROGRESS, startDate: STARTED_EVENT_START }).sportEvents, fakeLogger(), jobs, settlement).settleFinishedGameContests(payload);

    expect(answer).toEqual(new RunAgainLater(now, '1 contest(s) not live yet'));
    expect(contests.contests.findSquaresOnGames).toHaveBeenCalledWith(['game-1'], [ContestStatus.OPEN]);
    expect(enqueueAll.mock.calls).toEqual([[[expect.objectContaining({ type: BackgroundJobType.SETTLE_GAME_CONTEST, payload: { ...payload, contestId: 'squares-2' } })]]]);
    expect(contests.contests.moveStatus).not.toHaveBeenCalled();
  });

  it('raises CONTEST_NOT_LIVE_AT_SETTLE, queues the go-live job and looks again in a minute when a squares contest on the Game is still OPEN and no go-live job is due (#2927)', async () => {
    const settlement = fakeSettlement();
    const contests = contestDeps();
    jest.mocked(contests.contests.findSquaresOnGames).mockResolvedValue([{ id: 'squares-1', sportEventRoundMatchGameId: 'game-1' }]);
    const jobs = startedJobs();
    jest.spyOn(jobTableOf(jobs), 'hasActiveJob').mockResolvedValue(false);
    const enqueueAll = jest.spyOn(jobs, 'enqueueAll');
    const now = new Date(decidedAt.getTime() + 5_000);

    clockAt = now;
    const answer = await lifecycleService(contests, seededEvents({ status: SportEventStatus.IN_PROGRESS, startDate: STARTED_EVENT_START }).sportEvents, fakeLogger(), jobs, settlement).settleFinishedGameContests(payload);

    expect(answer).toEqual(new RunAgainLater(new Date(now.getTime() + 60_000), '1 contest(s) not live yet'));
    expect(typesOf(expectDefined(enqueueAll.mock.calls[0])[0])).toEqual([BackgroundJobType.SETTLE_GAME_CONTEST, BackgroundJobType.ACTIVATE_EVENT_CONTESTS]);
    expect(contests.findings.raise).toHaveBeenCalledWith([expect.objectContaining({ kind: ProviderSyncFindingKind.CONTEST_NOT_LIVE_AT_SETTLE, severity: ProviderSyncFindingSeverity.ERROR })]);
  });

  it('gives up on a squares contest still OPEN a day after its Game was decided: it settles the rest, waits no longer and logs that the contest never went live (#2927)', async () => {
    const settlement = fakeSettlement();
    const contests = contestDeps();
    jest.mocked(contests.contests.findSquaresOnGames).mockResolvedValue([{ id: 'squares-1', sportEventRoundMatchGameId: 'game-1' }]);
    const jobs = startedJobs();
    jest.spyOn(jobTableOf(jobs), 'hasActiveJob').mockResolvedValue(false);
    const logger = fakeLogger();

    clockAt = new Date(decidedAt.getTime() + DAY_MS);
    const answer = await lifecycleService(contests, seededEvents({ status: SportEventStatus.IN_PROGRESS, startDate: STARTED_EVENT_START }).sportEvents, logger, jobs, settlement).settleFinishedGameContests(payload);

    expect(answer).toEqual({ changedCount: 1 });
    expect(logger.error).toHaveBeenCalledWith({ action: 'events.settle.contestNotLive', data: { sportEventId: payload.sportEventId, contestIds: ['squares-1'] } }, expect.any(String));
    expect(contests.findings.raise).not.toHaveBeenCalled();
  });

  it('settles an OPEN squares contest on a Game cancelled before its kickoff as it stands, raising no finding and waiting on no go-live job, since it can never go live (#2927)', async () => {
    const settlement = fakeSettlement();
    settlement.squaresContestsToSettleOnGame.mockResolvedValue({ contestIds: ['squares-1'], gameCancelled: true });
    const contests = contestDeps();
    jest.mocked(contests.contests.findSquaresOnGames).mockResolvedValue([{ id: 'squares-1', sportEventRoundMatchGameId: 'game-1' }]);
    const jobs = startedJobs();
    const hasActiveJob = jest.spyOn(jobTableOf(jobs), 'hasActiveJob');
    const enqueueAll = jest.spyOn(jobs, 'enqueueAll');

    clockAt = new Date(decidedAt.getTime() + 5_000);
    const answer = await lifecycleService(contests, seededEvents({ status: SportEventStatus.IN_PROGRESS }).sportEvents, fakeLogger(), jobs, settlement).settleFinishedGameContests(payload);

    expect(answer).toEqual({ changedCount: 1 });
    expect(enqueueAll.mock.calls).toEqual([[[expect.objectContaining({ type: BackgroundJobType.SETTLE_GAME_CONTEST, payload: { ...payload, contestId: 'squares-1' } })]]]);
    expect(contests.contests.findSquaresOnGames).not.toHaveBeenCalled();
    expect(hasActiveJob).not.toHaveBeenCalled();
    expect(contests.findings.raise).not.toHaveBeenCalled();
  });

  it('settles one squares contest when its own job runs, at the moment its job carries, and lets a failure throw so the runner retries it (#2691)', async () => {
    const settlement = fakeSettlement();
    const { sportEvents } = seededEvents({ status: SportEventStatus.IN_PROGRESS });
    const service = lifecycleService(contestDeps(), sportEvents, fakeLogger(), startedJobs(), settlement);

    await expect(service.settleGameContest({ ...payload, contestId: 'squares-1' })).resolves.toEqual({ changedCount: 1 });
    expect(settlement.settleGameContest).toHaveBeenCalledWith({ ...payload, contestId: 'squares-1', completedAt: decidedAt });

    settlement.settleGameContest.mockRejectedValueOnce(new Error('connection reset'));
    await expect(service.settleGameContest({ ...payload, contestId: 'squares-1' })).rejects.toThrow('connection reset');
  });
});

describe('EventLifecycleService event change emails (#845 C6, C7)', () => {
  const changedNotice = recordingSportEventChangedNotice;

  it('writes the leagues\' cancelled-event jobs with the CANCELLED status, while the contests are still open, and none on a repeated call', async () => {
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'sport-event-1', providerRef: { providerCode: ProviderCode.BALLDONTLIE, externalId: 'provider-event-1' }, name: 'Manual Test Golf Tournament', startDate: STARTED_EVENT_START, status: SportEventStatus.SCHEDULED });
    const notice = changedNotice();
    const service = lifecycleService(contestDeps(), store.sportEventRepo(), fakeLogger(), startedJobs(), undefined, notice);

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.CANCELLED, actor: { type: 'ROOT_ADMIN' } });
    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.CANCELLED, actor: { type: 'ROOT_ADMIN' } });

    expect(notice.sportEventChangedJobs).toHaveBeenCalledTimes(1);
    expect(notice.sportEventChangedJobs).toHaveBeenCalledWith('sport-event-1', { kind: 'CANCELLED' });
    expect(store.backgroundJobs.filter((job) => job.type === BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS)).toEqual([eventChangedJob('sport-event-1', 'CANCELLED')]);
  });

  it('tells nothing when an event starts or completes', async () => {
    const { sportEvents } = seededEvents({ status: SportEventStatus.SCHEDULED });
    const notice = changedNotice();
    const service = lifecycleService(contestDeps(), sportEvents, fakeLogger(), undefined, undefined, notice);

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'SYSTEM' } });
    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.COMPLETED, actor: { type: 'SYSTEM' } });

    expect(notice.sportEventChangedJobs).not.toHaveBeenCalled();
  });

  it('hands a moved event\'s edit the jobs that tell its leagues the previous start, and wakes the runner only when told the edit committed', async () => {
    const { sportEvents } = seededEvents();
    const notice = changedNotice();
    const jobs = startedJobs();
    const moved = { id: 'sport-event-1', startDate: STARTED_EVENT_START };

    const told = await lifecycleService(contestDeps(), sportEvents, fakeLogger(), jobs, undefined, notice)
      .sportEventRescheduledJobs({ ...moved, status: SportEventStatus.SCHEDULED }, { membersToldRecently: false });

    expect(notice.sportEventChangedJobs).toHaveBeenCalledWith(moved.id, { kind: 'RESCHEDULED' });
    expect(told.jobs).toEqual([eventChangedJob('sport-event-1', 'RESCHEDULED'), expect.objectContaining({ type: BackgroundJobType.CLEAR_EVENT_PAGES })]);
    expect(jobs.queued).not.toHaveBeenCalled();
    told.queued();
    expect(jobs.queued).toHaveBeenCalledTimes(1);
  });

  it('hands a moved event\'s edit no job but the event pages\' clear when the service has no event-changed notice: go-live follows the lock the move refreshes, not the event\'s start (#3078)', async () => {
    const { sportEvents } = seededEvents();

    const told = await lifecycleService(contestDeps(), sportEvents, fakeLogger())
      .sportEventRescheduledJobs({ id: 'sport-event-1', startDate: STARTED_EVENT_START, status: SportEventStatus.SCHEDULED }, { membersToldRecently: false });

    // The event pages' clear alone (#3884): a page shows the event's start.
    expect(typesOf(told.jobs)).toEqual([BackgroundJobType.CLEAR_EVENT_PAGES]);
    told.queued();
  });

  it('fails the cancellation, leaving the event SCHEDULED, when the contests to tell cannot be read, rather than cancelling it with nobody told', async () => {
    const { sportEvents, storedEvent } = seededEvents({ status: SportEventStatus.SCHEDULED });
    const notice = changedNotice();
    notice.sportEventChangedJobs.mockRejectedValueOnce(new Error('database unavailable'));
    const service = lifecycleService(contestDeps(), sportEvents, fakeLogger(), startedJobs(), undefined, notice);

    await expect(service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.CANCELLED, actor: { type: 'ROOT_ADMIN' } }))
      .rejects.toThrow('database unavailable');

    expect(storedEvent().status).toBe(SportEventStatus.SCHEDULED);
  });
});

describe('EventLifecycleService on an unknown event', () => {
  it('refuses with 404 SPORT_EVENT_NOT_FOUND and changes nothing', async () => {
    const { sportEvents, storedEvent } = seededEvents();
    const service = lifecycleService(contestDeps(), sportEvents, fakeLogger());

    await expect(
      service.applySportEventStatusTransition({
        sportEventId: 'no-such-event',
        toStatus: SportEventStatus.IN_PROGRESS,
        actor: { type: 'SYSTEM' },
      }),
    ).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_FOUND' });
    expect(storedEvent().status).toBe(SportEventStatus.SCHEDULED);
  });
});

describe('EventLifecycleService when another caller changes the status first (#1159)', () => {
  /** The event's status moves to `movedTo` between this caller's read and its write. */
  function racedTo(movedTo: SportEventStatus) {
    const { sportEvents, storedEvent } = seededEvents({ status: SportEventStatus.IN_PROGRESS });
    const moveStatus = sportEvents.moveStatus.bind(sportEvents);
    sportEvents.moveStatus = async (ids, move) => {
      storedEvent().status = movedTo;
      return moveStatus(ids, move);
    };
    const settlement = fakeSettlement();
    const service = lifecycleService(contestDeps(), sportEvents, fakeLogger(), undefined, settlement);
    return { service, settlement, storedEvent };
  }

  it('fails as a fault (a 500) when a change that named no starting status lost to another status, and runs no settlement for it', async () => {
    const { service, settlement, storedEvent } = racedTo(SportEventStatus.COMPLETED);

    await expect(service.applySportEventStatusTransition({
      sportEventId: 'sport-event-1',
      toStatus: SportEventStatus.CANCELLED,
      actor: { type: 'ROOT_ADMIN' },
    })).rejects.toThrow(/moved from IN_PROGRESS to COMPLETED/);
    expect(storedEvent().status).toBe(SportEventStatus.COMPLETED);
    expect(settlement.contestsDueOnSlot).not.toHaveBeenCalled();
  });

  it('answers an admin change with the event when it ended in the status asked for, without settling it a second time', async () => {
    const { service, settlement } = racedTo(SportEventStatus.COMPLETED);

    const result = await service.applySportEventStatusTransition({
      sportEventId: 'sport-event-1',
      toStatus: SportEventStatus.COMPLETED,
      actor: { type: 'ROOT_ADMIN' },
    });

    expect(result.sportEvent.status).toBe(SportEventStatus.COMPLETED);
    expect(settlement.contestsDueOnSlot).not.toHaveBeenCalled();
  });

  it('answers a release with 404 SPORT_EVENT_NOT_FOUND when the draft was deleted while it was being released, running no follow-up', async () => {
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'sport-event-1', status: SportEventStatus.DRAFT });
    const sportEvents = store.sportEventRepo();
    // Another root admin's delete lands between this release's read and its write.
    sportEvents.moveStatus = async () => {
      store.events.length = 0;
      return [];
    };
    const jobs = startedJobs();
    const service = lifecycleService(contestDeps(), sportEvents, fakeLogger(), jobs);

    await expect(service.applySportEventStatusTransition({
      sportEventId: 'sport-event-1',
      toStatus: SportEventStatus.SCHEDULED,
      actor: { type: 'ROOT_ADMIN' },
      release: { autoReleaseCheck: null },
    })).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_FOUND' });
    expect(jobs.queued).not.toHaveBeenCalled();
  });

  it('changes nothing and says so when the event has already moved on from the status the caller saw, answering the event as it stands', async () => {
    const logger = fakeLogger();
    const settlement = fakeSettlement();
    const service = lifecycleService(contestDeps(), seededEvents({ status: SportEventStatus.CANCELLED }).sportEvents, logger, startedJobs(), settlement);

    const result = await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.COMPLETED, actor: { type: 'SYSTEM' }, fromStatus: SportEventStatus.IN_PROGRESS });

    expect([result.sportEvent.status, result.fromStatus, result.toStatus]).toEqual([SportEventStatus.CANCELLED, SportEventStatus.CANCELLED, SportEventStatus.COMPLETED]);
    expect(logger.info).toHaveBeenCalledWith({ sportEventId: 'sport-event-1', expectedStatus: SportEventStatus.IN_PROGRESS, status: SportEventStatus.CANCELLED, toStatus: SportEventStatus.COMPLETED }, expect.any(String));
    expect(settlement.contestsDueOnSlot).not.toHaveBeenCalled();
  });

  it('lets the scheduler, which names the status it saw, lose the race quietly', async () => {
    const { service, settlement } = racedTo(SportEventStatus.CANCELLED);

    const result = await service.applySportEventStatusTransition({
      sportEventId: 'sport-event-1',
      toStatus: SportEventStatus.COMPLETED,
      actor: { type: 'SYSTEM' },
      fromStatus: SportEventStatus.IN_PROGRESS,
    });

    expect(result.sportEvent.status).toBe(SportEventStatus.CANCELLED);
    expect(settlement.contestsDueOnSlot).not.toHaveBeenCalled();
  });
});

describe('EventLifecycleService — leaderboards (#1466, #3114)', () => {
  it('writes no leaderboard job with a status change: a read computes the board', async () => {
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'sport-event-1', status: SportEventStatus.SCHEDULED });
    const jobs = startedJobs();
    const service = lifecycleService(contestDeps(), store.sportEventRepo(), fakeLogger(), jobs);

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'ROOT_ADMIN' } });

    // The event pages' clear alone (#3884), no board job.
    expect(typesOf(store.backgroundJobs)).toEqual([BackgroundJobType.CLEAR_EVENT_PAGES]);
  });

  it('wakes no rebuild when another caller changed the status first, since that change wrote its own', async () => {
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'sport-event-1', status: SportEventStatus.SCHEDULED });
    const repo = store.sportEventRepo();
    const findById = repo.findRowById.bind(repo);
    jest.spyOn(repo, 'findRowById').mockImplementationOnce(async (id) => {
      const seen = await findById(id);
      await repo.moveStatus([id], { from: [SportEventStatus.SCHEDULED], to: SportEventStatus.IN_PROGRESS });
      return seen;
    });
    const jobs = startedJobs();
    const service = lifecycleService(contestDeps(), repo, fakeLogger(), jobs);

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', fromStatus: SportEventStatus.SCHEDULED, toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'SYSTEM' } });

    expect(store.backgroundJobs).toEqual([]);
    expect(jobs.queued).not.toHaveBeenCalled();
  });
});

describe('EventLifecycleService — an event moved later reopens no contest (#3078)', () => {
  const LIVE = buildContest({ ...STARTED_CONTEST, status: ContestStatus.ACTIVE });

  async function rescheduled(startDate: Date, membersToldRecently = false) {
    const notice = recordingSportEventChangedNotice();
    const deps = contestDeps();
    deps.contests.findBySportEvent = jest.fn().mockResolvedValue([LIVE]);
    const store = new InMemorySportEvents();
    clockAt = new Date('2026-05-02T21:00:00.000Z');
    const jobs = await lifecycleService(deps, store.sportEventRepo(), fakeLogger(), startedJobs(), undefined, notice)
      .sportEventRescheduledJobs({ id: 'sport-event-1', startDate, status: SportEventStatus.SCHEDULED }, { membersToldRecently });
    return { notice, deps, jobs };
  }

  it('tells every contest of a later start, a live one too, and reads no contest to reopen, since a passed lock is frozen', async () => {
    const newStart = new Date('2026-05-09T20:00:00.000Z');
    const { notice, deps } = await rescheduled(newStart);

    expect(notice.sportEventChangedJobs).toHaveBeenLastCalledWith('sport-event-1', { kind: 'RESCHEDULED' });
    expect(deps.contests.findBySportEvent).not.toHaveBeenCalled();
  });

  it('holds back only the change email of a start the feed moved so soon after members were told (#1735)', async () => {
    const { notice } = await rescheduled(new Date('2026-05-09T20:00:00.000Z'), true);

    expect(notice.sportEventChangedJobs).not.toHaveBeenCalled();
  });
});

describe('EventLifecycleService field contests that can never open (#2015)', () => {
  const SECOND_ROUND = slotOfRound(2);
  const roundStarted = new Date(STARTED_EVENT_START.getTime() + 60 * 60_000);
  const after = new Date(roundStarted.getTime() + 60_000);

  /** A draft contest of `contestType` that starts at the event's second round, under way since `roundStarted` unless `status` says otherwise. */
  function draftAtSecondRound(contestType: ContestType, status: SeasonSlotStatus = SeasonSlotStatus.IN_PROGRESS) {
    return buildContest({
      id: `draft-${contestType}`,
      leagueId: 'league-1',
      sportEventIds: ['sport-event-1'],
      status: ContestStatus.DRAFT,
      contestType,
      coveredSlots: [buildCoveredSlot({ seasonSlotId: SECOND_ROUND.seasonSlotId, slotDefinitionId: SECOND_ROUND.slotDefinitionId, sportEventId: 'sport-event-1', status, startsAt: roundStarted })],
    });
  }

  /** The second round's games: one under way, and one still waiting for a team when `undecided`. */
  function secondRoundGames(undecided: boolean) {
    return [
      legacyMatch({ id: 'game-1', sportEventId: 'sport-event-1', roundNumber: 2, slot: SECOND_ROUND, status: MatchStatus.IN_PROGRESS, scheduledDate: roundStarted, homeSportEventParticipantId: 'p1', awaySportEventParticipantId: 'p2' }),
      legacyMatch({ id: 'game-2', sportEventId: 'sport-event-1', roundNumber: 2, slot: SECOND_ROUND, matchNumber: 2, status: MatchStatus.SCHEDULED, scheduledDate: after, homeSportEventParticipantId: 'p3', awaySportEventParticipantId: undecided ? null : 'p4' }),
    ];
  }

  function serviceOver(drafts: Contest[], games: SportEventRoundMatchResults[]) {
    // Two rounds of games, in play order: the first round's games decide the second's teams.
    const slotDefinitions = [slotOfRound(1), SECOND_ROUND].map((slot) => ({ id: slot.slotDefinitionId, ...ofKind(SlotKind.QUARTERFINAL), canEndTied: false, periods: null, matchFormat: MatchFormat.HEAD_TO_HEAD }));
    const { sportEvents } = seededEvents({ status: SportEventStatus.IN_PROGRESS, sportLeagueId: 'sport-league-1', slotDefinitions });
    const contests = contestDeps();
    contests.contests.findBySportEvent = jest.fn().mockResolvedValue(drafts);
    contests.eventGames = { gameLocks: jest.fn().mockResolvedValue([]), slotShapes: jest.fn().mockResolvedValue(games) };
    const raise = mockFn<EventLifecycleContestDeps['findings']['raise']>(async () => undefined);
    const resolveOfEvent = mockFn<EventLifecycleContestDeps['findings']['resolveOfEvent']>(async () => 1);
    contests.findings = { raise, resolveOfEvent };
    return { service: lifecycleService(contests, sportEvents, fakeLogger()), sportEvents, contests, raise, resolveOfEvent };
  }

  it('raises one FIELD_CONTEST_CANNOT_OPEN warning for the event when a draft tiered contest\'s first round starts with a team still undecided, and takes no draft live', async () => {
    const { service, contests, raise } = serviceOver([draftAtSecondRound(ContestType.TIERED), draftAtSecondRound(ContestType.BUDGET_PICK)], secondRoundGames(true));

    clockAt = after;
    expect(await service.activateEventContests({ sportEventId: 'sport-event-1' })).toBe(DISCARD_BACKGROUND_JOB);

    expect(raise).toHaveBeenCalledWith([{
      kind: ProviderSyncFindingKind.FIELD_CONTEST_CANNOT_OPEN,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: 'sport-league-1',
      sportEventId: 'sport-event-1',
      providerId: null,
      providerValue: null,
      providerValueName: null,
    }]);
    expect(contests.contests.findBySportEvent).toHaveBeenCalledWith('sport-event-1', [ContestStatus.OPEN, ContestStatus.DRAFT]);
    expect(contests.contests.moveStatus).not.toHaveBeenCalled();
  });

  it('raises nothing, and resolves the event\'s warning, when every team of the draft\'s first round is known, since the commissioner can open it now', async () => {
    const { service, raise, resolveOfEvent } = serviceOver([draftAtSecondRound(ContestType.TIERED)], secondRoundGames(false));

    clockAt = after;
    await service.activateEventContests({ sportEventId: 'sport-event-1' });

    expect(raise).not.toHaveBeenCalled();
    expect(resolveOfEvent).toHaveBeenCalledWith({ kind: ProviderSyncFindingKind.FIELD_CONTEST_CANNOT_OPEN, sportLeagueId: 'sport-league-1', sportEventId: 'sport-event-1' });
  });

  it('raises nothing for a draft pick\'em contest, which picks sides and need not wait for the teams', async () => {
    const { service, contests, raise } = serviceOver([draftAtSecondRound(ContestType.PICK_EM)], secondRoundGames(true));

    clockAt = after;
    await service.activateEventContests({ sportEventId: 'sport-event-1' });

    expect(raise).not.toHaveBeenCalled();
    expect(contests.eventGames.gameLocks).not.toHaveBeenCalled();
    expect(contests.eventGames.slotShapes).not.toHaveBeenCalled();
  });

  it('reads no games, and raises and resolves nothing, for a draft field contest whose first round has not started yet', async () => {
    const { service, contests, raise, resolveOfEvent } = serviceOver([draftAtSecondRound(ContestType.TIERED, SeasonSlotStatus.SCHEDULED)], secondRoundGames(true));

    clockAt = new Date(roundStarted.getTime() - 60_000);
    await service.activateEventContests({ sportEventId: 'sport-event-1' });

    expect(raise).not.toHaveBeenCalled();
    expect(resolveOfEvent).not.toHaveBeenCalled();
    expect(contests.eventGames.gameLocks).not.toHaveBeenCalled();
    expect(contests.eventGames.slotShapes).not.toHaveBeenCalled();
  });
});
