/**
 * The automatic Sweepstakes draw as the app runs it (#2700): the sweep queues a DRAW_SWEEPSTAKES job
 * per due contest, and a runner draws each through `SelectionService.drawWhenDue`. What the draw
 * itself deals is `selection-service.test.ts`'s; here, what the sweep asks for and what each
 * outcome leaves on the job.
 */
import { JobSchedule, JobStartedAs, BackgroundJobStatus, BackgroundJobType, JobErrorType, ProviderSyncFindingKind, ProviderSyncFindingSeverity } from '@poolmaster/shared/domain';
import { BackgroundJobQueue, BackgroundJobRunner } from '../../../packages/core-api/src/modules/background-jobs';
import { SweepstakesAutoDrawScheduler } from '../../../packages/core-api/src/modules/selections/sweepstakes-auto-draw-scheduler';
import { drawSweepstakesJobHandler } from '../../../packages/core-api/src/modules/selections/sweepstakes-draw-job-handler';
import type { SweepstakesAutoDrawOutcome } from '../../../packages/core-api/src/modules/selections/service';
import { inMemoryBackgroundJobs, jobHandlers, testCurrentJobStart, testJobStarts } from '../../support/in-memory-background-jobs';
import { fakeLogger } from '../../support/fake-logger';
import { expectDefined } from '../../support/expect-defined';
import { mockFn } from '../../support/mock-fn';
import type { ContestRepository, SportEventRow } from '@poolmaster/shared/db';
import { runnableSweep } from '../../support/runnable-sweep';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { TEST_JOB_RUNNER_TUNING, TEST_TUNING } from '../../support/system-config';
import { scheduleDoorOf } from '../../support/job-schedule-doors';

const NOW = new Date('2027-04-08T11:00:00.000Z');
const EVENT = { id: 'masters-2027', sportLeagueId: 'pga-tour' } as SportEventRow;

function autoDraws(due: string[], drawWhenDue: (contestId: string) => Promise<SweepstakesAutoDrawOutcome>) {
  const jobRows = inMemoryBackgroundJobs();
  const findSweepstakesDueForDraw = jest.fn().mockResolvedValue(due);
  const raise = jest.fn().mockResolvedValue(undefined);
  const resolveOfEvent = jest.fn().mockResolvedValue(0);
  const scheduler = runnableSweep((sweeps) => new SweepstakesAutoDrawScheduler({ intervalMs: TEST_TUNING.checkEvery.fastMs, sweeps,
    unitOfWork: passThroughUnitOfWork,
    contests: { findSweepstakesDueForDraw },
    jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }), JobSchedule.SWEEPSTAKES_AUTO_DRAW),
    jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
    now: () => NOW,
  }));
  const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: () => new Date(),
    unitOfWork: passThroughUnitOfWork,
    jobs: jobRows,
    handlers: jobHandlers({ DRAW_SWEEPSTAKES: drawSweepstakesJobHandler({ drawWhenDue }, { raise, resolveOfEvent }, fakeLogger()) }),
    logger: fakeLogger(),
  });
  const drawJobs = () => jobRows.rows.filter((row) => row.type === BackgroundJobType.DRAW_SWEEPSTAKES);
  return { scheduler, findSweepstakesDueForDraw, raise, resolveOfEvent, drawJobs, runJobs: () => runner.drain() };
}

