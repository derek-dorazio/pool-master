/**
 * Pure mappings from BALLDONTLIE's college football responses to the provider port's shapes, for
 * the College Football Playoff (#1496). No I/O.
 *
 * The vendor's games carry no postseason flag, bowl name, round or venue, so the adapter reads a
 * season's whole slate as one event, named by the vendor's season id (#2182, 10h.2d), and names no
 * place for any game: each game is a play with no code and its two teams. The events sync places
 * them (#2372): a CFP game links to the bracket match whose two seated sides it has, and a bowl or
 * title game to the slot a root admin confirmed for it. A game nothing places is not synced.
 *
 * Team ids are the provider's own (`participantFeedId`, #2040), mapped per sport league.
 */

import { ProviderEventIdKind, Sport } from '@poolmaster/shared/domain';
import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import type { ProviderParticipant, ProviderScheduledGame, SportEvent } from '../../core/provider-interface';
import { BalldontlieContractError } from './balldontlie-client';
import { CompetitionStatusState, eventStatusOf, GAME_STATE_BY_STATUS, hasStarted, PROGRESS_BY_STATE } from './competition-status';
import type { NcaafGame, NcaafTeam } from './ncaaf-contract';
import { BALLDONTLIE_PROVIDER_ID } from './pga-mapping';
import { teamConference } from './team-conference';
import { participantFeedId } from './participant-feed-id';

export const NCAAF_GAMES_PATH = '/ncaaf/v1/games';
export const NCAAF_TEAMS_PATH = '/ncaaf/v1/teams';

/**
 * The name a season's slate is listed by: the vendor names none. The events the sync makes from it
 * are each named by their competition (#2154): the College Football Playoff, the bowl games.
 */
const slateName = (season: number) => `College football ${String(season)} season`;

/** A field the document leaves optional but without which a row cannot be used. */
function required<Value>(value: Value | undefined, path: string, row: string, field: string): Value {
  if (value === undefined) {
    throw new BalldontlieContractError(path, [`${row} has no ${field}`]);
  }
  return value;
}

const gameName = (game: NcaafGame) => `game ${game.id === undefined ? '(no id)' : String(game.id)}`;

/**
 * One event for a season's games, which must be at least one: the season's whole slate, since the
 * vendor marks no playoff game. It is the Season's slate, named by the vendor's season id (#2182,
 * 10h.2d), as the NFL's is: its events are found by their Season slots and hold no copy of the id. Each game is a play with no code and
 * its two teams. The slate is the season's every game, so the event is complete once they all are.
 */
export function toNcaafSeasonEvent(season: number, games: readonly NcaafGame[]): SportEvent {
  const times = games.map((game) => Date.parse(required(game.date, NCAAF_GAMES_PATH, gameName(game), 'date')));
  const status = eventStatusOf(games.map((game) => PROGRESS_BY_STATE[game.status_state]), true);
  return {
    externalId: String(season),
    idKind: ProviderEventIdKind.SEASON_SLATE,
    providerId: BALLDONTLIE_PROVIDER_ID,
    sport: Sport.FOOTBALL,
    name: slateName(season),
    startDate: new Date(Math.min(...times)),
    endDate: new Date(Math.max(...times)),
    status,
    fieldLocked: status !== 'SCHEDULED' && status !== 'POSTPONED',
    providerSlots: games.map((game, index) => ({
      code: null,
      startsAt: new Date(times[index]),
      endsAt: new Date(times[index]),
      teams: teamFeedIdsOf(game),
      gameIds: [providerGameIdOf(game)],
    })),
  };
}

const providerGameIdOf = (game: NcaafGame) => String(required(game.id, NCAAF_GAMES_PATH, gameName(game), 'id'));

/**
 * Each game as a one-game match of a one-round event (#2154): the sync gives an event the games
 * placed in its rest-of-phase slots (a season's bowls, its conference title games), and their
 * Matches come from them. The feed names no venue, so the home team it names is the home side.
 */
export function toNcaafScheduledGames(games: readonly NcaafGame[]): ProviderScheduledGame[] {
  return games.map((game) => {
    const [homeTeamExternalId, awayTeamExternalId] = teamFeedIdsOf(game);
    return {
      games: [{ providerGameId: providerGameIdOf(game), gameNumber: 1 }],
      roundNumber: 1,
      homeTeamExternalId,
      awayTeamExternalId,
      scheduledAt: new Date(required(game.date, NCAAF_GAMES_PATH, gameName(game), 'date')),
    };
  });
}

/** A game's home and visiting teams by their feed ids. */
function teamFeedIdsOf(game: NcaafGame): [home: string, visitor: string] {
  const name = gameName(game);
  return [
    participantFeedId(required(required(game.home_team, NCAAF_GAMES_PATH, name, 'home_team').id, NCAAF_GAMES_PATH, name, 'home_team.id')),
    participantFeedId(required(required(game.visitor_team, NCAAF_GAMES_PATH, name, 'visitor_team').id, NCAAF_GAMES_PATH, name, 'visitor_team.id')),
  ];
}

export function toNcaafTeamParticipant(team: NcaafTeam, path: string): ProviderParticipant {
  const id = required(team.id, path, 'a team', 'id');
  return {
    externalId: participantFeedId(id),
    providerId: BALLDONTLIE_PROVIDER_ID,
    sport: Sport.FOOTBALL,
    name: required(team.full_name, path, `team ${String(id)}`, 'full_name'),
    ...(team.abbreviation ? { abbreviation: team.abbreviation } : {}),
    ...teamConference(team.conference),
    metadata: {},
  };
}

/**
 * The teams playing the games, each once, in the order they first appear. The CFP's field is its
 * seated teams (its competition's field comes from seats, 10h.2d), so these only refresh the rows
 * already there.
 */
export function teamsOfGames(games: readonly NcaafGame[]): ProviderParticipant[] {
  const field = new Map<string, ProviderParticipant>();
  for (const game of games) {
    for (const team of [required(game.home_team, NCAAF_GAMES_PATH, gameName(game), 'home_team'), required(game.visitor_team, NCAAF_GAMES_PATH, gameName(game), 'visitor_team')]) {
      const participant = toNcaafTeamParticipant(team, NCAAF_GAMES_PATH);
      field.set(participant.externalId, participant);
    }
  }
  return [...field.values()];
}

/** Each game's teams, state and score, for the GAME live-score category. */
export function toCfpGameScoreUpdates(games: readonly NcaafGame[]): GameScoreUpdate[] {
  return games.flatMap((game) => {
    if (game.status_state === CompetitionStatusState.UNKNOWN) return [];
    const name = gameName(game);
    const home = required(required(game.home_team, NCAAF_GAMES_PATH, name, 'home_team').id, NCAAF_GAMES_PATH, name, 'home_team.id');
    const visitor = required(required(game.visitor_team, NCAAF_GAMES_PATH, name, 'visitor_team').id, NCAAF_GAMES_PATH, name, 'visitor_team.id');
    const state = GAME_STATE_BY_STATUS[game.status_state];
    // A final with no score is passed on as one, and skipped there.
    const started = hasStarted(state);
    return [{
      providerGameId: String(required(game.id, NCAAF_GAMES_PATH, name, 'id')),
      homeTeamExternalId: participantFeedId(home),
      awayTeamExternalId: participantFeedId(visitor),
      ...(game.date ? { scheduledAt: new Date(game.date).toISOString() } : {}),
      state,
      homeScore: started ? game.home_score ?? null : null,
      awayScore: started ? game.away_score ?? null : null,
    }];
  });
}
