/**
 * A root admin's call-off of an event's round (#3700): the read that says whether it can be made
 * and what it reaches, and the call-off itself.
 */
import { z } from 'zod';
import { ROUND_CALL_OFF_REFUSALS, NOTE_MAX_LENGTH } from '@poolmaster/shared/domain';
import { RoundCalledOffEntryConsequenceDtoSchema } from './admin-consequence.dto';
import { registerSchema } from './schema-registry';

const RoundCallOffResponseSchema = z.object({
  roundNumber: z.number().int().min(1).describe('The event\'s round (SportEventRoundDto.roundNumber).'),
  refusal: z.enum(ROUND_CALL_OFF_REFUSALS).nullable().describe('Why the round cannot be called off, the code callOffEventRound refuses with: CHAMPIONSHIP_YEAR_CLOSED once the event\'s championship year is closing or settled; ROUND_CALL_OFF_NOT_SUPPORTED when the event\'s kind of scoring has no called-off round, or for a head-to-head round played in series, whose call-off is not supported yet; '
    + 'ROUND_HOLDS_NO_GAMES for a head-to-head round with no Games; MATCH_IN_BRACKET when a match of it sends its winner on; MATCH_ALREADY_PLAYED while a game of it is played or under way; '
    + 'ADMIN_OVERRIDE_SAME_AS_FEED when it is already called off; ADMIN_OVERRIDE_REMOVE_TO_RESTORE when a Game\'s standing correction is the one its removal calls off. Null when the call-off can be made: only then is it offered.'),
  noteRequired: z.boolean().describe('Whether the call-off must carry a note saying why: true on every event, test events included, where it is a root admin\'s override (#3870). callOffEventRound refuses one without a note with 422 ADMIN_OVERRIDE_NOTE_REQUIRED.'),
  consequence: RoundCalledOffEntryConsequenceDtoSchema.describe('What the call-off reaches. With a refusal, gameCount is 0.'),
}).describe('Whether a root admin can call off the event\'s round, and what it would reach.');
export type RoundCallOffResponse = z.infer<typeof RoundCallOffResponseSchema>;

const CallOffEventRoundRequestSchema = z.object({
  note: z.string().trim().min(1).max(NOTE_MAX_LENGTH).nullable().describe('Why the round is called off, such as where the league announced it. Required on every event, test events included, where the call-off is the admin\'s override over the feed\'s (#3870).'),
}).describe('A root admin\'s call-off of one round (#3700).');
export type CallOffEventRoundRequest = z.infer<typeof CallOffEventRoundRequestSchema>;

const CallOffEventRoundResponseSchema = z.object({
  roundNumber: z.number().int().min(1).describe('The round called off (SportEventRoundDto.roundNumber).'),
  entry: RoundCalledOffEntryConsequenceDtoSchema.describe('What the call-off reached, counted before it was written.'),
}).describe('What a root admin\'s call-off of a round did. The event\'s rounds and Games as they stand after are read through the event\'s own reads.');
export type CallOffEventRoundResponse = z.infer<typeof CallOffEventRoundResponseSchema>;

registerSchema('RoundCallOffResponse', RoundCallOffResponseSchema);
registerSchema('CallOffEventRoundRequest', CallOffEventRoundRequestSchema);
registerSchema('CallOffEventRoundResponse', CallOffEventRoundResponseSchema);
