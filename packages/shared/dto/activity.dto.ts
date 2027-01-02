/**
 * Activity DTOs (#1819): one grid over every background job (sync, email, settlement, release
 * and the rest), filtered by kind, status, sport league and event. Root admin only.
 */
import { z } from 'zod';
import { ActivityView, ActivityWindow, BackgroundJobKind, BackgroundJobStatus, BackgroundJobSubjectKind, BackgroundJobType, JobErrorType, JobItemStatus, JobRetryRuns } from '@poolmaster/shared/domain';
import { DateTimeSchema, JsonObjectSchema, EVENT_NAME_FIELDS } from './common.dto';
import { JobTriggerSchema } from './ingestion.dto';
import { registerSchema } from './schema-registry';
import { listResponse, oneShapeSchema } from './summary-detail';

export const BackgroundJobKindSchema = z.enum(BackgroundJobKind).describe('What a job is about: a provider SYNC, EMAIL to a league, contest SETTLEMENT, an event\'s RELEASE, or OTHER.');
export const BackgroundJobStatusSchema = z.enum(BackgroundJobStatus).describe('QUEUED waits for its run time, RUNNING is claimed, SUCCEEDED finished with every item done, COMPLETED_WITH_ITEM_ERRORS finished with some of its items done and some not and is not run again by itself (retryActivityJob runs its failed items again), FAILED could not do its work and the job runner will not run it again.');
export const BackgroundJobTypeSchema = z.enum(BackgroundJobType).describe('The job\'s handler. Its kind follows from it.');
export const JobErrorTypeSchema = z.enum(JobErrorType).describe('Why a job did not do its work: the provider RATE_LIMITED it, a request hit a TIMEOUT, the provider answered with a PROVIDER_ERROR, BAD_DATA came back or was given, a CHECK_FAILED (such as an event\'s ready checks before release), NO_ITEM_DONE (the source answered and not one item it took was done), or OTHER.');

export const ActivityJobDtoSchema = z.object({
  id: z.uuid(),
  type: BackgroundJobTypeSchema,
  kind: BackgroundJobKindSchema,
  status: BackgroundJobStatusSchema,
  sportLeagueId: z.uuid().nullable().describe('The sport league a whole-league job is about, such as its events sync; null for a job on one event.'),
  sportEventId: z.uuid().nullable().describe('The event the job is about; null when it is about none.'),
  sportLeague: z.object({
    id: z.uuid(),
    name: z.string(),
  }).nullable().describe('The sport league the job is about, for display: its own league, or for a job on an event, the event\'s league. Null when it is about neither.'),
  sportEvent: z.object({
    id: z.uuid(),
    ...EVENT_NAME_FIELDS,
  }).nullable().describe('The event the job is about, for display; null when it is about none.'),
  attempts: z.number().int().describe('Tries so far, counting one in progress.'),
  runAt: DateTimeSchema.describe('When it is or was due: first queued, or retried after a failed try.'),
  waitingUntil: DateTimeSchema.nullable().describe('For a RUNNING job whose items are all waiting on something, such as a contest waiting for final box scores: when the earliest of them looks again. Nothing is working on the job until then. Null for any other job, and for one with an item running or already due.'),
  createdAt: DateTimeSchema.describe('When it was queued.'),
  completedAt: DateTimeSchema.nullable().describe('When it SUCCEEDED or FAILED.'),
  lastError: z.string().nullable().describe('The error of its last failed try.'),
  trigger: JobTriggerSchema,
  startedBy: z.object({
    id: z.uuid(),
    displayName: z.string().describe('Their name, for display.'),
  }).nullable().describe('The person whose request started an ADMIN or COMMISSIONER job; null for any other trigger, or when that account was deleted.'),
  startedAt: DateTimeSchema.nullable().describe('When its latest try started; null until it is first claimed.'),
  durationSeconds: z.number().int().nonnegative().nullable().describe('How long its latest try took, in whole seconds, from startedAt to completedAt; null until it SUCCEEDED or FAILED.'),
  changedCount: z.number().int().nonnegative().nullable().describe('How many rows a SUCCEEDED job created or changed: events, field participants, contests settled, emails queued. Null until it succeeds.'),
  errorType: JobErrorTypeSchema.nullable().describe('Why it did not do its work: set with lastError on a failed try (kept while it waits to be retried, and once FAILED), and on a SUCCEEDED job that was held back, such as a release whose checks failed (CHECK_FAILED). Null otherwise.'),
  itemCount: z.number().int().nonnegative().nullable().describe('How many items the job listed, for a job whose work is a set of subjects (a slot\'s settle, one item per contest): never changes once listed. Null before it lists them, and for a job with none.'),
  itemErrorCount: z.number().int().nonnegative().describe('How many of its items were not done when it last ended: above 0 on a COMPLETED_WITH_ITEM_ERRORS job, and on one that FAILED because not one was done. 0 while it runs. The status says how it ended, never this.'),
  result: JsonObjectSchema.nullable().describe('What its handler reported it did, once SUCCEEDED; null when it reported nothing. An events sync reports its created, updated and skipped counts and its run.'),
  syncRunIds: z.array(z.uuid()).describe('The provider sync runs the job ran, oldest first; read each with getProviderSyncRun. Empty for a job that is not a sync, or before a sync starts.'),
  canRetry: z.boolean().describe('Whether retryActivityJob takes it: true for a FAILED job, which the runner will not try again, and for a COMPLETED_WITH_ITEM_ERRORS job that holds its items (itemCount is set), whose failed items run again. getActivityJob says what the retry does.'),
  canClose: z.boolean().describe('Whether a root admin may close it without running it again with closeActivityJob (#3309): true for a FAILED or COMPLETED_WITH_ITEM_ERRORS job.'),
  closedAt: DateTimeSchema.nullable().describe('When a root admin CLOSED it; null unless CLOSED.'),
}).describe('One background job on the Activity grid.');
export type ActivityJobDto = z.infer<typeof ActivityJobDtoSchema>;

