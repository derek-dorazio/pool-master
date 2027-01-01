/**
 * The golf score correction's contract (#236): one golfer's round, entered by a root admin. It
 * keeps a golf name because it writes the golf extension rows. A test event's whole rounds come
 * from its loaded documents (#3290). What a golfer scored is read back through
 * SportEventParticipantDto's rounds and standing.
 */
import { z } from 'zod';
import { registerSchema } from './schema-registry';
import { GolfRoundUpdateSchema } from './live-score.dto';
import { NOTE_MAX_LENGTH } from '../domain';

export const GolfRoundStatusDtoSchema = GolfRoundUpdateSchema.shape.status;
export type GolfRoundStatusDto = z.infer<typeof GolfRoundStatusDtoSchema>;

export const UpdateGolfRoundScoreRequestSchema = z.object({
  strokes: z.number().int().min(1).optional(),
  scoreToPar: z.number().int().optional(),
  thru: z.number().int().min(0).nullable().optional().describe('Holes completed in the round, at most the holes its slot gives a round (18 in golf); more is refused with 422 ROUND_THRU_BEYOND_HOLES. Playoff holes are never scored. Null clears it, for a golfer who has not started.'),
  status: GolfRoundStatusDtoSchema.optional(),
  missedCut: GolfRoundUpdateSchema.shape.missedCut,
  completedAt: z.iso.datetime().nullable().optional().describe('A round\'s completion time is its Game\'s, stamped when its last golfer finished. It and `missedCut` come from the feed on every event, test events included (#3870), and sending either is refused with 422 ROUND_VALUE_FEED_ONLY.'),
  note: z.string().trim().min(1).max(NOTE_MAX_LENGTH).nullable().describe('Why the admin is entering the round. Required on every event, test events included: the round (strokes, to par, holes thru and status together) is the admin\'s override, standing over the feed\'s (#3284, #3870). Null is refused with 422 ADMIN_OVERRIDE_NOTE_REQUIRED.'),
}).describe('A correction to one golfer\'s round. Each value sent is stored exactly as sent and nothing is derived from another: to par is not computed from strokes, and completedAt is not set by a FINISHED status. Omitted values keep what is stored.');
export type UpdateGolfRoundScoreRequest = z.infer<typeof UpdateGolfRoundScoreRequestSchema>;

// --- Published contract (#192) -------------------------------------------------
registerSchema('UpdateGolfRoundScoreRequest', UpdateGolfRoundScoreRequestSchema);
