/**
 * A root admin's result for one runner of a race (#3284), over the feed's on a synced event. Every
 * value is entered by the admin and stored exactly as sent; the server derives none of them. A race's
 * whole finishing order comes from its feed, or on a test event from its loaded documents (#3290).
 * What a runner's result is reads back through SportEventParticipantDto's `race` block.
 */
import { z } from 'zod';
import { GameSideStatus, NOTE_MAX_LENGTH } from '@poolmaster/shared/domain';
import { registerSchema } from './schema-registry';

// --- Published contract (#192) -------------------------------------------------
/**
 * A root admin's result for one runner (#3284): how its race ended and its place, entered whole.
 * Stored exactly as sent; the server derives neither from the other.
 */
const EnterRaceResultRequestSchema = z.object({
  status: z.enum(GameSideStatus).describe('How the race ended for the runner.'),
  position: z.number().int().min(1).nullable().describe('The runner\'s finishing place (1 the winner; a dead heat shares a place). Only a finisher has one: a place for any other status is refused with 422 RACE_RESULT_ROWS_INVALID. Null for a finisher not yet placed.'),
  note: z.string().trim().min(1).max(NOTE_MAX_LENGTH).nullable().describe('Why the admin is entering the result. Required on every event, test events included, where the result is the admin\'s override over the feed\'s (#3284, #3870).'),
}).describe('One runner\'s result in one session of a race, entered whole.');
export type EnterRaceResultRequest = z.infer<typeof EnterRaceResultRequestSchema>;

registerSchema('EnterRaceResultRequest', EnterRaceResultRequestSchema);
