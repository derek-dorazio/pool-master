/**
 * An event's results as a root admin reads and corrects them (#3284): the Games of one match, or the
 * one Game of a round the whole field plays, each value with where it came from. The same rows for
 * every sport, since every result is a Game's or one of its sides'.
 */
import { z } from 'zod';
import { EnterableValueDtoSchema } from './admin-overrides.dto';
import { registerSchema } from './schema-registry';

const EventResultSideDtoSchema = z.object({
  sideNumber: z.number().int().min(1).describe('The side of the Game: what an entry of its result names it by.'),
  sportEventParticipantId: z.uuid().nullable().describe('The field row on the side; null until it is decided.'),
  name: z.string().nullable().describe('Its competitor\'s name; null until it is decided.'),
  values: z.array(EnterableValueDtoSchema).describe('The side\'s result, one entry per fact its event keeps: the same facts in the same order on every side, so they are a grid\'s columns. A match\'s side: GAME_SIDE_SCORE, and GAME_PERIOD_SCORES where its games keep a score by period. A field\'s: STROKE_PLAY_ROUND or RACE_RESULT.'),
}).describe('One side\'s result in a Game.');

const EventResultGameDtoSchema = z.object({
  gameId: z.uuid().describe('The Game: what an entry of a result names it by.'),
  gameNumber: z.number().int().min(1).describe('1 for a single game and for a field\'s round; a best-of series numbers its games in the order they are played.'),
  values: z.array(EnterableValueDtoSchema).describe('The Game\'s own facts: GAME_KICKOFF (a match\'s Game alone), then GAME_STATUS.'),
  sides: z.array(EventResultSideDtoSchema).describe('In the order to draw them: a match\'s in the order a schedule names the Game; a field\'s by finishing place, then score to par, then name, those with neither last.'),
}).describe('One Game\'s results.');

const EventResultsResponseSchema = z.object({
  games: z.array(EventResultGameDtoSchema).describe('In the order they are played. A round of the field has one Game once it has a result or is called off, and none before.'),
}).describe('The results of one match, or of one round of the field, each value with its source.');
export type EventResultsResponse = z.infer<typeof EventResultsResponseSchema>;

registerSchema('EventResultSideDto', EventResultSideDtoSchema);
registerSchema('EventResultGameDto', EventResultGameDtoSchema);
registerSchema('EventResultsResponse', EventResultsResponseSchema);
