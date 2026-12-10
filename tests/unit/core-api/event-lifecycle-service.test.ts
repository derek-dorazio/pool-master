import { legacyMatch, squaresGameOf } from '../../support/match-sides';
import { eventContestsActivationJob } from '../../support/slot-tiebreaker-jobs';
import { activateEventContestsJob } from '../../../packages/core-api/src/modules/events/event-contests-job-requests';
import { DISCARD_BACKGROUND_JOB, RunAgainLater } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import type { ContestRepository, ContestStatusTransition } from '@poolmaster/shared/db';
import {
  BackgroundJobType,
  ContestStatus,
  MatchFormat,
  MatchStatus,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  isDeclaredSportEventTransition,
  SeasonSlotStatus,
  ContestType,
  SlotKind,
  SportEventStatus,
  type Contest,
  type SportEvent,
  type SportEventRoundMatch,
} from '@poolmaster/shared/domain';
import {
  EventLifecycleService,
  type EventLifecycleContestDeps,
  type FinishedSportEventSettlement,
} from '../../../packages/core-api/src/modules/events/event-lifecycle-service';
import { testDomainEvents } from '../../support/domain-events';
import type { SportEventChangedNotice } from '../../../packages/core-api/src/modules/notifications/contest-notices';
import { eventChangedJob, recordingSportEventChangedNotice } from '../../support/sport-event-changed-notice';
import { BackgroundJobQueue, PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs';
import { inMemoryBackgroundJobs, TEST_JOB_START, testCurrentJobStart } from '../../support/in-memory-background-jobs';
import { buildContest, buildCoveredSlot } from '../../factories';
import { InMemorySportEvents } from '../../support/in-memory-sport-events';
import { fakeContestConfigurationRepo, fakeContestRepo } from '../../support/repo-fakes';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { mockFn } from '../../support/mock-fn';
import { NO_SETTLE_JOBS } from '../../support/event-settlement';
import { slotOfRound } from '../../support/round-slots';
import { ContestReopenedEmailsJobPayloadSchema } from '../../../packages/core-api/src/modules/notifications/contest-email-job-requests';
import { z } from 'zod';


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
function guardedMove(written: unknown[], moves: (ids: readonly string[], transition: ContestStatusTransition) => string[] = (ids) => [...ids]) {
  return mockFn<ContestRepository['transitionStatuses']>(async (ids, transition) => {
    const moved = moves(ids, transition);
    if (moved.length > 0) written.push(...(transition.jobs?.(moved) ?? []));
    return moved;
  });
}

/** The contest ports a test builds; the go-live job's own queue is the test's job queue (#2927). */
type ContestPorts = Omit<EventLifecycleContestDeps, 'goLiveJobs'>;

/**
 * The contest ports, empty by default. `startedContest` adds one OPEN contest on the event;
 * `transitioned` is whether the guarded write finds it still startable. `written` collects the
 * jobs each move writes with it.
 */
function contestDeps(options: { startedContest?: boolean; transitioned?: boolean; written?: unknown[] } = {}): ContestPorts {
  return {
    contests: fakeContestRepo({
      findBySportEvent: jest.fn().mockResolvedValue(options.startedContest ? [STARTED_CONTEST] : []),
      transitionStatuses: guardedMove(options.written ?? [], (ids) => (options.transitioned ?? true ? [...ids] : [])),
    }),
    configurations: fakeContestConfigurationRepo(),
    matches: { findBySportEvent: jest.fn().mockResolvedValue([]) },
    findings: { raise: jest.fn(), resolveOfEvent: jest.fn(async () => 0) },
  };
}

/**
 * The start each move's "picks are open again" job names, with its contest: a move's start goes to
 * its follow-ups, not the contest row, since a contest's cutoff is computed (#2015).
 */
function reopenedStarts(transitionStatuses: ContestRepository['transitionStatuses']): Array<{ contestId: string; startsAt: string }> {
  return jest.mocked(transitionStatuses).mock.calls.flatMap(([ids, transition]) => (transition.jobs?.(ids) ?? [])
    .filter((job) => job.type === BackgroundJobType.CONTEST_REOPENED_EMAILS)
    .map((job) => {
      const payload = ContestReopenedEmailsJobPayloadSchema.parse(job.payload);
      return { contestId: payload.contestId, startsAt: payload.startsAt };
    }));
}

/** A real job queue, whose `queued` (the wake after commit) is watched. */
function startedJobs() {
  const queue = new BackgroundJobQueue({ now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart });
  jest.spyOn(queue, 'queued');
  return queue;
}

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
  jobs?: BackgroundJobQueue,
  settlement?: FinishedSportEventSettlement,
  notice?: SportEventChangedNotice,
  slotStatus: SeasonSlotStatus = SeasonSlotStatus.COMPLETED,
): EventLifecycleService {
  const queue = jobs ?? startedJobs();
  const domainEvents = testDomainEvents({ queue, sportEventChanged: notice });
  return new EventLifecycleService({ ...contests, goLiveJobs: queue }, sportEvents, domainEvents, {
    contestSettlement: settlement ?? NO_SETTLE_JOBS.contestSettlement,
    jobs: queue,
    slots: { findBySportEvent: async (sportEventId) => [{ seasonSlotId: 'season-slot-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1', status: slotStatus, isTestData: false, feedFinal: true, matchStatuses: [] }].filter(() => sportEventId === 'sport-event-1') },
  }, () => clockAt ?? new Date(), logger);
}

/** The "Contest is live" job one contest's move writes. */
function startedEmailsJob(contestId: string) {
  return {
    type: BackgroundJobType.CONTEST_STARTED_EMAILS,
    payload: { contestId, sportEventId: 'sport-event-1' },
    sportEventId: 'sport-event-1',
    runAt: undefined,
    start: TEST_JOB_START,
    dedupeKey: `CONTEST_STARTED_EMAILS:${contestId}`,
  };
}

/** The rebuild of a contest's boards written with its every move (#1973). */
function contestRebuildJob(contestId: string) {
  return {
    type: BackgroundJobType.REBUILD_LEADERBOARDS,
    payload: { subject: 'CONTEST', id: contestId },
    runAt: undefined,
    start: TEST_JOB_START,
    dedupeKey: `REBUILD_LEADERBOARDS:CONTEST:${contestId}`,
  };
}

/** The job an event's start writes with its status, which takes its contests live (#1952). */
const activateJob = {
  type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS,
  payload: { sportEventId: 'sport-event-1' },
  sportEventId: 'sport-event-1',
  runAt: undefined,
  start: TEST_JOB_START,
  dedupeKey: 'ACTIVATE_EVENT_CONTESTS:sport-event-1',
};


/** The settle job a finished slot's job queues for one contest covering it (18.A). */
function settleContestRow(contestId: string, settleAt: Date) {
  return expect.objectContaining({
    type: BackgroundJobType.SETTLE_CONTEST,
    payload: { contestId, settleAt: settleAt.toISOString() },
    dedupeKey: `SETTLE_CONTEST:${contestId}`,
  }) as unknown;
}

