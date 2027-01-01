/**
 * Ports for the platform and ingestion cluster (#205): the sync-run history and the
 * runtime-tunable platform settings.
 */

import type { SportLeaguePageRun } from './sport-catalog-ports';
import type {
  BackgroundJobRequest,
  PlatformRuntimeConfig,
  PlatformRuntimeConfigChange,
  ProviderCode,
  ProviderSyncKind,
  ProviderSyncRun,
  ProviderSyncRunCounts,
  ProviderSyncRunOutcome,
  ProviderSyncRunStatusMove,
  SYNC_RUN_CREATED_IN,
  ProviderSyncRunWithDetails,
} from '../domain';

/**
 * A run to write. Its provider is named by its Provider code, which the write keys to the Provider
 * row (#2040); its event is `sportEventId`, whose provider id the run reads back as `eventId`.
 */
export type ProviderSyncRunCreate = Omit<ProviderSyncRun, 'id' | 'createdAt' | 'providerId' | 'providerName' | 'eventId' | 'sport' | 'status'> & {
  providerCode: ProviderCode;
  /** A run starts SUBMITTED (for a job) or IN_PROGRESS (by the job that runs it); every later status is a move (#3160). */
  status: (typeof SYNC_RUN_CREATED_IN)[number];
  createdAt?: Date;
};

export interface ProviderSyncRunMoveWrite extends ProviderSyncRunOutcome {
  /** The declared move of the run's status (#3160): written only while the run is in one of its `from` statuses. */
  move: ProviderSyncRunStatusMove;
  startedAt?: Date | null;
  completedAt?: Date | null;
  /** The run's detailed diagnostics; omitted, the stored ones are kept. */
  details?: Record<string, unknown>;
  /** The background job running it (#1819), when a job picks up a run submitted before it; omitted, kept. */
  backgroundJobId?: string;
}

/** A run as its own job reads it to carry on or to fail it: without the event's id at the provider, which a run list shows. */
export type ProviderSyncRunOfJob = Omit<ProviderSyncRun, 'eventId'>;

