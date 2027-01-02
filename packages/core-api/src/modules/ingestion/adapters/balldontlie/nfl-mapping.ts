/**
 * Pure mappings from BALLDONTLIE's NFL responses to the provider port's shapes (#1496). No I/O.
 *
 * The vendor has games, not events, so a season is one provider event under the vendor's season
 * id, every game coded by its slot (#2182): the import makes an event per regular-season week and
 * one for the postseason, and each is read back by its slots' codes. A match takes its result
 * from the game linked to it.
 *
 * Team ids are the provider's own (`participantFeedId`, #2040): a mapping is kept per sport
 * league and kind of participant, so a bare number never collides with a golfer's.
 */

import { latestStart, ProviderEventIdKind, type Sport, StartPrecision, type StartWithPrecision, ProviderCode, itemAt } from '@poolmaster/shared/domain';
import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import type { ProviderParticipant, ProviderPlayoffSeed, ProviderScheduledGame, SportEvent, SportEventDetail } from '../../core/provider-interface';
import type { UnreadGame } from '../../core/short-game-list';
import { BalldontlieContractError } from './balldontlie-client';
import { bothTeamsStated, CompetitionStatusState, GAME_STATE_BY_STATUS, hasStarted, listedTeamsOf, statusHasStarted } from './competition-status';
import { NFL_GAMES_ENDPOINT, type NflGame, type NflStanding, type NflTeam } from './nfl-contract';
import { teamConference } from './team-conference';
import { participantFeedId, teamsNamedBy } from './participant-feed-id';
import { feedPeriodScores, type FeedPeriods } from './period-scores';
import { gamePlaceOf, slotPlaysOf } from './provider-slot-places';

/** A field the document leaves optional but without which a game cannot be placed or scored. */
function required<Value>(value: Value | undefined, gameId: number | undefined, field: string): Value {
  if (value === undefined) {
    throw new BalldontlieContractError(NFL_GAMES_ENDPOINT.path, [`game ${gameId === undefined ? '(no id)' : String(gameId)} has no ${field}`]);
  }
  return value;
}

/**
 * One slate of games, which must be at least one, by the id it is given: the season's under the
 * provider's season id, or an event read by its slots' codes (#2182), which keeps the id it was
 * asked by. A slate names none of our events (#2442): its competitions and its weeks do.
 */
function toNflGamesEvent(sport: Sport, externalId: string, games: readonly NflGame[]): SportEvent {
  const starts = games.map(nflGameStart);
  const times = starts.map((start) => start.at.getTime());
  return {
    externalId,
    // A slot game league's events are read by the Season's slot places (#2338): the id names its slate.
    idKind: ProviderEventIdKind.SEASON_SLATE,
    providerCode: ProviderCode.BALLDONTLIE,
    sport,
    startDate: new Date(Math.min(...times)),
    end: latestStart(starts),
    providerSlots: slotPlaysOf(games.flatMap((game, index) => {
      const place = gamePlaceOf(NFL_GAMES_ENDPOINT, game);
      return place === null ? [] : [{ place, start: itemAt(starts, index, 'game start') }];
    })),
    teams: teamsNamedBy(games.flatMap((game) => [game.home_team?.id, game.visitor_team?.id])),
  };
}

/**
 * A season's one event (#2182) under the provider's own season id: every game, regular season and
 * postseason, placed by its slot. The import makes an event per week slot, which stores no name
 * (#2314), and one postseason event over its competition's slots under the competition's own
 * name (#2442); the feed names none of them. A season
 * with no game yet is no event. A game the vendor sends without saying whether it is a postseason
 * game cannot be placed, and is refused.
 */
export function toNflSportEvents(sport: Sport, season: number, games: readonly NflGame[]): SportEvent[] {
  if (games.length === 0) return [];
  // A game with no postseason flag has no place, so it would drop out unseen: it is refused here.
  for (const game of games) required(game.postseason, game.id, 'postseason');
  return [toNflGamesEvent(sport, String(season), games)];
}