/** The job rebuilding the event's stored boards that each status change writes (#1466). */
function rebuildJob() {
  return {
    type: BackgroundJobType.REBUILD_LEADERBOARDS,
    payload: { subject: 'EVENT', id: 'sport-event-1' },
    sportEventId: 'sport-event-1',
    runAt: undefined,
    start: TEST_JOB_START,
    dedupeKey: 'REBUILD_LEADERBOARDS:EVENT:sport-event-1',
  };
}

function fakeSettlement() {
  return {
    contestIdsToSettleOnSlot: jest.fn().mockResolvedValue(['contest-1', 'contest-2']),
    squaresContestsToSettleOnGame: jest.fn().mockResolvedValue({ contestIds: ['squares-1', 'squares-2'], gameCancelled: false }),
    settleGameContest: jest.fn().mockResolvedValue(true),
  };
}

/** An in-memory store holding the one event under test, and the port over it. */
function seededEvents(overrides: Partial<SportEvent> = {}) {
  const store = new InMemorySportEvents();
  store.addEvent({
    id: 'sport-event-1',
    providerRef: { providerId: 'balldontlie', externalId: 'provider-event-1' },
    name: 'Manual Test Golf Tournament',
    startDate: new Date('2026-05-02T20:00:00.000Z'),
    status: SportEventStatus.SCHEDULED,
    ...overrides,
  });
  return { sportEvents: store.sportEventRepo(), storedEvent: () => store.events[0], statusJobs: () => store.backgroundJobs };
}

describe('isDeclaredSportEventTransition DRAFT moves (#431)', () => {
  it('lets a draft move only to SCHEDULED (its release) or CANCELLED', () => {
    expect(Object.values(SportEventStatus).filter((to) => isDeclaredSportEventTransition(SportEventStatus.DRAFT, to))).toEqual([
      SportEventStatus.SCHEDULED,
      SportEventStatus.CANCELLED,
    ]);
  });

  it('gives no status a way back to DRAFT', () => {
    for (const from of Object.values(SportEventStatus)) {
      expect(isDeclaredSportEventTransition(from, SportEventStatus.DRAFT)).toBe(false);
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
    const transitionStatus = jest.spyOn(sportEvents, 'transitionStatus');
    const service = lifecycleService(contestDeps(), sportEvents, fakeLogger());
    const before = Date.now();

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.SCHEDULED, actor: { type: 'ROOT_ADMIN' }, release: { autoReleaseCheck: null } });
    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'SYSTEM' } });

    const [release, start] = transitionStatus.mock.calls.map(([, transition]) => transition);
    expect(release.release?.releasedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(release.release?.autoReleaseCheck).toBeNull();
    expect(start.release).toBeUndefined();
  });

  it('writes each status change\'s jobs with the change itself: the release rebuilds the event\'s boards, catches it up with its slots and builds its league\'s due player sets, the start also takes its contests live', async () => {
    const store = new InMemorySportEvents();
    const event = store.addEvent({ id: 'sport-event-1', name: 'PGA Championship', startDate: new Date('2026-05-14T12:00:00.000Z'), status: SportEventStatus.DRAFT, sportLeagueSeasonId: 'season-2026' });
    const jobs = startedJobs();
    const service = lifecycleService(contestDeps(), store.sportEventRepo(), fakeLogger(), jobs);

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.SCHEDULED, actor: { type: 'ROOT_ADMIN' }, release: { autoReleaseCheck: null } });
    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'SYSTEM' } });

    expect(store.backgroundJobs.map((job) => [job.type, job.payload])).toEqual([
      [BackgroundJobType.REBUILD_LEADERBOARDS, { subject: 'EVENT', id: 'sport-event-1' }],
      [BackgroundJobType.REFRESH_EVENT_STATUS, { sportEventId: 'sport-event-1' }],
      [BackgroundJobType.BUILD_PLAYER_TIER_SETS, { of: 'FIRST_SLOTS' as const, sportLeagueId: event.sportLeagueId }],
      [BackgroundJobType.ACTIVATE_EVENT_CONTESTS, { sportEventId: 'sport-event-1' }],
      [BackgroundJobType.REBUILD_LEADERBOARDS, { subject: 'EVENT', id: 'sport-event-1' }],
    ]);
    expect(jobs.queued).toHaveBeenCalledTimes(2);
  });

  it('writes no job when another caller released the event first, since that release wrote them', async () => {
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'sport-event-1', name: 'PGA Championship', startDate: new Date('2026-05-14T12:00:00.000Z'), status: SportEventStatus.DRAFT });
    const repo = store.sportEventRepo();
    const jobs = startedJobs();
    // The other release lands between this one's read and its write; the read is a copy, as a
    // database read is, so the release still sees the draft it read.
    const findById = repo.findById.bind(repo);
    jest.spyOn(repo, 'findById').mockImplementationOnce(async (id) => {
      const seen = structuredClone(await findById(id));
      await repo.transitionStatus(id, { from: SportEventStatus.DRAFT, to: SportEventStatus.SCHEDULED });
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

  it('writes no settle job when the event completes, only its boards\' rebuild, since the completions of its slots settle its contests (18.A)', async () => {
    const settlement = fakeSettlement();
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'sport-event-1', name: 'Golf', startDate: new Date('2026-05-28T12:00:00.000Z'), endDate: new Date('2026-05-31T22:00:00.000Z'), status: SportEventStatus.IN_PROGRESS });
    const jobs = startedJobs();
    const service = lifecycleService(contestDeps(), store.sportEventRepo(), fakeLogger(), jobs, settlement);

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.COMPLETED, actor: { type: 'SYSTEM' } });

    expect(store.backgroundJobs).toEqual([rebuildJob()]);
    expect(settlement.contestIdsToSettleOnSlot).not.toHaveBeenCalled();
  });

  it('writes no job when another caller finished the event first, since that caller\'s move wrote its jobs', async () => {
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'sport-event-1', name: 'Golf', startDate: new Date('2026-05-28T12:00:00.000Z'), status: SportEventStatus.IN_PROGRESS });
    const repo = store.sportEventRepo();
    const jobs = startedJobs();
    // The other caller's move lands between this one's read and its write.
    const findById = repo.findById.bind(repo);
    jest.spyOn(repo, 'findById').mockImplementationOnce(async (id) => {
      const seen = await findById(id);
      await repo.transitionStatus(id, { from: SportEventStatus.IN_PROGRESS, to: SportEventStatus.COMPLETED });
      return seen;
    });
    const service = lifecycleService(contestDeps(), repo, fakeLogger(), jobs, fakeSettlement());

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.COMPLETED, actor: { type: 'SYSTEM' }, fromStatus: SportEventStatus.IN_PROGRESS });

    expect(store.backgroundJobs).toEqual([]);
    expect(jobs.queued).not.toHaveBeenCalled();
  });

});

