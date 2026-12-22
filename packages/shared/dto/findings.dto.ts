/**
 * The Findings list (#3309): one row per sync finding kept and per background job that failed for
 * good and needs a root admin. Apart from sync-findings.dto so that file does not load the Activity
 * DTOs ahead of their place in the index (which would reorder every generated component).
 */
import { z } from 'zod';
import { FindingsRowSource, ProviderSyncFindingSeverity } from '@poolmaster/shared/domain';
import { ActivityJobDtoSchema } from './activity.dto';
import { DateTimeSchema } from './common.dto';
import { registerSchema } from './schema-registry';
import { ProviderSyncFindingDtoSchema } from './sync-findings.dto';

const FindingsRowDtoSchema = z.object({
  source: z.enum(FindingsRowSource).describe('Where the row comes from: a sync finding (`finding`), or a background job that failed for good and needs a root admin (`failedJob`, #3309).'),
  severity: z.enum(ProviderSyncFindingSeverity).describe('How serious it is: a sync finding\'s own severity; ERROR for a failed job.'),
  needsAction: z.boolean().describe('Whether it needs a root admin\'s action now: a sync finding\'s needsAction, and true for every failed job here. countProviderSyncFindings counts these.'),
  at: DateTimeSchema.describe('When it was last seen: a sync finding\'s lastSeenAt, or when the job failed.'),
  finding: ProviderSyncFindingDtoSchema.nullable().describe('The sync finding, with the actions it offers; null for a failed job.'),
  failedJob: ActivityJobDtoSchema.nullable().describe('The failed job as its Activity row, with canRetry (retryActivityJob) and canClose (closeActivityJob); null for a sync finding.'),
}).describe('One row of the Findings list (#3309).');

export type FindingsRowDto = z.infer<typeof FindingsRowDtoSchema>;

const FindingsListResponseSchema = z.object({
  rows: z.array(FindingsRowDtoSchema),
}).describe('Every Findings row: errors first, then warnings, then information only, each most recently seen first (#3308, #3309). The sync findings kept, and the background jobs of a type whose failure needs a root admin that failed for good and are still open: not since run again, done by a newer job of the same type and subject, or closed. Nothing pages it.');
export type FindingsListResponse = z.infer<typeof FindingsListResponseSchema>;

registerSchema('FindingsListResponse', FindingsListResponseSchema);
