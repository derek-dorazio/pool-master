/**
 * A Season slot's confirmed games (#2349), as a root admin reads and sets them. A game whose feed
 * names no place for it (a bowl, a conference title game) is placed only so, never by its date; the
 * choices are the Season's own feed games, and the slot's window only proposes them.
 */
import { z } from 'zod';
import { SLOT_GAMES_MAX } from '../domain/slot-matching';
import { registerSchema } from './schema-registry';
import { ProviderSyncFindingDtoSchema } from './sync-findings.dto';

const SeasonSlotGameTeamDtoSchema = z.object({
  feedId: z.string().describe('The provider\'s id for the team.'),
  name: z.string().nullable().describe('The team\'s name where it is one of the Season\'s teams; null otherwise.'),
}).describe('One team of a feed game.');

const SeasonSlotGameDtoSchema = z.object({
  gameId: z.string().describe('The provider\'s id for the game: what a root admin confirms.'),
  startsAt: z.iso.datetime().describe('The game\'s start, as the feed dates it.'),
  teams: z.array(SeasonSlotGameTeamDtoSchema).describe('Its teams, as the feed sends them.'),
  seasonSlotId: z.uuid().nullable().describe('The Season slot it is confirmed on (SportLeagueSeasonSlotDto.id); null while it is on none.'),
  proposed: z.boolean().describe('Whether the slot\'s window holds its start: a proposal only, which places nothing.'),
}).describe('One of the Season\'s feed games with no place of its own.');

const SeasonSlotGamesDtoSchema = z.object({
  seasonSlotId: z.uuid().describe('The Season slot (SportLeagueSeasonSlotDto.id).'),
  confirmable: z.boolean().describe('Whether the league\'s provider places the slot by confirmed games: only such a slot takes them.'),
  editable: z.boolean().describe('Whether a root admin can set its games now: a confirmable slot, until the event playing it is released, and never once the Season\'s championship year is closing or settled.'),
  windowStartsAt: z.iso.datetime().nullable().describe('The start of the slot\'s window, which proposes games; null while it has none.'),
  windowEndsAt: z.iso.datetime().nullable().describe('The end of the slot\'s window, exclusive; null while it has none.'),
  games: z.array(SeasonSlotGameDtoSchema).describe('The Season\'s feed games with no place of their own, by start, read from the provider now; empty for a slot that is not confirmable.'),
  findings: z.array(ProviderSyncFindingDtoSchema).describe('The open sync findings these games settle (#2375), as the Findings list has them, most recently seen first: the Season\'s GAMES_UNPLACED (feed games no slot holds yet) and a GAME_PLACEMENT_CONFLICT on any game listed here (a confirmed game a seat would also take). Empty for a slot that is not confirmable.'),
}).describe('A Season slot\'s confirmed games and the feed games it can take.');
export type SeasonSlotGamesDto = z.infer<typeof SeasonSlotGamesDtoSchema>;

export const SeasonSlotGamesResponseSchema = z.object({
  slot: SeasonSlotGamesDtoSchema,
});
export type SeasonSlotGamesResponse = z.infer<typeof SeasonSlotGamesResponseSchema>;

const SetSeasonSlotGamesRequestSchema = z.object({
  gameIds: z.array(z.string().min(1).max(200)).max(SLOT_GAMES_MAX).describe('Every game the slot holds, by the provider\'s id (SeasonSlotGameDto.gameId): the slot keeps exactly these, and one confirmed on another slot moves here. Empty takes every game off it.'),
});
export type SetSeasonSlotGamesRequest = z.infer<typeof SetSeasonSlotGamesRequestSchema>;

registerSchema('SeasonSlotGameTeamDto', SeasonSlotGameTeamDtoSchema);
registerSchema('SeasonSlotGameDto', SeasonSlotGameDtoSchema);
registerSchema('SeasonSlotGamesDto', SeasonSlotGamesDtoSchema);
registerSchema('SeasonSlotGamesResponse', SeasonSlotGamesResponseSchema);
registerSchema('SetSeasonSlotGamesRequest', SetSeasonSlotGamesRequestSchema);
