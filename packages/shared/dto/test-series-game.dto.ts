/**
 * One Game of a test event's series (#2031, slice 27.2b): a root admin's write of a best-of
 * series' or a two-legged tie's Game, the way test data gives a series its Games. The Game is
 * created or scored through the sync's own Game write; the series' result stays the match result
 * route's. A real event's Games come from its feed alone (domain-model-concepts §4 *Not in the model*).
 */
import { z } from 'zod';
import { HomeAway, MatchStatus } from '@poolmaster/shared/domain';
import { registerSchema } from './schema-registry';

const TestSeriesGameSideSchema = z.object({
  sideNumber: z.number().int().min(1).max(2).describe('The match\'s side: 1 or 2.'),
  score: z.number().int().min(0).nullable().describe('The side\'s score in the Game, overtime included; null before it starts.'),
  homeAway: z.enum(HomeAway).describe('Where the side played this Game: HOME, AWAY, or NONE at a neutral site.'),
}).describe('One side\'s result in the Game.');

const TestSeriesGameRequestSchema = z.object({
  scheduledAt: z.iso.datetime().describe('When the Game starts. Set when the Game is made; a later write sends the same time.'),
  status: z.enum(MatchStatus).describe('The Game\'s status, as sent: never worked out from the scores.'),
  completedAt: z.iso.datetime().nullable().describe('When a COMPLETED Game finished; null for any other status.'),
  sides: z.array(TestSeriesGameSideSchema).max(2).describe('Both sides\' results, each side once (422 TEST_SERIES_GAME_INVALID otherwise).'),
}).describe('A test series\' Game, or a correction to it.');
export type TestSeriesGameRequest = z.infer<typeof TestSeriesGameRequestSchema>;

const TestSeriesGameResponseSchema = z.object({
  sportEventRoundMatchGameId: z.uuid().describe('The Game written.'),
  created: z.boolean().describe('Whether the write made the Game: false when it corrected one already there.'),
}).describe('What a test series Game write did.');
export type TestSeriesGameResponse = z.infer<typeof TestSeriesGameResponseSchema>;

// --- Published contract (#192) -------------------------------------------------
registerSchema('TestSeriesGameRequest', TestSeriesGameRequestSchema);
registerSchema('TestSeriesGameResponse', TestSeriesGameResponseSchema);
