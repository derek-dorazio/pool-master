/**
 * What the player rating job reads and writes (#2028): a
 * league's rating settings, its current Season's roster rows, its teams' completed Games with their
 * box score state and composite scores, and the rating stored on each roster row. Plus the rating
 * profiles the root admin reads and edits.
 */

import type { BackgroundJobRequest, CalendarWeek, PlatformRatingProfile, ProviderCode, ProviderSyncStart, RatingProfileNumbers } from '../domain';

/** A league as the rating job reads it. */
export interface RatingLeague {
  sportLeagueId: string;
  /** Its current Season; null for a league with none. */
  currentSeasonId: string | null;
  /** Its rating profile; null for a league never rated. */
  ratingProfile: RatingProfileNumbers | null;
  /** The composite a player's Game is valued by; null for a league with no player stats. */
  platformScoringProfileId: string | null;
  /** The provider its sync reads, whose box scores a missing history is read from (#2029); null for a league no provider syncs. */
  providerCode: ProviderCode | null;
  /** What starts that provider's syncs (#3393): a missing history is read only from one the clock starts. Null with no provider. */
  providerSyncStart: ProviderSyncStart | null;
}

/** One roster row of the current Season, with its position's baseline. */
export interface RatingRosterRow {
  rosterRowId: string;
  participantId: string;
  teamId: string;
  baselineRating: number;
  /** As stored now, so only a changed rating is written. */
  rating: number | null;
  ratingAsOfSeasonSlotId: string | null;
}

/** One of a Game's sides held by a TEAM participant. */
export interface RatingWindowSide {
  sportEventRoundMatchSideId: string;
  teamId: string;
}

/** A completed Game of a completed, non-test Season slot, with the teams that played it. */
export interface RatingWindowGame {
  sportEventRoundMatchGameId: string;
  sportEventId: string;
  /** Its sides held by TEAM participants. */
  sides: readonly RatingWindowSide[];
}

/** The side a player's stat rows in a Game are on: the team they played for in it (#2340). */
export interface RatingPlayerSide {
  sportEventRoundMatchGameId: string;
  participantId: string;
  sportEventRoundMatchSideId: string;
}

/** A league's window Games, newest first, and the side of every player who has stat rows in them. */
export interface RatingWindowHistory {
  games: RatingWindowGame[];
  playerSides: RatingPlayerSide[];
}

/**
 * A Season slot of the current or the previous Season that the league's selected provider mapping
 * matches by calendar week (#2142), not yet completed or cancelled: where a rating window can still
 * find Games (#2030, 26.4).
 */
export interface RatingWeekSlot {
  seasonSlotId: string;
  sportLeagueSeasonId: string;
  /** Its week by the one global calendar-week rule (`calendarWeek`), from its competition's first game. */
  week: CalendarWeek;
  /**
   * The event on it, and whether that event has placed any Game in it (26.4d): the events sync
   * makes an event for a slot with none, then reads the event's field (its Games) and its scores.
   * Null while the slot has no event.
   */
  event: { sportEventId: string; hasGames: boolean } | null;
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
  /** The league's rating settings; null for no such league. One read. */
  findLeague(sportLeagueId: string): Promise<RatingLeague | null>;
  /** The league's latest COMPLETED Season slot that is not test data; null before any. One read. */
  findAsOfSeasonSlotId(sportLeagueId: string): Promise<string | null>;
  /** The Season's roster rows at a position a field picks (#3715), with their positions' baselines. One read. */
  findRosterRows(sportLeagueSeasonId: string): Promise<RatingRosterRow[]>;
  /**
   * The league's completed Games in its COMPLETED, non-test Season slots of the current Season and
   * the one before it, newest first, each with its team sides, and the side of each player's stat
   * rows in each of them (one per player and Game): a window reaches across one Season boundary
   * and no further, which bounds the read. Three reads, however many players and Games.
   */
  findWindowGames(sportLeagueId: string, sportLeagueSeasonId: string): Promise<RatingWindowHistory>;
  /**
   * The league's non-test Season slots of the current Season and the one before it (the Seasons
   * `findWindowGames` reads) that its selected provider mapping matches by CALENDAR_WEEK, once their
   * competition's first game is read, still SCHEDULED or IN_PROGRESS (a COMPLETED slot's Games are
   * in the windows already, and a CANCELLED one has none), each with its rule week and its event.
   * Two reads, however many.
   */
  findUnfilledWeekSlots(sportLeagueId: string, sportLeagueSeasonId: string): Promise<RatingWeekSlot[]>;
  /** Which of the Games have score rows under the composite, and the scores. One read. */
  findGameScores(sportEventRoundMatchGameIds: readonly string[], platformScoringProfileId: string): Promise<RatingGameScores>;
  /**
   * Stores the ratings, all as of one slot and time, with the write's follow-up `jobs`, in one
   * transaction: rows sharing a rating are written together.
   */
  writeRatings(input: { writes: readonly RatingWrite[]; ratingAsOfSeasonSlotId: string | null; ratedAt: Date; jobs: readonly BackgroundJobRequest[] }): Promise<void>;
  /**
   * The stored rating of each of these participants on the event's Season roster, by participant;
   * one not rated, or on no roster (a team), is left out. One read, however many.
   */
  findFieldRatings(sportEventId: string, participantIds: readonly string[]): Promise<Map<string, number>>;
}

/** A rating profile as the root admin's list shows it, with how many sport leagues name it. */
export interface PlatformRatingProfileSummary extends PlatformRatingProfile {
  sportLeagueCount: number;
}

export interface PlatformRatingProfileRepository {
  /** Every profile, by code, each with its sport league count. Two reads, however many. */
  findAll(): Promise<PlatformRatingProfileSummary[]>;
  /** Whether a profile with this id exists. */
  exists(id: string): Promise<boolean>;
}
