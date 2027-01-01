import type { BackgroundJobFinalFailure, BackgroundJobKind, BackgroundJobType } from '@poolmaster/contract';
// Type only: the list's value is the static adapter's to load (`static-data/README.md`).
import type { BACKGROUND_JOB_TYPE_DEFINITIONS } from './static-data/background-job-type-definition';

/**
 * What a background job type is: one object per `BackgroundJobType`, holding every fact that is
 * true of the type itself and changes only with a deployment (#4422;
 * `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
 * through a port*). One job is a `BackgroundJob`, a table row that holds the type's code.
 *
 * It holds no fact that can change while the app runs, none about one job, no system tuning
 * (retry waits, leases, concurrency: `SystemConfig`), no behaviour (a type's payload schema, scope,
 * subject and handler are code, in their own registries) and no words a screen shows.
 *
 * How code gets one: a service, an adapter or the job runner holds a job's type, a code, and asks
 * `BackgroundJobTypeDefinitionReader`. A pure function takes the definitions
 * (`backgroundJobTypesNeedingAdmin`), never the code and never the reader. A type that must know a
 * fact at compile time derives it from the list, as `BackgroundJobTypeNeedingAdmin` does.
 *
 * To add a fact: add the field here, and the compiler names every entry of the list that lacks it.
 */
export interface BackgroundJobTypeDefinition {
  /** Which job type this is. The key a job row, its payload's schema and the API hold; never the definition. */
  readonly code: BackgroundJobType;
  /** What a job of the type does and what queues it, in English, for agents and root admins. Not a display string. */
  readonly description: string;
  /** What a job of the type is about, as Activity groups and filters it (#1819). Never stored on a job. */
  readonly kind: BackgroundJobKind;
  /**
   * Whether a job of the type records its tries as provider sync runs (#1828), each run naming the
   * job: such a type is a provider sync (`providerSyncJobTypes`). A job given up after its leases
   * kept lapsing never ran its handler to the end, so the runner fails the runs such a job left
   * IN_PROGRESS.
   */
  readonly recordsSyncRuns: boolean;
  /**
   * What the type's failure for good means (#3309): NEEDS_ADMIN when no later scheduled run does its
   * work, so it shows on Findings until it is run again or closed (or, for a type that names a
   * subject in `BACKGROUND_JOB_SUBJECTS`, until a newer job of the same subject succeeds);
   * NEXT_RUN_REPLACES when a named later run does the same work. Findings takes its job types from
   * here alone.
   */
  readonly finalFailure: BackgroundJobFinalFailure;
}

/** The job types whose definition says a failure for good needs a root admin, read from the list's type: no second list. */
export type BackgroundJobTypeNeedingAdmin = {
  [Type in BackgroundJobType]: (typeof BACKGROUND_JOB_TYPE_DEFINITIONS)[Type]['finalFailure'] extends typeof BackgroundJobFinalFailure.NEEDS_ADMIN ? Type : never
}[BackgroundJobType];
