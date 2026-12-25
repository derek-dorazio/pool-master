/**
 * What the roster sync reads and writes (#2025): a sport league's roster rows for its current
 * Season, each naming a player's team and position by id (`SportLeagueSeasonTeamRosterPlayer`).
 */

import type { PositionProviderCodeMeaning } from '@poolmaster/contract';
import type { BackgroundJobRequest, FedFactsWrite, ProviderCode } from '../domain';

/**
 * A provider's position code for a league, as its provider mapping states it (#3602): a code
 * naming one of the league's positions, pickable into a field or not, or the feed's own spelling
 * of no position. A code with no row is unknown.
 */
export type RosterPositionCode =
  | { providerCode: string; meaning: typeof PositionProviderCodeMeaning.NAMES_POSITION; sportLeaguePositionId: string; isFieldEligible: boolean }
  | { providerCode: string; meaning: typeof PositionProviderCodeMeaning.STATES_NO_POSITION };

/** The league's ids a roster's feed ids name, read once for the whole roster. */
export interface RosterIds {
  /** The Provider row the code names: the one new players' mappings are keyed to. */
  providerId: string;
  /**
   * Each of the feed's team ids that a TEAM participant of the league is mapped from, to that
   * team's row in the Season's team list (#2337); a team with no row there is not in it.
   */
  seasonTeamIdByExternalId: Map<string, string>;
  /**
   * Each of the feed's team ids that a TEAM participant of the league is mapped from, to that
   * participant (#2422), whether or not the Season lists the team. A team here but not in
   * `seasonTeamIdByExternalId` is known to the league but not in the Season's team list.
   */
  participantIdByTeamExternalId: Map<string, string>;
  /** Each of the feed's player ids that an individual participant of the league is mapped from, to that player. */
  playerByExternalId: Map<string, { participantId: string; name: string }>;
  /** The Season's roster rows of those players, by player. */
  rowByPlayerId: Map<string, { seasonTeamId: string; sportLeaguePositionId: string }>;
}

/** One roster's writes, in one transaction. */
/** One player's roster row: their Season team row and position by id. */
export interface RosterRowWrite {
  participantId: string;
  seasonTeamId: string;
  sportLeaguePositionId: string;
}

export interface RosterWrite {
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  /** The Provider row the new players' mappings are keyed to (`RosterIds.providerId`). */
  providerId: string;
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

export interface SportLeagueRosterRepository {
  /** The provider's codes for the league's positions, at its provider mapping. One read. */
  findPositionCodes(sportLeagueProviderMappingId: string): Promise<RosterPositionCode[]>;
  /** The league's teams and players these feed ids name, and the Season's rows of those players, in a fixed few reads. */
  findRosterIds(input: {
    sportLeagueId: string;
    sportLeagueSeasonId: string;
    providerCode: ProviderCode;
    teamExternalIds: readonly string[];
    playerExternalIds: readonly string[];
  }): Promise<RosterIds>;
  /** Writes one roster's changes in one transaction. A row whose team is not a TEAM participant is refused. */
  applyRoster(write: RosterWrite): Promise<void>;
  /**
   * The Season's rostered players of these teams (#2025, #2337), each with the team they are on, in
   * one read: who an event's player rows are for, so only those at a position a field picks (#3715). A player no team of these rosters is left out.
   */
  findPlayersOfTeams(input: { sportLeagueId: string; sportLeagueSeasonId: string; teamIds: readonly string[] }): Promise<RosteredPlayer[]>;
}

/** A rostered player and the team they are on (`SportLeagueRosterRepository.findPlayersOfTeams`). */
export interface RosteredPlayer {
  playerParticipantId: string;
  teamId: string;
}
