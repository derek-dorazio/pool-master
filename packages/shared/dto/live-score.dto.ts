/**
 * LiveScoreResult — typed result returned by `SportDataProvider.getLiveScores`.
 *
 * Per plans/117 §10.2 the live-score path is normalized at the adapter
 * boundary into a category-discriminated union, replacing the legacy
 * untyped `ProviderStatEvent[]` shape. Each adapter implements one category.
 * Schemas are Zod-validated in `publishLiveScoreUpdate` per plans/117 §10.3 —
 * malformed adapter payloads fail validation on entry, not inside the
 * persistence path.
 *
 * A category arrives with the scoring code that persists it (#605): GOLF for stroke play, GAME
 * for head-to-head games (#1496), RACE for finish position (#2045).
 */

import { z } from 'zod';
import { GameSideStatus, PeriodKind, ProviderGameState } from '@poolmaster/shared/domain';

// ============================================================================
// Per-category update schemas
// ============================================================================

/**
 * GOLF — per-event per-participant golf round update.
 *
 * Adapters emit `participantExternalId` (the provider-side identifier they
 * know — e.g. a golf provider's player id).
 * `publishLiveScoreUpdate` resolves it to the internal
 * `SportEventParticipant.id` UUID before persisting; the design plan §10.2
 * field name `sportEventParticipantId` refers to that internal column,
 * which adapters cannot reach without a DB lookup. Keeping the resolution
 * at the boundary preserves the adapter contract as a pure data shape.
 */
export const GolfRoundUpdateSchema = z.object({
  participantExternalId: z.string().min(1).describe(
    'Provider-side participant identifier; resolved to SportEventParticipant.id before persistence.',
  ),
  round: z.number().int().min(1).max(8),
  strokes: z.number().int().min(0).nullable().describe(
    'Per-round strokes. Null when the provider only exposes cumulative scoreToPar without per-round detail. Persistence skips rounds with null strokes.',
  ),
  scoreToPar: z.number().int(),
  thru: z.number().int().min(0).optional().describe(
    'Number of completed holes in this round when the provider reports an in-progress round. Playoff holes are not part of any round (#118).',
  ),
  status: z.enum(GameSideStatus).nullable().describe(
    'How the golfer\'s round ended, as its FIELD Game side records it; null while they are still playing it. A withdrawal is DID_NOT_FINISH, a disqualification DISQUALIFIED.',
  ),
  missedCut: z.boolean().optional().describe(
    'True on the last round of a golfer the cut eliminated: that round is FINISHED, and the cut is their standing\'s (ELIMINATED). Left out otherwise.',
  ),
  completedAt: z.iso.datetime().optional(),
  place: z.object({
    position: z.number().int().min(1).describe('The golfer\'s place on the event\'s leaderboard, as the feed states it.'),
    tied: z.boolean().describe('True when the feed shows the place as shared ("T4").'),
  }).optional().describe(
    'The golfer\'s place on the leaderboard where the feed states one (#2352); the same on each of the golfer\'s rounds. Left out when the feed states none (a golfer out at the cut, or no place yet): the place is then worked out from to-par.',
  ),
}).describe('Golf round update emitted by golf adapters per plans/117 §6.1.');
export type GolfRoundUpdate = z.infer<typeof GolfRoundUpdateSchema>;

/**
 * One period of a game as the feed reports it (#2476): a period of play, or an overtime numbered
 * from 1, with the points each team the provider lists scored in it. A shoot-out is not a period
 * here: it has its own fields.
 */
const GamePeriodScoreUpdateSchema = z.object({
  kind: z.enum([PeriodKind.REGULAR, PeriodKind.OVERTIME]),
  periodNumber: z.number().int().min(1).describe('The period\'s number within its kind: the first quarter is REGULAR 1, the first overtime OVERTIME 1.'),
  home: z.number().int().min(0).describe('The points the team the provider lists at home scored in the period.'),
  away: z.number().int().min(0).describe('The points the team the provider lists away scored in the period.'),
}).describe('One period of a game with both teams\' points in it.');
export type GamePeriodScoreUpdate = z.infer<typeof GamePeriodScoreUpdateSchema>;

/**
 * GAME — one head-to-head game as the provider reports it (#1496). Each side is the provider's
 * team id, resolved to the match's side through the team's provider mapping, so a provider that
 * lists the teams the other way round from the match still scores the right side. Home and away
 * are the feed's own words and exist only at this boundary: the game-score writer maps them to the
 * match's numbered sides, and nothing past it reads them.
 */
