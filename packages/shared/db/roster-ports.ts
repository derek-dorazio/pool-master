/**
 * What the roster sync reads and writes (#2025): a sport league's roster rows for its current
 * Season, each naming a player's team and position by id (`SportLeagueSeasonTeamRosterPlayer`).
 */

import type { PositionProviderCodeMeaning } from '@poolmaster/contract';
import type { BackgroundJobRequest, FedFactsWrite } from '../domain';

/**
 * A provider's position code for a league, as its provider mapping states it (#3602): a code
 * naming one of the league's positions, or the feed's own spelling of no position. A code with no
 * row is unknown.
 */
export type RosterPositionCode =
  | { providerCode: string; meaning: typeof PositionProviderCodeMeaning.NAMES_POSITION; sportLeaguePositionId: string }
  | { providerCode: string; meaning: typeof PositionProviderCodeMeaning.STATES_NO_POSITION };

/** The league's ids a roster's feed ids name, read once for the whole roster. */
export interface RosterIds {
  /**
   * Each of the feed's team ids that a TEAM participant of the league is mapped from, to that
   * participant (#2422), whether or not the Season lists the team: its row there is asked of the
   * Season's team list (`BracketSeatRepository.findSeasonTeamIdsOf`).
   */
  participantIdByTeamExternalId: Map<string, string>;
  /** Each of the feed's player ids that an individual participant of the league is mapped from, to that player. */
  playerIdByExternalId: Map<string, string>;
  /** The Season's roster rows of those players, by player. */
  rowByPlayerId: Map<string, { seasonTeamId: string; sportLeaguePositionId: string }>;
}

/** One player's roster row: their Season team row and position by id. */
export interface RosterRowWrite {
  participantId: string;
  seasonTeamId: string;
  sportLeaguePositionId: string;
}

/** One roster's writes, in one transaction. */
export interface RosterWrite {
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  /** The Provider row the new players' mappings are keyed to: the one whose roster it is. */
  providerId: string;
  /**
   * The Provider rows naming our own ids that the league reads (`SportLeagueSyncReader.findOurKeysProviderIds`):
   * each new player is mapped by their own id at every one but `providerId`. Empty when there is no new player.
   */
  ourKeysProviderIds: readonly string[];
  /** Players the feed names for the first time: each a new individual participant of the league with its mapping. */
  newPlayers: ReadonlyArray<{ participantId: string; externalId: string; name: string }>;
  /** Players the feed now names differently, whose name no standing override holds out (#3285). */
  renamedPlayers: ReadonlyArray<{ participantId: string; name: string }>;
  /** The feed's write of the players' names, and what it did to the standing overrides of them (#3285). */
  enterableFacts: FedFactsWrite;
  /** Roster rows the Season has none of yet, for players it now lists: written together, however many. */
  newRows: ReadonlyArray<RosterRowWrite>;
  /** The Season's rows of players now on another team or at another position (trades: few). */
  movedRows: ReadonlyArray<RosterRowWrite>;
  /** Every player the feed listed: their mapping and roster row were seen now. */
  seenPlayerIds: readonly string[];
  seenAt: Date;
  /** The new mappings' follow-ups, written with them. */
  jobs: readonly BackgroundJobRequest[];
}

/** A player's row on a Season's roster, its team, position and rated slot by id (`SportLeagueRosterRepository.findRowsOfSeason`). */
export interface SeasonRosterRow {
  participantId: string;
  seasonTeamId: string;
  positionId: string;
  lastSeenAt: Date;
  rating: number | null;
  ratingAsOfSeasonSlotId: string | null;
}

export interface SportLeagueRosterRepository {
  /** The league's teams and players these feed ids name, and the Season's rows of those players, in a fixed few reads. */
  findRosterIds(input: {
    sportLeagueId: string;
    sportLeagueSeasonId: string;
    providerId: string;
    teamExternalIds: readonly string[];
    playerExternalIds: readonly string[];
  }): Promise<RosterIds>;
  /**
   * The Season's roster rows, one per player on a team, in no order (#2025). One read.
   * Called by: `SportLeaguePageReader`, for the Participants page.
   * Don't use for: the players of an event's teams (`findFieldPlayersOfSeasonTeams`).
   */
  findRowsOfSeason(sportLeagueSeasonId: string): Promise<SeasonRosterRow[]>;
  /**
   * The position each of these players holds on the Season's rosters, by the player's id; a player on
   * none is absent. One read. Called by: `SportLeaguePageReader`, for an event's player rows.
   * Don't use for: a Season's whole rosters (`findRowsOfSeason`).
   */
  findPositionIds(sportLeagueSeasonId: string, playerParticipantIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** Writes one roster's changes in the caller's unit of work. A row whose team is not one of its own Season's is refused. */
  applyRoster(write: RosterWrite): Promise<void>;
  /**
   * The rostered players of these Season teams (#2025, #2337), each with the Season team they are
   * on, in one read: who an event's player rows are for, so only those at a position a field picks
   * (#3715). A player no team of these rosters is left out.
   * Called by: `writePlayerFieldRows`.
   */
  findFieldPlayersOfSeasonTeams(sportLeagueSeasonId: string, seasonTeamIds: readonly string[]): Promise<RosteredPlayer[]>;
}

/** A rostered player and the Season team they are on (`SportLeagueRosterRepository.findFieldPlayersOfSeasonTeams`). */
export interface RosteredPlayer {
  playerParticipantId: string;
  seasonTeamId: string;
}
