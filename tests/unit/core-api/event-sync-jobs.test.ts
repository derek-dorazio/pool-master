/**
 * The event sync jobs (#2009): a SYNC_EVENT_FIELD or SYNC_EVENT_SCORES job syncs one event's feed
 * of its kind as one sync run. A root admin's Sync now runs the run it submitted; the tick's and a
 * webhook's record a run of their own. The jobs run here through the real queue and runner, over
 * in-memory tables, with the event's feed the one stand-in.
 */

import { fetchThenWrite } from '../../support/fetch-then-write';
import { expect } from '@jest/globals';
import {
  JobStartedAs,
  BackgroundJobStatus,
  BackgroundJobType,
  JobTrigger,
  ProviderCode,
  IngestionJobStatus,
  ProviderSyncKind,
  ProviderSyncRunOutcomeCode,
  ProviderSyncRunStatus,
  Sport,
  SportEventStatus,
  EventGrouping,
  type ProviderEventScope,
  ProviderSeasonType,
} from '@poolmaster/shared/domain';
import { BackgroundJobQueue, BackgroundJobRunner } from '../../../packages/core-api/src/modules/background-jobs';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { memoizedRead, ReadMemoKey, runWithReadMemo } from '../../../packages/core-api/src/core/request-read-memo';
import type { EventSyncRequest, IngestionJobRecord } from '../../../packages/core-api/src/modules/ingestion/core/event-feed-sync';
import { ProviderLeagueUnknownError } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { ProviderRateLimitedError } from '../../../packages/core-api/src/modules/ingestion/core/provider-call-policy';
import { EventSyncJobs } from '../../../packages/core-api/src/modules/ingestion/event-sync-jobs';
import { submittedSyncRunIdsOf } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';
import { IngestionService } from '../../../packages/core-api/src/modules/ingestion/ingestion-service';
import { FetchingJobRunMarks, ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { INGESTION_SCHEDULE_SETTINGS } from '../../../packages/core-api/src/modules/platform/ingestion-config-service';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';
import { jobHandlers, testCurrentJobStart, testJobStarts, calledVia, viaAdmin } from '../../support/in-memory-background-jobs';
import { inMemorySyncRuns, type InMemorySyncRuns } from '../../support/in-memory-sync-runs';
import { fakeSportEventRepo } from '../../support/repo-fakes';
import { SCHEDULED_SCORES_RUN } from '../../support/sync-run-fixtures';
import { syncRunOutcome } from '../../support/sync-run-payload';
import { reg } from '../../support/provider-places';
import { balldontlieLeague } from '../../support/balldontlie-provider-rows';
import { feedScope } from '../../support/balldontlie-feed-scope';
import { asPrismaClient } from '../../support/prisma-double';
import { buildSportEvent } from '../../factories';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { EventSyncOf } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';
import { providerRowsReading } from '../../support/provider-rows-reading';
import { emptySyncWriteDiagnostics } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { sportEventReadsOf, type WholeSportEvent } from '../../support/sport-event-reads';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { TEST_JOB_RUNNER_TUNING } from '../../support/system-config';
import { syncWriteDispositionDefinitions } from '../../../packages/core-api/src/composition/definitions';

const EVENT_ID = '0b6f3d2a-4c1e-4a8b-9d27-5e3f1c8a6b40';

/** One of our events, linked to its league's provider under `golf-open-2026`. */
function linkedEvent(overrides: Partial<WholeSportEvent> = {}): WholeSportEvent {
  return buildSportEvent({
    id: EVENT_ID,
    sportLeagueId: 'pga-tour',
    sport: Sport.GOLF,
    status: SportEventStatus.IN_PROGRESS,
    syncProviderCode: ProviderCode.BALLDONTLIE,
    providerMappings: [{ providerCode: ProviderCode.BALLDONTLIE, providerName: 'BALLDONTLIE', externalId: 'golf-open-2026' }],
    ...overrides,
  });
}

const COMPLETED_FEED: IngestionJobRecord = {
  jobType: 'EVENT_LIVE_SCORES_SYNC', providerCode: ProviderCode.BALLDONTLIE, sport: Sport.GOLF, eventExternalId: 'golf-open-2026',
  status: 'COMPLETED', startedAt: new Date('2026-05-30T12:00:00.000Z'), completedAt: new Date('2026-05-30T12:00:01.000Z'),
  recordsProcessed: 0, usedRows: 0, errors: 0, errorLog: [], warnings: [], writeDiagnostics: emptySyncWriteDiagnostics(),
};

/** What the provider's read failed of, where the scripted feed answers a FAILED record. */
const READ_ERROR = new ProviderLeagueUnknownError('BALLDONTLIE', 'nfl');

/** The jobs, the Sync now that submits them, and the runner, as the app wires them. */
function setup(options: {
  runEventSync?: jest.Mock;
  event?: WholeSportEvent | null;
  scoresOn?: boolean;
  running?: boolean;
  syncRuns?: InMemorySyncRuns;
  feedScope?: ProviderEventScope | null;
  /** The field job's write, where a test has it fail. */
  fieldWrite?: () => Promise<IngestionJobRecord>;
  /** The scores job's write, where a test has it fail. */
  scoresWrite?: () => Promise<IngestionJobRecord>;
} = {}) {
  const runs = options.syncRuns ?? inMemorySyncRuns();
  const runEventSync = options.runEventSync ?? jest.fn().mockResolvedValue([COMPLETED_FEED]);
  // The scripted feed as the field's read asks it: by kind, which the scores feed's request does not name.
  const fieldFeed: (request: EventSyncRequest & { kinds: ProviderSyncKind[] }) => Promise<IngestionJobRecord[]> = runEventSync;
  const scoresFeed: (request: EventSyncRequest) => Promise<IngestionJobRecord[]> = runEventSync;
  const registry = registryWith(options.running === false ? null : fakeSportDataProvider({ providerCode: ProviderCode.BALLDONTLIE }));
  const sportEvents = fakeSportEventRepo({
    // A Sync now checks whether the event can sync, then its jobs read what the feed knows it by.
    ...sportEventReadsOf(options.event === null ? [] : [options.event ?? linkedEvent()]),
    // An event read by its own id under its league, unless the test says otherwise (null: its league no longer syncs from the provider).
    findFeedScope: async () => (options.feedScope === undefined ? feedScope('nfl', null) : options.feedScope),
  });
  const checkRunOutcome = jest.fn(async (_run: unknown, _status: ProviderSyncRunStatus) => undefined);
  const ledger = new ProviderSyncRunLedger(runs, syncWriteDispositionDefinitions, () => new Date(), undefined, { checkRunOutcome, checkEvent: async () => undefined });
  const defaults = INGESTION_SCHEDULE_SETTINGS.defaults('test');
  const eventSyncJobs = new EventSyncJobs({
    now: () => new Date(),
    sportEvents,
    // The field feed's read and write over the same scripted feed: its read answers the record, its write hands it back.
    feeds: {
      fetchEventScores: async (sport, providerCode, eventId, sportEventId, scope) => {
        const [job] = await scoresFeed({ sport, providerCode, eventId, sportEventId, scope });
        return job.status === IngestionJobStatus.FAILED ? { failed: job, error: READ_ERROR } : { write: options.scoresWrite ?? (() => Promise.resolve(job)) };
      },
      fetchEventField: async (sport, providerCode, eventId, sportEventId, scope) => {
        const [job] = await fieldFeed({ sport, providerCode, eventId, sportEventId, scope, kinds: [ProviderSyncKind.FIELD] });
        return job.status === IngestionJobStatus.FAILED ? { failed: job, error: READ_ERROR } : { write: options.fieldWrite ?? (() => Promise.resolve(job)) };
      },
    },
    syncRuns: runs,
    syncRunLedger: ledger,
    runMarks: new FetchingJobRunMarks(ledger, passThroughUnitOfWork),
    registry,
    schedule: { getConfig: () => Promise.resolve({ ...defaults, SCORES: { ...defaults.SCORES, enabled: options.scoresOn ?? true } }) },
    logger: fakeLogger(),
  });
  const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: runs.jobs, currentStart: testCurrentJobStart });
  const ingestion = calledVia(new IngestionService({
    years: OPEN_CHAMPIONSHIP_YEARS,
    now: () => new Date(),
    registry,
    sportEvents,
    syncRuns: runs,
    sportLeagues: { countSyncedByProvider: () => Promise.resolve(new Map()), findEventsProviderCodes: () => Promise.resolve(new Map()) },
    providerSettings: providerRowsReading([]),
    webhooks: { isOn: () => false, isSecretSet: () => false },
    jobHistory: { countByScope: () => Promise.resolve([]) },
    syncRunLedger: ledger,
    syncNowJobs: queue.as(JobStartedAs.OWN_REQUEST),
    logger: fakeLogger(),
  }), { syncSportEvent: viaAdmin('admin-1') });
  const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: () => new Date(),
    unitOfWork: passThroughUnitOfWork,
    jobs: runs.jobs,
    handlers: jobHandlers({
      SYNC_EVENT_FIELD: { fetch: (payload, context) => eventSyncJobs.fetchField(payload, context) },
      SYNC_EVENT_SCORES: { fetch: (payload, context) => eventSyncJobs.fetchScores(payload, context) },
    }),
    logger: fakeLogger(),
  });
  queue.wakes(runner);
  return { runs, runEventSync, eventSyncJobs, ingestion, queue, runner, checkRunOutcome };
}

