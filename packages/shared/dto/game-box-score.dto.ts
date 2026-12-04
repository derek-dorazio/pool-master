/**
 * A test event's box score (#2031, slice 27.1): a root admin's per-player stat lines for one Game
 * of a test event, written through the one box score writer the feed's lines go through, so the
 * Game's players are scored and a settled card's finding follows unchanged. A real event's box
 * scores come from its feed alone (ADR 0013).
 */
import { z } from 'zod';
import { SportStat } from '@poolmaster/shared/domain';
import { registerSchema } from './schema-registry';

/** The most players one Game's box score names: both rosters, with room to spare. */
export const GAME_BOX_SCORE_LINES_MAX = 200;

export const GameBoxScoreStatSchema = z.object({
  stat: z.enum(SportStat).describe('The stat, as the league\'s box scores count it.'),
  value: z.number().int().describe('The player\'s total of the stat in the Game, stored exactly as sent; below zero where the stat can be, as rushing yards are for a run that lost ground.'),
}).describe('One stat of a player\'s line.');

export const GameBoxScoreLineSchema = z.object({
  participantId: z.uuid().describe('The player, one of the league\'s participants.'),
  teamParticipantId: z.uuid().describe('The team the player played for in this Game: one of its two sides. A player with stat rows in the Game already keeps their side.'),
  stats: z.array(GameBoxScoreStatSchema).max(50).describe('Every stat of the line; a player\'s stored stats in the Game become exactly these. A stat named twice is taken at its last value.'),
}).describe('One player\'s line in the Game.');
export type GameBoxScoreLine = z.infer<typeof GameBoxScoreLineSchema>;

export const GameBoxScoreRequestSchema = z.object({
  lines: z.array(GameBoxScoreLineSchema).min(1).max(GAME_BOX_SCORE_LINES_MAX),
}).describe('A test Game\'s box score, or a correction to it: one line per player named. Players not named keep the rows they have.');
export type GameBoxScoreRequest = z.infer<typeof GameBoxScoreRequestSchema>;

export const GameBoxScoreResponseSchema = z.object({
  changed: z.boolean().describe('Whether the Game\'s stat rows changed: false when every line matched what was stored.'),
  rowsWritten: z.number().int().min(0).describe('Stat rows the Game holds after the write, when it changed; 0 when it did not.'),
}).describe('What a box score write did.');
export type GameBoxScoreResponse = z.infer<typeof GameBoxScoreResponseSchema>;

// --- Published contract (#192) -------------------------------------------------
registerSchema('GameBoxScoreRequest', GameBoxScoreRequestSchema);
registerSchema('GameBoxScoreResponse', GameBoxScoreResponseSchema);
