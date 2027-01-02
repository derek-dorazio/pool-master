import { type ProviderCode,
  IngestionJobStatus,
  type ProviderSyncRunOutcome,
  type ProviderSyncRunOutcomeCode,
  ProviderSyncFindingKind,
  ProviderSyncKind,
  ProviderSyncRunStatus,
  type JobTrigger,
  type BackgroundJobRequest,
  type ProviderSyncRun,
  ITEM_ERRORS_KEPT,
  ITEM_ERROR_TEXT_KEPT,
  ItemsEnd,
  SyncWriteDisposition,
  endOfItems,
  keptItemErrors,
  type ItemCounts,
  type BackgroundJobItemsAnswer,
  SYNC_RUN_COMPLETE,
  SYNC_RUN_COMPLETE_WITH_ITEM_ERRORS,
  SYNC_RUN_DEFER,
  SYNC_RUN_FAIL,
  SYNC_RUN_PROGRESS,
  SYNC_RUN_START } from '@poolmaster/shared/domain';
import type { Clock } from '../../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { ProviderSyncRunCreate, ProviderSyncRunRepository, ProviderSyncRunMoveWrite, ProviderSyncRunOfJob, SyncWriteDispositionDefinitionReader, UnitOfWork } from '@poolmaster/shared/db';
import { keepWhateverTheOutcome } from '../../../core/unit-of-work';
import type { IngestionJobRecord } from '../core/event-feed-sync';
import type { NormalizedSyncRequest } from '../core/sync-orchestrator';
import { syncChangedRows, syncWriteStats, type FailedSyncRow, type SyncWriteDetailRow, type SyncWriteDiagnostics } from '../core/sync-write-diagnostics';
import type { ProviderSyncFindingService } from '../findings/provider-sync-finding-service';
import { jobDeferredUntilOf } from '../../background-jobs/job-error-type';

/**
 * A feed's run whose outcome could not be written, so it is still IN_PROGRESS (#1445): unlike a
 * feed failure the ledger recorded, this one the run's job must fail on, so its retry marks the
 * run interrupted.
 */
class SyncRunOutcomeUnrecordedError extends Error {
  constructor(readonly syncRunId: string, cause: unknown) {
    super(`The outcome of sync run ${syncRunId} could not be recorded`, { cause });
    this.name = 'SyncRunOutcomeUnrecordedError';
  }
}

/**
 * A run a try was about to start that another writer already moved (#3160): the interrupted-run
 * sweep failed it, or another try started it. The try ends here rather than sync against a run
 * that is not its own any more; the job's retry starts a run of its own.
 */
class SyncRunAlreadyMovedError extends Error {
  constructor(readonly syncRunId: string) {
    super(`Sync run ${syncRunId} was moved by another writer before this try could start it`);
    this.name = 'SyncRunAlreadyMovedError';
  }
}

/** The error a run interrupted by its job stopping records (#1828); its outcome code says the same to the web. */
const INTERRUPTED_MESSAGE = 'Interrupted: an earlier try of this sync stopped before it finished';

/** What a job's try names of the run it starts (#2617): its job, attempt and status come from the ledger. */
export type JobRunStart = Pick<ProviderSyncRunCreate, 'providerCode' | 'kind' | 'trigger' | 'sportLeagueId' | 'sportEventId'>;

/** A run a job's try started, and when. */
export interface StartedRun {
  run: ProviderSyncRunOfJob;
  startedAt: Date;
}

/** What a failed run keeps: its counts so far, its details, and the failure's own code where it has one. */
export interface RunFailure {
  stats?: Record<string, number>;
  details?: Record<string, unknown>;
  errorCode?: string;
  /** How many errors the run hit: its items, when it failed because not one was done (#4476). One when omitted: the run's own error. */
  errorCount?: number;
}

/**
 * A run some of whose items failed (#4476): what it wrote, its items (how many were done, and each
 * that was not), and the error its first failed item failed of, which is what the run failed of
 * when not one item was done.
 */
export interface SyncWriteWithItemErrors {
  stats: Record<string, number>;
  writeDiagnostics: SyncWriteDiagnostics;
  details?: Record<string, unknown>;
  items: BackgroundJobItemsAnswer;
  cause: unknown;
  /** The failure's own code where it has one, kept on a run that ends FAILED. */
  errorCode?: string;
}

/**
 * A completed run of a sync that writes rows itself (#3283): its outcome code, its counts that are
 * not row changes (what it listed, what it left out), and the rows it read.
 */
