/**
 * Pure mappings from BALLDONTLIE's NFL responses to the provider port's shapes (#1496). No I/O.
 *
 * The vendor has games, not events, so PoolMaster's NFL events are scopes of games: one regular
 * season week (`nfl-2026-week-12`, the pick'em event) or a season's postseason
 * (`nfl-2026-postseason`, the playoff bracket). The scope id is the event's externalId, and a
 * match takes its result from the game an admin links it to.
 *
 * Team ids are the provider's own (`participantFeedId`, #2040): a mapping is kept per sport
 * league and kind of participant, so a bare number never collides with a golfer's.
 */

import { Sport, SportEventParticipantStatus } from '@poolmaster/shared/domain';
import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import type { ProviderParticipant, ProviderRosterPlayer, ProviderScheduledGame, SportEvent, SportEventDetail } from '../../core/provider-interface';
import { BalldontlieContractError } from './balldontlie-client';
import { CompetitionStatusState, eventStatusOf, GAME_STATE_BY_STATUS, hasStarted, PROGRESS_BY_STATE } from './competition-status';
import { NFL_GAMES_ENDPOINT, type NflGame, type NflPlayer, type NflStanding, type NflTeam } from './nfl-contract';
import { BALLDONTLIE_PROVIDER_ID } from './pga-mapping';
import { teamConference } from './team-conference';
import { participantFeedId } from './participant-feed-id';
import { gameSlotCodeOf, slotPlaysOf } from './provider-slot-codes';


/**
 * Games in a full NFL postseason: six Wild Card, four Divisional, two Conference Championship
 * and the Super Bowl. A postseason with fewer is not over, however many of its games are.
 */
const NFL_POSTSEASON_GAMES = 13;

/** Rounds of an NFL postseason: Wild Card, Divisional, Conference Championship and the Super Bowl. */
const NFL_POSTSEASON_ROUNDS = 4;

/** Teams each conference sends to the postseason, seeded 1 to 7; the 1 seed's bye skips the Wild Card. */
const NFL_PLAYOFF_SEEDS = 7;

/** The conferences in the field's order, the AFC first. */
const NFL_CONFERENCES = ['AFC', 'NFC'] as const;

/**
 * The NFL postseason, the one NFL event still read by its id until its bracket is in the model
 * (10h-2). A regular-season week is read by its slot's code (#2182), never by an id.
 */
export interface NflScope {
  season: number;
}

const SCOPE_ID_PATTERN = /^nfl-(\d{4})-postseason$/;

export function nflScopeId(scope: NflScope): string {
  return `nfl-${String(scope.season)}-postseason`;
}

/** The postseason an event id names, or null when it names none (a golf tournament's id, say). */
export function parseNflScope(eventId: string): NflScope | null {
  const match = SCOPE_ID_PATTERN.exec(eventId);
  return match ? { season: Number(match[1]) } : null;
}

const GAMES_PATH = '/nfl/v1/games';

/** A field the document leaves optional but without which a game cannot be placed or scored. */
function required<Value>(value: Value | undefined, gameId: number | undefined, field: string): Value {
  if (value === undefined) {
    throw new BalldontlieContractError(GAMES_PATH, [`game ${gameId === undefined ? '(no id)' : String(gameId)} has no ${field}`]);
  }
  return value;
}

/** The postseason's event for its games, which must be at least one: four rounds, over only once all its games are. */
export function toNflSportEvent(scope: NflScope, games: readonly NflGame[]): SportEvent {
  return toNflGamesEvent(nflScopeId(scope), 'NFL Playoffs', games, { rounds: NFL_POSTSEASON_ROUNDS, complete: games.length >= NFL_POSTSEASON_GAMES });
}

/**
 * One event of games, which must be at least one, by the id and name it is given, and its rounds and
 * whether its games are all it will have: the postseason's, the regular season's under the
 * provider's season id, or a week event's read by its slot's code (#2182), which keeps the id it
 * was asked by and is one round.
 */