export interface ProviderSyncRunRepository {
  /**
   * Writes one sync run for the run ledger, the one place that starts runs. Don't use for: a sync
   * request's runs with the job that runs them (`createWithJob`).
   */
  create(input: ProviderSyncRunCreate): Promise<ProviderSyncRun>;
  /**
   * Writes the runs, in order, and the background job `job` builds from them, in one transaction
   * (#1441): a sync request's runs never exist without the job that runs them, nor the job
   * without its runs.
   */
  createWithJob(
    inputs: readonly ProviderSyncRunCreate[],
    job: (runs: ProviderSyncRun[]) => BackgroundJobRequest,
  ): Promise<ProviderSyncRun[]>;
  /** Answers whether the run moved: false when it was no longer in a status the move starts from. */
  move(id: string, move: ProviderSyncRunMoveWrite): Promise<boolean>;
  /**
   * Fails each of these runs that is still unfinished (SUBMITTED or IN_PROGRESS) as INTERRUPTED
   * (#1828): its job stopped before the run finished. One conditional write, so a run whose try
   * finished meanwhile is left as it ended; answers the ids it failed. Each keeps its stats.
   */
  failInterrupted(ids: readonly string[], failure: { completedAt: Date; errorMessage: string }): Promise<string[]>;
  /** One run with its detailed diagnostics, or null when there is no such run. */
  findById(id: string): Promise<ProviderSyncRunWithDetails | null>;
  /**
   * When a scores sync of each of these events that finished its work, with item errors or none
   * (`SYNC_RUN_FINISHED_STATUSES`), last changed something (#2094), by the
   * event's id; an event none has changed is not in the answer. One read; none for no events.
   * Called by: `SyncDueWorkReader`, for how often a live event's scores are asked for.
   * Don't use for: the runs themselves (`findManyByIds`).
   */
  findScoresLastChanged(sportEventIds: readonly string[]): Promise<ReadonlyMap<string, Date>>;
  /**
   * The league's latest run of each kind it has run, whichever event or Season it was for (#1865).
   * Two reads. Called by: `SportLeaguePageReader`, for the Syncs card.
   * Don't use for: an event's own runs (`findLatestOfEvents`).
   */
  findLatestOfLeague(sportLeagueId: string): Promise<SportLeaguePageRun[]>;
  /**
   * Each of these events' latest run of each kind, by the event's id; an event with none is absent.
   * Two reads however many events. Called by: `SportLeaguePageReader`, for the Events grid and an Event page.
   * Don't use for: the league's runs (`findLatestOfLeague`).
   */
  findLatestOfEvents(sportEventIds: readonly string[]): Promise<Map<string, SportLeaguePageRun[]>>;
  /**
   * The runs with these ids that exist, in one read, without the detailed diagnostics.
   * Don't use for: the runs of known background jobs (`findByBackgroundJobIds`), or one run with
   * its diagnostics (`findById`).
   */
  findManyByIds(ids: readonly string[]): Promise<ProviderSyncRun[]>;
  /**
   * The job's SUBMITTED run of the kind, without the detailed diagnostics (#2617): the one a
   * deferred try left for the next. Null when it left none.
   * Don't use for: every run of a job (`findByBackgroundJobIds`).
   */
  findSubmittedOfJob(backgroundJobId: string, kind: ProviderSyncKind): Promise<ProviderSyncRunOfJob | null>;
  /**
   * The runs an earlier try of the job left IN_PROGRESS, earliest first, without the detailed
   * diagnostics (#1828): what its retry fails before it runs again.
   * Don't use for: every run of a job (`findByBackgroundJobIds`).
   */
  findInProgressOfJob(backgroundJobId: string): Promise<ProviderSyncRunOfJob[]>;
  /**
   * The runs these background jobs ran, in one read, without the detailed diagnostics (#1819).
   * Don't use for: a job's runs of one status (`findSubmittedOfJob`, `findInProgressOfJob`), or
   * runs known by their own ids (`findManyByIds`).
   */
  findByBackgroundJobIds(backgroundJobIds: readonly string[]): Promise<ProviderSyncRun[]>;
  /**
   * Clears the detailed diagnostics of up to `limit` runs submitted before `before` that still
   * have them; returns how many. Open-ended, so a missed night or a backfilled run is still
   * cleared on the next pass.
   * Due: retention: sync runs' details submitted before the cutoff are cleared.
   */
  clearDetailsBatchSubmittedBefore(before: Date, limit: number): Promise<number>;
  /**
   * Deletes up to `limit` runs submitted before `before`; returns how many. One batch per call.
   * Due: retention: sync runs submitted before the cutoff are deleted.
   */
  deleteBatchSubmittedBefore(before: Date, limit: number): Promise<number>;
  /**
   * Each Provider's runs submitted since `since` that have ended (completed, completed with item
   * errors, or failed), and how many of them failed (#1999), in one read. A run that completed with
   * item errors is not a failed run. A Provider with no finished run there is left out.
   * Due: a since-window: the finished sync runs the provider health counts.
   */
  countFinishedByProvider(since: Date): Promise<ProviderSyncRunCounts[]>;
}

/**
 * A save of one settings group. `expectedUpdatedAt` is the stored row's `updatedAt` the caller
 * last saw, or `null` when it saw no stored row; when it no longer matches, nothing is written.
 * Omitted, the save does not check.
 */
export interface PlatformRuntimeConfigSave {
  configKey: string;
  configJson: unknown;
  changedById: string | null;
  expectedUpdatedAt?: Date | null;
  /**
   * The save's follow-up jobs (#1366), written in its transaction when `when` finds the stored
   * value the save replaces (null when none was stored) differs in a way they follow.
   */
  followUps?: { jobs: readonly BackgroundJobRequest[]; when(previousJson: unknown): boolean };
}

export type PlatformRuntimeConfigSaveResult =
  | { status: 'saved'; config: PlatformRuntimeConfig }
  | { status: 'conflict'; current: PlatformRuntimeConfig | null };

export interface PlatformRuntimeConfigRepository {
  /** Every stored settings document, in one query. */
  findAll(): Promise<PlatformRuntimeConfig[]>;
  /**
   * Writes the document for `configKey`, creating it on first save, and records one change in
   * the history, in one transaction.
   */
  save(input: PlatformRuntimeConfigSave): Promise<PlatformRuntimeConfigSaveResult>;
  /** A setting's most recent changes, newest first. The limit is the bound: the history is append-only. */
  findRecentChanges(configKey: string, limit: number): Promise<PlatformRuntimeConfigChange[]>;
}
