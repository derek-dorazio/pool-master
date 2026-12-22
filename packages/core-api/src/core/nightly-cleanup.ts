import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from './clock';
import type { JobLock } from './job-lock';
import { errorMessage } from './error-message';
import { writesCommitOneByOne } from './unit-of-work';

/**
 * The nightly cleanup (#1175): once a day, each step deletes the rows its retention period no
 * longer keeps, and the current-Season recompute (#2003) moves each sport league's current Season. Every server task runs this scheduler, and a run happens on one of them: the
 * task holding the cleanup's job lock (#1159).
 *
 * Steps belong to the module that owns their table, and the scheduler only sequences them. A
 * step that fails is logged and the others still run; whatever it left is deleted the next night.
 */
/** Each step's key in the run's summary line. */
export type NightlyCleanupStepName =
  | 'refreshTokens'
  | 'emailMessages'
  | 'syncRunDetails'
  | 'syncRuns'
  | 'providerDocuments'
  | 'syncFindings'
  | 'abandonedDraftContests'
  | 'backgroundJobs'
  | 'currentSeasons';

export interface NightlyCleanupStep {
  /** Names the step's count in the run's summary line. */
  readonly name: NightlyCleanupStepName;
  /**
   * Deletes what the step's retention period no longer keeps as of `now`, or for the current-Season
   * recompute moves what the day changed; resolves to how many rows.
   * Due: each step's retention cut-off (or the day it recomputes) as of `now`: what the nightly run clears or moves.
   */
  purge(now: Date): Promise<number>;
}

/** Rows each delete takes at most, so no single statement holds its locks for long. */
export const CLEANUP_BATCH_SIZE = 1000;

/**
 * Runs `deleteBatch` until a batch comes back short of `batchSize`; resolves to the rows deleted.
 * Each batch is its own statement, so a large backlog is deleted in many short ones.
 */
export async function deleteInBatches(
  deleteBatch: (limit: number) => Promise<number>,
  batchSize: number = CLEANUP_BATCH_SIZE,
): Promise<number> {
  let total = 0;
  for (;;) {
    const deleted = await deleteBatch(batchSize);
    total += deleted;
    if (deleted < batchSize) return total;
  }
}

/**
 * Runs `deletePage` from the first page to the last, each starting where the one before ended,
 * and resolves to the rows deleted. For a step whose pages can delete nothing (rows it keeps sit
 * among the rows it reads), so a short count cannot mark the end; the page's own `next` does.
 */
export async function deleteInPages<Cursor>(
  deletePage: (limit: number, after: Cursor | null) => Promise<{ deleted: number; next: Cursor | null }>,
  batchSize: number = CLEANUP_BATCH_SIZE,
): Promise<number> {
  let total = 0;
  let after: Cursor | null = null;
  do {
    const page: { deleted: number; next: Cursor | null } = await deletePage(batchSize, after);
    total += page.deleted;
    after = page.next;
  } while (after !== null);
  return total;
}

/**
 * Each batch a step deletes commits on its own (#3005: batches commit per batch), so a large
 * backlog never holds one transaction open; a step whose writes belong together opens its own.
 */
const BATCHES_COMMIT_ALONE = 'nightly cleanup: each batch delete is one statement and commits alone';

const TICK_MS = 15 * 60_000;
/** 08:00 UTC: 3 or 4 AM US Eastern, after the 3 AM overnight emails have queued. */
const RUN_HOUR_UTC = 8;
const LOCK_KEY = 'nightly-cleanup';

export interface NightlyCleanupSchedulerOptions {
  steps: readonly NightlyCleanupStep[];
  /** Keeps each night's run to one server task. */
  jobLock: JobLock;
  logger?: FastifyBaseLogger;
  now: Clock;
}

export class NightlyCleanupScheduler {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  /** The UTC date of the last run on this task, so a night's later ticks skip it. */
  private lastRunDay?: string;
  private readonly now: Clock;

  constructor(private readonly options: NightlyCleanupSchedulerOptions) {
    this.now = options.now;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
    this.timer.unref();
    this.options.logger?.info('Nightly cleanup scheduler started');
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /**
   * Runs the cleanup when the run hour has come, it has not run on this task today, and this task
   * holds the lock. A task that starts after the run hour waits for the next night: the
   * retention periods are months long, so a missed night only delays a day's deletes.
   */
  async tick(): Promise<void> {
    const now = this.now();
    if (now.getUTCHours() !== RUN_HOUR_UTC) return;
    const day = now.toISOString().slice(0, 10);
    if (this.lastRunDay === day || this.running) return;
    this.running = true;
    try {
      const ran = await this.options.jobLock.runExclusive(LOCK_KEY, () => this.run(now));
      if (ran) {
        this.lastRunDay = day;
      } else {
        this.options.logger?.debug('Skipped the nightly cleanup because another server task runs it');
      }
    } catch (error) {
      this.options.logger?.error({
        action: 'nightlyCleanup.failed',
        data: { error: errorMessage(error) },
      }, 'Nightly cleanup failed');
    } finally {
      this.running = false;
    }
  }

  /** One run of every step, logging one summary line with each step's count. */
  async run(now: Date): Promise<void> {
    const deleted: Partial<Record<NightlyCleanupStepName, number>> = {};
    const failed: NightlyCleanupStepName[] = [];
    for (const step of this.options.steps) {
      try {
        deleted[step.name] = await writesCommitOneByOne(BATCHES_COMMIT_ALONE, () => step.purge(now));
      } catch (error) {
        failed.push(step.name);
        this.options.logger?.error({
          action: 'nightlyCleanup.stepFailed',
          data: { step: step.name, error: errorMessage(error) },
        }, 'A nightly cleanup step failed; the next night tries again');
      }
    }
    this.options.logger?.info({
      action: 'nightlyCleanup.completed',
      data: { deleted, failed },
    }, 'Nightly cleanup completed');
  }
}