function toNflGamesEvent(
  externalId: string,
  name: string,
  games: readonly NflGame[],
  shape: { rounds: number; complete: boolean; placeName?: (game: NflGame) => string },
): SportEvent {
  const times = games.map((game) => Date.parse(required(game.date, game.id, 'date')));
  const status = eventStatusOf(games.map((game) => PROGRESS_BY_STATE[game.status_state]), shape.complete);
  return {
    externalId,
    providerId: BALLDONTLIE_PROVIDER_ID,
    sport: Sport.FOOTBALL,
    name,
    startDate: new Date(Math.min(...times)),
    endDate: new Date(Math.max(...times)),
    status,
    rounds: shape.rounds,
    fieldLocked: status !== 'SCHEDULED' && status !== 'POSTPONED',
    providerSlots: slotPlaysOf(games.flatMap((game, index) => {
      const code = gameSlotCodeOf(NFL_GAMES_ENDPOINT, game);
      return code === null ? [] : [{ code, start: times[index], ...(shape.placeName !== undefined && { name: shape.placeName(game) }) }];
    })),
  };
}

/**
 * A season's events (#2182): its regular season as one event under the provider's own season id,
 * every game coded by its week's slot and named for its week, so the import makes an event per
 * week slot under the week's name; and its
 * postseason under its own id until 10h-2. A part with no game yet is no event. A game the vendor
 * sends without saying whether it is a postseason game cannot be placed, and is refused.
 */
export function toNflSportEvents(season: number, games: readonly NflGame[]): SportEvent[] {
  const postseason = games.filter((game) => required(game.postseason, game.id, 'postseason'));
  const regular = games.filter((game) => game.postseason === false);
  return [
    ...(regular.length === 0 ? [] : [toNflGamesEvent(String(season), `NFL ${String(season)} Regular Season`, regular, {
      rounds: 1,
      complete: true,
      // The name each week's event takes (#2182), as the week events were named before.
      placeName: (game) => `NFL Week ${String(required(game.week, game.id, 'week'))}`,
    })]),
    ...(postseason.length === 0 ? [] : [toNflSportEvent({ season }, postseason)]),
  ];
}

export function toNflTeamParticipant(team: NflTeam, path: string): ProviderParticipant {
  if (team.id === undefined || !team.full_name) {
    throw new BalldontlieContractError(path, [`a team has no ${team.id === undefined ? 'id' : 'full_name'}`]);
  }
  return {
    externalId: participantFeedId(team.id),
    providerId: BALLDONTLIE_PROVIDER_ID,
    sport: Sport.FOOTBALL,
    name: team.full_name,
    status: SportEventParticipantStatus.ACTIVE,
    ...(team.abbreviation ? { abbreviation: team.abbreviation } : {}),
    ...teamConference(team.conference, team.division),
    metadata: {},
  };
}

/**
 * An active player as a roster entry (#2025): their name from both name fields, their team by its
 * feed id, and the vendor's `position_abbreviation` as their position code. A player with no id or
 * no name cannot be one, and is refused with the path read.
 */
export function toNflRosterPlayer(player: NflPlayer, path: string): ProviderRosterPlayer {
  const name = [player.first_name, player.last_name].filter((part) => part !== undefined && part !== '').join(' ');
  if (player.id === undefined || name === '') {
    throw new BalldontlieContractError(path, [`a player has no ${player.id === undefined ? 'id' : 'name'}`]);
  }
  return {
    externalId: participantFeedId(player.id),
    name,
    teamExternalId: player.team?.id === undefined ? null : participantFeedId(player.team.id),
    teamName: player.team?.full_name ?? null,
    positionCode: player.position_abbreviation === undefined || player.position_abbreviation === '' ? null : player.position_abbreviation,
  };
}

/** The teams playing a scope's games, each once, in the order they first appear. */
export function toNflFieldParticipants(games: readonly NflGame[]): ProviderParticipant[] {
  const teams = new Map<string, ProviderParticipant>();
  for (const game of games) {
    for (const team of [required(game.home_team, game.id, 'home_team'), required(game.visitor_team, game.id, 'visitor_team')]) {
      const participant = toNflTeamParticipant(team, GAMES_PATH);
      teams.set(participant.externalId, participant);
    }
  }
  return [...teams.values()];
}