export const GameScoreUpdateSchema = z.object({
  providerGameId: z.string().min(1).describe('Provider-side game identifier; the Game mapped to it takes its score (#2007).'),
  gameNumber: z.number().int().min(1).optional().describe('The game\'s number in its best-of series, in the order the provider plays them (#2007); left out for a single game, which is its match\'s Game 1.'),
  homeTeamExternalId: z.string().min(1).describe('Provider-side identifier of the team the provider lists at home.'),
  awayTeamExternalId: z.string().min(1).describe('Provider-side identifier of the team the provider lists away.'),
  scheduledAt: z.iso.datetime().optional().describe(
    'When the game kicks off, where the feed says (10h.2d). A competition whose field comes from its seats links a game to its match only if it kicks off after both sides were set, so a game without it is not linked there.',
  ),
  state: z.enum(ProviderGameState),
  homeScore: z.number().int().min(0).nullable().describe('The home team\'s score; null before the game starts.'),
  awayScore: z.number().int().min(0).nullable().describe('The away team\'s score; null before the game starts.'),
  homeShootoutScore: z.number().int().min(0).nullable().optional()
    .describe('The home team\'s shoot-out score, for a game level after extra time and settled by a shoot-out (#1532); left out or null otherwise.'),
  awayShootoutScore: z.number().int().min(0).nullable().optional()
    .describe('The away team\'s shoot-out score, beside `homeShootoutScore`.'),
  periodScores: z.array(GamePeriodScoreUpdateSchema).optional().describe(
    'Each period the feed says is over, with both teams\' points in it (#2476), and the one in play only once the game is FINAL; left out where the feed sends no period scores. A FINAL game\'s periods are checked against its slot\'s period count and its total before they are written.',
  ),
}).describe('Head-to-head game update emitted by game adapters.');
export type GameScoreUpdate = z.infer<typeof GameScoreUpdateSchema>;

/**
 * RACE — one session of a field event, with every runner's result in it as the provider reports
 * it (#2045): a Formula 1 weekend's race. Each runner is the provider's id for them, resolved to
 * the event's field through their provider mapping. The writer plays only the sessions of the
 * league's session types, each as its Round (`sessionRounds`).
 */
const RaceRunnerUpdateSchema = z.object({
  participantExternalId: z.string().min(1).describe('Provider-side runner identifier; resolved to the event\'s field before persistence.'),
  status: z.enum(GameSideStatus).describe('How the runner\'s session ended: FINISHED with a place, or how they went out.'),
  position: z.number().int().min(1).nullable().describe('The runner\'s finishing place; null unless FINISHED.'),
}).describe('One runner\'s result in a session.');
export type RaceRunnerUpdate = z.infer<typeof RaceRunnerUpdateSchema>;

export const RaceSessionUpdateSchema = z.object({
  providerSessionId: z.string().min(1),
  sessionType: z.string().min(1).describe('The session\'s type, exactly as the provider sends it ("Race").'),
  startsAt: z.iso.datetime().nullable(),
  isOfficial: z.boolean().describe('Whether the provider marks the session final: its results are official.'),
  runners: z.array(RaceRunnerUpdateSchema),
}).describe('One session of a field event with its runners\' results.');
export type RaceSessionUpdate = z.infer<typeof RaceSessionUpdateSchema>;

// ============================================================================
// LiveScoreResult discriminated union
// ============================================================================

/**
 * A field event's arm (GOLF, RACE) carries the provider's id for the event it was read by: the
 * event's own id there (#2338). A GAME arm carries none (10h.3b, #2182): a game league's event is
 * read by its Season and slots, and its games reach their event through their own provider ids.
 */
const sportEventScope = {
  externalEventId: z.string().min(1).describe(
    'Provider-side SportEvent identifier; resolved to internal SportEvent.id before persistence, so persistence is filtered by event.',
  ),
};

export const LiveScoreResultSchema = z.discriminatedUnion('category', [
  z.object({
    category: z.literal('GOLF'),
    ...sportEventScope,
    rounds: z.array(GolfRoundUpdateSchema),
    final: z.boolean().optional().describe('The feed calls the tournament final (#2013): its slot completes on it. Absent or false while it is played.'),
    cancelled: z.boolean().optional().describe('The feed called the tournament off, cancelled or abandoned (18.A): its FIELD Games not yet completed are cancelled, so a slot none of whose rounds was completed is CANCELLED. Absent or false otherwise.'),
  }),
  z.object({
    category: z.literal('GAME'),
    games: z.array(GameScoreUpdateSchema),
  }),
  z.object({
    category: z.literal('RACE'),
    ...sportEventScope,
    sessions: z.array(RaceSessionUpdateSchema),
  }),
]);
export type LiveScoreResult = z.infer<typeof LiveScoreResultSchema>;
