/**
 * The golf score-correction operations' contract (#236). These are the only event
 * operations that keep a golf name, because they write the golf extension rows: an
 * uploaded round of scores, its dry run, and a single-cell correction. What a golfer
 * scored is read back through SportEventParticipantDto's rounds and standing.
 */
import { z } from 'zod';
import { GolfRoundScoreChange } from '@poolmaster/contract';
import { registerSchema } from './schema-registry';
import { GolfRoundUpdateSchema } from './live-score.dto';
import { UploadRowResolutionDtoSchema } from './sport-catalog.dto';

export const GolfRoundStatusDtoSchema = GolfRoundUpdateSchema.shape.status;
export type GolfRoundStatusDto = z.infer<typeof GolfRoundStatusDtoSchema>;

export const GolfRoundScoreRowSchema = z.object({
  participantId: z.string().optional(),
  externalId: z.string().optional(),
  strokes: z.number().int().min(1).nullable().describe('Null when only the score to par is known; such a row is not stored.'),
  scoreToPar: z.number().int(),
  thru: z.number().int().min(0).optional().describe('Holes completed in the round, at most the holes its slot gives a round (18 in golf); more is refused with 422 ROUND_THRU_BEYOND_HOLES. Playoff holes are never scored.'),
  status: GolfRoundStatusDtoSchema,
  missedCut: GolfRoundUpdateSchema.shape.missedCut,
  completedAt: z.iso.datetime().optional(),
}).describe('One golfer\'s result for one round. The first identifier present is used: participantId, then externalId (a feed id one of the participant\'s provider mappings holds), matched within the event\'s field.');
export type GolfRoundScoreRow = z.infer<typeof GolfRoundScoreRowSchema>;

export const GolfRoundScoreUploadRequestSchema = z.object({
  rows: z.array(GolfRoundScoreRowSchema).min(1).max(500),
}).describe('A round of golf scores.');
export type GolfRoundScoreUploadRequest = z.infer<typeof GolfRoundScoreUploadRequestSchema>;

export const GolfRoundScoreChangeDtoSchema = z.enum(GolfRoundScoreChange)
  .describe('What applying the row would do to the golfer\'s stored round. SKIPPED: the row has no strokes, so applying stores nothing for it.');

export const GolfRoundScoreValuesDtoSchema = z.object({
  strokes: z.number().int().nullable(),
  scoreToPar: z.number().int(),
  thru: z.number().int().nullable(),
  status: GolfRoundStatusDtoSchema,
}).describe('A golfer\'s round values.');

export const GolfRoundScorePreviewRowDtoSchema = z.object({
  row: GolfRoundScoreRowSchema,
  resolution: UploadRowResolutionDtoSchema,
  sportEventParticipantId: z.uuid().nullable().describe('The field row it resolved to; set only when MATCHED.'),
  participantName: z.string().nullable(),
  change: GolfRoundScoreChangeDtoSchema,
  before: GolfRoundScoreValuesDtoSchema.nullable().describe('What is stored now; null when nothing is.'),
  after: GolfRoundScoreValuesDtoSchema,
}).describe('What applying one uploaded row would do.');
export type GolfRoundScorePreviewRowDto = z.infer<typeof GolfRoundScorePreviewRowDtoSchema>;

export const GolfRoundScorePreviewResponseSchema = z.object({
  rows: z.array(GolfRoundScorePreviewRowDtoSchema).describe('One per uploaded row, in upload order.'),
  rollup: z.object({
    total: z.number().int(),
    matched: z.number().int(),
    unresolved: z.number().int(),
    ambiguous: z.number().int(),
  }).describe('Counts by resolution.'),
}).describe('A dry run of a golf score upload. Nothing is written.');
export type GolfRoundScorePreviewResponse = z.infer<typeof GolfRoundScorePreviewResponseSchema>;

export const UpdateGolfRoundScoreRequestSchema = z.object({
  strokes: z.number().int().min(1).optional(),
  scoreToPar: z.number().int().optional(),
  thru: z.number().int().min(0).nullable().optional().describe('Holes completed in the round, at most the holes its slot gives a round (18 in golf); more is refused with 422 ROUND_THRU_BEYOND_HOLES. Playoff holes are never scored. Null clears it, for a golfer who has not started.'),
  status: GolfRoundStatusDtoSchema.optional(),
  missedCut: GolfRoundUpdateSchema.shape.missedCut,
  completedAt: z.iso.datetime().nullable().optional().describe('Kept for a test event\'s admin path: a round\'s completion time is its Game\'s, stamped when its last golfer finished, so it changes nothing that is stored. On a synced event it and `missedCut` come from the feed, and sending either is refused with 422 ROUND_VALUE_FEED_ONLY.'),
  note: z.string().trim().min(1).max(500).nullable().describe('Why the admin is entering the round. Required on a synced event, where the round (strokes, to par, holes thru and status together) stands over the feed\'s (#3284); null on a test event.'),
}).describe('A correction to one golfer\'s round. Each value sent is stored exactly as sent and nothing is derived from another: to par is not computed from strokes, and completedAt is not set by a FINISHED status. Omitted values keep what is stored.');
export type UpdateGolfRoundScoreRequest = z.infer<typeof UpdateGolfRoundScoreRequestSchema>;

// --- Published contract (#192) -------------------------------------------------
registerSchema('GolfRoundScoreUploadRequest', GolfRoundScoreUploadRequestSchema);
registerSchema('GolfRoundScorePreviewResponse', GolfRoundScorePreviewResponseSchema);
registerSchema('UpdateGolfRoundScoreRequest', UpdateGolfRoundScoreRequestSchema);