export const ActivityListQuerySchema = z.object({
  sportLeagueId: z.uuid().optional().describe('The league\'s own jobs and the jobs on any of its events.'),
  sportEventId: z.uuid().optional(),
  window: z.enum(ActivityWindow).optional().describe('How far back the read goes, by when a job was queued: the PAST_DAY, the PAST_WEEK, or ALL_KEPT, every job still kept. Defaults to PAST_DAY, and with a sportLeagueId or sportEventId to ALL_KEPT. Each runs up to now.'),
  view: z.enum(ActivityView).optional().describe('Which jobs: ATTENTION, the default, answers only what a root admin acts on (any FAILED job, every sync, every job a person started); ALL answers every job.'),
}).describe('Filters over Activity. A queue-time window bounds it; nothing pages it.');
export type ActivityListQuery = z.infer<typeof ActivityListQuerySchema>;

export const ActivityListResponseSchema = z.object({
  view: z.enum(ActivityView).describe('The view this read answered: the one asked for, or ATTENTION when none was. The grid shows it as its current view.'),
  window: z.enum(ActivityWindow).describe('The window this read answered: the one asked for, or the default when none was. The grid shows it as its current window.'),
  jobs: z.array(ActivityJobDtoSchema),
}).describe('The jobs queued inside the window that match the filters, newest first.');
export type ActivityListResponse = z.infer<typeof ActivityListResponseSchema>;

const ActivityJobParamsSchema = z.object({
  jobId: z.uuid(),
}).describe('One background job, by its id.');
export type ActivityJobParams = z.infer<typeof ActivityJobParamsSchema>;

export const ActivityJobResponseSchema = z.object({
  job: ActivityJobDtoSchema,
}).describe('One background job, as Activity shows it.');
export type ActivityJobResponse = z.infer<typeof ActivityJobResponseSchema>;

/** What a root admin's retry does (`rules/service-rules.md` §4 *A root admin action answers its consequence before it is taken*). */
const JobRetryConsequenceDtoSchema = z.discriminatedUnion('runs', [
  z.object({
    runs: z.literal(JobRetryRuns.FAILED_ITEMS),
    itemsToRun: z.number().int().min(1).describe('How many failed items run again, each with its tries reset.'),
    itemsDone: z.number().int().nonnegative().describe('How many of the job\'s items are done: they are not run again.'),
  }).describe('Failed items run again on the same job, which then ends again by how all its items stand.'),
  z.object({
    runs: z.literal(JobRetryRuns.WHOLE_JOB),
  }).describe('The job itself runs again with the same input, its tries reset.'),
]).describe('What a root admin\'s retry of a background job runs: offered by getActivityJob, and answered by the retry for what it did.');