/** A run of the event a Sync now submitted and its job has not run yet, or an earlier try left. */
function storedRun(runs: InMemorySyncRuns, status: ProviderSyncRunStatus, kind: ProviderSyncKind = ProviderSyncKind.SCORES) {
  return runs.seed({
    ...SCHEDULED_SCORES_RUN,
    kind,
    trigger: JobTrigger.ADMIN,
    sportEventId: EVENT_ID,
    sportLeagueId: 'pga-tour',
    providerCode: ProviderCode.BALLDONTLIE,
    status,
    startedAt: status === ProviderSyncRunStatus.SUBMITTED ? null : new Date(),
    completedAt: null,
    ...syncRunOutcome(),
  });
}

const firstTry = { jobId: 'job-1', attempt: 1, trigger: JobTrigger.ADMIN };

describe('a Sync now\'s event sync jobs (#1441)', () => {
  it('runs no feed until its jobs run, then each kind\'s feed by the event\'s id at its provider, as its own run naming its own job', async () => {
    const { runs, runEventSync, ingestion, runner } = setup();

    const submitted = await ingestion.syncSportEvent(EVENT_ID, [ProviderSyncKind.FIELD, ProviderSyncKind.SCORES], 'admin-1', 'a@x.test');
    expect(runEventSync).not.toHaveBeenCalled();
    await runner.drain();

    // The two jobs run side by side, so which feed is asked first is not fixed.
    expect(runEventSync.mock.calls).toHaveLength(2);
    expect(runEventSync.mock.calls).toEqual(expect.arrayContaining([
      [{ sport: Sport.GOLF, providerCode: ProviderCode.BALLDONTLIE, eventId: 'golf-open-2026', sportEventId: EVENT_ID, scope: feedScope('nfl', null), kinds: [ProviderSyncKind.FIELD] }],
      [{ sport: Sport.GOLF, providerCode: ProviderCode.BALLDONTLIE, eventId: 'golf-open-2026', sportEventId: EVENT_ID, scope: feedScope('nfl', null) }],
    ]));
    expect(runs.jobs.rows.map((job) => job.status)).toEqual([BackgroundJobStatus.SUCCEEDED, BackgroundJobStatus.SUCCEEDED]);
    // The job that ran each run is named on it, so Activity opens a job's runs.
    expect(submitted.syncRuns.map((run) => runs.rows.find((row) => row.id === run.id)?.backgroundJobId)).toEqual(runs.jobs.rows.map((job) => job.id));
    expect(runs.rows.map((run) => run.status)).toEqual([ProviderSyncRunStatus.COMPLETED, ProviderSyncRunStatus.COMPLETED]);
  });

  it('records a failed feed on its run and fails its job for good, and the other kind\'s job still runs its feed', async () => {
    // The two jobs run side by side, so the feed is scripted by kind, not by which asks first: the field's read names its kind.
    const runEventSync = jest.fn((request: { kinds?: unknown }) => (request.kinds === undefined ? Promise.resolve([COMPLETED_FEED]) : Promise.reject(new Error('field feed exploded'))));
    const { runs, ingestion, runner } = setup({ runEventSync });

    await ingestion.syncSportEvent(EVENT_ID, [ProviderSyncKind.FIELD, ProviderSyncKind.SCORES], 'admin-1', 'a@x.test');
    await runner.drain();

    expect(runs.rows.map((run) => [run.kind, run.status])).toEqual([
      [ProviderSyncKind.FIELD, ProviderSyncRunStatus.FAILED],
      [ProviderSyncKind.SCORES, ProviderSyncRunStatus.COMPLETED],
    ]);
    // One answer on both records (#4494): the job of the run that failed reads Failed, and nothing queues it again.
    expect(runs.jobs.rows.map((job) => [job.type, job.status, job.attempts])).toEqual([
      [BackgroundJobType.SYNC_EVENT_FIELD, BackgroundJobStatus.FAILED, 1],
      [BackgroundJobType.SYNC_EVENT_SCORES, BackgroundJobStatus.SUCCEEDED, 1],
    ]);
  });

  it('puts its run back to SUBMITTED with no failed-sync finding when the provider turns it away, queues the job again without counting the try, and the next try runs that run to completion', async () => {
    // Already due again, so the one drain runs the deferred try too.
    const refusal = new ProviderRateLimitedError(ProviderCode.BALLDONTLIE, new Date(Date.now() - 1_000), 'its circuit is open');
    const runEventSync = jest.fn().mockRejectedValueOnce(refusal).mockResolvedValue([COMPLETED_FEED]);
    const { runs, ingestion, runner, checkRunOutcome } = setup({ runEventSync });

    await ingestion.syncSportEvent(EVENT_ID, [ProviderSyncKind.SCORES], 'admin-1', 'a@x.test');
    await runner.drain();

    expect(runEventSync).toHaveBeenCalledTimes(2);
    expect(runs.rows.map((run) => run.status)).toEqual([ProviderSyncRunStatus.COMPLETED]);
    expect(checkRunOutcome.mock.calls.map(([, status]) => status)).toEqual([ProviderSyncRunStatus.COMPLETED]);
    expect(runs.jobs.rows).toEqual([expect.objectContaining({ status: BackgroundJobStatus.SUCCEEDED, attempts: 1 })]);
  });

  it('on a retry, marks its run an earlier try left IN_PROGRESS FAILED as interrupted, runs no feed and fails the job for good (#1445, #4494)', async () => {
    const { runs, runEventSync, eventSyncJobs } = setup();
    const started = await storedRun(runs, ProviderSyncRunStatus.IN_PROGRESS);

    await expect(fetchThenWrite(eventSyncJobs.fetchScores({ of: EventSyncOf.SUBMITTED_RUN, sportEventId: EVENT_ID, syncRunId: started.id }, { ...firstTry, attempt: 2 })))
      .rejects.toBeInstanceOf(PermanentBackgroundJobError);

    expect(runEventSync).not.toHaveBeenCalled();
    const interrupted = runs.rows.find((run) => run.id === started.id);
    expect(interrupted?.status).toBe(ProviderSyncRunStatus.FAILED);
    expect(interrupted?.completedAt).toBeInstanceOf(Date);
    expect(interrupted?.outcomeCode).toBe(ProviderSyncRunOutcomeCode.INTERRUPTED);
    expect(interrupted?.errorMessage).toContain('Interrupted');
  });

  it('on a first try, leaves a run already IN_PROGRESS alone, since only a retry can know an earlier try stopped', async () => {
    const { runs, runEventSync, eventSyncJobs } = setup();
    const started = await storedRun(runs, ProviderSyncRunStatus.IN_PROGRESS);

    await fetchThenWrite(eventSyncJobs.fetchScores({ of: EventSyncOf.SUBMITTED_RUN, sportEventId: EVENT_ID, syncRunId: started.id }, firstTry));

    expect(runEventSync).not.toHaveBeenCalled();
    expect(runs.rows.find((run) => run.id === started.id)?.status).toBe(ProviderSyncRunStatus.IN_PROGRESS);
  });

  it('runs no feed for a run that is no longer stored', async () => {
    const { runEventSync, eventSyncJobs } = setup();

    await expect(fetchThenWrite(eventSyncJobs.fetchScores({ of: EventSyncOf.SUBMITTED_RUN, sportEventId: EVENT_ID, syncRunId: '00000000-0000-4000-8000-000000000009' }, firstTry)))
      .resolves.toEqual({ changedCount: 0 });
    expect(runEventSync).not.toHaveBeenCalled();
  });

  it('fails the job when a failed feed\'s run could not be marked FAILED, so its retry marks the run interrupted (#1445)', async () => {
    const runs = inMemorySyncRuns();
    const update = expectDefined(runs.move.getMockImplementation());
    let refuseFailedWrite = true;
    runs.move.mockImplementation((id, change) => {
      if (change.move.to === ProviderSyncRunStatus.FAILED && refuseFailedWrite) {
        refuseFailedWrite = false;
        return Promise.reject(new Error('connection reset'));
      }
      return update(id, change);
    });
    const { runEventSync, eventSyncJobs } = setup({ syncRuns: runs, runEventSync: jest.fn().mockRejectedValue(new Error('provider timed out')) });
    const failing = await storedRun(runs, ProviderSyncRunStatus.SUBMITTED);
    const payload = { of: EventSyncOf.SUBMITTED_RUN, sportEventId: EVENT_ID, syncRunId: failing.id };

    await expect(fetchThenWrite(eventSyncJobs.fetchScores(payload, firstTry))).rejects.toThrow(`The outcome of sync run ${failing.id} could not be recorded`);
    expect(runs.rows.find((run) => run.id === failing.id)?.status).toBe(ProviderSyncRunStatus.IN_PROGRESS);

    await expect(fetchThenWrite(eventSyncJobs.fetchScores(payload, { ...firstTry, attempt: 2 }))).rejects.toBeInstanceOf(PermanentBackgroundJobError);

    expect(runs.rows.find((run) => run.id === failing.id)?.status).toBe(ProviderSyncRunStatus.FAILED);
    expect(runEventSync).toHaveBeenCalledTimes(1);
  });

  it('runs outside the submitting request\'s read memo, so the background sync reads afresh', async () => {
    // Stands in for the root Prisma client, the only one whose reads are remembered.
    const root = asPrismaClient({ $transaction: jest.fn() });
    const load = jest.fn(async () => linkedEvent());
    const runEventSync = jest.fn(async () => {
      await memoizedRead(root, `${ReadMemoKey.sportEvent}${EVENT_ID}`, load);
      await memoizedRead(root, `${ReadMemoKey.sportEvent}${EVENT_ID}`, load);
      return [COMPLETED_FEED];
    });
    const { ingestion, runner } = setup({ runEventSync });

    await runWithReadMemo(async () => {
      await memoizedRead(root, `${ReadMemoKey.sportEvent}${EVENT_ID}`, load);
      await ingestion.syncSportEvent(EVENT_ID, [ProviderSyncKind.SCORES], 'admin-1', 'a@x.test');
    });
    await runner.drain();

    expect(runEventSync).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(3);
  });
});

