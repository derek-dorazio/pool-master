/**
 * The contest tiebreaker as the API sends it (#368, #2018): what an entry guesses, and the range
 * a save takes. A client reads it to show the guess input; it holds no range of its own.
 */
import { z } from 'zod';
import { registerSchema } from './schema-registry';
import { TiebreakerKind } from '@poolmaster/contract';

export const ContestTiebreakerDtoSchema = z.object({
  kind: z.enum(TiebreakerKind).describe('What the guess is of: WINNING_SCORE_TO_PAR, the event winner\'s total against par; GAME_TOTAL_POINTS, the combined score of the slot\'s tiebreaker game.'),
  min: z.number().int().describe('The lowest guess a save takes.'),
  max: z.number().int().describe('The highest guess a save takes; at least `min`. A guess outside the range is refused with 422 CONTEST_TIEBREAKER_OUT_OF_RANGE.'),
}).describe('A contest\'s tiebreaker: entries tied on score in a slot are ordered by the guess closest to the actual value; entries still tied, or with no guess, share their place or follow.');
export type ContestTiebreakerDto = z.infer<typeof ContestTiebreakerDtoSchema>;

registerSchema('ContestTiebreakerDto', ContestTiebreakerDtoSchema);
