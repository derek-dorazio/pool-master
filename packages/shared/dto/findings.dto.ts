/**
 * The Findings list (#3309): one row per sync finding kept and per background job that failed for
 * good, or finished with failed items, and needs a root admin, and per kind of system email we failed to send (#4595). Apart from sync-findings.dto so that file does not load the Activity
 * DTOs ahead of their place in the index (which would reorder every generated component).
 */
import { z } from 'zod';
import { AdminOverrideSubject, EmailTemplateKey, FindingsRowSource, ProviderSyncFindingSeverity, ProviderSyncFindingStatus } from '@poolmaster/shared/domain';
import { ActivityJobDtoSchema } from './activity.dto';
import { DateTimeSchema, EVENT_NAME_FIELDS } from './common.dto';
import { registerSchema } from './schema-registry';
import { ProviderSyncFindingDtoSchema } from './sync-findings.dto';

const FindingsRowDtoSchema = z.object({
  rowId: z.string().describe('The list\'s key for the row, unique within one answer: its source\'s own key as it is (a sync finding\'s id, a failed job\'s id, the subjectId of a row of overrides, the templateKey of a kind of email). Never parsed and never sent back: every action addresses the source by its own id (`finding.id`, `failedJob.id`, `overrideRow.subjectId`).'),
  source: z.enum(FindingsRowSource).describe('Where the row comes from: a sync finding (`finding`), a background job that failed for good, or finished with failed items, and needs a root admin (`failedJob`, #3309, #4495), the findings about the overrides of one of our rows (`overrideRow`, #3284 slices 7+8), or the emails of one kind that failed on our side (`failedEmail`, #4595).'),
  status: z.enum(ProviderSyncFindingStatus).describe('Where the row stands, as this list shows and filters it; a failed job and an email store no such status: a sync finding\'s own status; for a row of overrides, its first finding\'s, so OPEN while any of them is and otherwise what its most serious one was closed as; always OPEN for a failed job and for failed emails, which are listed only while they are.'),
  sportLeague: z.object({ id: z.uuid(), name: z.string() }).nullable().describe('The sport league it is about: every sync finding has one; null for a job about none, and for emails.'),
  sportEvent: z.object({ id: z.uuid(), ...EVENT_NAME_FIELDS }).nullable().describe('The event it is about; null when it names none.'),
  severity: z.enum(ProviderSyncFindingSeverity).describe('How serious it is: a sync finding\'s own severity; for a row of overrides, its most serious open finding\'s, or its most serious one\'s when none is open; ERROR for a job that failed and for failed emails, WARNING for a job that finished with some of its items not done.'),
  needsAction: z.boolean().describe('Whether it needs a root admin\'s action now: a sync finding\'s needsAction, and true for every failed job and every kind of failed email here. countProviderSyncFindings counts these.'),
  at: DateTimeSchema.describe('When it was last seen: a sync finding\'s lastSeenAt, when the job ended, or when the newest of the failed emails was queued.'),
  finding: ProviderSyncFindingDtoSchema.nullable().describe('The sync finding, with the actions it offers; null for any other source.'),
  failedJob: ActivityJobDtoSchema.nullable().describe('The failed job as its Activity row, with canRetry (retryActivityJob) and canClose (closeActivityJob); null for any other source.'),
  failedEmail: z.object({
    templateKey: z.enum(EmailTemplateKey).describe('The kind of system email.'),
    failedCount: z.number().int().min(1).describe('How many of it failed since one was last sent.'),
    newestError: z.string().nullable().describe('Why the newest of them failed, as the mail service or the sender said it; of emails queued together, the error most of the failures share. Null only when none was recorded.'),
  }).nullable().describe('For FAILED_EMAIL (#4595): the emails of one kind we could not send (the mail service refused them, or they ran past their send-by time), as one row however many failed. A bounce or a spam report is never one. It leaves once a later email of that kind is sent, or once the emails age out; nothing closes it. Null for any other source.'),
  overrideRow: z.object({
    subject: z.enum(AdminOverrideSubject).describe('The kind of row the overrides hang on (getAdminOverrideSubjectRow\'s subject).'),
    subjectId: z.uuid().describe('The row\'s id: getAdminOverrideSubjectRow reads it with what each value offers, and its Remove and Keep act on it together.'),
    findings: z.array(ProviderSyncFindingDtoSchema).min(1).describe('The row\'s open and kept findings about its overrides (FEED_DISAGREES_WITH_OVERRIDE, ADMIN_FILL_REPLACED), one per fact, the open ones first, most serious first among them and among the rest, each with the actions it offers.'),
  }).nullable().describe('For ADMIN_OVERRIDE_ROW (#3284 slices 7+8): every finding about the overrides of one Game side, Game, field row or Season, as one row however many of its facts have findings; its first finding gives its severity and status, and what to call it; it is at its latest sighting, and it needs action while any finding does. Null for any other source.'),
}).describe('One row of the Findings list (#3309).');

export type FindingsRowDto = z.infer<typeof FindingsRowDtoSchema>;

const FindingsListResponseSchema = z.object({
  rows: z.array(FindingsRowDtoSchema),
}).describe('Every Findings row: errors first, then warnings, then information only, each most recently seen first (#3308, #3309). The sync findings kept, those about the overrides of one of our rows as one row (#3284 slices 7+8), and the background jobs of a type whose failure needs a root admin that failed for good, or finished with failed items (one row per job, never per item, #4495), and are still open: not since run again, done by a newer job of the same type and subject, or closed; and each kind of system email with a failure no later send of it followed (#4595). Nothing pages it.');
export type FindingsListResponse = z.infer<typeof FindingsListResponseSchema>;

registerSchema('FindingsListResponse', FindingsListResponseSchema);