describe('SweepstakesAutoDrawScheduler', () => {
  it('asks for the undrawn Sweepstakes whose covered slot has locked by now, however long ago, and queues one job each, none more while they wait (#3078, #3107)', async () => {
    const draws = autoDraws(['contest-1', 'contest-2'], async () => ({ outcome: 'drawn', sportEvent: EVENT }));

    await draws.scheduler.runSweep();
    await draws.scheduler.runSweep();

    expect(draws.findSweepstakesDueForDraw).toHaveBeenCalledWith(NOW);
    expect(draws.drawJobs().map((row) => row.payload)).toEqual([{ contestId: 'contest-1' }, { contestId: 'contest-2' }]);
  });

  it('starts its minute timer and logs that it started, and stops it again', () => {
    jest.useFakeTimers();
    try {
      const logger = fakeLogger();
      const findSweepstakesDueForDraw = jest.fn().mockResolvedValue([]);
      const scheduler = runnableSweep((sweeps) => new SweepstakesAutoDrawScheduler({ intervalMs: TEST_TUNING.checkEvery.fastMs, sweeps, now: () => new Date(),
        unitOfWork: passThroughUnitOfWork,
        contests: { findSweepstakesDueForDraw },
        jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart }), JobSchedule.SWEEPSTAKES_AUTO_DRAW),
        jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
        logger,
      }));

      scheduler.start();
      scheduler.stop();
      jest.advanceTimersByTime(10 * 60_000);

      expect(logger.info).toHaveBeenCalledWith('Sweepstakes automatic draw scheduler started');
      expect(findSweepstakesDueForDraw).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('reads the real clock when given none, asking for locks passed by now', async () => {
    const findSweepstakesDueForDraw = mockFn<ContestRepository['findSweepstakesDueForDraw']>(async () => []);
    const scheduler = runnableSweep((sweeps) => new SweepstakesAutoDrawScheduler({ intervalMs: TEST_TUNING.checkEvery.fastMs, sweeps, now: () => new Date(),
      unitOfWork: passThroughUnitOfWork,
      contests: { findSweepstakesDueForDraw },
      jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart }), JobSchedule.SWEEPSTAKES_AUTO_DRAW),
      jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
    }));
    const before = Date.now();

    await scheduler.runSweep();

    const [now] = expectDefined(findSweepstakesDueForDraw.mock.calls[0]);
    expect(now.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('queues nothing when no Sweepstakes is due', async () => {
    const draws = autoDraws([], async () => ({ outcome: 'drawn', sportEvent: EVENT }));

    await draws.scheduler.runSweep();

    expect(draws.drawJobs()).toEqual([]);
  });
});

describe('the DRAW_SWEEPSTAKES job', () => {
  it('keeps a row for a contest it drew, counting one change, and resolves the event\'s SWEEPSTAKES_CANNOT_DRAW from an earlier sweep', async () => {
    const drawWhenDue = jest.fn(async () => ({ outcome: 'drawn' as const, sportEvent: EVENT }));
    const draws = autoDraws(['contest-1'], drawWhenDue);

    await draws.scheduler.runSweep();
    await draws.runJobs();

    expect(drawWhenDue).toHaveBeenCalledWith('contest-1');
    expect(draws.drawJobs()).toEqual([expect.objectContaining({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 1 })]);
    expect(draws.resolveOfEvent).toHaveBeenCalledWith({ kind: ProviderSyncFindingKind.SWEEPSTAKES_CANNOT_DRAW, sportLeagueId: 'pga-tour', sportEventId: 'masters-2027' });
  });

  it.each(['alreadyDrawn', 'closed', 'notDue', 'noEntries'] as const)('leaves no row when the contest was %s, since nothing happened', async (outcome) => {
    const draws = autoDraws(['contest-1'], async () => ({ outcome }));

    await draws.scheduler.runSweep();
    await draws.runJobs();

    expect(draws.drawJobs()).toEqual([]);
    expect(draws.raise).not.toHaveBeenCalled();
  });

  it('raises a SWEEPSTAKES_CANNOT_DRAW error for the event when the field cannot deal every entry, keeping the row held back with the contest in its result', async () => {
    const draws = autoDraws(['contest-1'], async () => ({ outcome: 'fieldTooSmall', sportEvent: EVENT, fieldSize: 4, entryCount: 3, picksPerEntry: 2 }));

    await draws.scheduler.runSweep();
    await draws.runJobs();

    expect(draws.raise).toHaveBeenCalledWith([{
      kind: ProviderSyncFindingKind.SWEEPSTAKES_CANNOT_DRAW,
      severity: ProviderSyncFindingSeverity.ERROR,
      sportLeagueId: 'pga-tour',
      sportEventId: 'masters-2027',
      providerId: null,
      providerValue: null,
      providerValueName: null,
    }]);
    expect(draws.drawJobs()).toEqual([expect.objectContaining({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 0, errorType: JobErrorType.CHECK_FAILED })]);
    expect(draws.drawJobs().map((row) => row.result)).toEqual([{ outcome: 'fieldTooSmall', contestId: 'contest-1', fieldSize: 4, entryCount: 3, picksPerEntry: 2 }]);
    expect(draws.resolveOfEvent).not.toHaveBeenCalled();
  });

  it('fails the job for good when the draw throws, leaving the retry to the next sweep', async () => {
    const draws = autoDraws(['contest-1'], async () => { throw new Error('database went away'); });

    await draws.scheduler.runSweep();
    await draws.runJobs();

    expect(draws.drawJobs()).toEqual([expect.objectContaining({ status: BackgroundJobStatus.FAILED })]);
  });
});