const ActivityJobDetailDtoSchema = ActivityJobDtoSchema.omit({ canRetry: true }).extend({
  items: z.object({
    queued: z.number().int().nonnegative().describe('Waiting to run: first time, after a failed try, or on something not done yet.'),
    running: z.number().int().nonnegative(),
    done: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  }).nullable().describe('How many of the job\'s items are in each status now, read only here; null for a job that lists none (itemCount is null). The items themselves: listActivityJobItemsNotDone and listActivityJobItemsDone.'),
  retryConsequence: JobRetryConsequenceDtoSchema.nullable().describe('What retryActivityJob would do now, for its confirm; null when it would refuse the job.'),
}).describe('One background job, as getActivityJob answers it: its Activity row with retryConsequence in place of canRetry, how its items stand, and what a retry would do.');
export type ActivityJobDetailDto = z.infer<typeof ActivityJobDetailDtoSchema>;

const ActivityJobDetailResponseSchema = z.object({
  job: ActivityJobDetailDtoSchema,
}).describe('One background job, by its id.');
export type ActivityJobDetailResponse = z.infer<typeof ActivityJobDetailResponseSchema>;

const ActivityJobRetryResponseSchema = z.object({
  job: ActivityJobDtoSchema,
  consequence: JobRetryConsequenceDtoSchema,
}).describe('The retried job as its Activity row, and what the retry did.');
export type ActivityJobRetryResponse = z.infer<typeof ActivityJobRetryResponseSchema>;

const ActivityJobItemDtoSchema = oneShapeSchema('ActivityJobItemDto', {
  id: z.uuid(),
  subjectKind: z.enum(BackgroundJobSubjectKind).nullable().describe('What kind of row the item is about; null for one of a fixed set, which `code` names.'),
  subjectId: z.uuid().nullable().describe('The id of the row the item is about, which may have been deleted since; null with subjectKind.'),
  code: z.string().nullable().describe('Which of a fixed set the item is, when it is about no row; null otherwise.'),
  name: z.string().describe('Its subject\'s name when the job listed it, for display.'),
  status: z.enum(JobItemStatus).describe('QUEUED waits for its run time, RUNNING is claimed, SUCCEEDED did its work, FAILED did not and nothing runs it again by itself.'),
  attempts: z.number().int().describe('Tries so far, counting one in progress; a retry counts them afresh.'),
  runAt: DateTimeSchema.describe('When it is or was due: when listed, after a failed try or a wait, or when it was retried.'),
  startedAt: DateTimeSchema.nullable().describe('When its latest try started; null until its first.'),
  completedAt: DateTimeSchema.nullable().describe('When it SUCCEEDED or FAILED; null otherwise.'),
  changedCount: z.number().int().nonnegative().nullable().describe('How many rows a SUCCEEDED item created or changed; null until then.'),
  errorType: JobErrorTypeSchema.nullable().describe('Why its latest try failed; kept while it waits to be tried again.'),
  lastError: z.string().nullable().describe('The error of its latest failed try.'),
  canRetry: z.boolean().describe('Whether retryActivityJobItem takes it: a FAILED item of a job that has ended and is not closed. That runs this one item and no other.'),
}, {}, {
  what: 'One item of a background job',
  holds: 'what it is about, its status, its tries and why it failed',
});
export type ActivityJobItemDto = z.infer<typeof ActivityJobItemDtoSchema>;

export const ActivityJobItemListResponseSchema = listResponse('ActivityJobItemListResponse', 'items', ActivityJobItemDtoSchema, {
  purpose: 'which items of one background job are not done and why, or which are done, for a root admin who opened the job.',
  detail: 'ONE_SHAPE',
  dontUseFor: [{ what: 'how many items are in each status, or how the job ended', use: 'getActivityJob' }],
});
export type ActivityJobItemListResponse = z.infer<typeof ActivityJobItemListResponseSchema>;

const ActivityJobItemParamsSchema = z.object({
  jobId: z.uuid(),
  itemId: z.uuid(),
}).describe('One item of one background job, by their ids.');
export type ActivityJobItemParams = z.infer<typeof ActivityJobItemParamsSchema>;

registerSchema('ActivityJobDetailDto', ActivityJobDetailDtoSchema);
registerSchema('ActivityJobDetailResponse', ActivityJobDetailResponseSchema);
registerSchema('ActivityJobRetryResponse', ActivityJobRetryResponseSchema);
registerSchema('ActivityJobItemParams', ActivityJobItemParamsSchema);
registerSchema('ActivityJobDto', ActivityJobDtoSchema);
registerSchema('ActivityListQuery', ActivityListQuerySchema);
registerSchema('ActivityListResponse', ActivityListResponseSchema);
registerSchema('ActivityJobResponse', ActivityJobResponseSchema);
registerSchema('ActivityJobParams', ActivityJobParamsSchema);
