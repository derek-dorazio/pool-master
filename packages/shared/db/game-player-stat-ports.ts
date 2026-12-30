/**
 * What the box score writer reads and writes (#2026): a Game's player stat rows
 * (`SportEventRoundMatchGamePlayerStat`) and the Games' sides. Which players and teams a box
 * score's feed ids name is the participants owner's answer
 * (`SportLeagueParticipantProviderMappingRepository.findOfKindInLeague`).
 */

import type { CoveredGames } from './game-player-score-ports';
import type { RatingPlayerSide } from './player-rating-ports';
import type { EnterableFactsWrite, ProviderCode, SportStat } from '../domain';

/** One side of a Game's Match: the participant playing it (a team, or a golfer), null while it is not known. */
export interface StatGameSide {
  sportEventRoundMatchSideId: string;
  participantId: string | null;
}

/** A Game a box score is written for, with what places its players. */
export interface StatGame {
  sportEventRoundMatchGameId: string;
  sportEventRoundMatchId: string;
  sportEventId: string;
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  /** The provider's own id for the Game, at the Provider asked; null when it has none. */
  providerGameId: string | null;
  sides: readonly StatGameSide[];
  /** The Season slot the Game is played in: the slot a stats finding names, which Re-settle corrects (18.B). */
  seasonSlotId: string;
  /** When the Game was last written COMPLETED; null while it is not. */
  completedAt: Date | null;
  /** Whether a box score read begun after the Game was final has already been written and scored (#2670). */
  finalBoxScoreRead: boolean;
}

/**
 * A final Game a contest picking players waits on (#2670): no box score read begun after its
 * final has been written and scored yet. The provider that reads its box score, and how long that
 * is waited for, are their owners'.
 */
export interface FinalBoxScoreAwaitedGame {
  sportEventRoundMatchGameId: string;
  sportEventId: string;
  sportLeagueId: string;
  seasonSlotId: string;
  completedAt: Date;
  /** Each provider mapping's own id for the Game; none when no provider has one. */
  providerIds: ReadonlyArray<{ sportLeagueProviderMappingId: string; externalId: string }>;
}

/** A Game as the scoring of its players reads it (#2027). */
export interface GameToScore {
  sportEventRoundMatchGameId: string;
  sportEventRoundMatchId: string;
  /** The event the Game is played in, and its league. */
  sportEventId: string;
  sportLeagueId: string;
  /** The profile the league names; null for one naming none. */
  leagueScoringProfileId: string | null;
  seasonSlotId: string;
  /**
   * Whether its Season slot is COMPLETED and not test data (#2028): a rating window may hold it,
   * so its new scores rate the league again.
   */
  inRatingWindow: boolean;
  /** Whether the Game is already marked as having its final box score read (#2670). */
  finalBoxScoreRead: boolean;
}

/** One stat of one player, its values over some Games summed. */
export interface PlayerStatSum {
  participantId: string;
  stat: SportStat;
  value: number;
}

/** One stat row of a Game. */
export interface GamePlayerStatRow {
  sportEventRoundMatchId: string;
  sportEventRoundMatchGameId: string;
  sportEventRoundMatchSideId: string;
  participantId: string;
  stat: SportStat;
  value: number;
}

/** One stat row of a Game as stored: with its own id, what a root admin's override of the stat is keyed by (#3284). */
export interface StoredGamePlayerStatRow extends GamePlayerStatRow {
  id: string;
}

/** One stat of one player in one Game: what a root admin enters or an override holds (#3284). */
export interface GamePlayerStatKey {
  sportEventRoundMatchGameId: string;
  participantId: string;
  stat: SportStat;
}