describe('EventLifecycleService — the job that settles a finished slot\'s contests (18.A)', () => {
  const settleAt = new Date('2026-05-31T22:00:00.000Z');
  const payload = () => ({ seasonSlotId: 'season-slot-1', sportEventId: 'sport-event-1', settleAt: settleAt.toISOString() });

  it('queues one settle job per contest covering the slot, at the moment the slot finished, settling none itself', async () => {
    const settlement = fakeSettlement();
    const { sportEvents } = seededEvents({ status: SportEventStatus.IN_PROGRESS });
    const jobs = startedJobs();
    const enqueueAll = jest.spyOn(jobs, 'enqueueAll');

    const outcome = await lifecycleService(contestDeps(), sportEvents, fakeLogger(), jobs, settlement).settleSlotContests(payload());

    expect(settlement.contestIdsToSettleOnSlot).toHaveBeenCalledWith('season-slot-1');
    expect(enqueueAll.mock.calls).toEqual([[[settleContestRow('contest-1', settleAt), settleContestRow('contest-2', settleAt)]]]);
    expect(outcome).toEqual({ changedCount: 2 });
  });

  it('settles the covering contests already live and takes no contest live when one is still OPEN while its go-live job is due: it runs again at once, after that job (#2927)', async () => {
    const settlement = fakeSettlement();
    const contests = contestDeps({ startedContest: true });
    jest.mocked(contests.contests.findIdsCoveringSeasonSlot).mockResolvedValue(['contest-1']);
    const jobs = startedJobs();
    const hasActiveJob = jest.spyOn(jobs, 'hasActiveJob').mockResolvedValue(true);
    const enqueueAll = jest.spyOn(jobs, 'enqueueAll');
    const now = new Date(settleAt.getTime() + 5_000);

    clockAt = now;
    const answer = await lifecycleService(contests, seededEvents({ status: SportEventStatus.IN_PROGRESS, startDate: STARTED_EVENT_START }).sportEvents, fakeLogger(), jobs, settlement).settleSlotContests(payload());

    expect(answer).toEqual(new RunAgainLater(now, '1 contest(s) not live yet'));
    expect(contests.contests.findIdsCoveringSeasonSlot).toHaveBeenCalledWith('season-slot-1', [ContestStatus.OPEN]);
    expect(hasActiveJob).toHaveBeenCalledWith(BackgroundJobType.ACTIVATE_EVENT_CONTESTS, 'sport-event-1', now);
    expect(enqueueAll.mock.calls).toEqual([[[settleContestRow('contest-2', settleAt)]]]);
    expect(contests.contests.transitionStatuses).not.toHaveBeenCalled();
  });

  it('raises CONTEST_NOT_LIVE_AT_SETTLE, queues the go-live job and looks again in a minute when a covering contest is still OPEN and no go-live job is due, so a go-live job that cannot move it is not run again and again (#2927)', async () => {
    const contests = contestDeps({ startedContest: true });
    jest.mocked(contests.contests.findIdsCoveringSeasonSlot).mockResolvedValue(['contest-1']);
    const jobs = startedJobs();
    jest.spyOn(jobs, 'hasActiveJob').mockResolvedValue(false);
    const enqueueAll = jest.spyOn(jobs, 'enqueueAll');
    const now = new Date(settleAt.getTime() + 5_000);

    clockAt = now;
    const answer = await lifecycleService(contests, seededEvents({ status: SportEventStatus.COMPLETED }).sportEvents, fakeLogger(), jobs, fakeSettlement()).settleSlotContests(payload());

    expect(answer).toEqual(new RunAgainLater(new Date(now.getTime() + 60_000), '1 contest(s) not live yet'));
    expect(enqueueAll.mock.calls).toEqual([[[settleContestRow('contest-2', settleAt)]], [[activateJob]]]);
    expect(contests.contests.transitionStatuses).not.toHaveBeenCalled();
    expect(contests.findings.raise).toHaveBeenCalledWith([expect.objectContaining({
      kind: ProviderSyncFindingKind.CONTEST_NOT_LIVE_AT_SETTLE,
      severity: ProviderSyncFindingSeverity.ERROR,
      sportEventId: 'sport-event-1',
    })]);
  });

  it('raises no finding while the event\'s go-live job is due, since it may yet take the contest live (#2927)', async () => {
    const contests = contestDeps({ startedContest: true });
    jest.mocked(contests.contests.findIdsCoveringSeasonSlot).mockResolvedValue(['contest-1']);
    const jobs = startedJobs();
    jest.spyOn(jobs, 'hasActiveJob').mockResolvedValue(true);

    clockAt = new Date(settleAt.getTime() + 5_000);
    await lifecycleService(contests, seededEvents({ status: SportEventStatus.COMPLETED }).sportEvents, fakeLogger(), jobs, fakeSettlement()).settleSlotContests(payload());

    expect(contests.findings.raise).not.toHaveBeenCalled();
  });

  it('gives up waiting a day after the slot completed while a covering contest is still OPEN: it logs an error and settles only the live ones (#2927)', async () => {
    const contests = contestDeps();
    jest.mocked(contests.contests.findIdsCoveringSeasonSlot).mockResolvedValue(['contest-1']);
    const jobs = startedJobs();
    const enqueueAll = jest.spyOn(jobs, 'enqueueAll');
    const logger = fakeLogger();

    clockAt = new Date(settleAt.getTime() + 24 * 60 * 60 * 1000);
    const answer = await lifecycleService(contests, seededEvents({ status: SportEventStatus.COMPLETED }).sportEvents, logger, jobs, fakeSettlement()).settleSlotContests(payload());

    expect(answer).toEqual({ changedCount: 1 });
    expect(enqueueAll.mock.calls).toEqual([[[settleContestRow('contest-2', settleAt)]]]);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'events.settle.contestNotLive' }), expect.any(String));
  });

  it('waits on no contest for a slot that reads as cancelled when the job runs, and settles its covering contests at once', async () => {
    const settlement = fakeSettlement();
    const { sportEvents } = seededEvents({ status: SportEventStatus.IN_PROGRESS, startDate: STARTED_EVENT_START });
    const contests = contestDeps({ startedContest: true });
    jest.mocked(contests.contests.findIdsCoveringSeasonSlot).mockResolvedValue(['contest-1']);

    clockAt = settleAt;
    await expect(lifecycleService(contests, sportEvents, fakeLogger(), startedJobs(), settlement, undefined, SeasonSlotStatus.CANCELLED).settleSlotContests(payload())).resolves.toEqual({ changedCount: 2 });

    expect(contests.contests.findIdsCoveringSeasonSlot).not.toHaveBeenCalled();
    expect(contests.contests.transitionStatuses).not.toHaveBeenCalled();
  });

  it('fails the job for good, settling and waiting on nothing, when its slot is not found or not settled', async () => {
    const settlement = fakeSettlement();
    const { sportEvents } = seededEvents({ status: SportEventStatus.IN_PROGRESS, startDate: STARTED_EVENT_START });
    const jobs = startedJobs();
    const enqueueAll = jest.spyOn(jobs, 'enqueueAll');

    await expect(lifecycleService(contestDeps(), sportEvents, fakeLogger(), jobs, settlement).settleSlotContests({ ...payload(), seasonSlotId: 'season-slot-gone' }))
      .rejects.toBeInstanceOf(PermanentBackgroundJobError);
    await expect(lifecycleService(contestDeps(), sportEvents, fakeLogger(), jobs, settlement, undefined, SeasonSlotStatus.IN_PROGRESS).settleSlotContests(payload()))
      .rejects.toThrow('it is IN_PROGRESS, not settled');

    expect(settlement.contestIdsToSettleOnSlot).not.toHaveBeenCalled();
    expect(enqueueAll).not.toHaveBeenCalled();
  });

  it('lets a failure to read the slot\'s contests throw from the job, so the runner retries it', async () => {
    const settlement = fakeSettlement();
    settlement.contestIdsToSettleOnSlot.mockRejectedValueOnce(new Error('connection reset'));
    const { sportEvents } = seededEvents({ status: SportEventStatus.COMPLETED });

    await expect(lifecycleService(contestDeps(), sportEvents, fakeLogger(), startedJobs(), settlement, undefined, SeasonSlotStatus.CANCELLED).settleSlotContests(payload()))
      .rejects.toThrow('connection reset');
  });
});

