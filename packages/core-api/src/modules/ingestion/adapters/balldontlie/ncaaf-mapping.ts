/**
 * Pure mappings from BALLDONTLIE's college football responses to the provider port's shapes, for
 * the College Football Playoff (#1496). No I/O.
 *
 * The vendor's games carry no postseason flag, bowl name, round or venue, only a week numbered on
 * across the whole season, so the adapter reads a season's whole slate as one event, named by the
 * vendor's season id (#2182, 10h.2d), and names each game's place as that week with no season type
 * (WHOLE_SEASON, #2165). The events sync places them (#2372): a week a slot mapping names goes to
 * that slot; any other game is placed as one with no place is, a CFP game to the bracket match whose
 * two seated sides it has, and a bowl or title game to the slot a root admin confirmed for it. A
 * game nothing places is not synced.
 *
 * Team ids are the provider's own (`participantFeedId`, #2040), mapped per sport league.
 */

import { ProviderEventIdKind, ProviderSeasonType, seasonPlace, type ProviderPlace, type Sport, StartPrecision, ProviderCode, itemAt } from '@poolmaster/shared/domain';
import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import type { ProviderGameTeams, ProviderParticipant, ProviderScheduledGame, SportEvent } from '../../core/provider-interface';
import { BalldontlieContractError } from './balldontlie-client';
import { bothTeamsStated, CompetitionStatusState, GAME_STATE_BY_STATUS, hasStarted, listedTeamsOf, statusHasStarted } from './competition-status';
import type { NcaafGame, NcaafTeam } from './ncaaf-contract';
import { teamConference } from './team-conference';
import { participantFeedId, teamsNamedBy } from './participant-feed-id';
import { feedPeriodScores } from './period-scores';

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
 * 10h.2d), as the NFL's is: its events are found by their Season slots and hold no copy of the id.
 * Each game is a play at its feed week (none when the feed sends no week) with its two teams. A
 * game listed before its teams are known (#3252) is no play: with no week a slot takes, and no
 * teams, nothing could place it but a guess; the slate gives its kickoff to its round's one match.
 */
export function toNcaafSeasonEvent(sport: Sport, season: number, games: readonly NcaafGame[], path: string): SportEvent {
  const times = games.map((game) => Date.parse(required(game.date, path, gameName(game), 'date')));
  return {
    externalId: String(season),
    idKind: ProviderEventIdKind.SEASON_SLATE,
    providerCode: ProviderCode.BALLDONTLIE,
    sport,
    startDate: new Date(Math.min(...times)),
    // The vendor's games carry their time of day.
    end: { at: new Date(Math.max(...times)), precision: StartPrecision.DATE_TIME },
    providerSlots: games.flatMap((game, index) => {
      const teams = teamFeedIdsOf(game, path);
      return teams === null ? [] : [{
        place: ncaafWeekPlace(game),
        startsAt: new Date(itemAt(times, index, 'game start')),
        startsAtPrecision: StartPrecision.DATE_TIME,
        endsAt: new Date(itemAt(times, index, 'game start')),
        endsAtPrecision: StartPrecision.DATE_TIME,
        teams: [teams.homeExternalId, teams.awayExternalId],
        gameIds: [providerGameIdOf(game, path)],
      }];
    }),
    teams: teamsNamedBy(games.flatMap((game) => [game.home_team?.id, game.visitor_team?.id])),
  };
}

/**
 * A game's place: the week the vendor numbers it by across the season, with no season type (#2165);
 * null for a game listed with no week.
 */
export function ncaafWeekPlace(game: NcaafGame): ProviderPlace | null {
  return game.week === undefined ? null : seasonPlace(ProviderSeasonType.WHOLE_SEASON, game.week);
}

/**
 * A week event's games (#2165): each a one-game match in the round of the week's slot its week
 * place maps to, the home team the vendor names its home side.
 */
export function toNcaafWeekGames(games: readonly NcaafGame[], path: string): ProviderScheduledGame[] {
  return games.map((game) => {
    const place = ncaafWeekPlace(game);
    const scheduled = scheduledGameOf(game, path);
    return place === null ? scheduled : { ...scheduled, slotPlace: place };
  });
}

const providerGameIdOf = (game: NcaafGame, path: string) => String(required(game.id, path, gameName(game), 'id'));

/**
 * Each game as a one-game match (#2154): the sync gives an event the games a root admin confirmed
 * on its rest-of-phase slots (a season's bowls, its conference title games), each in its slot's
 * round, and their Matches come from them. The feed's week names no season type and the slot is
 * already the one confirmed, so a scheduled game carries no place of its own (#2442, #2165). The feed names no venue, so the home team it names is the home side.
 */
export function toNcaafScheduledGames(games: readonly NcaafGame[], path: string): ProviderScheduledGame[] {
  return games.map((game) => scheduledGameOf(game, path));
}

function scheduledGameOf(game: NcaafGame, path: string): ProviderScheduledGame {
  return {
    games: [{ providerGameId: providerGameIdOf(game, path), gameNumber: 1 }],
    teams: teamFeedIdsOf(game, path),
    scheduledAt: { at: new Date(required(game.date, path, gameName(game), 'date')), precision: StartPrecision.DATE_TIME },
  };
}

/** A game's home and visiting teams by their feed ids; null for a game listed before its teams are known (#3252). */
function teamFeedIdsOf(game: NcaafGame, path: string): ProviderGameTeams | null {
  const teams = listedTeamsOf(game.home_team, game.visitor_team, { path, game: gameName(game), homeField: 'home_team', awayField: 'visitor_team' }, statusHasStarted(game.status_state));
  if (teams === null) return null;
  const name = gameName(game);
  return {
    homeExternalId: participantFeedId(required(teams.home.id, path, name, 'home_team.id')),
    awayExternalId: participantFeedId(required(teams.away.id, path, name, 'visitor_team.id')),
  };
}

export function toNcaafTeamParticipant(sport: Sport, team: NcaafTeam, path: string): ProviderParticipant {
  const id = required(team.id, path, 'a team', 'id');
  return {
    externalId: participantFeedId(id),
    providerCode: ProviderCode.BALLDONTLIE,
    sport,
    name: required(team.full_name, path, `team ${String(id)}`, 'full_name'),
    ...(team.abbreviation ? { abbreviation: team.abbreviation } : {}),
    ...teamConference(team.conference),
  };
}

/**
 * The teams playing the games, each once, in the order they first appear. The CFP's field is its
 * seated teams (its competition's field comes from seats, 10h.2d), so these only refresh the rows
 * already there.
 */
export function teamsOfGames(sport: Sport, games: readonly NcaafGame[], path: string): ProviderParticipant[] {
  const field = new Map<string, ProviderParticipant>();
  for (const game of games) {
    // A game listed before its teams are known (#3252) adds none.
    if (game.home_team === undefined && game.visitor_team === undefined) continue;
    for (const team of [required(game.home_team, path, gameName(game), 'home_team'), required(game.visitor_team, path, gameName(game), 'visitor_team')]) {
      const participant = toNcaafTeamParticipant(sport, team, path);
      field.set(participant.externalId, participant);
    }
  }
  return [...field.values()];
}

/** Each game's teams, state and score, for the GAME live-score category. */
export function toCfpGameScoreUpdates(games: readonly NcaafGame[], path: string): GameScoreUpdate[] {
  return games.flatMap((game) => {
    const teams = bothTeamsStated(game.home_team?.id, game.visitor_team?.id);
    if (game.status_state === CompetitionStatusState.UNKNOWN || teams === null) return [];
    const name = gameName(game);
    const { home, away: visitor } = teams;
    const state = GAME_STATE_BY_STATUS[game.status_state];
    // A final with no score is passed on as one, and skipped there.
    const started = hasStarted(state);
    return [{
      providerGameId: String(required(game.id, path, name, 'id')),
      homeTeamExternalId: participantFeedId(home),
      awayTeamExternalId: participantFeedId(visitor),
      ...(game.date ? { scheduledAt: new Date(game.date).toISOString() } : {}),
      state,
      homeScore: started ? game.home_score ?? null : null,
      awayScore: started ? game.away_score ?? null : null,
      ...feedPeriodScores({
        state,
        currentPeriod: game.period,
        regular: [
          { home: game.home_score_q1, away: game.away_score_q1 },
          { home: game.home_score_q2, away: game.away_score_q2 },
          { home: game.home_score_q3, away: game.away_score_q3 },
          { home: game.home_score_q4, away: game.away_score_q4 },
        ],
        // Every overtime as one total: one overtime period, taken once the period in play passes the fourth quarter.
        overtime: [{ home: game.home_score_ot, away: game.away_score_ot }],
      }),
    }];
  });
}