export interface CompletedSyncWrite {
  outcomeCode: ProviderSyncRunOutcomeCode | null;
  stats: Record<string, number>;
  /** The rows it read: what it did with each it used, and a FAILED row for each it could not. */
  writeDiagnostics: SyncWriteDiagnostics;
  /**
   * How many of the provider's rows passed their checks and went to the write, whatever came of
   * them: one left out on purpose (nothing of ours holds it, its year is closed) was used. With the
   * FAILED rows it decides how the run ends.
   */
  usedRows: number;
  details?: Record<string, unknown>;
}

/** The counts of a run that read no row: a read the provider failed. */
const NO_ROWS: ItemCounts = { done: 0, failed: 0 };

const NO_OUTCOME: ProviderSyncRunOutcome = { outcomeCode: null, errorMessage: null, stats: {}, changedCount: null, errorCount: 0 };

/**
 * The one writer of sync run records (#2617): a run's start, progress, outcome, stats and
 * diagnostics, for every sync kind (an event's field and scores, a league's events, roster and
 * box scores). Each sync supplies only its work and its counts.
 *
 * A try the provider turned away for now (a `ProviderRateLimitedError`, league model 1c) is a
 * deferral, not a failure: its run goes back to SUBMITTED, so the job's next try runs it, and no
 * SYNC_FAILED opens, since PROVIDER_RATE_LIMITED owns that case.
 */
export class ProviderSyncRunLedger {
  /**
   * `findings` takes each completed run's check of its event (#1999): a field with no
   * participants, or a scores sync with no updates; and every run's outcome (#2092): a FAILED
   * run opens its SYNC_FAILED finding, one that completed with item errors its SYNC_ROWS_FAILED
   * finding (#4494), and a COMPLETED one resolves both. `dispositions` says which change rows count
   * as failed.
   */
  constructor(
    private readonly syncRuns: Pick<ProviderSyncRunRepository, 'create' | 'createWithJob' | 'failInterrupted' | 'findByBackgroundJobIds' | 'findInProgressOfJob' | 'findManyByIds' | 'findSubmittedOfJob' | 'move'>,
    private readonly dispositions: Pick<SyncWriteDispositionDefinitionReader, 'definitionOf'>,
    private readonly now: Clock,
    private readonly logger?: FastifyBaseLogger,
    private readonly findings?: Pick<ProviderSyncFindingService, 'checkEvent' | 'checkRunOutcome'>,
  ) {}

  /**
   * Starts a job's run of one kind, IN_PROGRESS: the run an earlier try of the job left SUBMITTED
   * when the provider turned it away, or a new one. A deferred try does not count as an attempt,
   * so the job's runs are read on every try. `startedAt` is the sync's own clock where it keeps one
   * (a sync that resolves what it did not see again since it started, #2537).
   */
  async startRunOfJob(start: JobRunStart, job: { jobId: string; startedAt?: Date }, progress: ProviderSyncRunOutcome = NO_OUTCOME): Promise<StartedRun> {
    const startedAt = job.startedAt ?? this.now();
    const deferred = await this.submittedRunOfJob(job.jobId, start.kind);
    if (deferred !== null) {
      if (!await this.moveRun(deferred, { move: SYNC_RUN_START, startedAt, completedAt: null, ...progress })) throw new SyncRunAlreadyMovedError(deferred.id);
      return { run: { ...deferred, status: ProviderSyncRunStatus.IN_PROGRESS, startedAt }, startedAt };
    }
    const run = await this.syncRuns.create({
      ...start,
      backgroundJobId: job.jobId,
      status: ProviderSyncRunStatus.IN_PROGRESS,
      startedAt,
      completedAt: null,
      ...progress,
      createdAt: startedAt,
    });
    return { run, startedAt };
  }

  /** The job's SUBMITTED run of the kind, if any: one a deferred try left for the next (#2617). */
  async submittedRunOfJob(jobId: string, kind: ProviderSyncKind): Promise<ProviderSyncRunOfJob | null> {
    return this.syncRuns.findSubmittedOfJob(jobId, kind);
  }

  /** A run's counts while it is still in progress. */
  async recordProgress(run: ProviderSyncRunOfJob, progress: ProviderSyncRunOutcome): Promise<void> {
    await this.moveRun(run, { move: SYNC_RUN_PROGRESS, ...progress });
  }

