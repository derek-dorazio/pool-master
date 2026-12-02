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

import { ProviderEventIdKind, Sport, SportEventParticipantStatus } from '@poolmaster/shared/domain';
import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import type { ProviderParticipant, ProviderPlayoffSeed, ProviderRosterPlayer, ProviderScheduledGame, SportEvent, SportEventDetail } from '../../core/provider-interface';
import { BalldontlieContractError } from './balldontlie-client';
import { CompetitionStatusState, eventStatusOf, GAME_STATE_BY_STATUS, hasStarted, PROGRESS_BY_STATE } from './competition-status';
import { NFL_GAMES_ENDPOINT, type NflGame, type NflPlayer, type NflStanding, type NflTeam } from './nfl-contract';
import { BALLDONTLIE_PROVIDER_ID } from './pga-mapping';
import { teamConference } from './team-conference';
import { participantFeedId } from './participant-feed-id';
import { gameSlotCodeOf, slotPlaysOf } from './provider-slot-codes';


/** Teams each conference sends to the postseason, seeded 1 to 7; the 1 seed's bye skips the Wild Card. */
const NFL_PLAYOFF_SEEDS = 7;

/** The provider's name for the postseason's games, which names its event where its competition has no name of its own. */
const NFL_PLAYOFFS_NAME = 'NFL Playoffs';

/** The conferences in the field's order, the AFC first. */
const NFL_CONFERENCES = ['AFC', 'NFC'] as const;

const GAMES_PATH = '/nfl/v1/games';

/** A field the document leaves optional but without which a game cannot be placed or scored. */
function required<Value>(value: Value | undefined, gameId: number | undefined, field: string): Value {
  if (value === undefined) {
    throw new BalldontlieContractError(GAMES_PATH, [`game ${gameId === undefined ? '(no id)' : String(gameId)} has no ${field}`]);
  }
  return value;
}

/**
 * One event of games, which must be at least one, by the id and name it is given, and its rounds and
 * whether its games are all it will have: the season's under the provider's season id, or an event
 * read by its slots' codes (#2182), which keeps the id it was asked by.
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
    // A slot game league's events are read by the Season's slot codes (#2338): the id names its slate.
    idKind: ProviderEventIdKind.SEASON_SLATE,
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
 * A season's one event (#2182) under the provider's own season id: every game, regular season and
 * postseason, coded by its slot. A regular-season game is named for its week, so the import makes
 * an event per week slot under the week's name; a postseason game is named for the playoffs, and
 * the import makes one postseason event over its competition's slots under that name (or the
 * competition's own, where it has one). A season
 * with no game yet is no event. A game the vendor sends without saying whether it is a postseason
 * game cannot be placed, and is refused.
 */
export function toNflSportEvents(season: number, games: readonly NflGame[]): SportEvent[] {
  if (games.length === 0) return [];
  // A game with no postseason flag has no code, so it would drop out unseen: it is refused here.
  for (const game of games) required(game.postseason, game.id, 'postseason');
  return [toNflGamesEvent(String(season), `NFL ${String(season)} Season`, games, {
    rounds: 1,
    complete: true,
    placeName: (game) => (game.postseason === true ? NFL_PLAYOFFS_NAME : `NFL Week ${String(required(game.week, game.id, 'week'))}`),
  })];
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
  return games.map((game) => ({ ...toNflScheduledGame(game), roundNumber: 1 }));
}

/** A game as scheduled, naming no round: its caller says where it is played. */
function toNflScheduledGame(game: NflGame): ProviderScheduledGame {
  return {
    games: [{ providerGameId: String(required(game.id, game.id, 'id')), gameNumber: 1 }],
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

/**
 * A postseason event read by its slots' codes (#2182): its games in their rounds, its field (the
 * standings' seeds, or until they seed anyone the given teams), one round per slot, and over only
 * once every slot has a game and every game is played.
 */
export function toNflPostseasonDetail(eventId: string, games: readonly NflGame[], codes: ReadonlySet<string>, participants: ProviderParticipant[]): SportEventDetail {
  const played = new Set(games.map((game) => gameSlotCodeOf(NFL_GAMES_ENDPOINT, game)));
  return {
    ...toNflGamesEvent(eventId, eventId, games, { rounds: codes.size, complete: [...codes].every((code) => played.has(code)) }),
    participants,
    games: toNflPostseasonGames(games, new Set(participants.map((team) => team.externalId))),
  };
}

/** Whether every game is a postseason game, as the vendor flags it. */
export function allPostseason(games: readonly NflGame[]): boolean {
  return games.every((game) => required(game.postseason, game.id, 'postseason'));
}

const STANDINGS_PATH = '/nfl/v1/standings';

/**
 * The postseason's field from a season's standings (#1728): each conference's seeded teams, AFC
 * first and best seed first. The field carries no seed: a team's seed is its Season seat's, which a
 * root admin loads (`toNflPlayoffSeeds`) or keys in (#2182, 10h.2c.4).
 */
export function toNflPlayoffField(standings: readonly NflStanding[]): ProviderParticipant[] {
  return seededStandings(standings).map(({ participant }) => participant);
}

/**
 * Each team's playoff seed from a season's standings (#2182, 10h.2c.4): each conference's seeds 1
 * to 7, by the team's feed id, read only when a root admin loads a Season's seeds. A team the
 * standings seed below 7 is left out.
 */
export function toNflPlayoffSeeds(standings: readonly NflStanding[]): ProviderPlayoffSeed[] {
  return seededStandings(standings).map(({ participant, seed }) => ({ externalId: participant.externalId, seed }));
}

/** The standings' seeded teams, AFC first and best seed first. */
function seededStandings(standings: readonly NflStanding[]): Array<{ participant: ProviderParticipant; seed: number }> {
  return standings
    .flatMap((standing) => {
      const seed = standing.playoff_seed;
      if (seed === undefined || seed < 1 || seed > NFL_PLAYOFF_SEEDS || standing.team === undefined) return [];
      return [{ participant: toNflTeamParticipant(standing.team, STANDINGS_PATH), seed }];
    })
    .sort((left, right) => conferenceOrder(left.participant) - conferenceOrder(right.participant) || left.seed - right.seed);
}

function conferenceOrder(participant: ProviderParticipant): number {
  return NFL_CONFERENCES.findIndex((conference) => conference === participant.conference?.providerCode);
}

/**
 * The postseason's games with both teams decided (#1728), each with its slot code (`POST:3`), which
 * names its round through the Season slot it maps to (#2341): no round is counted from the weeks,
 * whose numbers have a gap before the Super Bowl. A game with no code takes, in the slate, the round
 * of the stored match its teams hold, else it is left out. A game with a team the field does not
 * have (an all-star game) is left out.
 */
function toNflPostseasonGames(games: readonly NflGame[], fieldTeamIds: ReadonlySet<string>): ProviderScheduledGame[] {
  const decided = games.filter((game) => {
    const home = game.home_team?.id;
    const away = game.visitor_team?.id;
    return home !== undefined && away !== undefined && fieldTeamIds.has(participantFeedId(home)) && fieldTeamIds.has(participantFeedId(away));
  });
  return decided.map((game) => {
    const slotCode = gameSlotCodeOf(NFL_GAMES_ENDPOINT, game);
    return { ...toNflScheduledGame(game), ...(slotCode !== null && { slotCode }) };
  });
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
