/**
 * Pure mappings from BALLDONTLIE's NCAA basketball tournament responses, men's and women's, to
 * the provider port's shapes (#1496). No I/O.
 *
 * PoolMaster's event is one season's tournament (the 2025 season's played in March and April
 * 2026), read from the vendor's bracket: its games, the teams' seeds and scores. It is the
 * Season's slate, named by the Season's provider id (`SEASON_SLATE`, #2182), and found by its
 * Season slots. The season is the year the season starts, as the vendor numbers it.
 *
 * The two brackets number their rounds differently (the men's First Four is round 1, the
 * women's round 0): each game is placed by the vendor's own postseason round, and the league's slot
 * provider mappings map each place to its Season slot (#2442). PoolMaster's event starts at the First Four,
 * its play-in round (#2184): each First Four game is a match of round 1, its two teams in the
 * field like any other, and its winner advances into the side of its round of 64 match, which
 * stays empty until then. No team stands in for a pairing.
 *
 * Team ids are the provider's own (`participantFeedId`, #2040): the vendor numbers each league's
 * teams on its own, and a mapping is kept per sport league, so a school's men's and women's
 * teams, which share a name, each map to their own league's participant.
 */

import { ProviderEventIdKind, ProviderSeasonType, seasonPlace, type ProviderSlotPlay, type Sport, StartPrecision, type StartWithPrecision, ProviderCode } from '@poolmaster/shared/domain';
import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import type { ProviderGameTeams, ProviderParticipant, ProviderScheduledGame, SportEvent } from '../../core/provider-interface';
import { BalldontlieContractError } from './balldontlie-client';
import { CompetitionStatusState, GAME_STATE_BY_STATUS, hasStarted, listedTeamsOf, statusHasStarted } from './competition-status';
import type { NcaaBracketGame, NcaaBracketTeam, NcaaGame, NcaaTeam, NcaaTournamentLeague } from './ncaa-tournament-contract';
import { feedPeriodScores } from './period-scores';
import { teamConference } from './team-conference';
import { participantFeedId, teamsNamedBy } from './participant-feed-id';
import { slotPlaysOf } from './provider-slot-places';

/** One of the vendor's NCAA basketball leagues: its endpoints and whether its bracket names regions. */
/** A field the document leaves optional but without which a row cannot be used. */
function required<Value>(value: Value | null | undefined, path: string, row: string, field: string): Value {
  if (value === undefined || value === null) {
    throw new BalldontlieContractError(path, [`${row} has no ${field}`]);
  }
  return value;
}

const listedGameName = (game: NcaaGame) => `game ${game.id === undefined ? '(no id)' : String(game.id)}`;

const gameName = (game: NcaaBracketGame) => `bracket game ${game.game_id === undefined || game.game_id === null ? '(no game id)' : String(game.game_id)}`;

/**
 * One event for a season's slate: its bracket, which must then hold at least one game with a date,
 * and the games list's games in the Season's date windows (#2155), each a play with no place, its
 * teams and its id, that the sync places in a window's slot only once its teams are seated there.
 */
export function toNcaaTournamentEvent(league: NcaaTournamentLeague, sport: Sport, providerSeasonId: string, games: readonly NcaaBracketGame[], listed: readonly NcaaGame[] = []): SportEvent {
  const listedPlays = toNcaaListedGamePlays(league, listed);
  const times = [...games.flatMap((game) => (game.date ? [Date.parse(game.date)] : [])), ...listedPlays.map((play) => play.startsAt.getTime())];
  if (times.length === 0) {
    throw new BalldontlieContractError(league.paths.bracket, [`the ${providerSeasonId} bracket has no game with a date`]);
  }
  return {
    externalId: providerSeasonId,
    idKind: ProviderEventIdKind.SEASON_SLATE,
    providerCode: ProviderCode.BALLDONTLIE,
    sport,
    startDate: new Date(Math.min(...times)),
    // The vendor's tournament games carry their time of day.
    end: { at: new Date(Math.max(...times)), precision: StartPrecision.DATE_TIME },
    // A bracket game's place is the vendor's postseason round, First Four included; an undated game has no place in time yet.
    providerSlots: slotPlaysOf(games.flatMap((game) => (game.date && game.round !== undefined
      ? [{ place: seasonPlace(ProviderSeasonType.POSTSEASON, game.round), start: ncaaGameStart(game.date) }]
      : []))).concat(listedPlays),
    teams: teamsNamedBy([...games.flatMap((game) => [game.home_team?.id, game.away_team?.id]), ...listed.flatMap((game) => [game.home_team?.id, game.visitor_team?.id])]),
  };
}