  /**
   * A run that finished its write, ended by its provider rows through the one rule (`endOfItems`,
   * #4494): COMPLETED when it set none aside, COMPLETED_WITH_ITEM_ERRORS when it used some and set
   * some aside, and FAILED when not one could be used. Answers the counts, so the run's job ends the
   * same way. A run another writer already ended (the interrupted-run sweep failed it) keeps that
   * outcome, and its findings are left as that outcome set them.
   */
  async completeRun(run: ProviderSyncRunOfJob, startedAt: Date, outcome: CompletedSyncWrite): Promise<ItemCounts> {
    const { stats, writeDiagnostics } = outcome;
    // What it wrote is its rows (#3283): its changed count and write stats are read off them, as a feed run's are.
    const { rows } = await this.endByRows(run, startedAt, { ...outcome, stats: { ...stats, ...syncWriteStats(writeDiagnostics) } });
    return rows;
  }

  /**
   * Ends a run by its provider rows: how many were used, and its FAILED change rows, which are the
   * one count of what it set aside. Answers both, and how the run ended: null when another writer
   * had moved it first.
   */
  private async endByRows(run: ProviderSyncRunOfJob, startedAt: Date, ended: CompletedSyncWrite): Promise<{ rows: ItemCounts; end: ItemsEnd | null }> {
    const { writeDiagnostics, usedRows, outcomeCode, stats, details } = ended;
    const failedRows = this.failedRowsIn(writeDiagnostics);
    const rows = { done: usedRows, failed: failedRows.length };
    const end = endOfItems(rows);
    const kept = { ...details, writeDiagnostics: keepChangedRows(writeDiagnostics) };
    if (end === ItemsEnd.FAILED) {
      const first = failedRows.slice(0, 1).map((row) => `, the first: ${row.error}`).join('');
      const moved = await this.failRun(run, startedAt, new Error(`Not one of the ${rows.failed} rows the provider sent could be used${first}`), { stats, details: kept, errorCount: rows.failed });
      return { rows, end: moved ? end : null };
    }
    const moved = await this.moveToCompleted(run, end, { startedAt, outcomeCode, stats, changedCount: syncChangedRows(writeDiagnostics), errorCount: rows.failed, details: kept });
    return { rows, end: moved ? end : null };
  }

  /** What a run could not use of what the provider sent: its FAILED change rows. */
  private failedRowsIn({ rows }: SyncWriteDiagnostics): FailedSyncRow[] {
    return rows.filter((row): row is FailedSyncRow => this.dispositions.definitionOf(row.disposition).isFailedRow);
  }

  /** The move of a run whose work finished, with or without item errors, and the check of its outcome. Answers whether it moved. */
  private async moveToCompleted(
    run: ProviderSyncRunOfJob,
    end: typeof ItemsEnd.COMPLETED | typeof ItemsEnd.COMPLETED_WITH_ITEM_ERRORS,
    ended: { startedAt: Date; outcomeCode: ProviderSyncRunOutcomeCode | null; stats: Record<string, number>; changedCount: number; errorCount: number; details: Record<string, unknown> },
  ): Promise<boolean> {
    const withItemErrors = end === ItemsEnd.COMPLETED_WITH_ITEM_ERRORS;
    const moved = await this.moveRun(run, { move: withItemErrors ? SYNC_RUN_COMPLETE_WITH_ITEM_ERRORS : SYNC_RUN_COMPLETE, completedAt: this.now(), errorMessage: null, ...ended });
    if (!moved) return false;
    if (withItemErrors) {
      this.logger?.warn(
        { action: 'ingestion.syncRun.completedWithItemErrors', data: { syncRunId: run.id, providerId: run.providerId, kind: run.kind, itemErrorCount: ended.errorCount } },
        'A sync run completed with item errors',
      );
    }
    await this.findings?.checkRunOutcome(run, withItemErrors ? ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS : ProviderSyncRunStatus.COMPLETED, ended.errorCount);
    return true;
  }