export interface GamePlayerStatRepository {
  /**
   * The Games, with their sides, their event's Season, the Provider's id for each and whether a
   * settled player-pick contest covers it. One read. With no provider (a test Game's box score,
   * #2031), every Game's provider id is null. The Games come in the order of the ids asked for, each
   * with its sides in side number order (#3841).
   * Don't use for: only the Games' ids at a provider (`findProviderGameIds`).
   */
  findStatGames(input: { sportLeagueId: string; providerCode: ProviderCode | null; sportEventRoundMatchGameIds: readonly string[] }): Promise<StatGame[]>;
  /**
   * The provider's ids of these Games of the league, in the order of the Games asked for; a Game
   * the provider has no id for is left out. None for no Games.
   * Called by: `GameBoxScoreSync.read`, to ask the provider for those Games' box scores.
   * Don't use for: what a box score write or a stat entry decides on (`findStatGames`).
   */
  findProviderGameIds(input: { sportLeagueId: string; providerCode: ProviderCode; sportEventRoundMatchGameIds: readonly string[] }): Promise<string[]>;
  /**
   * The Games' stated stat rows, with their ids. One read. A kept row with no value (a removed
   * fill, #3284) is a stat not stated, as no row is, so it is not answered. For a caller that reads
   * every player of the Games: the box score sync, and the scoring of the Games.
   * Don't use for: one player's line (`findPlayerLine`), or stats the caller can name (`findStats`).
   */
  findGameStats(sportEventRoundMatchGameIds: readonly string[]): Promise<StoredGamePlayerStatRow[]>;
  /**
   * The side each player's stated stat rows are on in each COMPLETED Game placed in these Season
   * slots of the league: one a player and Game, whatever the number of stats, in a fixed order. One
   * read however many slots; none for none.
   * Called by: `RatingFactsReader`, for the team a player was on in a Game and which Games have a box score.
   * Don't use for: the stats themselves (`findGameStats`).
   */
  findPlayerSides(sportLeagueId: string, seasonSlotIds: readonly string[]): Promise<RatingPlayerSide[]>;
  /**
   * One player's stated stats in one Game, with their ids: the line a root admin's entry keeps the
   * rest of. Empty for a player with none there.
   * Don't use for: every player of a Game (`findGameStats`), or stats the caller can name (`findStats`).
   */
  findPlayerLine(sportEventRoundMatchGameId: string, participantId: string): Promise<StoredGamePlayerStatRow[]>;
  /**
   * These stats, each of its player in its Game, with their ids, in one read however many: what an
   * entry or an override of each is decided on. A stat not stated is left out; none for none named.
   * Don't use for: a player's whole line (`findPlayerLine`).
   */
  findStats(stats: readonly GamePlayerStatKey[]): Promise<StoredGamePlayerStatRow[]>;
  /**
   * The final Games of these Season slots that a box score is read for (no test event's) and
   * whose box score has not been read since they were final (#2670). Moved Games are left out.
   * One read, however many.
   */
  findFinalBoxScoreAwaitedGames(seasonSlotIds: readonly string[]): Promise<FinalBoxScoreAwaitedGame[]>;
  /**
   * The Games, as the scoring of their players reads them (#2027). One read; none for no Games.
   * Called by: `GamePlayerScoreService`.
   * Don't use for: a box score's sides and provider ids (`findStatGames`).
   */
  findGamesToScore(sportEventRoundMatchGameIds: readonly string[]): Promise<GameToScore[]>;
  /**
   * These players' stated values of these stats, summed over the covered Games by the database
   * (#2030); a player and stat with no stated value is left out. One read however many; none for no
   * player, stat or slot.
   * Called by: `CompositeTotalsReader`, for the stat line beside a contest's composite total.
   * Don't use for: a Game's own stats (`findGameStats`).
   */
  sumStats(games: CoveredGames, participantIds: readonly string[], stats: readonly SportStat[]): Promise<PlayerStatSum[]>;
  /**
   * Marks the Games' final box score read and scored, at `at`, once (#2670): a Game already marked
   * keeps its first final read's time.
   * Called by: `GamePlayerScoreService`, in the unit of work of the scores it wrote for them.
   * Don't use for: a box score read before its Game was final.
   */
  markFinalBoxScores(sportEventRoundMatchGameIds: readonly string[], at: Date): Promise<void>;
  /** The latest `finalBoxScoreAt` of these Season slots' Games (#2688); null when none has one. One read. */
  findLatestFinalBoxScoreAt(seasonSlotIds: readonly string[]): Promise<Date | null>;
  /**
   * Empties one stat row's value (#3284): a removed fill's stat, which the feed never sent. The row
   * stays, with the overrides that keyed it, as their history's subject; only a deliberate delete
   * of its Game or its player deletes it, removing those overrides first. Under the Game's box
   * score lock, as `replaceGameStats`.
   */
  emptyStatValue(input: { sportEventRoundMatchGameId: string; statRowId: string }): Promise<void>;
  /**
   * Replaces the Games' stat rows with these: each Game named keeps only the rows given for it,
   * except a row an override (of any status) has keyed (#3284): its key refuses the delete, so it is
   * written in place with the value given, and emptied where none is given. Whether the
   * feed's value is written over an override is the writer's decision (`decideAutoWrite`), never
   * this adapter's. What the write does to the overrides it met (`enterableFacts`) is applied in
   * the same transaction. With no Game named it writes nothing. The database refuses a side that
   * is not one of its Game's Match's. The writer scores the Games in the same unit of work (#3118).
   */
  replaceGameStats(input: { sportLeagueId: string; sportEventRoundMatchGameIds: readonly string[]; rows: readonly GamePlayerStatRow[]; enterableFacts?: EnterableFactsWrite }): Promise<void>;
}
