/**
 * The declared moves of a provider sync run's status and of a sync finding's status (#3160). Each
 * is written only in its repository adapter in core-api.
 */
import { ProviderSyncFindingStatus, ProviderSyncRunStatus } from '@poolmaster/contract';
import type { AnyStatusMove, StatusMove, StatusMoves } from './status-moves';

/**
 * A sync run's moves. A run is SUBMITTED for a job, or created IN_PROGRESS by the job that runs it;
 * a try starts it IN_PROGRESS and records its counts as it goes; the try ends it COMPLETED,
 * COMPLETED_WITH_ITEM_ERRORS (#4476: it finished, some of its items were done and some were not) or
 * FAILED, or puts it back SUBMITTED when the provider turned it away for now. The interrupted-run
 * sweep fails a run still SUBMITTED or IN_PROGRESS. COMPLETED, COMPLETED_WITH_ITEM_ERRORS, FAILED
 * and CANCELLED are final.
 */
export const PROVIDER_SYNC_RUN_STATUS_MOVES = {
  [ProviderSyncRunStatus.SUBMITTED]: [ProviderSyncRunStatus.IN_PROGRESS, ProviderSyncRunStatus.FAILED],
  [ProviderSyncRunStatus.IN_PROGRESS]: [ProviderSyncRunStatus.IN_PROGRESS, ProviderSyncRunStatus.SUBMITTED, ProviderSyncRunStatus.COMPLETED, ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, ProviderSyncRunStatus.FAILED],
  [ProviderSyncRunStatus.COMPLETED]: [],
  [ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS]: [],
  [ProviderSyncRunStatus.FAILED]: [],
  [ProviderSyncRunStatus.CANCELLED]: [],
} as const satisfies StatusMoves<ProviderSyncRunStatus>;

/**
 * The ends of a run that finished its work and kept what it wrote: COMPLETED, and
 * COMPLETED_WITH_ITEM_ERRORS (#4476), which wrote the items it did. What a reader of "the run
 * finished and may have changed rows" asks for; a FAILED run kept no write set.
 */
export const SYNC_RUN_FINISHED_STATUSES = [ProviderSyncRunStatus.COMPLETED, ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS] as const;

/** Whether the run finished its work and kept what it wrote (`SYNC_RUN_FINISHED_STATUSES`). */
export function syncRunFinished(status: ProviderSyncRunStatus): boolean {
  return (SYNC_RUN_FINISHED_STATUSES as readonly ProviderSyncRunStatus[]).includes(status);
}

/** The statuses a run is created in: SUBMITTED for a job to run, IN_PROGRESS by the job that runs it. */
export const SYNC_RUN_CREATED_IN = [ProviderSyncRunStatus.SUBMITTED, ProviderSyncRunStatus.IN_PROGRESS] as const;

/** A declared move of a sync run's status: into `To`, or any declared move. */
export type ProviderSyncRunStatusMove<To extends ProviderSyncRunStatus = ProviderSyncRunStatus> = To extends ProviderSyncRunStatus
  ? ([To] extends [AnyStatusMove<typeof PROVIDER_SYNC_RUN_STATUS_MOVES>['to']] ? StatusMove<typeof PROVIDER_SYNC_RUN_STATUS_MOVES, To> : never)
  : never;

/** A try's start: a SUBMITTED run, or one an earlier try left IN_PROGRESS for this one (a new try of a deferred run). */
export const SYNC_RUN_START: ProviderSyncRunStatusMove<typeof ProviderSyncRunStatus.IN_PROGRESS> = {
  from: [ProviderSyncRunStatus.SUBMITTED, ProviderSyncRunStatus.IN_PROGRESS],
  to: ProviderSyncRunStatus.IN_PROGRESS,
};
/** A try's counts while the run is still IN_PROGRESS. */
export const SYNC_RUN_PROGRESS: ProviderSyncRunStatusMove<typeof ProviderSyncRunStatus.IN_PROGRESS> = {
  from: [ProviderSyncRunStatus.IN_PROGRESS],
  to: ProviderSyncRunStatus.IN_PROGRESS,
};
/** A try that finished. */
export const SYNC_RUN_COMPLETE: ProviderSyncRunStatusMove<typeof ProviderSyncRunStatus.COMPLETED> = {
  from: [ProviderSyncRunStatus.IN_PROGRESS],
  to: ProviderSyncRunStatus.COMPLETED,
};
/** A try that finished with some of its items done and some not (#4476): the ledger's move when `endOfItems` says so. */
export const SYNC_RUN_COMPLETE_WITH_ITEM_ERRORS: ProviderSyncRunStatusMove<typeof ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS> = {
  from: [ProviderSyncRunStatus.IN_PROGRESS],
  to: ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS,
};
/** A try that failed, or an unfinished run the sweep fails as interrupted. */
export const SYNC_RUN_FAIL: ProviderSyncRunStatusMove<typeof ProviderSyncRunStatus.FAILED> = {
  from: [ProviderSyncRunStatus.SUBMITTED, ProviderSyncRunStatus.IN_PROGRESS],
  to: ProviderSyncRunStatus.FAILED,
};
/** A try the provider turned away for now: back to SUBMITTED for the job's next try. */
export const SYNC_RUN_DEFER: ProviderSyncRunStatusMove<typeof ProviderSyncRunStatus.SUBMITTED> = {
  from: [ProviderSyncRunStatus.IN_PROGRESS],
  to: ProviderSyncRunStatus.SUBMITTED,
};

/**
 * A sync finding's moves: any to any. A sync resolves an OPEN finding it no longer sees and reopens
 * a RESOLVED one it sees again, each by a guarded write; a root admin sets the status they choose,
 * waiving or resolving a finding or opening it again, guarded on the status they saw (#3022).
 */
export const PROVIDER_SYNC_FINDING_STATUS_MOVES = {
  [ProviderSyncFindingStatus.OPEN]: [ProviderSyncFindingStatus.RESOLVED, ProviderSyncFindingStatus.WAIVED],
  [ProviderSyncFindingStatus.RESOLVED]: [ProviderSyncFindingStatus.OPEN, ProviderSyncFindingStatus.WAIVED],
  [ProviderSyncFindingStatus.WAIVED]: [ProviderSyncFindingStatus.OPEN, ProviderSyncFindingStatus.RESOLVED],
} as const satisfies StatusMoves<ProviderSyncFindingStatus>;