  /**
   * A run in parts that finished with items failed (#4476), ended by the same rule, which the job
   * runner applies to the run's job too. Some done and some failed is COMPLETED_WITH_ITEM_ERRORS:
   * what it wrote is kept, `errorCount` is how many items failed and how many provider rows the
   * items done could not read, and the failed items are in its details (capped; the count carries
   * the rest). Not one done is FAILED, as `failRun` fails a run,
   * of the first failed item's error. Answers the end, so the run's job reports the same one.
   */
  async endRunWithItemErrors(run: ProviderSyncRunOfJob, startedAt: Date, write: SyncWriteWithItemErrors): Promise<ItemsEnd> {
    const { writeDiagnostics, items } = write;
    const end = endOfItems({ done: items.done, failed: items.failed.length });
    const stats = { ...write.stats, ...syncWriteStats(writeDiagnostics) };
    // A provider row a part that did run could not read is an item error of the run too (#4602).
    const errorCount = items.failed.length + this.failedRowsIn(writeDiagnostics).length;
    const details = { ...write.details, ...(items.failed.length > 0 && keptItemErrors(items.failed)) };
    if (end === ItemsEnd.FAILED) {
      await this.failRun(run, startedAt, write.cause, { stats, details, errorCount, ...(write.errorCode !== undefined && { errorCode: write.errorCode }) });
      return end;
    }
    await this.moveToCompleted(run, end, {
      startedAt, outcomeCode: null, stats, changedCount: syncChangedRows(writeDiagnostics), errorCount,
      details: { ...details, writeDiagnostics: keepChangedRows(writeDiagnostics) },
    });
    return end;
  }

  /**
   * Moves a run by its declared move, guarded by the statuses the move starts from (#3160).
   * Answers false, and logs it, when another writer moved the run first: the caller then skips
   * what follows the move, as the job runner does for a lost claim.
   */
  private async moveRun(run: Pick<ProviderSyncRunOfJob, 'id' | 'kind' | 'providerId'>, update: ProviderSyncRunMoveWrite): Promise<boolean> {
    const moved = await this.syncRuns.move(run.id, update);
    if (!moved) {
      this.logger?.warn(
        { action: 'ingestion.syncRun.alreadyMoved', data: { syncRunId: run.id, kind: run.kind, providerId: run.providerId, from: update.move.from, to: update.move.to } },
        'A sync run was already moved by another writer; this move is skipped',
      );
    }
    return moved;
  }

  /**
   * A try of the run that ended in `error`. One the provider turned away for now goes back to
   * SUBMITTED for the job's next try, with no finding; any other is FAILED, keeping what it
   * counted, and opens its SYNC_FAILED finding. A run whose outcome cannot be written is left as it
   * was, and `SyncRunOutcomeUnrecordedError` says so (#1445), so the job fails and its retry marks it.
   * A run another writer already ended keeps that outcome, and its finding is left as it was.
   * Answers whether it marked the run FAILED.
   */
  async failRun(run: ProviderSyncRunOfJob, startedAt: Date | null, error: unknown, failure: RunFailure = {}): Promise<boolean> {
    if (jobDeferredUntilOf(error) !== null) {
      try {
        await this.deferRun(run, error);
      } catch (recordError) {
        throw new SyncRunOutcomeUnrecordedError(run.id, recordError);
      }
      return false;
    }
    let moved: boolean;
    try {
      moved = await this.moveRun(run, {
        move: SYNC_RUN_FAIL,
        startedAt,
        completedAt: this.now(),
        outcomeCode: null,
        errorMessage: errorMessageOf(error),
        stats: failure.stats ?? run.stats,
        changedCount: null,
        errorCount: failure.errorCount ?? 1,
        details: {
          ...failure.details,
          failurePayload: { error: { ...toJsonSafeErrorPayload(error), ...(failure.errorCode !== undefined && { code: failure.errorCode }) } },
        },
      });
    } catch (recordError) {
      throw new SyncRunOutcomeUnrecordedError(run.id, recordError);
    }
    if (!moved) return false;
    this.logger?.error(
      { syncRunId: run.id, providerId: run.providerId, sport: run.sport, kind: run.kind, error: toJsonSafeErrorPayload(error) },
      'Provider sync feed run failed unexpectedly.',
    );
    await this.findings?.checkRunOutcome(run, ProviderSyncRunStatus.FAILED);
    return true;
  }

  /** Puts a run the provider turned away back to SUBMITTED, as it was before the try began. */
  private async deferRun(run: ProviderSyncRunOfJob, error: unknown): Promise<void> {
    if (!await this.moveRun(run, { move: SYNC_RUN_DEFER, startedAt: null, completedAt: null, ...NO_OUTCOME })) return;
    this.logger?.info(
      { action: 'ingestion.syncRun.deferred', data: { syncRunId: run.id, providerId: run.providerId, kind: run.kind, deferUntil: jobDeferredUntilOf(error)?.toISOString() ?? null } },
      'The provider turned a sync run away for now; it waits for its job\'s next try',
    );
  }