/** A game's start: the feed sends every tournament game's tip-off with its time. One function for its slot and its schedule. */
function ncaaGameStart(date: string): StartWithPrecision {
  return { at: new Date(date), precision: StartPrecision.DATE_TIME };
}

/** A games list row's vendor id. */
export function listedGameId(league: NcaaTournamentLeague, game: NcaaGame): string {
  return String(required(game.id, league.paths.games, listedGameName(game), 'id'));
}

/** A games list row's home and visiting teams by their feed ids. */
/** A games list row's home and visiting teams by their feed ids; null for a game listed before its teams are known (#3252). */
export function listedTeamIds(league: NcaaTournamentLeague, game: NcaaGame): ProviderGameTeams | null {
  const path = league.paths.games;
  const name = listedGameName(game);
  const teams = listedTeamsOf(game.home_team, game.visitor_team, { path, game: name, homeField: 'home_team', awayField: 'visitor_team' }, statusHasStarted(game.status_state));
  if (teams === null) return null;
  return {
    homeExternalId: participantFeedId(required(teams.home.id, path, name, 'home_team.id')),
    awayExternalId: participantFeedId(required(teams.away.id, path, name, 'visitor_team.id')),
  };
}

/** Each games list row as a play with no place (#2155): the feed names no tournament or round for it. */
export function toNcaaListedGamePlays(league: NcaaTournamentLeague, games: readonly NcaaGame[]): ProviderSlotPlay[] {
  const path = league.paths.games;
  // A game listed before its teams are known (#3252) is no play: with no place and no teams, nothing could place it but a guess.
  return games.flatMap((game) => {
    const name = listedGameName(game);
    const startsAt = new Date(required(game.date, path, name, 'date'));
    const teams = listedTeamIds(league, game);
    return teams === null ? [] : [{ place: null, startsAt, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: startsAt, endsAtPrecision: StartPrecision.DATE_TIME, teams: [teams.homeExternalId, teams.awayExternalId], gameIds: [String(required(game.id, path, name, 'id'))] }];
  });
}

/**
 * Each games list row as a one-game match with no place (#2155): its competition's seats give it
 * its round, by its two teams. The feed names no venue, so the home team it names is the home side.
 */
export function toNcaaListedScheduledGames(league: NcaaTournamentLeague, games: readonly NcaaGame[]): ProviderScheduledGame[] {
  const path = league.paths.games;
  return games.map((game) => {
    const name = listedGameName(game);
    return {
      games: [{ providerGameId: listedGameId(league, game), gameNumber: 1 }],
      teams: listedTeamIds(league, game),
      scheduledAt: ncaaGameStart(required(game.date, path, name, 'date')),
    };
  });
}

/** The teams of games list rows, each once (#2155): the teams its seats can be set from. */
export function toNcaaListedParticipants(league: NcaaTournamentLeague, sport: Sport, games: readonly NcaaGame[]): ProviderParticipant[] {
  const path = league.paths.games;
  const teams = new Map<string, ProviderParticipant>();
  for (const game of games) {
    const name = listedGameName(game);
    // A game listed before its teams are known (#3252) adds none.
    if (game.home_team === undefined && game.visitor_team === undefined) continue;
    for (const team of [required(game.home_team, path, name, 'home_team'), required(game.visitor_team, path, name, 'visitor_team')]) {
      const participant = toNcaaTeamParticipant(league, sport, team);
      teams.set(participant.externalId, participant);
    }
  }
  return [...teams.values()];
}

export function toNcaaTeamParticipant(league: NcaaTournamentLeague, sport: Sport, team: NcaaTeam): ProviderParticipant {
  const path = league.paths.teams;
  const id = required(team.id, path, 'a team', 'id');
  return {
    externalId: participantFeedId(id),
    providerCode: ProviderCode.BALLDONTLIE,
    sport,
    name: required(team.full_name, path, `team ${String(id)}`, 'full_name'),
    ...(team.abbreviation ? { abbreviation: team.abbreviation } : {}),
    ...teamConference(team.conference_id),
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
export function toNcaaFieldParticipants(league: NcaaTournamentLeague, sport: Sport, games: readonly NcaaBracketGame[]): ProviderParticipant[] {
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
        providerCode: ProviderCode.BALLDONTLIE,
        sport,
        name: team.full_name ?? required(team.name, league.paths.bracket, `a team of ${gameName(game)}`, 'name'),
        ...(Number.isInteger(seed) && { seed }),
      });
    }
  }
  return [...teams.values()];
}

