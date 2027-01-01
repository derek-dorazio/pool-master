/**
 * A root admin's stats for one player in one Game (#3284): a correction over the feed's box score on
 * a real event, or a fill of a stat it never sent, each its own override with one note. A Game's
 * whole box score comes from its feed, or on a test event from its loaded documents (#3290).
 */
import { z } from 'zod';
import { NOTE_MAX_LENGTH } from '../domain/text-lengths';
import { SportStat } from '@poolmaster/shared/domain';
import { registerSchema } from './schema-registry';
import { SettledResultEntryConsequenceDtoSchema } from './admin-consequence.dto';

const GameBoxScoreStatSchema = z.object({
  stat: z.enum(SportStat).describe('The stat, as the league\'s box scores count it.'),
  value: z.number().int().describe('The player\'s total of the stat in the Game, stored exactly as sent; below zero where the stat can be, as rushing yards are for a run that lost ground.'),
}).describe('One stat of a player\'s line.');

/** The most stats one player's line names. */
const PLAYER_STATS_MAX = 50;

const PlayerGameStatsRequestSchema = z.object({
  stats: z.array(GameBoxScoreStatSchema).min(1).max(PLAYER_STATS_MAX).describe('The stats entered, each named once (400 BAD_REQUEST otherwise): each takes the value sent, and every other stat of the player\'s line keeps what is stored.'),
  note: z.string().trim().min(1).max(NOTE_MAX_LENGTH).nullable().describe('Why the stats are entered: required on every event, test events included, where each stat is a correction over the feed, or a fill of one the feed never sent (#3870; 422 ADMIN_OVERRIDE_NOTE_REQUIRED without one).'),
}).describe('A root admin\'s stats for one player in one Game (#3284): a list of stats with one note, written together.');
export type PlayerGameStatsRequest = z.infer<typeof PlayerGameStatsRequestSchema>;

const PlayerGameStatsResponseSchema = z.object({
  participantId: z.uuid().describe('The player (SportLeagueParticipantDto id).'),
  gameId: z.uuid().describe('The Game.'),
  stats: z.array(GameBoxScoreStatSchema).describe('Every stat of the player\'s line in the Game, as stored after the entry, in stat order.'),
  entry: SettledResultEntryConsequenceDtoSchema.describe('What the entry did to a settled slot of the event, on every event, test events included (#3870).'),
}).describe('A player\'s line in a Game after a root admin\'s stats were saved, with what the entry did.');
export type PlayerGameStatsResponse = z.infer<typeof PlayerGameStatsResponseSchema>;

// --- Published contract (#192) -------------------------------------------------
registerSchema('PlayerGameStatsRequest', PlayerGameStatsRequestSchema);
registerSchema('PlayerGameStatsResponse', PlayerGameStatsResponseSchema);