  /**
   * Records a run waiting to start for each sync kind a job was asked for, so Activity shows it
   * before the provider is read.
   * Don't use for: a run whose job is not queued yet. Use `createSubmissionsWithJob`.
   */
  async createSubmissions(input: SubmissionInput): Promise<ProviderSyncRun[]> {
    const runs = submissionRuns(input);
    return Promise.all(
      // poolmaster-allow-query-in-loop: one run per requested feed, a handful per sync request
      runs.map((run) => this.syncRuns.create(run)),
    );
  }

  /**
   * `createSubmissions`, with the job that will run them written in the same transaction
   * (#1441): neither is written without the other. `job` names the runs as written.
   * Don't use for: a job already running. Use `createSubmissions`.
   */
  async createSubmissionsWithJob(
    input: SubmissionInput & { job: (runs: ProviderSyncRun[]) => BackgroundJobRequest },
  ): Promise<ProviderSyncRun[]> {
    return this.syncRuns.createWithJob(submissionRuns(input), input.job);
  }

  /**
   * Starts a submitted run's feed: SUBMITTED to IN_PROGRESS, naming the job that picked it up
   * (`backgroundJobId`; for a run submitted before its job, an admin's sync, #1819, so Activity
   * opens its runs). Answers when it started. A run another writer moved first is not started
   * (`SyncRunAlreadyMovedError`).
   */
  async startFeedRun(syncRun: ProviderSyncRunOfJob, options: { backgroundJobId?: string } = {}): Promise<Date> {
    const startedAt = this.now();
    const started = await this.moveRun(syncRun, {
      move: SYNC_RUN_START,
      startedAt,
      completedAt: null,
      outcomeCode: null,
      errorMessage: null,
      stats: {},
      changedCount: null,
      errorCount: 0,
      details: { providerPayload: uncapturedProviderPayload(syncRun.kind) },
      ...(options.backgroundJobId !== undefined && { backgroundJobId: options.backgroundJobId }),
    });
    if (!started) throw new SyncRunAlreadyMovedError(syncRun.id);
    this.logger?.debug({
      syncRunId: syncRun.id,
      providerId: syncRun.providerId,
      sport: syncRun.sport,
      kind: syncRun.kind,
      startedAt: startedAt.toISOString(),
    }, 'Provider sync feed run started');
    return startedAt;
  }

  /**
   * Records what a started run's feed did: ended by its provider rows, as `completeRun` ends a run,
   * or FAILED where the feed's own record says so, then the run's findings (its outcome, and its
   * event's check when it finished). A run another writer ended while the feed ran keeps that
   * outcome, with no finding checked. A record that cannot be written throws: its caller fails the
   * run, after its unit of work has rolled back where it wrote in one. Answers the rows it used and
   * could not, so the run's job ends the same way.
   */
  async recordFeedRun(syncRun: ProviderSyncRunOfJob, startedAt: Date, job: IngestionJobRecord): Promise<ItemCounts> {
    const details = {
      providerPayload: job.providerPayload ?? uncapturedProviderPayload(syncRun.kind),
      jobPayload: toSerializableJob(job),
    };
    const logEntry = { syncRunId: syncRun.id, providerId: syncRun.providerId, sport: syncRun.sport, kind: syncRun.kind, job: toSerializableJob(job) };
    if (job.status === IngestionJobStatus.FAILED) {
      const recorded = await this.moveRun(syncRun, {
        move: SYNC_RUN_FAIL,
        startedAt,
        completedAt: this.now(),
        outcomeCode: null,
        errorMessage: job.errorLog[0]?.error ?? 'Unknown ingestion failure',
        stats: job.stats ?? {},
        changedCount: null,
        errorCount: Math.max(job.errors, 1),
        // A failed run's rows are not a write set anyone can trust (see `failFeedRun`).
        details,
      });
      if (recorded) {
        this.logger?.error(logEntry, 'Provider sync feed run failed.');
        await this.findings?.checkRunOutcome(syncRun, ProviderSyncRunStatus.FAILED);
      }
      return NO_ROWS;
    }
    const { rows, end } = await this.endByRows(syncRun, startedAt, { outcomeCode: null, stats: job.stats ?? {}, writeDiagnostics: job.writeDiagnostics, usedRows: job.usedRows, details });
    // A feed none of whose rows could be used says nothing of whether the event has a field or scores.
    if (end !== null && end !== ItemsEnd.FAILED) {
      this.logger?.info(logEntry, 'Provider sync feed run completed.');
      await this.checkEvent(syncRun, job);
    }
    return rows;
  }

