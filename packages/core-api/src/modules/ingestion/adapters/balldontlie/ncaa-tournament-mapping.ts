/**
 * Pure mappings from BALLDONTLIE's NCAA basketball tournament responses, men's and women's, to
 * the provider port's shapes (#1496). No I/O.
 *
 * PoolMaster's event is one season's tournament (`ncaab-2025-tournament` for the men's,
 * `ncaaw-2025-tournament` for the women's, played in March and April 2026), read from the
 * vendor's bracket: its games, the teams' seeds and scores. The scope id is the event's
 * externalId, as an NFL scope's is. The season is the year the season starts, as the vendor
 * numbers it.
 *
 * The two brackets number their rounds differently (the men's First Four is round 1, the
 * women's round 0), so each league names its own. PoolMaster's event starts at the First Four,
 * its play-in round (#2184): each First Four game is a match of round 1, its two teams in the
 * field like any other, and its winner advances into the side of its round of 64 match, which
 * stays empty until then. No team stands in for a pairing.
 *
 * Team ids are the provider's own (`participantFeedId`, #2040): the vendor numbers each league's
 * teams on its own, and a mapping is kept per sport league, so a school's men's and women's
 * teams, which share a name, each map to their own league's participant.
 */

import { ProviderEventIdKind, Sport } from '@poolmaster/shared/domain';
import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import type { ProviderParticipant, ProviderScheduledGame, SportEvent } from '../../core/provider-interface';
import { BalldontlieContractError } from './balldontlie-client';
import { CompetitionStatusState, GAME_STATE_BY_STATUS, hasStarted } from './competition-status';
import type { NcaaBracketGame, NcaaBracketTeam, NcaaTeam } from './ncaa-tournament-contract';
import { BALLDONTLIE_PROVIDER_ID } from './pga-mapping';
import { teamConference } from './team-conference';
import { participantFeedId } from './participant-feed-id';
import { ProviderSeasonType, providerSlotCode, slotPlaysOf } from './provider-slot-codes';

/** One of the vendor's NCAA basketball leagues and how its bracket numbers its rounds. */
export interface NcaaTournamentLeague {
  /** The vendor's path segment (`/ncaab/v1/...`), and the prefix of its scope and team ids. */
  key: 'ncaab' | 'ncaaw';
  eventName: string;
  firstFourRound: number;
  championshipRound: number;
  /**
   * Whether its bracket names each game's region (`region_id`, `region_label`). The men's does;
   * the women's document has no region, so its bracket's shape cannot be read (#1728).
   */
  bracketRegions: boolean;
}

export const NCAA_MEN: NcaaTournamentLeague = {
  key: 'ncaab',
  eventName: 'NCAA Men\'s Tournament',
  firstFourRound: 1,
  championshipRound: 7,
  bracketRegions: true,
};

export const NCAA_WOMEN: NcaaTournamentLeague = {
  key: 'ncaaw',
  eventName: 'NCAA Women\'s Tournament',
  firstFourRound: 0,
  championshipRound: 6,
  bracketRegions: false,
};

export const NCAA_TOURNAMENT_LEAGUES: readonly NcaaTournamentLeague[] = [NCAA_MEN, NCAA_WOMEN];

/** The rounds of PoolMaster's event: the First Four to the championship. */
export function tournamentRoundsOf(league: NcaaTournamentLeague): number {
  return league.championshipRound - league.firstFourRound + 1;
}

/** PoolMaster's round of a vendor round: the First Four is round 1. */
function eventRoundOf(league: NcaaTournamentLeague, vendorRound: number): number {
  return vendorRound - league.firstFourRound + 1;
}

export const bracketPathOf = (league: NcaaTournamentLeague) => `/${league.key}/v1/bracket`;
export const teamsPathOf = (league: NcaaTournamentLeague) => `/${league.key}/v1/teams`;

/** One season's tournament in one league. */
export interface NcaaTournamentScope {
  league: NcaaTournamentLeague;
  season: number;
}

const SCOPE_ID_PATTERN = new RegExp(`^(${NCAA_TOURNAMENT_LEAGUES.map((league) => league.key).join('|')})-(\\d{4})-tournament$`);

export function ncaaTournamentScopeId(scope: NcaaTournamentScope): string {
  return `${scope.league.key}-${String(scope.season)}-tournament`;
}

/** The scope an event id names, or null when it names no NCAA tournament. */
export function parseNcaaTournamentScope(eventId: string): NcaaTournamentScope | null {
  const match = SCOPE_ID_PATTERN.exec(eventId);
  const league = match && NCAA_TOURNAMENT_LEAGUES.find((each) => each.key === match[1]);
  return match && league ? { league, season: Number(match[2]) } : null;
}


/** A field the document leaves optional but without which a row cannot be used. */
function required<Value>(value: Value | null | undefined, path: string, row: string, field: string): Value {
  if (value === undefined || value === null) {
    throw new BalldontlieContractError(path, [`${row} has no ${field}`]);
  }
  return value;
}

const gameName = (game: NcaaBracketGame) => `bracket game ${game.game_id === undefined || game.game_id === null ? '(no game id)' : String(game.game_id)}`;

/**
 * One event for a season's bracket, which must hold at least one game with a date.
 */
