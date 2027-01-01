/**
 * The automatic draw as the app runs it (#4560): one sweep queues a DRAW_CONTEST job per contest
 * due its draw, whatever its type, and a runner draws each through its type's own draw. What each
 * draw does is its service's (`selection-service.test.ts`, `squares.test.ts`) and which contests
 * are due is the repository's; here, what the sweep queues, which draw a contest gets and what each
 * outcome leaves on the job.
 */
import {
  BackgroundJobStatus, BackgroundJobType, ContestType, JobErrorType, JobSchedule, JobStartedAs, ProviderSyncFindingKind, ProviderSyncFindingSeverity,
  type ContestRow,
} from '@poolmaster/shared/domain';
import type { SportEventRow } from '@poolmaster/shared/db';
import { JobLockKey } from '../../../packages/core-api/src/core/job-lock';
import { firstRunAfterMsOf } from '../../../packages/core-api/src/core/first-run-offset';
import { BackgroundJobQueue, BackgroundJobRunner } from '../../../packages/core-api/src/modules/background-jobs';
import { ContestAutoDrawScheduler } from '../../../packages/core-api/src/modules/selections/contest-auto-draw-scheduler';
import { DrawContestJobPayloadSchema } from '../../../packages/core-api/src/modules/selections/draw-contest-job';
import { drawContestJobHandler } from '../../../packages/core-api/src/modules/selections/draw-contest-job-handler';
import { squaresAutomaticDraw } from '../../../packages/core-api/src/modules/selections/squares-automatic-draw';
import { sweepstakesAutomaticDraw } from '../../../packages/core-api/src/modules/selections/sweepstakes-automatic-draw';
import type { SweepstakesAutoDrawOutcome } from '../../../packages/core-api/src/modules/selections/service';
import type { SquaresAutoDrawOutcome } from '../../../packages/core-api/src/modules/selections/squares-service';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { withTypeDefinition } from '../../support/contest-type-definitions';
import { callsLogging, fakeLogger } from '../../support/fake-logger';
import { inMemoryBackgroundJobs, jobHandlers, testCurrentJobStart, testJobStarts } from '../../support/in-memory-background-jobs';
import { scheduleDoorOf } from '../../support/job-schedule-doors';
import { runnableSweep } from '../../support/runnable-sweep';
import { TEST_JOB_RUNNER_TUNING, TEST_TUNING } from '../../support/system-config';
import { passThroughUnitOfWork } from '../../support/unit-of-work';

const NOW = new Date('2027-04-08T11:00:00.000Z');
const EVENT = { id: 'masters-2027', sportLeagueId: 'pga-tour' } as SportEventRow;
const INTERVAL_MS = TEST_TUNING.checkEvery.fastMs;

/** Two drawn contests, and one of a type the app draws nothing for. */
const BOARD = 'board';
const SWEEPSTAKES = 'sweepstakes';
const PICK_EM = 'pick-em';
const TYPES: ReadonlyMap<string, ContestType> = new Map([[BOARD, ContestType.SQUARES], [SWEEPSTAKES, ContestType.RANDOM_DRAW], [PICK_EM, ContestType.PICK_EM]]);

interface DrawDoubles {
  due?: string[];
  squares?: (contestId: string) => Promise<SquaresAutoDrawOutcome>;
  sweepstakes?: (contestId: string) => Promise<SweepstakesAutoDrawOutcome>;
  now?: () => Date;
  holdsLock?: boolean;
}

