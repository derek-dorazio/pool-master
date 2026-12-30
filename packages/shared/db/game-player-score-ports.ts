/**
 * Players' composite scores (#2027, plan §5): a Game's score rows
 * (`SportEventRoundMatchGamePlayerScore`), the player scores owner's, and the profiles they are
 * scored by, the profiles owner's.
 */

import type { RatingGameScores } from './player-rating-ports';
import type { SportStat } from '../domain';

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

/** The Games a contest's players are scored in: the event's, placed in the Season slots the contest covers. */
export interface CoveredGames {
  sportEventId: string;
  seasonSlotIds: readonly string[];
}

/** One player's score rows over some Games, summed. */
export interface CompositeScoreSum {
  participantId: string;
  total: number;
  /** How many of the Games hold a score of theirs. */
  gameCount: number;
  /** When the latest of the rows was written. */
  asOf: Date;
}

/** The player scores owner's one port: each player's composite score in each Game, under each profile it is scored by. */
export interface GamePlayerScoreRepository {
  /**
   * These players' scores under one profile, summed over the covered Games by the database (#2030);
   * a player with none is left out. One read however many players or Games; none for no player or slot.
   * Called by: `CompositeTotalsReader`, for a contest's board and its settlement.
   * Don't use for: each Game's own scores (`findScoresUnder`), or the stats beside a total
   * (`GamePlayerStatRepository.sumStats`).
   */
  sumScores(platformScoringProfileId: string, games: CoveredGames, participantIds: readonly string[]): Promise<CompositeScoreSum[]>;
  /**
   * Which of these Games have score rows under one composite, and each player's score in them. One
   * read; none for no Games.
   * Called by: `RatingFactsReader`, for a rating window's Games.
   * Don't use for: a contest's totals (`sumScores`), or the rows a scoring replaces (`findGameScores`).
   */
  findScoresUnder(platformScoringProfileId: string, sportEventRoundMatchGameIds: readonly string[]): Promise<RatingGameScores>;
  /**
   * The score rows each Game holds under the profiles named for it, as `replaceGameScores` would
   * replace them (#2809): a scoring that would write the same rows writes nothing. One read.
   * Called by: `GamePlayerScoreService`.
   * Don't use for: a rating window's scores (`findScoresUnder`).
   */
  findGameScores(games: readonly { sportEventRoundMatchGameId: string; platformScoringProfileIds: readonly string[] }[]): Promise<GamePlayerScoreRow[]>;
  /**
   * Replaces each Game's score rows under the profiles named for it with these, in one
   * transaction; its rows under any other profile are kept. Answers false, having written
   * nothing, when a scoring of the same Games running alongside wrote a row first (the unique
   * key refused one of these), so the caller scores again from the stats as they now stand.
   * Called by: `GamePlayerScoreService`, the one writer of a score.
   * Don't use for: marking a Game's final box score read (`GamePlayerStatRepository.markFinalBoxScores`).
   */
  replaceGameScores(input: {
    sportLeagueId: string;
    games: readonly { sportEventRoundMatchGameId: string; platformScoringProfileIds: readonly string[] }[];
    rows: readonly GamePlayerScoreRow[];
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
  /**
   * These profiles' weights, each in its profile's order, by profile id; an unknown id is left out.
   * One read; none for no ids.
   * Called by: `GamePlayerScoreService`, to score a Game; `CompositeTotalsReader`, for a stat line.
   * Don't use for: a sport league's profile (`findBySportLeague`).
   */
  findWeights(ids: readonly string[]): Promise<ReadonlyMap<string, readonly ScoringProfileWeight[]>>;
}

/** A sport league's scoring profile, as a public page shows it: its code and its weights in order. */
export interface SportLeagueScoringProfile {
  code: string;
  /** In the profile's order. */
  weights: ScoringProfileWeight[];
}