export function toNcaaTournamentEvent(scope: NcaaTournamentScope, games: readonly NcaaBracketGame[]): SportEvent {
  const { league } = scope;
  const times = games.flatMap((game) => (game.date ? [Date.parse(game.date)] : []));
  if (times.length === 0) {
    throw new BalldontlieContractError(bracketPathOf(league), [`the ${String(scope.season)} bracket has no game with a date`]);
  }
  return {
    externalId: ncaaTournamentScopeId(scope),
    idKind: ProviderEventIdKind.EVENT,
    providerId: BALLDONTLIE_PROVIDER_ID,
    sport: Sport.BASKETBALL,
    name: league.eventName,
    startDate: new Date(Math.min(...times)),
    endDate: new Date(Math.max(...times)),
    rounds: tournamentRoundsOf(league),
    // A bracket game's code is the vendor's round, First Four included; an undated game has no place in time yet.
    providerSlots: slotPlaysOf(games.flatMap((game) => (game.date && game.round !== undefined
      ? [{ code: providerSlotCode(ProviderSeasonType.POSTSEASON, game.round), start: Date.parse(game.date) }]
      : []))),
  };
}

export function toNcaaTeamParticipant(league: NcaaTournamentLeague, team: NcaaTeam): ProviderParticipant {
  const path = teamsPathOf(league);
  const id = required(team.id, path, 'a team', 'id');
  return {
    externalId: participantFeedId(id),
    providerId: BALLDONTLIE_PROVIDER_ID,
    sport: Sport.BASKETBALL,
    name: required(team.full_name, path, `team ${String(id)}`, 'full_name'),
    ...(team.abbreviation ? { abbreviation: team.abbreviation } : {}),
    ...teamConference(team.conference_id),
    metadata: {},
  };
}

/** A bracket side's team once it is decided: its id and seed, or null while it is to be decided. */
function decidedTeam(team: NcaaBracketTeam | null | undefined): (NcaaBracketTeam & { id: number }) | null {
  return team?.id === undefined || team.id === null ? null : { ...team, id: team.id };
}

/**
 * The teams in a season's bracket, each once, in the order they first appear, with their seed,
 * the First Four's teams included. A side still to be decided names no team yet.
 */
export function toNcaaFieldParticipants(league: NcaaTournamentLeague, games: readonly NcaaBracketGame[]): ProviderParticipant[] {
  const teams = new Map<string, ProviderParticipant>();
  for (const game of games) {
    for (const side of [game.home_team, game.away_team]) {
      const team = decidedTeam(side);
      if (!team) continue;
      const externalId = participantFeedId(team.id);
      if (teams.has(externalId)) continue;
      const seed = team.seed ? Number.parseInt(team.seed, 10) : Number.NaN;
      teams.set(externalId, {
        externalId,
        providerId: BALLDONTLIE_PROVIDER_ID,
        sport: Sport.BASKETBALL,
        name: team.full_name ?? required(team.name, bracketPathOf(league), `a team of ${gameName(game)}`, 'name'),
        ...(Number.isInteger(seed) && { seed }),
        metadata: {},
      });
    }
  }
  return [...teams.values()];
}

/**
 * Each bracket game's teams, state and score, for the GAME live-score category: every game, the
 * First Four's included, whose two teams are decided. A game whose state the vendor calls
 * `unknown` is left out.
 */
export function toNcaaGameScoreUpdates(league: NcaaTournamentLeague, games: readonly NcaaBracketGame[]): GameScoreUpdate[] {
  const path = bracketPathOf(league);
  return games.flatMap((game) => {
    const home = decidedTeam(game.home_team);
    const away = decidedTeam(game.away_team);
    if (game.status_state === CompetitionStatusState.UNKNOWN || !home || !away) return [];
    required(game.round, path, gameName(game), 'round');
    const state = GAME_STATE_BY_STATUS[game.status_state];
    const started = hasStarted(state);
    return [{
      providerGameId: String(required(game.game_id, path, 'a bracket game with both teams', 'game_id')),
      homeTeamExternalId: participantFeedId(home.id),
      awayTeamExternalId: participantFeedId(away.id),
      state,
      homeScore: started ? home.score ?? null : null,
      awayScore: started ? away.score ?? null : null,
    }];
  });
}

/**
 * The tournament's games with both teams decided, the First Four's included, each in PoolMaster's
 * round (#1728), for a synced event's matches to take their kickoffs from. A First Four winner's
 * round of 64 game pairs with its match once the winner has advanced into it.
 */
export function toNcaaScheduledGames(league: NcaaTournamentLeague, games: readonly NcaaBracketGame[]): ProviderScheduledGame[] {
  return games.flatMap((game) => {
    const home = decidedTeam(game.home_team);
    const away = decidedTeam(game.away_team);
    const round = game.round;
    if (!home || !away || round === undefined || game.game_id === undefined || game.game_id === null) return [];
    return [{
      games: [{ providerGameId: String(game.game_id), gameNumber: 1 }],
      roundNumber: eventRoundOf(league, round),
      homeTeamExternalId: participantFeedId(home.id),
      awayTeamExternalId: participantFeedId(away.id),
      scheduledAt: game.date ? new Date(game.date) : null,
    }];
  });
}