describe('EventLifecycleService taking contests live', () => {
  // pool-master-9ya — relocated from ingestion-persistence.test.ts.
  it('pool-master-9ya writes the job that takes an event\'s open contests live with its start, and the job activates them with each one\'s contest-started email job, building no email itself', async () => {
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
    expect(contests.contests.transitionStatuses).not.toHaveBeenCalled();
    expect(statusJobs()).toContainEqual(activateJob);
    expect(await service.activateEventContests({ sportEventId: 'sport-event-1' })).toEqual({ changedCount: 1 });

    expect(contests.contests.findBySportEvent).toHaveBeenCalledWith('sport-event-1', [ContestStatus.OPEN, ContestStatus.DRAFT]);
    expect(contests.contests.transitionStatuses).toHaveBeenCalledWith(['contest-1'], expect.objectContaining({
      from: [ContestStatus.OPEN],
      to: ContestStatus.ACTIVE,
    }));
    expect(written).toEqual([startedEmailsJob('contest-1'), contestRebuildJob('contest-1')]);
    // Once for the contest's job, once for the status change's own follow-ups.
    expect(jobs.queued).toHaveBeenCalledTimes(2);
  });

  it('starts every contest going live at the event\'s start in one write, and writes an email job for each it moved, none for one already live', async () => {
    const { sportEvents } = seededEvents({ status: SportEventStatus.SCHEDULED });
    const second = buildContest({ ...STARTED_CONTEST, id: 'contest-2', leagueId: 'league-2' });
    const alreadyLive = buildContest({ ...STARTED_CONTEST, id: 'contest-3', leagueId: 'league-3' });
    const written: unknown[] = [];
    const contests = contestDeps();
    contests.contests.findBySportEvent = jest.fn().mockResolvedValue([STARTED_CONTEST, second, alreadyLive]);
    contests.contests.transitionStatuses = guardedMove(written, (ids) => ids.filter((id) => id !== alreadyLive.id));
    const jobs = startedJobs();
    const service = lifecycleService(contests, sportEvents, fakeLogger(), jobs);

    await service.applySportEventStatusTransition({
      sportEventId: 'sport-event-1',
      toStatus: SportEventStatus.IN_PROGRESS,
      actor: { type: 'SYSTEM' },
    });
    expect(await service.activateEventContests({ sportEventId: 'sport-event-1' })).toEqual({ changedCount: 2 });

    expect(contests.contests.transitionStatuses).toHaveBeenCalledTimes(1);
    expect(contests.contests.transitionStatuses).toHaveBeenCalledWith(['contest-1', 'contest-2', 'contest-3'], expect.objectContaining({ to: ContestStatus.ACTIVE }));
    expect(contests.contests.transitionStatus).not.toHaveBeenCalled();
    expect(written).toEqual([startedEmailsJob('contest-1'), contestRebuildJob('contest-1'), startedEmailsJob('contest-2'), contestRebuildJob('contest-2')]);
    // Once for the contests' jobs, once for the status change's own follow-ups.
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
    contests.configurations = fakeContestConfigurationRepo({
      findByContests: jest.fn().mockResolvedValue([{ contestId: squares.id, rules: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 } }]),
    });
    contests.matches = {
      findBySportEvent: jest.fn().mockResolvedValue([
        legacyMatch({ id: 'game-1', sportEventId: 'sport-event-1', roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.IN_PROGRESS, scheduledDate: kickoff }),
      ]),
    };
    contests.contests.transitionStatuses = guardedMove(written, (ids) => {
      if (ids.includes('contest-squares')) throw new Error('database unavailable');
      return [...ids];
    });
    const jobs = startedJobs();
    const service = lifecycleService(contests, sportEvents, fakeLogger(), jobs);

    clockAt = new Date(kickoff.getTime() + 60_000);
    await expect(service.activateEventContests({ sportEventId: 'sport-event-1' }))
      .rejects.toThrow('database unavailable');

    expect(written).toEqual([startedEmailsJob('contest-at-start'), contestRebuildJob('contest-at-start')]);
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
    contests.configurations = fakeContestConfigurationRepo({
      findByContests: jest.fn().mockResolvedValue([{ contestId: squares.id, rules: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 } }]),
    });
    contests.matches = {
      findBySportEvent: jest.fn().mockResolvedValue([
        legacyMatch({ id: 'game-1', sportEventId: 'sport-event-1', roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.SCHEDULED, scheduledDate: kickoff }),
      ]),
    };
    contests.contests.transitionStatuses = guardedMove(written, (ids) => [...ids]);
    const service = lifecycleService(contests, sportEvents, fakeLogger(), startedJobs());

    clockAt = new Date(kickoff.getTime() - 60_000);
    expect(await service.activateEventContests({ sportEventId: 'sport-event-1' })).toEqual({ changedCount: 1 });

    expect(contests.contests.transitionStatuses).toHaveBeenCalledTimes(1);
    expect(contests.contests.transitionStatuses).toHaveBeenCalledWith(['contest-at-start'], expect.objectContaining({ to: ContestStatus.ACTIVE }));
  });

  it('leaves a squares contest open past its game\'s old kickoff while the game is postponed with no new date', async () => {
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
    contests.configurations = fakeContestConfigurationRepo({
      findByContests: jest.fn().mockResolvedValue([{ contestId: squares.id, rules: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 } }]),
    });
    contests.matches = {
      findBySportEvent: jest.fn().mockResolvedValue([
        legacyMatch({ id: 'game-1', sportEventId: 'sport-event-1', roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.POSTPONED, scheduledDate: kickoff }),
      ]),
    };
    contests.contests.transitionStatuses = guardedMove(written, (ids) => [...ids]);
    const service = lifecycleService(contests, sportEvents, fakeLogger(), startedJobs());

    clockAt = new Date(kickoff.getTime() + 2 * 60 * 60_000);
    expect(await service.activateEventContests({ sportEventId: 'sport-event-1' })).toBe(DISCARD_BACKGROUND_JOB);

    expect(contests.contests.transitionStatuses).not.toHaveBeenCalled();
  });

  it('writes no contest-started email job when the contest is already active, leaves no job row for the go-live run that moved nothing, and wakes the runner only for the status change\'s own follow-ups', async () => {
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

    expect(contests.contests.transitionStatuses).toHaveBeenCalledWith(['contest-1'], expect.objectContaining({ to: ContestStatus.ACTIVE }));
    const jobsOf = expectDefined(jest.mocked(contests.contests.transitionStatuses).mock.calls[0]?.[1].jobs);
    expect(jobsOf(['contest-1']).map((job) => job.type)).toEqual([BackgroundJobType.CONTEST_STARTED_EMAILS, BackgroundJobType.REBUILD_LEADERBOARDS]);
  });
});

