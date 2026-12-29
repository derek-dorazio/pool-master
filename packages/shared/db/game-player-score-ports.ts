/**
 * What the composite score writer reads and writes (#2027, plan §5): the Games to score with the
 * profiles each is scored under, the profiles' weights, and a Game's player score rows
 * (`SportEventRoundMatchGamePlayerScore`).
 */

import type { RatingGameScores } from './player-rating-ports';
import type { SportStat } from '../domain';

/** A Game to score, with every profile it is scored under. */
export interface ScoringGame {
  sportEventRoundMatchGameId: string;
  sportEventRoundMatchId: string;
  sportLeagueId: string;
  /**
   * The league's profile, if it has one, and each profile a contest not yet final covering the
   * Game's slot names; each once.
   */
  platformScoringProfileIds: readonly string[];
  /**
   * Whether its Season slot is COMPLETED and not test data (#2028): a rating window may hold it,
   * so its new scores rate the league again.
   */
  inRatingWindow: boolean;
  /** The event the Game is played in. */
  sportEventId: string;
  /**
   * Whether a contest not yet final covering the Game's slot names a profile (#2681): its live
   * board is computed from these scores, so new ones change what they show.
   */
  contestScored: boolean;
  /** Whether the Game is already marked as having its final box score read (#2670). */
  finalBoxScoreRead: boolean;
}

/** One stat a profile counts: `points` for every `perUnits` of it. */
export interface ScoringProfileWeight {
  stat: SportStat;
  points: number;
  perUnits: number;
}

/** One player's composite score in one Game under one profile. */
export interface GamePlayerScoreRow {
  sportEventRoundMatchId: string;
  sportEventRoundMatchGameId: string;
  participantId: string;
  platformScoringProfileId: string;
  value: number;
}

/**
 * One stat of a player's line over a contest's covered Games (#2030): a stat the contest's scoring
 * profile weights, with that weight, and its stored values summed.
 */
export interface CompositeStat {
  weight: ScoringProfileWeight;
  value: number;
}

/**
 * One player's composite total over a contest's covered Games (#2030): the sum of their stored Game
 * scores under one profile, the Games scored, when the latest of them was written, and their stat
 * line, each stored box-score stat the profile weights summed over the same Games, in the profile's
 * order.
 */
export interface CompositeTotal {
  participantId: string;
  total: number;
  gameCount: number;
  asOf: Date;
  stats: CompositeStat[];
}

export interface GamePlayerScoreRepository {
  /** The Games, each with the profiles it is scored under. Two reads, however many Games. */
  findScoringGames(sportEventRoundMatchGameIds: readonly string[]): Promise<ScoringGame[]>;
  /**
   * The players' composite totals in one contest (#2030): their stored Game scores under the
   * contest's scoring profile (`Contest.platformScoringProfileId`), in the event's Games of the
   * Season slots the contest covers, summed per player, with their stat line over the same Games.
   * A player with no scored Game is left out, and a contest with no profile scores none. Three
   * reads, however many players or Games.
   */
  findCompositeTotals(input: { contestId: string; sportEventId: string; participantIds: readonly string[] }): Promise<CompositeTotal[]>;
  /**
   * Which of these Games have score rows under one composite, and each player's score in them. One
   * read; none for no Games. Called by: `RatingFactsReader`, for a rating window's Games.
   * Don't use for: a contest's totals (`findCompositeTotals`), or the rows a scoring replaces (`findGameScores`).
   */
  findScoresUnder(platformScoringProfileId: string, sportEventRoundMatchGameIds: readonly string[]): Promise<RatingGameScores>;
  /**
   * The score rows each Game holds under the profiles named for it, as `replaceGameScores` would
   * replace them (#2809): a scoring that would write the same rows writes nothing. One read.
   */
  findGameScores(games: readonly { sportEventRoundMatchGameId: string; platformScoringProfileIds: readonly string[] }[]): Promise<GamePlayerScoreRow[]>;
  /** The profiles' weights, by profile id. One read. */
  findProfileWeights(platformScoringProfileIds: readonly string[]): Promise<Map<string, ScoringProfileWeight[]>>;
  /**
   * Replaces each Game's score rows under the profiles named for it with these, in one
   * transaction; its rows under any other profile are kept. Answers false, having written
   * nothing, when a scoring of the same Games running alongside wrote a row first (the unique
   * key refused one of these), so the caller scores again from the stats as they now stand.
   * The mark on each Game of `finalBoxScoreGameIds` not marked yet that it has its final box score (#2670), at `scoredAt`.
   */
  replaceGameScores(input: {
    sportLeagueId: string;
    games: readonly { sportEventRoundMatchGameId: string; platformScoringProfileIds: readonly string[] }[];
    rows: readonly GamePlayerScoreRow[];
    finalBoxScoreGameIds?: readonly string[];
    scoredAt: Date;
  }): Promise<boolean>;
}

/** A scoring profile as the root admin's list reads it. */
export interface PlatformScoringProfile {
  id: string;
  code: string;
  description: string;
  /** In the profile's order. */
  weights: ScoringProfileWeight[];
}

/** The scoring profiles, which a migration seeds and nothing in the app edits. */
export interface PlatformScoringProfileRepository {
  /**
   * Every profile, by code, each with its weights, for the root admin's list. One read.
   * Called by: `PlatformScoringProfileService.list`, which asks the sport catalog how many leagues name each.
   * Don't use for: the profile a sport league names (`findBySportLeague`).
   */
  findAll(): Promise<PlatformScoringProfile[]>;
  /** Whether a profile with this id exists. */
  exists(id: string): Promise<boolean>;
  /**
   * The scoring profile each of these sport leagues names (`SportLeague.platformScoringProfileId`),
   * by sport league id, with its weights in the profile's order; a league naming none is left out.
   * One read however many leagues (#2507).
   */
  findBySportLeague(sportLeagueIds: readonly string[]): Promise<Map<string, SportLeagueScoringProfile>>;
}

/** A sport league's scoring profile, as a public page shows it: its code and its weights in order. */
export interface SportLeagueScoringProfile {
  code: string;
  /** In the profile's order. */
  weights: ScoringProfileWeight[];
}
