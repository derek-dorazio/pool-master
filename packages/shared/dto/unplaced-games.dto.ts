/**
 * The provider games an event's bracket holds no match for (#3737), as a root admin reads them
 * behind the event's GAMES_UNPLACED finding: each with its round, its teams and a typed reason.
 */
import { z } from 'zod';
import { UnplacedProviderGameReason } from '@poolmaster/shared/domain';
import { registerSchema } from './schema-registry';

const UnplacedGameTeamDtoSchema = z.object({
  feedId: z.string().describe('The provider\'s id for the team.'),
  name: z.string().nullable().describe('The team\'s name where it is on the event\'s field; null otherwise.'),
}).describe('One team of an unplaced provider game.');

const UnplacedGameDtoSchema = z.object({
  providerGameId: z.string().nullable().describe('The provider\'s id for the game (its first game, for a series); null where the provider lists none.'),
  roundNumber: z.number().int().min(1).nullable().describe('The event\'s round the game\'s slot or teams put it in; null where its slot plays several rounds and it names none (ROUND_NOT_STATED).'),
  home: UnplacedGameTeamDtoSchema.nullable().describe('Its home team; null for a game listed before its teams are known.'),
  away: UnplacedGameTeamDtoSchema.nullable().describe('Its away team; null for a game listed before its teams are known.'),
  reason: z.enum(UnplacedProviderGameReason).describe('Why no match holds it: ROUND_NOT_STATED (its slot plays several rounds and it names none), RESEED_PAIRED_DIFFERENTLY (its reseeded round is ready, and the provider pairs the teams differently from the reseed), FITS_NO_MATCH (every match of its round has its teams, and none pairs these).'),
}).describe('One provider game no match of the event holds.');
export type UnplacedGameDto = z.infer<typeof UnplacedGameDtoSchema>;

const SportEventUnplacedGamesResponseSchema = z.object({
  games: z.array(UnplacedGameDtoSchema).describe('The provider games no match holds, unstated rounds first, then by round; empty when every game the provider lists is placed or still waits on its round.'),
});
export type SportEventUnplacedGamesResponse = z.infer<typeof SportEventUnplacedGamesResponseSchema>;

registerSchema('UnplacedGameTeamDto', UnplacedGameTeamDtoSchema);
registerSchema('UnplacedGameDto', UnplacedGameDtoSchema);
registerSchema('SportEventUnplacedGamesResponse', SportEventUnplacedGamesResponseSchema);