export function toNflTeamParticipant(sport: Sport, team: NflTeam, path: string): ProviderParticipant {
  if (team.id === undefined || !team.full_name) {
    throw new BalldontlieContractError(path, [`a team has no ${team.id === undefined ? 'id' : 'full_name'}`]);
  }
  return {
    externalId: participantFeedId(team.id),
    providerCode: ProviderCode.BALLDONTLIE,
    sport,
    name: team.full_name,
    ...(team.abbreviation ? { abbreviation: team.abbreviation } : {}),
    ...teamConference(team.conference, team.division),
  };
}

/**
 * The teams playing a scope's games, each once, in the order they first appear. A game listed
 * before its teams are known adds none (#3252).
 */
export function toNflFieldParticipants(sport: Sport, games: readonly NflGame[]): ProviderParticipant[] {
  const teams = new Map<string, ProviderParticipant>();
  for (const game of games) {
    if (game.home_team === undefined && game.visitor_team === undefined) continue;
    for (const team of [required(game.home_team, game.id, 'home_team'), required(game.visitor_team, game.id, 'visitor_team')]) {
      const participant = toNflTeamParticipant(sport, team, NFL_GAMES_ENDPOINT.path);
      teams.set(participant.externalId, participant);
    }
  }
  return [...teams.values()];
}

/**
 * A week's games as scheduled, each placed by its slot (#2442), for a synced league's event to take
 * its matches from (#1728): its match is in the round of the Season slot the place maps to. Whether
 * a game is at a neutral site is its slot's (#2154), not the feed's.
 */
export function toNflScheduledGames(games: readonly NflGame[]): ProviderScheduledGame[] {
  return games.map(toNflPlacedGame);
}

/** A game as scheduled, with the place the feed puts it in, where it names one (#2341). */
function toNflPlacedGame(game: NflGame): ProviderScheduledGame {
  const slotPlace = gamePlaceOf(NFL_GAMES_ENDPOINT, game);
  return { ...toNflScheduledGame(game), ...(slotPlace !== null && { slotPlace }) };
}

/** A game's start: the feed sends every NFL game's kickoff with its time. One function for its slot and its schedule. */
function nflGameStart(game: NflGame): StartWithPrecision {
  return { at: new Date(required(game.date, game.id, 'date')), precision: StartPrecision.DATE_TIME };
}

/**
 * A game as scheduled, naming no round: its caller says where it is played. A game listed before
 * its teams are known has none (#3252).
 */
function toNflScheduledGame(game: NflGame): ProviderScheduledGame {
  const where = { path: NFL_GAMES_ENDPOINT.path, game: `game ${game.id === undefined ? '(no id)' : String(game.id)}`, homeField: 'home_team', awayField: 'visitor_team' };
  const teams = listedTeamsOf(game.home_team?.id, game.visitor_team?.id, where, statusHasStarted(game.status_state));
  return {
    games: [{ providerGameId: String(required(game.id, game.id, 'id')), gameNumber: 1 }],
    teams: teams === null ? null : { homeExternalId: participantFeedId(teams.home), awayExternalId: participantFeedId(teams.away) },
    scheduledAt: nflGameStart(game),
  };
}

/**
 * A week event read by its slots' codes (#2182): its games, read by `NFL_GAMES_ENDPOINT`'s row,
 * with their teams as its field, under the id it was asked by. The row's mapper, beside its row.
 */
export function toNflSlotDetail(sport: Sport, eventId: string, games: readonly NflGame[], unreadGames: readonly UnreadGame[]): SportEventDetail {
  return {
    ...toNflGamesEvent(sport, eventId, games),
    participants: toNflFieldParticipants(sport, games),
    games: toNflScheduledGames(games),
    failedRows: [],
    unreadGames,
  };
}

/**
 * A postseason event read by its slots' codes (#2182): its games in their rounds and its field, the
 * given teams (its games' NFL teams); its rounds are its slots. A team on a bye, which plays no game
 * yet, joins the field from its Season seat (#1926).
 */
export function toNflPostseasonDetail(sport: Sport, eventId: string, games: readonly NflGame[], participants: ProviderParticipant[], unreadGames: readonly UnreadGame[]): SportEventDetail {
  return {
    ...toNflGamesEvent(sport, eventId, games),
    participants,
    games: toNflPostseasonGames(games, new Set(participants.map((team) => team.externalId))),
    failedRows: [],
    unreadGames,
  };
}