function autoDraws({ due = [], squares = async () => 'drawn', sweepstakes = async () => ({ outcome: 'drawn', sportEvent: EVENT }), now = () => NOW, holdsLock = true }: DrawDoubles) {
  const jobRows = inMemoryBackgroundJobs();
  const findDueForDraw = jest.fn().mockImplementation(async () => due);
  const findDueForDrawById = jest.fn(async (id: string) => {
    const contestType = TYPES.get(id);
    return contestType === undefined ? null : withTypeDefinition({ id, contestType } as ContestRow);
  });
  const raise = jest.fn().mockResolvedValue(undefined);
  const resolveOfEvent = jest.fn().mockResolvedValue(0);
  const drawBoard = jest.fn(squares);
  const dealSweepstakes = jest.fn(sweepstakes);
  const logger = fakeLogger();
  const scheduler = runnableSweep((sweeps) => new ContestAutoDrawScheduler({
    intervalMs: INTERVAL_MS, sweeps, unitOfWork: passThroughUnitOfWork, contests: { findDueForDraw }, now, logger,
    jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }), JobSchedule.CONTEST_AUTO_DRAW),
    jobLock: { runExclusive: async (_key, work) => { if (holdsLock) await work(); return holdsLock; } },
  }));
  const handler = drawContestJobHandler({ findDueForDrawById }, {
    [ContestType.SQUARES]: squaresAutomaticDraw({ drawWhenDue: drawBoard }, logger),
    [ContestType.RANDOM_DRAW]: sweepstakesAutomaticDraw({ drawWhenDue: dealSweepstakes }, { raise, resolveOfEvent }, logger),
  }, now);
  const runner = new BackgroundJobRunner({
    backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: () => new Date(), unitOfWork: passThroughUnitOfWork,
    jobs: jobRows, handlers: jobHandlers({ DRAW_CONTEST: handler }), logger: fakeLogger(),
  });
  const drawJobs = () => jobRows.rows.filter((row) => row.type === BackgroundJobType.DRAW_CONTEST);
  return { scheduler, findDueForDraw, findDueForDrawById, raise, resolveOfEvent, drawBoard, dealSweepstakes, logger, drawJobs, runJobs: () => runner.drain() };
}