  /**
   * A started feed run whose feed threw. A failed execution has no trustworthy completed write
   * set: `writeDiagnostics` is kept for rows a completed persistence step compared and returned.
   */
  async failFeedRun(syncRun: ProviderSyncRunOfJob, startedAt: Date, error: unknown): Promise<void> {
    await this.failRun(syncRun, startedAt, error, { details: { providerPayload: uncapturedProviderPayload(syncRun.kind) } });
  }

  /**
   * A completed run's check of its event (#1999): the problem its kind looks for (a field with
   * no participants, a scores sync with no updates) is resolved when the run did not warn of it,
   * and raised when it did if its kind's run raises it. A run with no event or league of ours
   * checks nothing.
   */
  private async checkEvent(syncRun: ProviderSyncRunOfJob, job: IngestionJobRecord): Promise<void> {
    const check = EVENT_CHECK_OF_SYNC_KIND[syncRun.kind];
    if (this.findings === undefined || check === undefined || syncRun.sportLeagueId === null || syncRun.sportEventId === null) return;
    const { kind } = check;
    const found = job.warnings.some((warning) => warning.code === kind);
    if (found && !check.raisedByRun) return;
    // The run's outcome is already recorded: a findings write that fails is logged, never thrown,
    // so it cannot fail a run that succeeded (as the score publisher's, #2068).
    try {
      await this.findings.checkEvent({
        kind,
        sportLeagueId: syncRun.sportLeagueId,
        sportEventId: syncRun.sportEventId,
        provider: { id: syncRun.providerId, code: syncRun.providerCode },
        found,
      });
    } catch (error) {
      this.logger?.error(
        { action: 'ingestion.syncFinding.checkFailed', data: { syncRunId: syncRun.id, kind, sportEventId: syncRun.sportEventId }, err: error },
        'Could not check the sync run\'s event for findings',
      );
    }
  }

  /**
   * Fails the runs an earlier try of a job left IN_PROGRESS (#1828), before its retry runs again.
   * A SUBMITTED run is left: the retry runs it. Answers how many runs it failed.
   */
  async failInterruptedRunsOfJob(jobId: string): Promise<number> {
    return this.failInterruptedRuns(await this.syncRuns.findInProgressOfJob(jobId));
  }

  /**
   * Fails every run a job given up after its leases kept lapsing left unfinished (#1828): the runs
   * naming the job, and the SUBMITTED runs its payload names, which name the job only once a try
   * starts them. Nothing will run any of them now. Answers how many runs it failed.
   */
  async failAbandonedRunsOfJob(jobId: string, submittedRunIds: readonly string[] = []): Promise<number> {
    const [ofJob, submitted] = await Promise.all([
      this.syncRuns.findByBackgroundJobIds([jobId]),
      submittedRunIds.length === 0 ? Promise.resolve([]) : this.syncRuns.findManyByIds(submittedRunIds),
    ]);
    const runs = new Map([...ofJob, ...submitted].map((run) => [run.id, run]));
    return this.failInterruptedRuns([...runs.values()]);
  }

  /**
   * Fails each of these runs still unfinished (SUBMITTED or IN_PROGRESS) as INTERRUPTED: its job
   * stopped before the run finished. The write is conditional on the run still being unfinished,
   * so a try that finished it meanwhile keeps its outcome; each run it failed opens its SYNC_FAILED
   * finding like any failed run. Answers how many it failed.
   */
  async failInterruptedRuns(runs: readonly ProviderSyncRunOfJob[]): Promise<number> {
    const unfinished = runs.filter((run) => run.status === ProviderSyncRunStatus.IN_PROGRESS || run.status === ProviderSyncRunStatus.SUBMITTED);
    if (unfinished.length === 0) return 0;
    const failedIds = new Set(await this.syncRuns.failInterrupted(unfinished.map((run) => run.id), {
      completedAt: this.now(),
      errorMessage: INTERRUPTED_MESSAGE,
    }));
    const failed = unfinished.filter((run) => failedIds.has(run.id));
    for (const run of failed) {
      this.logger?.warn(
        { action: 'ingestion.syncRun.interrupted', data: { syncRunId: run.id, kind: run.kind, providerId: run.providerId, backgroundJobId: run.backgroundJobId } },
        'A sync run its job left unfinished is marked FAILED as interrupted',
      );
      await this.findings?.checkRunOutcome(run, ProviderSyncRunStatus.FAILED);
    }
    return failed.length;
  }
}