describe('EventLifecycleService — the job that takes an event\'s contests live (#1952)', () => {
  it('takes no contest live once the event is cancelled or gone, leaving no job row, and still does for one already completed', async () => {
    const { sportEvents: cancelled } = seededEvents({ status: SportEventStatus.CANCELLED });
    const contests = contestDeps({ startedContest: true });
    expect(await lifecycleService(contests, cancelled, fakeLogger()).activateEventContests({ sportEventId: 'sport-event-1' })).toBe(DISCARD_BACKGROUND_JOB);
    expect(contests.contests.transitionStatuses).not.toHaveBeenCalled();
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
    expect(contests.contests.transitionStatuses).not.toHaveBeenCalled();
    expect(enqueueAll.mock.calls).toEqual([[[expect.objectContaining({
      type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS,
      payload: { sportEventId: 'sport-event-1' },
      runAt: start,
      dedupeKey: `ACTIVATE_EVENT_CONTESTS:sport-event-1:${start.toISOString()}`,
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
    const keys = [
      activateEventContestsJob(jobs, 'sport-event-1'),
      activateEventContestsJob(jobs, 'sport-event-1', start),
      activateEventContestsJob(jobs, 'sport-event-1', start),
      activateEventContestsJob(jobs, 'sport-event-1', later),
      activateEventContestsJob(jobs, 'sport-event-2', start),
    ].map((job) => job.dedupeKey);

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
    jest.mocked(contests.contests.findSquaresOnGames).mockResolvedValue([{ ...STARTED_CONTEST, id: 'squares-1' }]);
    const jobs = startedJobs();
    jest.spyOn(jobs, 'hasActiveJob').mockResolvedValue(true);
    const enqueueAll = jest.spyOn(jobs, 'enqueueAll');
    const now = new Date(decidedAt.getTime() + 5_000);

    clockAt = now;
    const answer = await lifecycleService(contests, seededEvents({ status: SportEventStatus.IN_PROGRESS, startDate: STARTED_EVENT_START }).sportEvents, fakeLogger(), jobs, settlement).settleFinishedGameContests(payload);

    expect(answer).toEqual(new RunAgainLater(now, '1 contest(s) not live yet'));
    expect(contests.contests.findSquaresOnGames).toHaveBeenCalledWith(['game-1'], [ContestStatus.OPEN]);
    expect(enqueueAll.mock.calls).toEqual([[[expect.objectContaining({ type: BackgroundJobType.SETTLE_GAME_CONTEST, payload: { ...payload, contestId: 'squares-2' } })]]]);
    expect(contests.contests.transitionStatuses).not.toHaveBeenCalled();
  });

  it('settles an OPEN squares contest on a Game cancelled before its kickoff as it stands, raising no finding and waiting on no go-live job, since it can never go live (#2927)', async () => {
    const settlement = fakeSettlement();
    settlement.squaresContestsToSettleOnGame.mockResolvedValue({ contestIds: ['squares-1'], gameCancelled: true });
    const contests = contestDeps();
    jest.mocked(contests.contests.findSquaresOnGames).mockResolvedValue([{ ...STARTED_CONTEST, id: 'squares-1' }]);
    const jobs = startedJobs();
    const hasActiveJob = jest.spyOn(jobs, 'hasActiveJob');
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
    store.addEvent({ id: 'sport-event-1', providerRef: { providerId: 'balldontlie', externalId: 'provider-event-1' }, name: 'Manual Test Golf Tournament', startDate: STARTED_EVENT_START, status: SportEventStatus.SCHEDULED });
    const notice = changedNotice();
    const service = lifecycleService(contestDeps(), store.sportEventRepo(), fakeLogger(), startedJobs(), undefined, notice);

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.CANCELLED, actor: { type: 'ROOT_ADMIN' } });
    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.CANCELLED, actor: { type: 'ROOT_ADMIN' } });

    expect(notice.sportEventChangedJobs).toHaveBeenCalledTimes(1);
    expect(notice.sportEventChangedJobs).toHaveBeenCalledWith(expect.objectContaining({ id: 'sport-event-1', startDate: STARTED_EVENT_START }), { kind: 'CANCELLED' });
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
    const previousStart = new Date('2026-04-25T20:00:00.000Z');
    const moved = { id: 'sport-event-1', startDate: STARTED_EVENT_START };

    const told = await lifecycleService(contestDeps(), sportEvents, fakeLogger(), jobs, undefined, notice)
      .sportEventRescheduledJobs({ ...moved, status: SportEventStatus.SCHEDULED }, previousStart, { membersToldRecently: false });

    expect(notice.sportEventChangedJobs).toHaveBeenCalledWith(moved, { kind: 'RESCHEDULED', previousStart }, { reopening: new Set() });
    expect(told.jobs).toEqual([eventChangedJob('sport-event-1', 'RESCHEDULED'), eventContestsActivationJob('sport-event-1')]);
    expect(jobs.queued).not.toHaveBeenCalled();
    told.queued();
    expect(jobs.queued).toHaveBeenCalledTimes(1);
  });

  it('hands a moved event\'s edit only the go-live job that times its contests again when the service has no event-changed notice', async () => {
    const { sportEvents } = seededEvents();

    const told = await lifecycleService(contestDeps(), sportEvents, fakeLogger())
      .sportEventRescheduledJobs({ id: 'sport-event-1', startDate: STARTED_EVENT_START, status: SportEventStatus.SCHEDULED }, new Date('2026-04-25T20:00:00.000Z'), { membersToldRecently: false });

    expect(told.jobs).toEqual([eventContestsActivationJob('sport-event-1')]);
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
    ).rejects.toMatchObject({ name: 'EventLifecycleError', code: 'SPORT_EVENT_NOT_FOUND', statusCode: 404 });
    expect(storedEvent().status).toBe(SportEventStatus.SCHEDULED);
  });
});

describe('EventLifecycleService when another caller changes the status first (#1159)', () => {
  /** The event's status moves to `movedTo` between this caller's read and its write. */
  function racedTo(movedTo: SportEventStatus) {
    const { sportEvents, storedEvent } = seededEvents({ status: SportEventStatus.IN_PROGRESS });
    const transitionStatus = sportEvents.transitionStatus.bind(sportEvents);
    sportEvents.transitionStatus = async (id, transition) => {
      storedEvent().status = movedTo;
      return transitionStatus(id, transition);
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
    expect(settlement.contestIdsToSettleOnSlot).not.toHaveBeenCalled();
  });

  it('answers an admin change with the event when it ended in the status asked for, without settling it a second time', async () => {
    const { service, settlement } = racedTo(SportEventStatus.COMPLETED);

    const result = await service.applySportEventStatusTransition({
      sportEventId: 'sport-event-1',
      toStatus: SportEventStatus.COMPLETED,
      actor: { type: 'ROOT_ADMIN' },
    });

    expect(result.sportEvent.status).toBe(SportEventStatus.COMPLETED);
    expect(settlement.contestIdsToSettleOnSlot).not.toHaveBeenCalled();
  });

  it('answers a release with 404 SPORT_EVENT_NOT_FOUND when the draft was deleted while it was being released, running no follow-up', async () => {
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'sport-event-1', status: SportEventStatus.DRAFT });
    const sportEvents = store.sportEventRepo();
    // Another root admin's delete lands between this release's read and its write.
    sportEvents.transitionStatus = async () => {
      store.events.length = 0;
      return null;
    };
    const jobs = startedJobs();
    const service = lifecycleService(contestDeps(), sportEvents, fakeLogger(), jobs);

    await expect(service.applySportEventStatusTransition({
      sportEventId: 'sport-event-1',
      toStatus: SportEventStatus.SCHEDULED,
      actor: { type: 'ROOT_ADMIN' },
      release: { autoReleaseCheck: null },
    })).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_FOUND', statusCode: 404 });
    expect(jobs.queued).not.toHaveBeenCalled();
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
    expect(settlement.contestIdsToSettleOnSlot).not.toHaveBeenCalled();
  });
});

