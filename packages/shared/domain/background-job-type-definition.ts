import type { BackgroundJobFinalFailure, JobItemKind, JobItemsRun, BackgroundJobKind, BackgroundJobRerunBy, BackgroundJobType, JobSchedule } from '@poolmaster/contract';
import type { JobScheduleQueueing } from './job-schedule-definition';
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
  /**
   * What the type's items are (#4476): the separate things one job of it does, each done or failed
   * on its own. NONE for a job that does one thing. A type with items answers the failed ones as
   * item errors and ends COMPLETED_WITH_ITEM_ERRORS when some were done; a type that says NONE
   * cannot: its handler's outcome type, taken from here (`BackgroundJobTypeWithItems`), has no
   * `itemErrors`, so answering them does not compile.
   */
  readonly items: JobItemKind;
  /**
   * How the type's claimed items run (#4552), null for a type with none. A type names it exactly
   * when its `items` are job items, rows the item slots claim (`JobItem`): its handler is then a
   * `WithItems` (list, item, close) and no other shape compiles, and a type with none cannot be
   * given one. TOGETHER: any free item slot claims the next due item. IN_TURN is not built, so an
   * entry that says it does not compile (`BackgroundJobTypeDefinitionOf`) until #4493 builds it.
   */
  readonly itemsRun: JobItemsRun | null;
  /**
   * Who runs a job of the type again after it FAILED (#4476): the queue, its schedule, or the person
   * who started it. The job runner reads it (`whoRerunsFailedJob`) and tries a failed job again only
   * for QUEUE. Not whether a second run is safe, which is `safeToRerun`. A job that ended
   * COMPLETED_WITH_ITEM_ERRORS is not run again by itself, whatever this says. A type its schedule
   * runs again always has `finalFailure` NEXT_RUN_REPLACES; a NEXT_RUN_REPLACES type may still be
   * the queue's (the field, scores and events syncs, live standings): the queue tries it again first,
   * and a later run of the same subject replaces a failure for good.
   */
  readonly rerunBy: BackgroundJobRerunBy;
  /**
   * Every schedule that runs a failed job of the type again (#4529): at least one exactly when
   * `rerunBy` is SCHEDULE, none otherwise. Each can only be a schedule whose definition lists this
   * type among the job types it queues (`BackgroundJobTypeDefinitionOf`), so a type cannot claim a
   * schedule that does not queue it, and a schedule that stops queueing it breaks this entry. It
   * names all of them: a second schedule that queues the type is added here too.
   */
  readonly schedules: readonly JobSchedule[];
  /**
   * Whether a job of the type can be run again at any time, after a try that stopped halfway too,
   * and end with the same result without doing finished work twice (#4476; held by its `[run-twice]`
   * test). Every type is, so the type is the literal `true` and a type that is not safe does not
   * compile. The first type that is not widens this, builds the runner's path for it (never run
   * again by the queue, a schedule or a lapsed lease; only by a root admin from a confirm), and
   * comes to architecture review with its reason.
   */
  readonly safeToRerun: true;
  /**
   * Whether a job of the type commits more than once: an `InParts` job, each part its own unit of
   * work, or a job with claimed items (#4552), whose list, each item and close each commit. Either
   * can stop with some of its work saved. Such a type needs a `[stopped-halfway]`
   * test (`rules/testing-rules.md` §8A), which `rules:check:job-repeat-tests` reads from here.
   */
  readonly commitsMoreThanOnce: boolean;
}

/**
 * The job types whose handler answers its failed items itself, read from the list's type: those
 * whose definition names items that are not claimed (an `InParts` job's parts). Only these handlers
 * may answer item errors. A type with claimed items answers none: its items are rows.
 */
export type BackgroundJobTypeWithItems = {
  [Type in BackgroundJobType]: (typeof BACKGROUND_JOB_TYPE_DEFINITIONS)[Type]['items'] extends typeof JobItemKind.NONE ? never
    : (typeof BACKGROUND_JOB_TYPE_DEFINITIONS)[Type]['itemsRun'] extends null ? Type : never
}[BackgroundJobType];

/**
 * The job types whose definition names claimed items (#4552), read from the list's type: the types
 * a `WithItems` handler runs, and the only handler shape such a type may have.
 */
export type BackgroundJobTypeWithClaimedItems = {
  [Type in BackgroundJobType]: (typeof BACKGROUND_JOB_TYPE_DEFINITIONS)[Type]['itemsRun'] extends null ? never : Type
}[BackgroundJobType];

/**
 * The job types an `InParts` handler may run, read from the list's type: those whose definition
 * says a job commits more than once and names no claimed items.
 */
export type BackgroundJobTypeCommittingMoreThanOnce = Exclude<{
  [Type in BackgroundJobType]: (typeof BACKGROUND_JOB_TYPE_DEFINITIONS)[Type]['commitsMoreThanOnce'] extends true ? Type : never
}[BackgroundJobType], BackgroundJobTypeWithClaimedItems>;

/** The job types whose definition says a failure for good needs a root admin, read from the list's type: no second list. */
export type BackgroundJobTypeNeedingAdmin = {
  [Type in BackgroundJobType]: (typeof BACKGROUND_JOB_TYPE_DEFINITIONS)[Type]['finalFailure'] extends typeof BackgroundJobFinalFailure.NEEDS_ADMIN ? Type : never
}[BackgroundJobType];

/**
 * What the list's entry for one job type must be (#4529, #4552): its own code, a way its items run
 * exactly when they are claimed, and schedules only where
 * a schedule runs a failed job again, each of which must be one that queues this type. The list is checked
 * against this per entry, so the compiler refuses a schedule that does not list the type.
 */
export type BackgroundJobTypeDefinitionOf<Type extends BackgroundJobType> = BackgroundJobTypeDefinition & { readonly code: Type } & (
  | { readonly rerunBy: typeof BackgroundJobRerunBy.SCHEDULE; readonly schedules: readonly [JobScheduleQueueing<Type>, ...JobScheduleQueueing<Type>[]] }
  | { readonly rerunBy: typeof BackgroundJobRerunBy.QUEUE | typeof BackgroundJobRerunBy.STARTER; readonly schedules: readonly [] }
) & (
  // Items that are not job items: no item, or an `InParts` job's parts. Nothing claims them.
  | { readonly items: UnclaimedJobItemKind; readonly itemsRun: null }
  // Job items (#4552): claimed rows, so the job commits more than once. TOGETHER only: IN_TURN is not built (#4493).
  | { readonly items: Exclude<JobItemKind, UnclaimedJobItemKind>; readonly itemsRun: typeof JobItemsRun.TOGETHER; readonly commitsMoreThanOnce: true }
);

/** The item kinds nothing claims: a job with no items, and an `InParts` job's parts. */
type UnclaimedJobItemKind = typeof JobItemKind.NONE | typeof JobItemKind.PART;