describe('ContestAutoDrawScheduler', () => {
  it('asks by the clock which contests are due their draw, and queues one job for each whatever its type, none more while they wait', async () => {
    const draws = autoDraws({ due: [BOARD, SWEEPSTAKES] });

    await draws.scheduler.runSweep();
    await draws.scheduler.runSweep();

    expect(draws.findDueForDraw).toHaveBeenCalledWith(NOW);
    expect(draws.drawJobs().map((row) => row.payload)).toEqual([{ contestId: BOARD }, { contestId: SWEEPSTAKES }]);
  });

  it('queues nothing when no contest is due', async () => {
    const draws = autoDraws({ due: [] });

    await draws.scheduler.runSweep();

    expect(draws.drawJobs()).toEqual([]);
  });

  it('draws a contest whose draw throws on a later sweep, and holds up no other contest meanwhile', async () => {
    let fails = true;
    const draws = autoDraws({
      due: [BOARD, SWEEPSTAKES],
      squares: async () => { if (fails) throw new Error('database went away'); return 'drawn'; },
    });
    const boardJobs = () => draws.drawJobs().filter((job) => DrawContestJobPayloadSchema.parse(job.payload).contestId === BOARD);

    await draws.scheduler.runSweep();
    await draws.runJobs();

    // The sweep is the retry: the failed job is not tried again by the runner.
    expect(boardJobs()).toEqual([expect.objectContaining({ status: BackgroundJobStatus.FAILED, attempts: 1, lastError: 'The draw failed: database went away' })]);
    expect(draws.dealSweepstakes).toHaveBeenCalledTimes(1);
    expect(draws.drawJobs().filter((job) => job.status === BackgroundJobStatus.SUCCEEDED)).toHaveLength(1);

    fails = false;
    await draws.scheduler.runSweep();
    await draws.runJobs();

    expect(boardJobs().map((job) => job.status)).toEqual([BackgroundJobStatus.FAILED, BackgroundJobStatus.SUCCEEDED]);
  });

  it('sweeps on its timer once started, and stops sweeping once stopped', async () => {
    jest.useFakeTimers({ now: NOW });
    try {
      const draws = autoDraws({ due: [BOARD], now: () => new Date() });

      draws.scheduler.start();
      expect(draws.logger.info).toHaveBeenCalledWith('Automatic draw scheduler started');
      await jest.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(draws.findDueForDraw).toHaveBeenCalledWith(new Date(NOW.getTime() + firstRunAfterMsOf(JobLockKey.CONTEST_AUTO_DRAW, INTERVAL_MS)));
      expect(draws.drawJobs()).toHaveLength(1);

      draws.scheduler.stop();
      const sweeps = draws.findDueForDraw.mock.calls.length;
      await jest.advanceTimersByTimeAsync(5 * INTERVAL_MS);
      expect(draws.findDueForDraw).toHaveBeenCalledTimes(sweeps);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reads and queues nothing on a server task that does not hold the sweep\'s lock', async () => {
    const draws = autoDraws({ due: [BOARD], holdsLock: false });

    await draws.scheduler.runSweep();

    expect(draws.findDueForDraw).not.toHaveBeenCalled();
    expect(draws.drawJobs()).toEqual([]);
  });
});

/** One sweep and the jobs it queued, for one due contest. */
async function drawOnce(contestId: string, doubles: DrawDoubles = {}) {
  const draws = autoDraws({ ...doubles, due: [contestId] });
  await draws.scheduler.runSweep();
  await draws.runJobs();
  return draws;
}

describe('the DRAW_CONTEST job', () => {
  it('draws a squares board by the squares draw alone, and a Sweepstakes by the Sweepstakes draw alone', async () => {
    const board = await drawOnce(BOARD);
    expect(board.findDueForDrawById).toHaveBeenCalledWith(BOARD, NOW);
    expect(board.drawBoard).toHaveBeenCalledWith(BOARD);
    expect(board.dealSweepstakes).not.toHaveBeenCalled();

    const sweepstakes = await drawOnce(SWEEPSTAKES);
    expect(sweepstakes.dealSweepstakes).toHaveBeenCalledWith(SWEEPSTAKES);
    expect(sweepstakes.drawBoard).not.toHaveBeenCalled();
  });

  it.each([['no longer due, or deleted, since the sweep', 'gone'], ['of a type the app does not draw', PICK_EM]])('draws nothing and leaves no row for a contest %s', async (_when, contestId) => {
    const draws = await drawOnce(contestId);

    expect(draws.drawBoard).not.toHaveBeenCalled();
    expect(draws.dealSweepstakes).not.toHaveBeenCalled();
    expect(draws.drawJobs()).toEqual([]);
  });
});

describe('a squares board\'s automatic draw', () => {
  it('keeps a row counting one change for a board it drew', async () => {
    const draws = await drawOnce(BOARD);

    expect(draws.drawJobs()).toEqual([expect.objectContaining({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 1, result: { outcome: 'drawn' } })]);
  });

  it.each(['alreadyDrawn', 'notDue'] as const)('leaves no row when the board was %s, since nothing happened', async (outcome) => {
    const draws = await drawOnce(BOARD, { squares: async () => outcome });

    expect(draws.drawJobs()).toEqual([]);
  });

  it('keeps a held-back row for a board whose draw closed between the sweep and its job, and logs that it has no numbers', async () => {
    const draws = await drawOnce(BOARD, { squares: async () => 'closed' });

    expect(draws.drawJobs()).toEqual([expect.objectContaining({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 0, errorType: JobErrorType.CHECK_FAILED, result: { outcome: 'closed' } })]);
    expect(callsLogging(draws.logger.warn, 'squares.autoDraw.closed')).toHaveLength(1);
  });
});

describe('a Sweepstakes\' automatic draw', () => {
  it('keeps a row for a contest it drew, counting one change, and resolves the event\'s SWEEPSTAKES_CANNOT_DRAW from an earlier sweep', async () => {
    const draws = await drawOnce(SWEEPSTAKES);

    expect(draws.drawJobs()).toEqual([expect.objectContaining({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 1 })]);
    expect(draws.resolveOfEvent).toHaveBeenCalledWith({ kind: ProviderSyncFindingKind.SWEEPSTAKES_CANNOT_DRAW, sportLeagueId: 'pga-tour', sportEventId: 'masters-2027' });
  });

  it.each(['alreadyDrawn', 'closed', 'notDue', 'noEntries'] as const)('leaves no row when the contest was %s, since nothing happened', async (outcome) => {
    const draws = await drawOnce(SWEEPSTAKES, { sweepstakes: async () => ({ outcome }) });

    expect(draws.drawJobs()).toEqual([]);
    expect(draws.raise).not.toHaveBeenCalled();
  });

  it('raises a SWEEPSTAKES_CANNOT_DRAW error for the event when the field cannot deal every entry, keeping the row held back with the contest in its result', async () => {
    const draws = await drawOnce(SWEEPSTAKES, { sweepstakes: async () => ({ outcome: 'fieldTooSmall', sportEvent: EVENT, fieldSize: 4, entryCount: 3, picksPerEntry: 2 }) });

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
    expect(draws.drawJobs().map((row) => row.result)).toEqual([{ outcome: 'fieldTooSmall', contestId: SWEEPSTAKES, fieldSize: 4, entryCount: 3, picksPerEntry: 2 }]);
    expect(draws.resolveOfEvent).not.toHaveBeenCalled();
  });
});