describe('EventLifecycleService — leaderboard rebuild (#1466)', () => {
  it('writes the event\'s rebuild job with each status change and wakes the runner once the status is written', async () => {
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'sport-event-1', status: SportEventStatus.SCHEDULED });
    const jobs = startedJobs();
    const service = lifecycleService(contestDeps(), store.sportEventRepo(), fakeLogger(), jobs);

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'ROOT_ADMIN' } });

    expect(store.backgroundJobs).toEqual([activateJob, rebuildJob()]);
    expect(jobs.queued).toHaveBeenCalledTimes(1);
  });

  it('wakes no rebuild when another caller changed the status first, since that change wrote its own', async () => {
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'sport-event-1', status: SportEventStatus.SCHEDULED });
    const repo = store.sportEventRepo();
    const findById = repo.findById.bind(repo);
    jest.spyOn(repo, 'findById').mockImplementationOnce(async (id) => {
      const seen = await findById(id);
      await repo.transitionStatus(id, { from: SportEventStatus.SCHEDULED, to: SportEventStatus.IN_PROGRESS });
      return seen;
    });
    const jobs = startedJobs();
    const service = lifecycleService(contestDeps(), repo, fakeLogger(), jobs);

    await service.applySportEventStatusTransition({ sportEventId: 'sport-event-1', fromStatus: SportEventStatus.SCHEDULED, toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'SYSTEM' } });

    expect(store.backgroundJobs).toEqual([]);
    expect(jobs.queued).not.toHaveBeenCalled();
  });
});

