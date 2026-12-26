/**
 * What the box score writer reads and writes (#2026): a Game's player stat rows
 * (`SportEventRoundMatchGamePlayerStat`), the Games' sides, and the players and teams a box
 * score's feed ids name.
 */

import type { EnterableFactsWrite, ProviderCode, ProviderSyncStart, SportStat } from '../domain';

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
  /**
   * Whether a settled (COMPLETED) contest picking players covers the Game's slot: a change to its
   * stats raises STATS_CHANGED_AFTER_SETTLEMENT for a root admin, and re-scores no contest.
   */
  coveredBySettledPlayerPickContest: boolean;
  /** When the Game was last written COMPLETED; null while it is not. */
  completedAt: Date | null;
  /** Whether a box score read begun after the Game was final has already been written and scored (#2670). */
  finalBoxScoreRead: boolean;
}

/**
 * A final Game a contest picking players waits on (#2670): no box score read begun after its
 * final has been written and scored yet. With what its wait is measured by and its finding names.
 */
export interface FinalBoxScoreAwaitedGame {
  sportEventRoundMatchGameId: string;
  sportEventId: string;
  sportLeagueId: string;
  seasonSlotId: string;
  completedAt: Date;
  /** The league's selected provider, which reads the box score; null when no provider syncs it. */
  provider: {
    /** The Provider row (`providers.id`). */
    providerId: string;
    providerCode: ProviderCode;
    /** Its provider league's `finalBoxScoreWaitMinutes`. */
    waitMinutes: number;
    /** What starts the provider's syncs (#3393): a box score read is asked for only when the clock does. */
    syncStart: ProviderSyncStart;
    /** The provider's own id for the Game; null when it has none. */
    providerGameId: string | null;
  } | null;
}

/** A player a box score's feed id names. */
export interface StatPlayer {
  participantId: string;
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
   */
  findStatGames(input: { sportLeagueId: string; providerCode: ProviderCode | null; sportEventRoundMatchGameIds: readonly string[] }): Promise<StatGame[]>;
  /** Which of these participants are the league's own (#2031). One read, however many. */
  findLeagueParticipantIds(input: { sportLeagueId: string; participantIds: readonly string[] }): Promise<Set<string>>;
  /** The league's players these feed ids are mapped from, at the Provider. One read, however many players. */
  findStatPlayers(input: { sportLeagueId: string; providerCode: ProviderCode; playerExternalIds: readonly string[] }): Promise<Map<string, StatPlayer>>;
  /**
   * The league's teams these feed ids are mapped from, at the Provider: each feed id's team
   * participant (#2340). One read, however many teams.
   */
  findStatTeams(input: { sportLeagueId: string; providerCode: ProviderCode; teamExternalIds: readonly string[] }): Promise<Map<string, string>>;
  /**
   * The Games' stated stat rows, with their ids. One read. A kept row with no value (a removed
   * fill, #3284) is a stat not stated, as no row is, so it is not answered. For a caller that reads
   * every player of the Games: the box score sync, and the scoring of the Games.
   * Don't use for: one player's line (`findPlayerLine`), or stats the caller can name (`findStats`).
   */
  findGameStats(sportEventRoundMatchGameIds: readonly string[]): Promise<StoredGamePlayerStatRow[]>;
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
