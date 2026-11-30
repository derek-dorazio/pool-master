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

import { MatchSide, Sport, SportEventParticipantStatus } from '@poolmaster/shared/domain';
import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import type { ProviderBracketMatch, ProviderParticipant, ProviderRosterPlayer, ProviderScheduledGame, SportEvent, SportEventDetail } from '../../core/provider-interface';
import { BalldontlieContractError } from './balldontlie-client';
import { CompetitionStatusState, eventStatusOf, GAME_STATE_BY_STATUS, hasStarted, PROGRESS_BY_STATE } from './competition-status';
import { NFL_GAMES_ENDPOINT, NflSeasonType, type NflGame, type NflPlayer, type NflStanding, type NflTeam } from './nfl-contract';
import { BALLDONTLIE_PROVIDER_ID } from './pga-mapping';
import { teamConference } from './team-conference';
import { participantFeedId } from './participant-feed-id';
import { gameSlotCodeOf, slotPlaysOf } from './provider-slot-codes';


/**
 * Games in a full NFL postseason: six Wild Card, four Divisional, two Conference Championship
 * and the Super Bowl. A postseason with fewer is not over, however many of its games are.
 */
export const NFL_POSTSEASON_GAMES = 13;

/** Rounds of an NFL postseason: Wild Card, Divisional, Conference Championship and the Super Bowl. */
export const NFL_POSTSEASON_ROUNDS = 4;

/** Teams each conference sends to the postseason, seeded 1 to 7; the 1 seed's bye skips the Wild Card. */
export const NFL_PLAYOFF_SEEDS = 7;

/** The conferences in the bracket's order: the AFC's matches come first, and its champion is the Super Bowl's home side. */
const NFL_CONFERENCES = ['AFC', 'NFC'] as const;

export const NflScopeKind = {
  WEEK: 'WEEK',
  POSTSEASON: 'POSTSEASON',
} as const;
export type NflScopeKind = (typeof NflScopeKind)[keyof typeof NflScopeKind];

/** The games one NFL event covers. */
export type NflScope =
  | { kind: typeof NflScopeKind.WEEK; season: number; week: number }
  | { kind: typeof NflScopeKind.POSTSEASON; season: number };

const SCOPE_ID_PATTERN = /^nfl-(\d{4})-(?:postseason|week-([1-9]\d?))$/;

export function nflScopeId(scope: NflScope): string {
  return scope.kind === NflScopeKind.POSTSEASON
    ? `nfl-${String(scope.season)}-postseason`
    : `nfl-${String(scope.season)}-week-${String(scope.week)}`;
}

/** The scope an event id names, or null when it names no NFL scope (a golf tournament's id, say). */
export function parseNflScope(eventId: string): NflScope | null {
  const match = SCOPE_ID_PATTERN.exec(eventId);
  if (!match) return null;
  const season = Number(match[1]);
  const week = match.at(2);
  return week === undefined
    ? { kind: NflScopeKind.POSTSEASON, season }
    : { kind: NflScopeKind.WEEK, season, week: Number(week) };
}

/** The `season_types[]` a scope's games are read with. */
export function seasonTypeOf(scope: NflScope): NflSeasonType {
  return scope.kind === NflScopeKind.POSTSEASON ? NflSeasonType.POSTSEASON : NflSeasonType.REGULAR_SEASON;
}


const GAMES_PATH = '/nfl/v1/games';

/** A field the document leaves optional but without which a game cannot be placed or scored. */
function required<Value>(value: Value | undefined, gameId: number | undefined, field: string): Value {
  if (value === undefined) {
    throw new BalldontlieContractError(GAMES_PATH, [`game ${gameId === undefined ? '(no id)' : String(gameId)} has no ${field}`]);
  }
  return value;
}

/** The scope a game belongs to. */
export function scopeOfGame(game: NflGame): NflScope {
  const season = required(game.season, game.id, 'season');
  return required(game.postseason, game.id, 'postseason')
    ? { kind: NflScopeKind.POSTSEASON, season }
    : { kind: NflScopeKind.WEEK, season, week: required(game.week, game.id, 'week') };
}


/** One event for a scope's games, which must be at least one. */
export function toNflSportEvent(scope: NflScope, games: readonly NflGame[]): SportEvent {
  return scope.kind === NflScopeKind.POSTSEASON
    // The playoffs are four rounds, and over only once all their games are.
    ? toNflGamesEvent(nflScopeId(scope), 'NFL Playoffs', games, { rounds: NFL_POSTSEASON_ROUNDS, complete: games.length >= NFL_POSTSEASON_GAMES })
    : toNflGamesEvent(nflScopeId(scope), `NFL Week ${String(scope.week)}`, games, { rounds: 1, complete: true });
}

/**
 * One event of games, which must be at least one, by the id and name it is given, and its rounds and
 * whether its games are all it will have: a scope's, or a week event's read by its slot's code
 * (#2182), which keeps the id it was asked by and is one round.
 */