/** The provider payload a run records until the provider call captures the raw one. */
function uncapturedProviderPayload(kind: ProviderSyncKind): Record<string, unknown> | undefined {
  // A league's EVENTS sync calls no event feed, so it has no payload to capture.
  if (kind === ProviderSyncKind.EVENTS) return undefined;
  return {
    rawCaptured: false,
    rawTruncated: false,
  };
}

/**
 * The write diagnostics a run stores (#1174): the summary still counts every row, but only the
 * rows a sync changed, or could not match (#3283), are kept. A live tick over an unchanged field would
 * otherwise store one row per golfer every few minutes. Its FAILED rows are capped and their text
 * cut (#4494), so one bad feed cannot write a megabyte row: the run's `errorCount` carries the rest.
 */
function keepChangedRows(diagnostics: SyncWriteDiagnostics): SyncWriteDiagnostics {
  let failedKept = 0;
  return {
    summary: diagnostics.summary,
    rows: diagnostics.rows.flatMap((row): SyncWriteDetailRow[] => {
      if (row.disposition === SyncWriteDisposition.UNCHANGED) return [];
      if (row.disposition !== SyncWriteDisposition.FAILED) return [row];
      failedKept += 1;
      return failedKept > ITEM_ERRORS_KEPT ? [] : [{ ...row, error: row.error.slice(0, ITEM_ERROR_TEXT_KEPT) }];
    }),
  };
}

function toJsonSafeErrorPayload(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
    };
  }

  return {
    message: String(error),
  };
}