describe('EventLifecycleService — a live contest reopens when its cutoff moves back past now (#2015)', () => {
  const NOW = new Date('2026-05-02T21:00:00.000Z');
  const NEW_START = new Date('2026-05-09T20:00:00.000Z');
  const LIVE = buildContest({ ...STARTED_CONTEST, status: ContestStatus.ACTIVE });

  /** The event, its start moved to `startDate`, and any other events the contests score. */
  function postponedEvents(startDate: Date, others: Array<Partial<SportEvent> & { id: string }> = []) {
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'sport-event-1', name: 'Week 6', startDate, status: SportEventStatus.SCHEDULED });
    for (const other of others) store.addEvent({ name: other.id, startDate: NEW_START, status: SportEventStatus.SCHEDULED, ...other });
    return store.sportEventRepo();
  }

  function liveContests(contests: readonly Contest[], options: { games?: SportEventRoundMatch[]; configurations?: Array<{ contestId: string; rules: unknown }> } = {}) {
    const deps = contestDeps();
    deps.contests.findBySportEvent = jest.fn().mockResolvedValue(contests);
    deps.configurations = fakeContestConfigurationRepo({ findByContests: jest.fn().mockResolvedValue(options.configurations ?? []) });
    deps.matches = { findBySportEvent: jest.fn().mockResolvedValue(options.games ?? []) };
    return deps;
  }

  async function follow(deps: ContestPorts, sportEvents: ReturnType<typeof postponedEvents>) {
    clockAt = NOW;
    return lifecycleService(deps, sportEvents, fakeLogger()).reopenEventContests({ sportEventId: 'sport-event-1' });
  }

  it('takes a live contest back to OPEN, so it takes entries and pick changes, when its postponed event has not started', async () => {
    const deps = liveContests([LIVE]);

    await follow(deps, postponedEvents(NEW_START));

    expect(deps.contests.findBySportEvent).toHaveBeenCalledWith('sport-event-1', [ContestStatus.ACTIVE]);
    expect(deps.contests.transitionStatuses).toHaveBeenCalledWith(['contest-1'], expect.objectContaining({ from: [ContestStatus.ACTIVE], to: ContestStatus.OPEN }));
    expect(reopenedStarts(deps.contests.transitionStatuses)).toEqual([{ contestId: 'contest-1', startsAt: NEW_START.toISOString() }]);
  });

  it('keeps live a season contest whose earlier event has started, and reopens one whose every event is still ahead, starting at its first event', async () => {
    const season = buildContest({ ...LIVE, id: 'contest-season', sportEventIds: ['sport-event-0', 'sport-event-1'] });
    const ahead = buildContest({ ...LIVE, id: 'contest-ahead', sportEventIds: ['sport-event-1', 'sport-event-2'] });
    const earlierWeek = new Date('2026-05-05T20:00:00.000Z');
    const sportEvents = postponedEvents(NEW_START, [
      { id: 'sport-event-0', startDate: new Date('2026-04-25T20:00:00.000Z'), status: SportEventStatus.COMPLETED },
      { id: 'sport-event-2', startDate: earlierWeek },
    ]);
    const deps = liveContests([season, ahead]);

    await follow(deps, sportEvents);

    expect(deps.contests.transitionStatuses).toHaveBeenCalledTimes(1);
    expect(deps.contests.transitionStatuses).toHaveBeenCalledWith(['contest-ahead'], expect.objectContaining({ to: ContestStatus.OPEN }));
    expect(reopenedStarts(deps.contests.transitionStatuses)).toEqual([{ contestId: 'contest-ahead', startsAt: earlierWeek.toISOString() }]);
  });

  it('reopens a season contest whose first week moved past its second week\'s start, from the second week\'s start, while that week is still ahead', async () => {
    const weekTwoStart = new Date('2026-05-05T20:00:00.000Z');
    const season = buildContest({ ...LIVE, id: 'contest-season', sportEventIds: ['sport-event-1', 'sport-event-2'] });
    const deps = liveContests([season]);

    await follow(deps, postponedEvents(NEW_START, [{ id: 'sport-event-2', startDate: weekTwoStart }]));

    expect(weekTwoStart.getTime()).toBeLessThan(NEW_START.getTime());
    expect(deps.contests.transitionStatuses).toHaveBeenCalledWith(['contest-season'], expect.objectContaining({ to: ContestStatus.OPEN }));
    expect(reopenedStarts(deps.contests.transitionStatuses)).toEqual([{ contestId: 'contest-season', startsAt: weekTwoStart.toISOString() }]);
  });

  it('keeps a season contest live once the week after its postponed first week has started', async () => {
    const season = buildContest({ ...LIVE, id: 'contest-season', sportEventIds: ['sport-event-1', 'sport-event-2'] });
    const deps = liveContests([season]);

    await follow(deps, postponedEvents(NEW_START, [{ id: 'sport-event-2', startDate: new Date(NOW.getTime() - 60_000), status: SportEventStatus.IN_PROGRESS }]));

    expect(deps.contests.transitionStatuses).not.toHaveBeenCalled();
  });

  it('reopens the contests starting at the same moment in one write', async () => {
    const second = buildContest({ ...LIVE, id: 'contest-2', leagueId: 'league-2' });
    const deps = liveContests([LIVE, second]);

    await follow(deps, postponedEvents(NEW_START));

    expect(deps.contests.transitionStatuses).toHaveBeenCalledTimes(1);
    expect(deps.contests.transitionStatuses).toHaveBeenCalledWith(['contest-1', 'contest-2'], expect.objectContaining({ to: ContestStatus.OPEN }));
    expect(reopenedStarts(deps.contests.transitionStatuses)).toEqual(['contest-1', 'contest-2'].map((contestId) => ({ contestId, startsAt: NEW_START.toISOString() })));
  });

  it('keeps live a squares contest and a contest whose draw dealt its picks, and reopens a bracket, reading no rules to decide', async () => {
    const squares = buildContest({ ...LIVE, id: 'contest-squares', contestType: ContestType.SQUARES, squaresGame: squaresGameOf('game-1') });
    const drawn = buildContest({ ...LIVE, id: 'contest-drawn', drawnAt: new Date('2026-05-01T00:00:00.000Z') });
    const fullBracket = buildContest({ ...LIVE, id: 'contest-full-bracket', contestType: ContestType.BRACKET });
    const deps = liveContests([squares, drawn, fullBracket], {
      configurations: [{ contestId: fullBracket.id, rules: { contestType: ContestType.BRACKET } }],
    });

    await follow(deps, postponedEvents(NEW_START));

    expect(deps.configurations.findByContests).not.toHaveBeenCalled();
    expect(deps.contests.transitionStatuses).toHaveBeenCalledWith([fullBracket.id], expect.objectContaining({ to: ContestStatus.OPEN }));
  });

  it('keeps every contest live when a game of the event was already under way before the postponement', async () => {
    const deps = liveContests([LIVE], {
      games: [legacyMatch({ id: 'game-1', sportEventId: 'sport-event-1', roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.IN_PROGRESS, scheduledDate: NEW_START })],
    });

    await follow(deps, postponedEvents(NEW_START));

    expect(deps.contests.transitionStatuses).not.toHaveBeenCalled();
  });

  it('still reopens when the event\'s games are scheduled or postponed themselves, none of them begun', async () => {
    const deps = liveContests([LIVE], {
      games: [
        legacyMatch({ id: 'game-1', sportEventId: 'sport-event-1', roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.SCHEDULED, scheduledDate: NEW_START }),
        legacyMatch({ id: 'game-2', sportEventId: 'sport-event-1', roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.POSTPONED, scheduledDate: NEW_START }),
      ],
    });

    await follow(deps, postponedEvents(NEW_START));

    expect(deps.contests.transitionStatuses).toHaveBeenCalledWith(['contest-1'], expect.objectContaining({ to: ContestStatus.OPEN }));
  });

  it('writes one "Picks are open again" job with each contest it reopens, keyed by the new start, and wakes the runner once', async () => {
    const second = buildContest({ ...LIVE, id: 'contest-2', leagueId: 'league-2' });
    const deps = liveContests([LIVE, second]);
    const written: unknown[] = [];
    // contest-2 went live again, or reopened, between the read and the guarded write.
    deps.contests.transitionStatuses = guardedMove(written, (ids) => ids.filter((id) => id === 'contest-1'));
    const jobs = startedJobs();
    const sportEvents = postponedEvents(NEW_START);

    clockAt = NOW;
    await lifecycleService(deps, sportEvents, fakeLogger(), jobs).reopenEventContests({ sportEventId: 'sport-event-1' });

    expect(written).toEqual([{
      type: BackgroundJobType.CONTEST_REOPENED_EMAILS,
      payload: { contestId: 'contest-1', sportEventId: 'sport-event-1', startsAt: NEW_START.toISOString() },
      sportEventId: 'sport-event-1',
      runAt: undefined,
      start: TEST_JOB_START,
      dedupeKey: `CONTEST_REOPENED_EMAILS:contest-1:sport-event-1:reopened-${NEW_START.toISOString()}`,
    }, contestRebuildJob('contest-1'), eventContestsActivationJob('sport-event-1')]);
    expect(jobs.queued).toHaveBeenCalledTimes(1);
  });

  it('lets a failed reopen write throw, and a second try sends the picks are open again email', async () => {
    const sportEvents = postponedEvents(NEW_START);
    const deps = liveContests([LIVE]);
    const written: unknown[] = [];
    const move = guardedMove(written);
    deps.contests.transitionStatuses = mockFn<ContestRepository['transitionStatuses']>(async () => { throw new Error('database unavailable'); });
    await expect(follow(deps, sportEvents)).rejects.toThrow('database unavailable');

    deps.contests.transitionStatuses = move;
    await follow(deps, sportEvents);

    expect(z.array(z.object({ type: z.string(), payload: z.object({ contestId: z.string().optional(), id: z.string().optional() }) })).parse(written).map(({ type, payload }) => [type, payload.contestId ?? payload.id]))
      .toEqual([[BackgroundJobType.CONTEST_REOPENED_EMAILS, 'contest-1'], [BackgroundJobType.REBUILD_LEADERBOARDS, 'contest-1'], [BackgroundJobType.ACTIVATE_EVENT_CONTESTS, undefined]]);
  });

  it('writes no job and wakes nothing when the guarded write finds no contest still live', async () => {
    const deps = liveContests([LIVE]);
    const written: unknown[] = [];
    deps.contests.transitionStatuses = guardedMove(written, () => []);
    const jobs = startedJobs();
    const sportEvents = postponedEvents(NEW_START);

    clockAt = NOW;
    await lifecycleService(deps, sportEvents, fakeLogger(), jobs).reopenEventContests({ sportEventId: 'sport-event-1' });

    expect(written).toEqual([]);
    expect(jobs.queued).not.toHaveBeenCalled();
  });

  it('writes nothing when no contest on the postponed event is live', async () => {
    const deps = liveContests([]);

    await follow(deps, postponedEvents(NEW_START));

    expect(deps.matches.findBySportEvent).not.toHaveBeenCalled();
    expect(deps.contests.transitionStatuses).not.toHaveBeenCalled();
  });

  it('reopens nothing once the new start has passed, leaving the contest live as at any start', async () => {
    const deps = liveContests([LIVE]);

    expect(await follow(deps, postponedEvents(new Date(NOW.getTime() - 60_000)))).toEqual({ changedCount: 0 });

    expect(deps.matches.findBySportEvent).not.toHaveBeenCalled();
    expect(deps.contests.transitionStatuses).not.toHaveBeenCalled();
  });

  it('reopens nothing on an event gone or finished', async () => {
    const deps = liveContests([LIVE]);
    const store = new InMemorySportEvents();
    store.addEvent({ id: 'sport-event-1', startDate: NEW_START, status: SportEventStatus.COMPLETED });

    expect(await follow(deps, store.sportEventRepo())).toEqual({ changedCount: 0 });
    clockAt = NOW;
    expect(await lifecycleService(deps, new InMemorySportEvents().sportEventRepo(), fakeLogger()).reopenEventContests({ sportEventId: 'sport-event-1' })).toEqual({ changedCount: 0 });

    expect(deps.contests.findBySportEvent).not.toHaveBeenCalled();
  });

  describe('on covered slots', () => {
    const ROUND_ONE = slotOfRound(1);
    const ROUND_TWO = slotOfRound(2);
    const slotStart = new Date('2026-05-10T18:00:00.000Z');
    /** A live contest covering round two of the event (and round one when `withRoundOne`), round two now starting at `startsAt`. */
    function liveOnRoundTwo(startsAt: Date | null, withRoundOne = false) {
      return buildContest({
        ...LIVE,
        coveredSlots: [
          ...(withRoundOne ? [buildCoveredSlot({ seasonSlotId: ROUND_ONE.seasonSlotId, slotDefinitionId: ROUND_ONE.slotDefinitionId, sportEventId: 'sport-event-1', status: SeasonSlotStatus.SCHEDULED, startsAt: slotStart })] : []),
          buildCoveredSlot({ seasonSlotId: ROUND_TWO.seasonSlotId, slotDefinitionId: ROUND_TWO.slotDefinitionId, sportEventId: 'sport-event-1', status: SeasonSlotStatus.SCHEDULED, startsAt }),
        ],
      });
    }
    // The event itself started a week ago: only the contest's covered slot moved.
    const underWay = () => postponedEvents(new Date('2026-04-25T20:00:00.000Z'));

    it('reopens a live contest whose covered slot the feed moved later, until the slot\'s new start, though its event is under way', async () => {
      const deps = liveContests([liveOnRoundTwo(slotStart)], {
        games: [legacyMatch({ id: 'game-1', sportEventId: 'sport-event-1', roundNumber: 1, slot: ROUND_ONE, status: MatchStatus.COMPLETED, scheduledDate: new Date('2026-04-25T20:00:00.000Z') })],
      });

      await follow(deps, underWay());

      expect(reopenedStarts(deps.contests.transitionStatuses)).toEqual([{ contestId: 'contest-1', startsAt: slotStart.toISOString() }]);
    });

    it('keeps live a contest whose covered slot has no new date yet, since nothing says when picks would close', async () => {
      const deps = liveContests([liveOnRoundTwo(null)]);

      await follow(deps, underWay());

      expect(deps.matches.findBySportEvent).not.toHaveBeenCalled();
      expect(deps.contests.transitionStatuses).not.toHaveBeenCalled();
    });

    it('keeps live a contest a game of whose covered slots is already under way', async () => {
      const deps = liveContests([liveOnRoundTwo(slotStart, true)], {
        games: [legacyMatch({ id: 'game-1', sportEventId: 'sport-event-1', roundNumber: 1, slot: ROUND_ONE, status: MatchStatus.IN_PROGRESS, scheduledDate: slotStart })],
      });

      await follow(deps, underWay());

      expect(deps.contests.transitionStatuses).not.toHaveBeenCalled();
    });
  });
});

