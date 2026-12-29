/**
 * What the player rating job (#2028) reads and writes on the roster rows, which the participants
 * owner holds, and what each other owner answers it with. `RatingFactsReader` joins them into what
 * the job rates by. Plus the rating profiles the root admin reads and edits.
 */

import type { BackgroundJobRequest, PlatformRatingProfile, RatingProfileNumbers } from '../domain';

/** A sport league's own settings for its ratings (`SportLeagueRepository.findRatingSettings`), each null while it has none. */
export interface SportLeagueRatingSettings {
  currentSeasonId: string | null;
  /** The rating profile it names; null for a league never rated. */
  platformRatingProfileId: string | null;
  /** The composite a player's Game is valued by; null for a league with no player stats. */
  platformScoringProfileId: string | null;
}

/** One rostered player's rating as stored (`PlayerRatingRepository.findStoredRatings`). */
export interface StoredRosterRating {
  rosterRowId: string;
  participantId: string;
  /** The Season team they are on, and the position they play: the sport catalog's rows. */
  seasonTeamId: string;
  positionId: string;
  /** As stored now, so only a changed rating is written; null before the first. */
  rating: number | null;
  ratingAsOfSeasonSlotId: string | null;
}

/** A completed Game with who plays on each side of it (`SlotPlayReader.findCompletedGames`). */
export interface CompletedSlotGame {
  sportEventRoundMatchGameId: string;
  sportEventId: string;
  seasonSlotId: string;
  /** Its number in its Match. */
  gameNumber: number;
  /** Its Match's kickoff, which is Game 1's (`gameKickoffOf`); null while not known. */
  matchKickoff: Date | null;
  /** The sides held by a participant. */
  sides: ReadonlyArray<{ sportEventRoundMatchSideId: string; participantId: string }>;
}

/** The side a player's stat rows in a Game are on: the team they played for in it (#2340). */
export interface RatingPlayerSide {
  sportEventRoundMatchGameId: string;
  participantId: string;
  sportEventRoundMatchSideId: string;
}

/** The scores of a window's Games under one composite. */
export interface RatingGameScores {
  /** Games with any score row under the composite. */
  gameIdsScored: ReadonlySet<string>;
  /** Each player's score in each scored Game, by Game then player. */
  scoreByGameAndPlayer: ReadonlyMap<string, ReadonlyMap<string, number>>;
}

/** One roster row's new rating. */
export interface RatingWrite {
  rosterRowId: string;
  rating: number;
}

export interface PlayerRatingRepository {
  /**
   * The stored rating of each of a Season's rostered players at one of these positions, in a fixed
   * order. One read; none for no positions.
   * Called by: `RatingFactsReader`, for the positions a field picks (#3715).
   * Don't use for: the ratings a field is ordered by (`findRatingsOfParticipants`).
   */
  findStoredRatings(sportLeagueSeasonId: string, positionIds: readonly string[]): Promise<StoredRosterRating[]>;
  /**
   * Stores the ratings, all as of one slot and time, with the write's follow-up `jobs`, in one
   * transaction: rows sharing a rating are written together.
   * Called by: `PlayerRatingService.rateLeague`.
   */
  writeRatings(input: { writes: readonly RatingWrite[]; ratingAsOfSeasonSlotId: string | null; ratedAt: Date; jobs: readonly BackgroundJobRequest[] }): Promise<void>;
  /**
   * The stored rating of each of these participants on a Season's rosters, by participant; one not
   * rated, or on no roster (a team), is left out. One read, however many.
   * Called by: `FieldRatingsReader`, for the Season of the event whose field is ordered.
   * Don't use for: what the rating job writes over (`findStoredRatings`).
   */
  findRatingsOfParticipants(sportLeagueSeasonId: string, participantIds: readonly string[]): Promise<Map<string, number>>;
}

export interface PlatformRatingProfileRepository {
  /**
   * Every profile, by code, for the root admin's list. One read.
   * Called by: `PlatformRatingProfileService.list`, which asks the sport catalog how many leagues name each.
   */
  findAll(): Promise<PlatformRatingProfile[]>;
  /**
   * The numbers one profile rates by; null for none. One read. Called by: `RatingFactsReader`.
   * Don't use for: whether it exists (`exists`).
   */
  findNumbers(id: string): Promise<RatingProfileNumbers | null>;
  /** Whether a profile with this id exists. */
  exists(id: string): Promise<boolean>;
}