function toSerializableJob(job: IngestionJobRecord): Record<string, unknown> {
  return {
    jobType: job.jobType,
    providerCode: job.providerCode,
    sport: job.sport,
    eventExternalId: job.eventExternalId,
    status: job.status,
    startedAt: job.startedAt.toISOString(),
    completedAt: job.completedAt.toISOString(),
    recordsProcessed: job.recordsProcessed,
    errors: job.errors,
    errorLog: job.errorLog.map((entry) => ({ error: entry.error, at: entry.at.toISOString() })),
    // What the run found wrong (#3433): its finding kind, the refusal's code when one is, and audit text.
    warnings: job.warnings.map(({ code, reasonCode, message }) => ({ code, reasonCode, message })),
  };
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The finding each event sync's run checks its event for (#1999), and whether a run that warned
 * of it raises it. A scores run only resolves its finding (#2094): a poll with no updates is
 * normal between scoring plays, so the sync tick raises it once the event's provider league has
 * been quiet for its window.
 */
const EVENT_CHECK_OF_SYNC_KIND: Readonly<Partial<Record<ProviderSyncKind, { kind: ProviderSyncFindingKind; raisedByRun: boolean }>>> = {
  [ProviderSyncKind.FIELD]: { kind: ProviderSyncFindingKind.NO_PROVIDER_PARTICIPANTS, raisedByRun: true },
  [ProviderSyncKind.SCORES]: { kind: ProviderSyncFindingKind.NO_PROVIDER_LIVE_SCORES, raisedByRun: false },
};

export interface SubmissionInput {
  normalizedRequest: NormalizedSyncRequest;
  providerCode: ProviderCode;
  submittedAt: Date;
  /** What started the runs (#1861): the job's trigger when a job runs them, else the request's or the schedule's. */
  trigger: JobTrigger;
  /** The job the runs are created in, when one is (a webhook's sync, #1819). */
  backgroundJobId?: string;
  /** The event of ours the runs sync (#2009), and its sport league: the Sports page reads each league's runs by them (#1847). */
  sportEventId: string;
  sportLeagueId: string;
}

/** One SUBMITTED run per requested sync kind, as the sync history shows it before it starts. */
function submissionRuns(input: SubmissionInput): ProviderSyncRunCreate[] {
  const { sport, kinds } = input.normalizedRequest.scope;
  return kinds.map((kind) => {
    return {
      providerCode: input.providerCode,
      sport,
      kind,
      trigger: input.trigger,
      sportLeagueId: input.sportLeagueId,
      sportEventId: input.sportEventId,
      backgroundJobId: input.backgroundJobId ?? null,
      status: ProviderSyncRunStatus.SUBMITTED,
      startedAt: null,
      completedAt: null,
      outcomeCode: null,
      errorMessage: null,
      stats: {},
      changedCount: null,
      errorCount: 0,
      createdAt: input.submittedAt,
    };
  });
}

/** A run a fetching job started, and the one way to fail it. */
export interface MarkedRun extends StartedRun {
  /**
   * Marks the run FAILED (or deferred), kept whatever becomes of the job's writes: at once while
   * the job fetches, and after the job's unit of work has ended when its write failed.
   */
  fail(error: unknown, failure?: RunFailure): Promise<void>;
}

/** A feed run a fetching job started: the one way to fail it, and to record a read the provider failed. */
export interface MarkedFeedRun extends StartedRun {
  /** As `MarkedRun.fail`: for a feed that threw (the provider turned it away for now, or its write failed). */
  fail(error: unknown): Promise<void>;
  /** Records, at once, the FAILED record of a read the provider failed: nothing was written for it. */
  failedReading(job: IngestionJobRecord): Promise<unknown>;
}

/**
 * The marks of a run whose job fetches, then writes (#3005): its start, and its failure. They are
 * the only writes such a job makes outside its one unit of work, each committed at once in a unit
 * of its own so Activity shows the run while the provider is read, and a failed run outlives the
 * rollback of the job's writes. A job's fetch calls `start` and never holds a unit of work itself.
 */
export class FetchingJobRunMarks {
  constructor(
    private readonly ledger: Pick<ProviderSyncRunLedger, 'failInterruptedRunsOfJob' | 'failInterruptedRuns' | 'startRunOfJob' | 'failRun' | 'submittedRunOfJob' | 'createSubmissions' | 'startFeedRun' | 'recordFeedRun' | 'failFeedRun'>,
    private readonly unitOfWork: Pick<UnitOfWork, 'run'>,
  ) {}

  /**
   * Starts the feed run of a job that records its own (the schedule's or a webhook's): the run a
   * try the provider turned away left SUBMITTED for this one (#2617), or a new one from
   * `submission`, first failing the run an earlier try left IN_PROGRESS (#1828).
   */
  async startFeedOfJob(kind: ProviderSyncKind, submission: () => SubmissionInput, job: { jobId: string; attempt: number }): Promise<MarkedFeedRun> {
    if (job.attempt > 1) await this.unitOfWork.run(() => this.ledger.failInterruptedRunsOfJob(job.jobId));
    const syncRun = await this.unitOfWork.run(async () => (
      await this.ledger.submittedRunOfJob(job.jobId, kind) ?? (await this.ledger.createSubmissions(submission())).at(0)
    ));
    if (syncRun === undefined) throw new Error('The sync-run ledger created no run for an event sync');
    return this.startFeed(syncRun, job);
  }

  /** Starts a run already SUBMITTED (a root admin's Sync now, #1441), naming the job that picked it up. */
  async startFeed(syncRun: ProviderSyncRunOfJob, job: { jobId: string }): Promise<MarkedFeedRun> {
    const startedAt = await this.unitOfWork.run(() => this.ledger.startFeedRun(syncRun, { backgroundJobId: job.jobId }));
    return {
      run: syncRun,
      startedAt,
      fail: (error) => keepWhateverTheOutcome(() => this.unitOfWork.run(() => this.ledger.failFeedRun(syncRun, startedAt, error))),
      failedReading: (job) => this.unitOfWork.run(() => this.ledger.recordFeedRun(syncRun, startedAt, job)),
    };
  }

  /** Fails a run an earlier try of its job left IN_PROGRESS: its job stopped before the run finished. */
  async failInterrupted(syncRun: ProviderSyncRunOfJob): Promise<void> {
    await this.unitOfWork.run(() => this.ledger.failInterruptedRuns([syncRun]));
  }

  /**
   * Starts the job's run, first failing the run an earlier try left IN_PROGRESS (#1828). A job on
   * its own clock names when its run started; otherwise the ledger's clock does.
   */
  async start(start: JobRunStart, job: { jobId: string; attempt: number; startedAt?: Date }, progress?: ProviderSyncRunOutcome): Promise<MarkedRun> {
    if (job.attempt > 1) await this.unitOfWork.run(() => this.ledger.failInterruptedRunsOfJob(job.jobId));
    const { run, startedAt } = await this.unitOfWork.run(() => this.ledger.startRunOfJob(start, job, progress));
    return {
      run,
      startedAt,
      fail: (error, failure = { stats: {} }) => keepWhateverTheOutcome(() => this.unitOfWork.run(() => this.ledger.failRun(run, startedAt, error, failure))),
    };
  }
}
