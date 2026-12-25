/**
 * Pure mappings from BALLDONTLIE's responses for a soccer league read by matchweek to the provider
 * port's shapes (#1496, #3857). No I/O. Every function is handed the league's games endpoint, so
 * none knows which league it maps.
 *
 * Such a league's events are matchweeks, the pick'em event. The vendor's season is one provider
 * event under its own season id (the year it starts, as the vendor numbers it), each match placed
 * by its `round_number`'s slot, so the import makes one event per matchweek slot (#2182). A match
 * with no round number belongs to no matchweek: with both its teams it is kept as a play with no
 * place, which the sync raises as GAMES_UNPLACED (#3857), and without them it is left out.
 *
 * A match names its teams by id alone, so their names come from the season's teams list. Team
 * ids are the provider's own (`participantFeedId`, #2040), mapped per sport league.
 *
 * A matchweek forms no bracket, so a drawn final is a result like any other.
 */

import { latestStart, ProviderEventIdKind, type ProviderPlace, type ProviderSlotPlay, type Sport, StartPrecision, type StartWithPrecision, ProviderCode, itemAt } from '@poolmaster/shared/domain';
import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import type { ProviderParticipant, ProviderScheduledGame, SportEvent } from '../../core/provider-interface';
import { BalldontlieContractError } from './balldontlie-client';
import { bothTeamsStated, CompetitionStatusState, GAME_STATE_BY_STATUS, hasStarted, listedTeamsOf, statusHasStarted } from './competition-status';
import type { SoccerMatch, SoccerTeam } from './soccer-contract';
import { participantFeedId, teamsNamedBy } from './participant-feed-id';
import { gamePlaceOf, slotPlaysOf, type GamesEndpoint } from './provider-slot-places';

/** A field the document leaves optional but without which a row cannot be used. */
function required<Value>(value: Value | null | undefined, path: string, row: string, field: string): Value {
  if (value === undefined || value === null) {
    throw new BalldontlieContractError(path, [`${row} has no ${field}`]);
  }
  return value;
}

const matchName = (match: SoccerMatch) => `match ${match.id === undefined ? '(no id)' : String(match.id)}`;

/** A match's start: the feed sends every match's kick-off with its time. One function for its slot and its schedule. */
function matchStart(endpoint: GamesEndpoint<SoccerMatch>, match: SoccerMatch): StartWithPrecision {
  return { at: new Date(required(match.date, endpoint.path, matchName(match), 'date')), precision: StartPrecision.DATE_TIME };
}

/**
 * One slate of matches, which must be at least one, by the id it is given: a season's, or a slot
 * event's read by its slot's place (#2182), which keeps the id it was asked by. A slate names none
 * of our events (#2442): its matchweeks do. A match with no round number and both its teams is a
 * play with no place (#3857), as a World Cup match is: the sync places it in a slot's date window,
 * or raises it as unplaced, never drops it or puts it in a matchweek.
 */
export function toMatchweekGamesEvent(endpoint: GamesEndpoint<SoccerMatch>, sport: Sport, externalId: string, matches: readonly SoccerMatch[]): SportEvent {
  const starts = matches.map((match) => matchStart(endpoint, match));
  const times = starts.map((start) => start.at.getTime());
  return {
    externalId,
    // A slot game league's events are read by the Season's slot places (#2338): the id names its slate.
    idKind: ProviderEventIdKind.SEASON_SLATE,
    providerCode: ProviderCode.BALLDONTLIE,
    sport,
    startDate: new Date(Math.min(...times)),
    end: latestStart(starts),
    providerSlots: [
      ...matches.flatMap((match, index) => (unplacedWithTeams(endpoint, match) ? [unplacedPlayOf(endpoint, match, itemAt(starts, index, 'match start'))] : [])),
      ...slotPlaysOf(matches.flatMap((match, index) => {
        const place = gamePlaceOf(endpoint, match);
        return place === null ? [] : [{ place, start: itemAt(starts, index, 'match start') }];
      })),
    ].sort((left, right) => left.startsAt.getTime() - right.startsAt.getTime()),
    teams: teamsNamedBy(matches.flatMap((match) => [match.home_team_id, match.away_team_id])),
  };
}

/** Whether a match has no round number and both its teams: a game to place by date, or to raise. */
function unplacedWithTeams(endpoint: GamesEndpoint<SoccerMatch>, match: SoccerMatch): boolean {
  return gamePlaceOf(endpoint, match) === null && bothTeamsStated(match.home_team_id, match.away_team_id) !== null;
}

/** A match with no place as a play: its kick-off, its two teams' feed ids and its id. */
function unplacedPlayOf(endpoint: GamesEndpoint<SoccerMatch>, match: SoccerMatch, start: StartWithPrecision): ProviderSlotPlay {
  return {
    place: null,
    startsAt: start.at,
    startsAtPrecision: start.precision,
    endsAt: start.at,
    endsAtPrecision: start.precision,
    teams: [
      participantFeedId(required(match.home_team_id, endpoint.path, matchName(match), 'home_team_id')),
      participantFeedId(required(match.away_team_id, endpoint.path, matchName(match), 'away_team_id')),
    ],
    gameIds: [String(required(match.id, endpoint.path, matchName(match), 'id'))],
  };
}