/**
 * A week's games as scheduled, each in the week's one round, for a synced league's event to take
 * its matches from (#1728). Whether a game is at a neutral site is its slot's (#2154), not the feed's.
 */
export function toNflScheduledGames(games: readonly NflGame[]): ProviderScheduledGame[] {
  return games.map(toNflScheduledGame);
}

function toNflScheduledGame(game: NflGame): ProviderScheduledGame {
  return {
    games: [{ providerGameId: String(required(game.id, game.id, 'id')), gameNumber: 1 }],
    roundNumber: 1,
    homeTeamExternalId: participantFeedId(required(required(game.home_team, game.id, 'home_team').id, game.id, 'home_team.id')),
    awayTeamExternalId: participantFeedId(required(required(game.visitor_team, game.id, 'visitor_team').id, game.id, 'visitor_team.id')),
    scheduledAt: new Date(required(game.date, game.id, 'date')),
  };
}

/**
 * A week event read by its slots' codes (#2182): its games, read by `NFL_GAMES_ENDPOINT`'s row,
 * with their teams as its field, under the id it was asked by. The row's mapper, beside its row.
 */
export function toNflSlotDetail(eventId: string, games: readonly NflGame[]): SportEventDetail {
  return {
    ...toNflGamesEvent(eventId, eventId, games, { rounds: 1, complete: true }),
    participants: toNflFieldParticipants(games),
    games: toNflScheduledGames(games),
  };
}

const STANDINGS_PATH = '/nfl/v1/standings';

/**
 * The postseason's field from a season's standings (#1728): each conference's seeds 1 to 7, each
 * team with its seed, AFC first and best seed first. A team the standings seed below 7 is left out.
 */
export function toNflPlayoffField(standings: readonly NflStanding[]): ProviderParticipant[] {
  return standings
    .flatMap((standing) => {
      const seed = standing.playoff_seed;
      if (seed === undefined || seed < 1 || seed > NFL_PLAYOFF_SEEDS || standing.team === undefined) return [];
      const participant = toNflTeamParticipant(standing.team, STANDINGS_PATH);
      return [{ ...participant, seed }];
    })
    .sort((left, right) => conferenceOrder(left) - conferenceOrder(right) || seedOf(left) - seedOf(right));
}

function conferenceOrder(participant: ProviderParticipant): number {
  return NFL_CONFERENCES.findIndex((conference) => conference === participant.conference?.providerCode);
}

function seedOf(participant: ProviderParticipant): number {
  return participant.seed ?? Number.MAX_SAFE_INTEGER;
}

/**
 * The postseason's games with both teams decided, each in its round (#1728). The vendor numbers
 * postseason weeks with a gap before the Super Bowl, so a game's round is its week's place among
 * the weeks played so far. A game with a team the field does not have (an all-star game) is left out.
 */
export function toNflPostseasonGames(games: readonly NflGame[], fieldTeamIds: ReadonlySet<string>): ProviderScheduledGame[] {
  const decided = games.filter((game) => {
    const home = game.home_team?.id;
    const away = game.visitor_team?.id;
    return home !== undefined && away !== undefined && fieldTeamIds.has(participantFeedId(home)) && fieldTeamIds.has(participantFeedId(away));
  });
  const weekOf = (game: NflGame): number => required(game.week, game.id, 'week');
  const weeks = [...new Set(decided.map(weekOf))].sort((left, right) => left - right);
  return decided.map((game) => ({ ...toNflScheduledGame(game), roundNumber: weeks.indexOf(weekOf(game)) + 1 }));
}

/** Each game's teams, state and score, for the GAME live-score category. */
export function toGameScoreUpdates(games: readonly NflGame[]): GameScoreUpdate[] {
  return games.flatMap((game) => {
    if (game.status_state === CompetitionStatusState.UNKNOWN) return [];
    const home = required(required(game.home_team, game.id, 'home_team').id, game.id, 'home_team.id');
    const visitor = required(required(game.visitor_team, game.id, 'visitor_team').id, game.id, 'visitor_team.id');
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
    }];
  });
}