/** Whether every game is a postseason game, as the vendor flags it. */
export function allPostseason(games: readonly NflGame[]): boolean {
  return games.every((game) => required(game.postseason, game.id, 'postseason'));
}

/**
 * Each team's playoff seed as the standings send it (#2182, 10h.2c.4; #1926), by the team's feed
 * id, read only when a root admin loads a Season's seeds. No seed is cut off here: the vendor seeds
 * teams outside the playoffs too, and a seed with no seat in the Season slot seats nobody
 * (`providerSeedChanges`), so the slot's seats are the cutoff.
 */
export function toNflPlayoffSeeds(sport: Sport, standings: readonly NflStanding[], path: string): ProviderPlayoffSeed[] {
  return seededStandings(sport, standings, path).map(({ participant, seed }) => ({ externalId: participant.externalId, seed, groupValue: null }));
}

/** The standings' seeded teams, in the standings' order. */
function seededStandings(sport: Sport, standings: readonly NflStanding[], path: string): Array<{ participant: ProviderParticipant; seed: number }> {
  return standings.flatMap((standing) => {
    const seed = standing.playoff_seed;
    if (seed === undefined || seed < 1 || standing.team === undefined) return [];
    return [{ participant: toNflTeamParticipant(sport, standing.team, path), seed }];
  });
}

/**
 * The postseason's games with both teams decided (#1728), and those listed before either team is
 * (#3252, the Super Bowl scheduled ahead of its teams), each with its place (postseason week 3),
 * which names its round through the Season slot it maps to (#2341): no round is counted from the
 * weeks, whose numbers have a gap before the Super Bowl. A game with no place takes, in the slate, the round
 * of the stored match its teams hold, else it is left out. A game with a team the field does not
 * have (an all-star game) is left out, and so is one naming one team only: mid-bracket, the feed
 * can name the team waiting on its opponent.
 */
function toNflPostseasonGames(games: readonly NflGame[], fieldTeamIds: ReadonlySet<string>): ProviderScheduledGame[] {
  const listed = games.filter((game) => {
    const home = game.home_team?.id;
    const away = game.visitor_team?.id;
    if (home === undefined && away === undefined) return true;
    return home !== undefined && away !== undefined && fieldTeamIds.has(participantFeedId(home)) && fieldTeamIds.has(participantFeedId(away));
  });
  return listed.map(toNflPlacedGame);
}

/** Each game's teams, state and score, for the GAME live-score category. */
export function toGameScoreUpdates(games: readonly NflGame[]): GameScoreUpdate[] {
  return games.flatMap((game) => {
    const teams = bothTeamsStated(game.home_team?.id, game.visitor_team?.id);
    if (game.status_state === CompetitionStatusState.UNKNOWN || teams === null) return [];
    const { home, away: visitor } = teams;
    const state = GAME_STATE_BY_STATUS[game.status_state];
    // A final with no score is passed on as one, and skipped there.
    const started = hasStarted(state);
    return [{
      providerGameId: String(required(game.id, game.id, 'id')),
      homeTeamExternalId: participantFeedId(home),
      awayTeamExternalId: participantFeedId(visitor),
      state,
      homeScore: started ? game.home_team_score ?? null : null,
      awayScore: started ? game.visitor_team_score ?? null : null,
      ...feedPeriodScores({ state, ...nflPeriodsOf(game) }),
    }];
  });
}

/**
 * An NFL game's quarters and overtime as its document sends them (#2476). The document names no
 * period in play, so they are taken only once the game is final; the overtime only where a team
 * scored in it, since its one total is all the feed says of it.
 */
function nflPeriodsOf(game: NflGame): Pick<FeedPeriods, 'regular' | 'overtime'> {
  const overtime = { home: game.home_team_ot, away: game.visitor_team_ot };
  return {
    regular: [
      { home: game.home_team_q1, away: game.visitor_team_q1 },
      { home: game.home_team_q2, away: game.visitor_team_q2 },
      { home: game.home_team_q3, away: game.visitor_team_q3 },
      { home: game.home_team_q4, away: game.visitor_team_q4 },
    ],
    overtime: (overtime.home ?? 0) + (overtime.away ?? 0) > 0 ? [overtime] : [],
  };
}