describe('EventLifecycleService — an event moved later names the contests its reopen tells (#2015)', () => {
  const previousStart = new Date('2026-05-02T20:00:00.000Z');
  const LIVE = buildContest({ ...STARTED_CONTEST, status: ContestStatus.ACTIVE });

  async function rescheduled(startDate: Date, membersToldRecently = false) {
    const notice = recordingSportEventChangedNotice();
    const deps = contestDeps();
    deps.contests.findBySportEvent = jest.fn().mockResolvedValue([LIVE]);
    deps.matches = { findBySportEvent: jest.fn().mockResolvedValue([]) };
    const store = new InMemorySportEvents();
    clockAt = new Date('2026-05-02T21:00:00.000Z');
    const jobs = await lifecycleService(deps, store.sportEventRepo(), fakeLogger(), startedJobs(), undefined, notice)
      .sportEventRescheduledJobs({ id: 'sport-event-1', startDate, status: SportEventStatus.SCHEDULED }, previousStart, { membersToldRecently });
    return { notice, deps, jobs };
  }

  it('names a live contest whose cutoff the later start moves past now, leaves it out of "Event moved" and queues its reopen', async () => {
    const newStart = new Date('2026-05-09T20:00:00.000Z');
    const { notice, jobs } = await rescheduled(newStart);

    expect(notice.sportEventChangedJobs).toHaveBeenLastCalledWith({ id: 'sport-event-1', startDate: newStart }, { kind: 'RESCHEDULED', previousStart }, { reopening: new Set(['contest-1']) });
    expect(jobs.jobs).toContainEqual(expect.objectContaining({ type: BackgroundJobType.REOPEN_EVENT_CONTESTS, payload: { sportEventId: 'sport-event-1' } }));
  });

  it('still queues the reopen of a later start the feed moved so soon after members were told that no change email goes (#1735)', async () => {
    const { notice, jobs } = await rescheduled(new Date('2026-05-09T20:00:00.000Z'), true);

    expect(notice.sportEventChangedJobs).not.toHaveBeenCalled();
    expect(jobs.jobs).toContainEqual(expect.objectContaining({ type: BackgroundJobType.REOPEN_EVENT_CONTESTS, payload: { sportEventId: 'sport-event-1' } }));
  });

  it('names no contest and queues no reopen for an earlier start, which cannot move a cutoff back', async () => {
    const { notice, deps, jobs } = await rescheduled(new Date('2026-05-01T20:00:00.000Z'));

    expect(notice.sportEventChangedJobs).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), { reopening: new Set() });
    expect(deps.contests.findBySportEvent).not.toHaveBeenCalled();
    expect(jobs.jobs).not.toContainEqual(expect.objectContaining({ type: BackgroundJobType.REOPEN_EVENT_CONTESTS }));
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

  function serviceOver(drafts: Contest[], games: SportEventRoundMatch[]) {
    // Two rounds of games, in play order: the first round's games decide the second's teams.
    const slotDefinitions = [slotOfRound(1), SECOND_ROUND].map((slot) => ({ id: slot.slotDefinitionId, slotKind: SlotKind.QUARTERFINAL, canEndTied: false, periods: null, matchFormat: MatchFormat.HEAD_TO_HEAD }));
    const { sportEvents } = seededEvents({ status: SportEventStatus.IN_PROGRESS, sportLeagueId: 'sport-league-1', slotDefinitions });
    const contests = contestDeps();
    contests.contests.findBySportEvent = jest.fn().mockResolvedValue(drafts);
    contests.matches = { findBySportEvent: jest.fn().mockResolvedValue(games) };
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
    expect(contests.contests.transitionStatuses).not.toHaveBeenCalled();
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
    expect(contests.matches.findBySportEvent).not.toHaveBeenCalled();
  });

  it('reads no games, and raises and resolves nothing, for a draft field contest whose first round has not started yet', async () => {
    const { service, contests, raise, resolveOfEvent } = serviceOver([draftAtSecondRound(ContestType.TIERED, SeasonSlotStatus.SCHEDULED)], secondRoundGames(true));

    clockAt = new Date(roundStarted.getTime() - 60_000);
    await service.activateEventContests({ sportEventId: 'sport-event-1' });

    expect(raise).not.toHaveBeenCalled();
    expect(resolveOfEvent).not.toHaveBeenCalled();
    expect(contests.matches.findBySportEvent).not.toHaveBeenCalled();
  });
});