/**
 * Each bracket game's teams, state and score, for the GAME live-score category: every game, the
 * First Four's included, whose two teams are decided. A game whose state the vendor calls
 * `unknown` is left out. A bracket game the games list also holds (by the `game_id` both name it
 * by) is taken from that row instead, with the periods it says are over (#2476): the bracket names
 * no period scores.
 */
export function toNcaaGameScoreUpdates(league: NcaaTournamentLeague, games: readonly NcaaBracketGame[], listed: readonly NcaaGame[] = []): GameScoreUpdate[] {
  const path = league.paths.bracket;
  const listedById = new Map(listed.flatMap((game) => (game.id === undefined ? [] : [[game.id, game] as const])));
  return games.flatMap((game) => {
    const home = decidedTeam(game.home_team);
    const away = decidedTeam(game.away_team);
    if (game.status_state === CompetitionStatusState.UNKNOWN || !home || !away) return [];
    required(game.round, path, gameName(game), 'round');
    const gameId = required(game.game_id, path, 'a bracket game with both teams', 'game_id');
    const row = listedById.get(gameId);
    if (row !== undefined) return toNcaaListedGameScoreUpdates(league, [row]);
    const state = GAME_STATE_BY_STATUS[game.status_state];
    const started = hasStarted(state);
    return [{
      providerGameId: String(gameId),
      homeTeamExternalId: participantFeedId(home.id),
      awayTeamExternalId: participantFeedId(away.id),
      state,
      homeScore: started ? home.score ?? null : null,
      awayScore: started ? away.score ?? null : null,
    }];
  });
}


/**
 * Each games list row's teams, state, score and the periods it says are over (#2476), for the GAME
 * live-score category. A game whose state the vendor calls `unknown` is left out.
 */
export function toNcaaListedGameScoreUpdates(league: NcaaTournamentLeague, games: readonly NcaaGame[]): GameScoreUpdate[] {
  const path = league.paths.games;
  return games.flatMap((game) => {
    // A game listed before its teams are known (#3252) has no score to pass on.
    if (game.status_state === CompetitionStatusState.UNKNOWN || (game.home_team === undefined && game.visitor_team === undefined)) return [];
    const name = listedGameName(game);
    const state = GAME_STATE_BY_STATUS[game.status_state];
    const started = hasStarted(state);
    return [{
      providerGameId: String(required(game.id, path, name, 'id')),
      homeTeamExternalId: participantFeedId(required(required(game.home_team, path, name, 'home_team').id, path, name, 'home_team.id')),
      awayTeamExternalId: participantFeedId(required(required(game.visitor_team, path, name, 'visitor_team').id, path, name, 'visitor_team.id')),
      ...(game.date ? { scheduledAt: new Date(game.date).toISOString() } : {}),
      state,
      homeScore: started ? game.home_score ?? null : null,
      awayScore: started ? game.away_score ?? null : null,
      ...feedPeriodScores({ state, currentPeriod: game.period, ...game.periods }),
    }];
  });
}

/**
 * The tournament's games with both teams decided, the First Four's included, each placed by its
 * vendor round (#2442), the place its event's plays carry, so its match is in the round of the
 * Season slot the place maps to, never a round counted from the vendor's numbering. A First Four
 * winner's round of 64 game pairs with its match once the winner has advanced into it. A game with
 * neither team decided yet is passed on with none (#3252), for its kickoff; one with one team
 * decided is left out, the bracket's normal state while the other side's game is still to play.
 */
export function toNcaaScheduledGames(games: readonly NcaaBracketGame[]): ProviderScheduledGame[] {
  return games.flatMap((game) => {
    const home = decidedTeam(game.home_team);
    const away = decidedTeam(game.away_team);
    const round = game.round;
    if ((home === null) !== (away === null) || round === undefined || game.game_id === undefined || game.game_id === null) return [];
    return [{
      games: [{ providerGameId: String(game.game_id), gameNumber: 1 }],
      slotPlace: seasonPlace(ProviderSeasonType.POSTSEASON, round),
      teams: home === null || away === null ? null : { homeExternalId: participantFeedId(home.id), awayExternalId: participantFeedId(away.id) },
      scheduledAt: game.date ? ncaaGameStart(game.date) : null,
    }];
  });
}
