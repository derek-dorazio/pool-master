/**
 * Runs a scheduler's sweep in a test without waiting on its timer (#3081). A scheduler takes the
 * factory that makes its sweep; this hands it the app's own (`lockedSweeps`, so the job lock and
 * the overlap guard still apply), keeps the sweep it made, and adds `runSweep` to the scheduler
 * for the test, since production code has no run method of its own.
 */
import { lockedSweeps, type Sweep, type SweepFactory } from '../../packages/core-api/src/core/locked-sweep';
import { calledVia, testJobStarts, viaSweep } from './in-memory-background-jobs';
import { TEST_TUNING } from './system-config';

export function runnableSweep<Scheduler extends object>(make: (sweeps: SweepFactory) => Scheduler): Scheduler & { runSweep(): Promise<void> } {
  let made: Sweep | undefined;
  const scheduler = make((options, work) => {
    made = lockedSweeps(testJobStarts, { recheckMs: TEST_TUNING.checkEvery.fastMs })(options, work);
    return made;
  });
  // A test that calls the scheduler's own method stands for its sweep, so it runs in a sweep's scope (#3414).
  return calledVia(Object.assign(scheduler, {
    runSweep: () => {
      if (made === undefined) throw new Error('The scheduler made no sweep');
      return made.run();
    },
  }), viaSweep);
}