/**
 * A season's matches as its one event under the provider's own season id (#2182): every match
 * placed by its matchweek's slot, and every match with no round number and both its teams as a
 * play with no place (#3857); none while there is neither. The feed names no event (#2314).
 */
export function toMatchweekSeasonEvents(endpoint: GamesEndpoint<SoccerMatch>, sport: Sport, season: number, matches: readonly SoccerMatch[]): SportEvent[] {
  const kept = matches.filter((match) => gamePlaceOf(endpoint, match) !== null || unplacedWithTeams(endpoint, match));
  // Each matchweek's event stores no name (#2314): it is shown by its league and week number.
  return kept.length === 0 ? [] : [toMatchweekGamesEvent(endpoint, sport, String(season), kept)];
}

/** A team of the teams list, read from `teamsPath`, the league's teams endpoint. */
export function toMatchweekTeamParticipant(sport: Sport, team: SoccerTeam, teamsPath: string): ProviderParticipant {
  const id = required(team.id, teamsPath, 'a team', 'id');
  return {
    externalId: participantFeedId(id),
    providerCode: ProviderCode.BALLDONTLIE,
    sport,
    name: required(team.name, teamsPath, `team ${String(id)}`, 'name'),
    ...(team.abbreviation ? { abbreviation: team.abbreviation } : {}),
  };
}

/**
 * The teams playing a matchweek's matches, each once, in the order they first appear, named
 * from the season's teams. A match's team the teams list does not name is refused.
 */
export function toMatchweekFieldParticipants(endpoint: GamesEndpoint<SoccerMatch>, sport: Sport, matches: readonly SoccerMatch[], teams: readonly SoccerTeam[], teamsPath: string): ProviderParticipant[] {
  const teamsById = new Map(teams.map((team) => [team.id, team]));
  const field = new Map<string, ProviderParticipant>();
  for (const match of matches) {
    // A match listed before its teams are known (#3252) adds none.
    if (match.home_team_id === undefined && match.away_team_id === undefined) continue;
    for (const [side, teamId] of [['home_team_id', match.home_team_id], ['away_team_id', match.away_team_id]] as const) {
      const id = required(teamId, endpoint.path, matchName(match), side);
      const team = teamsById.get(id);
      if (!team) throw new BalldontlieContractError(teamsPath, [`the season's teams do not list team ${String(id)} of ${matchName(match)}`]);
      const participant = toMatchweekTeamParticipant(sport, team, teamsPath);
      field.set(participant.externalId, participant);
    }
  }
  return [...field.values()];
}

/** A match's place, where the feed places it in a matchweek (#2341). */
function slotPlaceOf(endpoint: GamesEndpoint<SoccerMatch>, match: SoccerMatch): { slotPlace?: ProviderPlace } {
  const slotPlace = gamePlaceOf(endpoint, match);
  return slotPlace === null ? {} : { slotPlace };
}

/**
 * A matchweek's matches as scheduled, each placed by its matchweek's slot (#2442), for a synced
 * league's event to take its matches from (#1728): its match is in the round of the Season slot the
 * place maps to. Every such match is at the home ground. A match listed before its teams are known
 * (#3252) has none.
 */
export function toMatchweekScheduledGames(endpoint: GamesEndpoint<SoccerMatch>, matches: readonly SoccerMatch[]): ProviderScheduledGame[] {
  return matches.map((match) => {
    const teams = listedTeamsOf(match.home_team_id, match.away_team_id, { path: endpoint.path, game: matchName(match), homeField: 'home_team_id', awayField: 'away_team_id' }, statusHasStarted(match.status_state));
    return {
      games: [{ providerGameId: String(required(match.id, endpoint.path, 'a match', 'id')), gameNumber: 1 }],
      ...slotPlaceOf(endpoint, match),
      teams: teams === null ? null : { homeExternalId: participantFeedId(teams.home), awayExternalId: participantFeedId(teams.away) },
      scheduledAt: matchStart(endpoint, match),
    };
  });
}

/**
 * Each match's teams, state and score, for the GAME live-score category. A match whose state the
 * vendor calls `unknown` is left out.
 */
export function toMatchweekGameScoreUpdates(endpoint: GamesEndpoint<SoccerMatch>, matches: readonly SoccerMatch[]): GameScoreUpdate[] {
  return matches.flatMap((match) => {
    const teams = bothTeamsStated(match.home_team_id, match.away_team_id);
    if (match.status_state === CompetitionStatusState.UNKNOWN || teams === null) return [];
    const state = GAME_STATE_BY_STATUS[match.status_state];
    // A final with no score is passed on as one, and skipped there.
    const started = hasStarted(state);
    return [{
      providerGameId: String(required(match.id, endpoint.path, 'a match', 'id')),
      homeTeamExternalId: participantFeedId(teams.home),
      awayTeamExternalId: participantFeedId(teams.away),
      state,
      homeScore: started ? match.home_score ?? null : null,
      awayScore: started ? match.away_score ?? null : null,
    }];
  });
}