describe('the tick\'s and a webhook\'s event sync jobs (#2009)', () => {
  it('records a run of its own, as the schedule\'s, naming the event, its sport league and the job, and syncs the event\'s feed of its kind', async () => {
    const { runs, runEventSync, eventSyncJobs } = setup();

    await expect(fetchThenWrite(eventSyncJobs.fetchField({ of: EventSyncOf.OWN_RUN, sportEventId: EVENT_ID }, { jobId: 'job-7', attempt: 1, trigger: JobTrigger.SCHEDULE })))
      .resolves.toEqual({ changedCount: 0, feedRows: { done: 0, failed: 0 } });

    expect(runEventSync).toHaveBeenCalledWith({ sport: Sport.GOLF, providerCode: ProviderCode.BALLDONTLIE, eventId: 'golf-open-2026', sportEventId: EVENT_ID, scope: feedScope('nfl', null), kinds: [ProviderSyncKind.FIELD] });
    expect(runs.rows).toEqual([expect.objectContaining({
      kind: ProviderSyncKind.FIELD, trigger: JobTrigger.SCHEDULE, sportEventId: EVENT_ID, sportLeagueId: 'pga-tour',
      backgroundJobId: 'job-7', status: ProviderSyncRunStatus.COMPLETED,
    })]);
  });

  it('syncs a game league\'s event by where it is in its provider\'s schedule, read when the job runs (#2182)', async () => {
    const feedScope = { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2026', slotPlaces: [{ seasonSlotId: 'slot-REG:12', place: reg(12) }], seasonTypes: [ProviderSeasonType.REGULAR_SEASON], eventGrouping: EventGrouping.EVENT_PER_SLOT, dateWindow: null, gameExternalIds: [], weeks: [], windows: [] };
    const { runEventSync, eventSyncJobs } = setup({ feedScope });

    await fetchThenWrite(eventSyncJobs.fetchScores({ of: EventSyncOf.OWN_RUN, sportEventId: EVENT_ID }, { jobId: 'job-8', attempt: 1, trigger: JobTrigger.SCHEDULE }));

    expect(runEventSync).toHaveBeenCalledWith(expect.objectContaining({ sportEventId: EVENT_ID, scope: feedScope }));
  });

  it('records a webhook\'s job as the webhook\'s', async () => {
    const { runs, eventSyncJobs } = setup();

    await fetchThenWrite(eventSyncJobs.fetchScores({ of: EventSyncOf.OWN_RUN, sportEventId: EVENT_ID }, { jobId: 'job-8', attempt: 1, trigger: JobTrigger.WEBHOOK }));

    expect(runs.rows).toEqual([expect.objectContaining({ trigger: JobTrigger.WEBHOOK, backgroundJobId: 'job-8' })]);
  });

  it('syncs nothing and records no run while the event\'s provider is not running here, or for scores while live score syncs are off', async () => {
    const stopped = setup({ running: false });
    const scoresOff = setup({ scoresOn: false });

    await fetchThenWrite(stopped.eventSyncJobs.fetchField({ of: EventSyncOf.OWN_RUN, sportEventId: EVENT_ID }, { ...firstTry, trigger: JobTrigger.SCHEDULE }));
    await fetchThenWrite(scoresOff.eventSyncJobs.fetchScores({ of: EventSyncOf.OWN_RUN, sportEventId: EVENT_ID }, { ...firstTry, trigger: JobTrigger.WEBHOOK }));

    expect([...stopped.runs.rows, ...scoresOff.runs.rows]).toEqual([]);
    expect(stopped.runEventSync).not.toHaveBeenCalled();
    expect(scoresOff.runEventSync).not.toHaveBeenCalled();
  });

  it('syncs nothing and records no run for an event with no feed scope, though its feed\'s provider has an adapter built: its league no longer syncs from that provider, so no row says the provider is switched on', async () => {
    const { runs, runEventSync, eventSyncJobs } = setup({ feedScope: null });

    await fetchThenWrite(eventSyncJobs.fetchField({ of: EventSyncOf.OWN_RUN, sportEventId: EVENT_ID }, { ...firstTry, trigger: JobTrigger.SCHEDULE }));

    expect(runs.rows).toEqual([]);
    expect(runEventSync).not.toHaveBeenCalled();
  });

  it('still syncs a field while live score syncs are off: the field sync has no switch (#2086)', async () => {
    const { runEventSync, eventSyncJobs } = setup({ scoresOn: false });

    await fetchThenWrite(eventSyncJobs.fetchField({ of: EventSyncOf.OWN_RUN, sportEventId: EVENT_ID }, { ...firstTry, trigger: JobTrigger.SCHEDULE }));

    expect(runEventSync).toHaveBeenCalledTimes(1);
  });

  it('runs on its next try the run a try the provider turned away left SUBMITTED, recording no second run and no failed-sync finding', async () => {
    const refusal = new ProviderRateLimitedError(ProviderCode.BALLDONTLIE, new Date(Date.now() + 60_000), 'still 429 after every retry');
    const runEventSync = jest.fn().mockRejectedValueOnce(refusal).mockResolvedValue([COMPLETED_FEED]);
    const { runs, eventSyncJobs, checkRunOutcome } = setup({ runEventSync });
    const job = { jobId: 'job-10', attempt: 1, trigger: JobTrigger.SCHEDULE };

    await expect(fetchThenWrite(eventSyncJobs.fetchScores({ of: EventSyncOf.OWN_RUN, sportEventId: EVENT_ID }, job))).rejects.toBe(refusal);
    expect(runs.rows).toEqual([expect.objectContaining({ status: ProviderSyncRunStatus.SUBMITTED, startedAt: null, backgroundJobId: 'job-10' })]);

    await fetchThenWrite(eventSyncJobs.fetchScores({ of: EventSyncOf.OWN_RUN, sportEventId: EVENT_ID }, job));

    expect(runs.rows).toEqual([expect.objectContaining({ status: ProviderSyncRunStatus.COMPLETED, backgroundJobId: 'job-10' })]);
    expect(checkRunOutcome.mock.calls.map(([, status]) => status)).toEqual([ProviderSyncRunStatus.COMPLETED]);
  });

  it('on a retry, marks the run an earlier try of the job left IN_PROGRESS FAILED as interrupted, then records and runs a new one', async () => {
    const { runs, runEventSync, eventSyncJobs } = setup();
    const left = await runs.create({
      ...SCHEDULED_SCORES_RUN, providerCode: ProviderCode.BALLDONTLIE, sportEventId: EVENT_ID, sportLeagueId: 'pga-tour',
      backgroundJobId: 'job-9', status: ProviderSyncRunStatus.IN_PROGRESS, startedAt: new Date(), completedAt: null, ...syncRunOutcome(),
    });

    await fetchThenWrite(eventSyncJobs.fetchScores({ of: EventSyncOf.OWN_RUN, sportEventId: EVENT_ID }, { jobId: 'job-9', attempt: 2, trigger: JobTrigger.SCHEDULE }));

    expect(runs.rows.map((run) => [run.id === left.id, run.status])).toEqual([
      [true, ProviderSyncRunStatus.FAILED],
      [false, ProviderSyncRunStatus.COMPLETED],
    ]);
    expect(runEventSync).toHaveBeenCalledTimes(1);
  });
});

type EventSyncJobsUnderTest = ReturnType<typeof setup>['eventSyncJobs'];
type FailingWrite = () => Promise<IngestionJobRecord>;

describe.each([
  { feed: 'field', kind: ProviderSyncKind.FIELD, failing: (write: FailingWrite) => ({ fieldWrite: write }), fetchOf: (jobs: EventSyncJobsUnderTest) => jobs.fetchField.bind(jobs) },
  { feed: 'scores', kind: ProviderSyncKind.SCORES, failing: (write: FailingWrite) => ({ scoresWrite: write }), fetchOf: (jobs: EventSyncJobsUnderTest) => jobs.fetchScores.bind(jobs) },
])('the event $feed job, which fetches, then writes (#3005)', ({ kind, failing, fetchOf }) => {
  const FAILED_FEED: IngestionJobRecord = { ...COMPLETED_FEED, status: 'FAILED', errors: 1, errorLog: [{ error: 'the provider answered 500', at: new Date('2026-05-30T12:00:01.000Z') }] };
  const scheduled = { jobId: 'job-20', attempt: 1, trigger: JobTrigger.SCHEDULE };
  const own = { of: EventSyncOf.OWN_RUN, sportEventId: EVENT_ID } as const;

  it('fails the job, of the provider\'s own error, and its run when the provider\'s read fails (#4494)', async () => {
    const { runs, eventSyncJobs, checkRunOutcome } = setup({ runEventSync: jest.fn().mockResolvedValue([FAILED_FEED]) });

    await expect(fetchThenWrite(fetchOf(eventSyncJobs)(own, scheduled))).rejects.toBe(READ_ERROR);

    expect(runs.rows).toEqual([expect.objectContaining({ status: ProviderSyncRunStatus.FAILED, backgroundJobId: 'job-20' })]);
    expect(checkRunOutcome.mock.calls.map(([, status]) => status)).toEqual([ProviderSyncRunStatus.FAILED]);
  });

  it('fails a Sync now\'s job for good when the provider\'s read fails, keeping the provider\'s error as its cause (#4494)', async () => {
    const { runs, eventSyncJobs } = setup({ runEventSync: jest.fn().mockResolvedValue([FAILED_FEED]) });
    const submitted = await storedRun(runs, ProviderSyncRunStatus.SUBMITTED, kind);

    const failure: unknown = await fetchThenWrite(fetchOf(eventSyncJobs)({ of: EventSyncOf.SUBMITTED_RUN, sportEventId: EVENT_ID, syncRunId: submitted.id }, firstTry)).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(PermanentBackgroundJobError);
    expect(failure).toHaveProperty('cause', READ_ERROR);
    expect(runs.rows.map((run) => run.status)).toEqual([ProviderSyncRunStatus.FAILED]);
  });

  it('fails the job and leaves its run FAILED when the write throws, so the next try writes it', async () => {
    const dropped = new Error('The connection dropped mid-write');
    const { runs, eventSyncJobs } = setup(failing(() => Promise.reject(dropped)));

    await expect(fetchThenWrite(fetchOf(eventSyncJobs)(own, scheduled))).rejects.toBe(dropped);

    expect(runs.rows).toEqual([expect.objectContaining({ status: ProviderSyncRunStatus.FAILED, errorMessage: expect.stringContaining('The connection dropped mid-write') })]);
  });

  it('fails a Sync now\'s job for good when its write throws, since its FAILED run is not run again', async () => {
    const { runs, eventSyncJobs } = setup(failing(() => Promise.reject(new Error('The connection dropped mid-write'))));
    const submitted = await storedRun(runs, ProviderSyncRunStatus.SUBMITTED, kind);

    await expect(fetchThenWrite(fetchOf(eventSyncJobs)({ of: EventSyncOf.SUBMITTED_RUN, sportEventId: EVENT_ID, syncRunId: submitted.id }, firstTry)))
      .rejects.toBeInstanceOf(PermanentBackgroundJobError);

    expect(runs.rows.map((run) => run.status)).toEqual([ProviderSyncRunStatus.FAILED]);
  });

  it('fails the job with its run FAILED when the read throws for a job\'s own run, and a Sync now\'s job for good', async () => {
    const exploded = new Error('the feed exploded');
    const ownRun = setup({ runEventSync: jest.fn().mockRejectedValue(exploded) });
    const syncNow = setup({ runEventSync: jest.fn().mockRejectedValue(exploded) });
    const submitted = await storedRun(syncNow.runs, ProviderSyncRunStatus.SUBMITTED, kind);

    await expect(fetchOf(ownRun.eventSyncJobs)(own, scheduled)).rejects.toBe(exploded);
    await expect(fetchThenWrite(fetchOf(syncNow.eventSyncJobs)({ of: EventSyncOf.SUBMITTED_RUN, sportEventId: EVENT_ID, syncRunId: submitted.id }, firstTry))).rejects.toBeInstanceOf(PermanentBackgroundJobError);

    expect(ownRun.runs.rows.map((run) => run.status)).toEqual([ProviderSyncRunStatus.FAILED]);
    expect(syncNow.runs.rows.map((run) => run.status)).toEqual([ProviderSyncRunStatus.FAILED]);
  });

  it('runs on its next try the run a try the provider turned away left SUBMITTED, recording no second run', async () => {
    const refusal = new ProviderRateLimitedError(ProviderCode.BALLDONTLIE, new Date(Date.now() + 60_000), 'still 429 after every retry');
    const { runs, eventSyncJobs } = setup({ runEventSync: jest.fn().mockRejectedValueOnce(refusal).mockResolvedValue([COMPLETED_FEED]) });

    await expect(fetchOf(eventSyncJobs)(own, scheduled)).rejects.toBe(refusal);
    expect(runs.rows).toEqual([expect.objectContaining({ status: ProviderSyncRunStatus.SUBMITTED, startedAt: null, backgroundJobId: 'job-20' })]);

    await fetchThenWrite(fetchOf(eventSyncJobs)(own, scheduled));

    expect(runs.rows).toEqual([expect.objectContaining({ status: ProviderSyncRunStatus.COMPLETED, backgroundJobId: 'job-20' })]);
  });

  it('on a retry, marks the run an earlier try of the job left IN_PROGRESS FAILED as interrupted, then records and runs a new one', async () => {
    const { runs, runEventSync, eventSyncJobs } = setup();
    const left = await runs.create({
      ...SCHEDULED_SCORES_RUN, kind: kind, providerCode: ProviderCode.BALLDONTLIE, sportEventId: EVENT_ID, sportLeagueId: 'pga-tour',
      backgroundJobId: 'job-20', status: ProviderSyncRunStatus.IN_PROGRESS, startedAt: new Date(), completedAt: null, ...syncRunOutcome(),
    });

    await fetchThenWrite(fetchOf(eventSyncJobs)(own, { ...scheduled, attempt: 2 }));

    expect(runs.rows.map((run) => [run.id === left.id, run.status, run.outcomeCode === ProviderSyncRunOutcomeCode.INTERRUPTED])).toEqual([
      [true, ProviderSyncRunStatus.FAILED, true],
      [false, ProviderSyncRunStatus.COMPLETED, false],
    ]);
    expect(runEventSync).toHaveBeenCalledTimes(1);
  });

  it('runs no feed for a Sync now run a retry finds IN_PROGRESS, marking it interrupted and failing the job, nor for one a first try finds already started or gone', async () => {
    const { runs, runEventSync, eventSyncJobs } = setup();
    const interrupted = await storedRun(runs, ProviderSyncRunStatus.IN_PROGRESS, kind);
    const started = await storedRun(runs, ProviderSyncRunStatus.IN_PROGRESS, kind);
    const submittedRun = (syncRunId: string) => ({ of: EventSyncOf.SUBMITTED_RUN, sportEventId: EVENT_ID, syncRunId }) as const;

    await expect(fetchThenWrite(fetchOf(eventSyncJobs)(submittedRun(interrupted.id), { ...firstTry, attempt: 2 }))).rejects.toBeInstanceOf(PermanentBackgroundJobError);
    await fetchThenWrite(fetchOf(eventSyncJobs)(submittedRun(started.id), firstTry));
    await fetchThenWrite(fetchOf(eventSyncJobs)(submittedRun('00000000-0000-4000-8000-000000000009'), firstTry));

    expect(runEventSync).not.toHaveBeenCalled();
    expect(runs.rows.map((run) => [run.status, run.outcomeCode === ProviderSyncRunOutcomeCode.INTERRUPTED])).toEqual([
      [ProviderSyncRunStatus.FAILED, true],
      [ProviderSyncRunStatus.IN_PROGRESS, false],
    ]);
  });
});

describe('an event sync job whose event cannot be synced', () => {
  it('fails for good when the event is gone, or has no id at its league\'s provider any more, calling no provider', async () => {
    const gone = setup({ event: null });
    const unlinked = setup({ event: linkedEvent({ providerMappings: [] }) });

    await expect(fetchThenWrite(gone.eventSyncJobs.fetchScores({ of: EventSyncOf.OWN_RUN, sportEventId: EVENT_ID }, firstTry))).rejects.toBeInstanceOf(PermanentBackgroundJobError);
    await expect(fetchThenWrite(unlinked.eventSyncJobs.fetchScores({ of: EventSyncOf.OWN_RUN, sportEventId: EVENT_ID }, firstTry))).rejects.toBeInstanceOf(PermanentBackgroundJobError);
    expect(gone.runEventSync).not.toHaveBeenCalled();
    expect(unlinked.runEventSync).not.toHaveBeenCalled();
  });
});

describe('the run a Sync now job names (#1828)', () => {
  it('answers the SUBMITTED run an event sync job\'s payload names, and none for a job that records its own run or another type', () => {
    const syncRunId = '00000000-0000-4000-8000-000000000042';
    expect(submittedSyncRunIdsOf({ type: BackgroundJobType.SYNC_EVENT_SCORES, payload: { of: EventSyncOf.SUBMITTED_RUN, sportEventId: EVENT_ID, syncRunId } })).toEqual([syncRunId]);
    expect(submittedSyncRunIdsOf({ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: { sportEventId: EVENT_ID } })).toEqual([]);
    expect(submittedSyncRunIdsOf({ type: BackgroundJobType.SYNC_LEAGUE_EVENTS, payload: { sportEventId: EVENT_ID, syncRunId } })).toEqual([]);
    expect(submittedSyncRunIdsOf({ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: { sportEventId: 'not-an-id', syncRunId } })).toEqual([]);
  });
});