export function toNflGamesEvent(externalId: string, name: string, games: readonly NflGame[], shape: { rounds: number; complete: boolean }): SportEvent {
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
      return code === null ? [] : [{ code, start: times[index] }];
    })),
  };
}

/** Every scope the games cover, as one event each, earliest first. */
export function toNflSportEvents(games: readonly NflGame[]): SportEvent[] {
  const byScope = new Map<string, { scope: NflScope; games: NflGame[] }>();
  for (const game of games) {
    const scope = scopeOfGame(game);
    const id = nflScopeId(scope);
    const entry = byScope.get(id) ?? { scope, games: [] };
    entry.games.push(game);
    byScope.set(id, entry);
  }
  return [...byScope.values()]
    .map((entry) => toNflSportEvent(entry.scope, entry.games))
    .sort((left, right) => left.startDate.getTime() - right.startDate.getTime());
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
 * The NFL postseason's whole bracket from its seeded field (#1728), numbered as an admin loads it:
 * each conference's Wild Card games (2 hosts 7, 3 hosts 6, 4 hosts 5) are matches 1 to 3 for the
 * AFC and 4 to 6 for the NFC, its Divisional games 7 and 8 (AFC) and 9 and 10 (NFC) with the 1
 * seed waiting at home in the first, its Conference Championship 11 (AFC) and 12 (NFC), and the
 * Super Bowl 13, the AFC champion on the home side (its slot says neutral site, #2154). The NFL reseeds after the
 * Wild Card and after the Divisional round, so only the Conference Championships link on. A Wild
 * Card match takes its game's kickoff once the provider lists it. Null unless both conferences
 * have exactly the seeds 1 to 7.
 */
export function toNflPlayoffBracket(field: readonly ProviderParticipant[], games: readonly ProviderScheduledGame[]): ProviderBracketMatch[] | null {
  const conferences: Array<{ label: string; teamOfSeed: (seed: number) => string }> = [];
  for (const conference of NFL_CONFERENCES) {
    const teams = field.filter((participant) => participant.conference?.providerCode === conference);
    const bySeed = new Map(teams.map((participant) => [participant.seed, participant.externalId]));
    if (teams.length !== NFL_PLAYOFF_SEEDS || bySeed.size !== NFL_PLAYOFF_SEEDS) return null;
    conferences.push({
      label: conference,
      teamOfSeed: (seed) => {
        const team = bySeed.get(seed);
        if (team === undefined) throw new BalldontlieContractError(STANDINGS_PATH, [`the ${conference} has no ${String(seed)} seed`]);
        return team;
      },
    });
  }
  const kickoffOf = (home: string, away: string): Date | null =>
    games.find((game) => pairOf(game.homeTeamExternalId, game.awayTeamExternalId) === pairOf(home, away))?.scheduledAt ?? null;
  const wildCard = conferences.flatMap(({ label, teamOfSeed }, index) => WILD_CARD_SEEDS.map(([homeSeed, awaySeed], game) => {
    const home = teamOfSeed(homeSeed);
    const away = teamOfSeed(awaySeed);
    return bracketSlot(1 + index * 3 + game, 1, label, { homeTeamExternalId: home, awayTeamExternalId: away, scheduledAt: kickoffOf(home, away) });
  }));
  const divisional = conferences.flatMap(({ label, teamOfSeed }, index) => [
    bracketSlot(1 + index * 2, 2, label, { homeTeamExternalId: teamOfSeed(1) }),
    bracketSlot(2 + index * 2, 2, label),
  ]);
  // The Super Bowl is the one match of its round (#2161: matches are numbered within their round).
  const superBowl = bracketSlot(1, NFL_POSTSEASON_ROUNDS, null);
  const championships = conferences.map(({ label }, index) =>
    bracketSlot(1 + index, 3, label, { advancesTo: { roundNumber: superBowl.roundNumber, matchNumber: superBowl.matchNumber, side: index === 0 ? MatchSide.HOME : MatchSide.AWAY } }));
  return [...wildCard, ...divisional, ...championships, superBowl];
}

/** Each conference's Wild Card games by seed, home first. */
const WILD_CARD_SEEDS = [[2, 7], [3, 6], [4, 5]] as const;

function pairOf(left: string, right: string): string {
  return [left, right].sort().join('|');
}

function bracketSlot(
  matchNumber: number,
  roundNumber: number,
  regionLabel: string | null,
  fill: Partial<Pick<ProviderBracketMatch, 'homeTeamExternalId' | 'awayTeamExternalId' | 'scheduledAt' | 'advancesTo'>> = {},
): ProviderBracketMatch {
  return { matchNumber, roundNumber, homeTeamExternalId: null, awayTeamExternalId: null, scheduledAt: null, advancesTo: null, regionLabel, ...fill };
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
