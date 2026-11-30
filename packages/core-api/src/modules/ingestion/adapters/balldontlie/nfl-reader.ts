/**
 * The BALLDONTLIE NFL reads behind the adapter (#1496): the season's games grouped into events
 * (a regular season week, or the postseason), a scope's teams, every NFL team, and a scope's
 * game scores, a season's standings for the postseason's seeds, and the active players' roster
 * (#2025). The games, teams, standings and active players endpoints name no paid tier in the
 * vendor's document.
 */

import type { LiveScoreResult } from '@poolmaster/shared/dto';
import type { DateRange, ProviderParticipant, ProviderRosterPlayer, SportEvent, SportEventDetail } from '../../core/provider-interface';
import type { BalldontlieClient } from './balldontlie-client';
import { NflSeasonType, nflGameListSchema, nflPlayerListSchema, nflStandingListSchema, nflTeamListSchema, type NflGame } from './nfl-contract';
import {
  nflScopeId,
  NflScopeKind,
  nflSlotCodeOf,
  scopeOfGame,
  seasonTypeOf,
  toGameScoreUpdates,
  toNflFieldParticipants,
  toNflPlayoffBracket,
  toNflPlayoffField,
  toNflPostseasonGames,
  toNflRosterPlayer,
  toNflScheduledGames,
  toNflSportEvent,
  toNflSportEvents,
  toNflTeamParticipant,
  type NflScope,
} from './nfl-mapping';
import { participantFeedId } from './participant-feed-id';

const GAMES_PATH = '/nfl/v1/games';
const TEAMS_PATH = '/nfl/v1/teams';
const STANDINGS_PATH = '/nfl/v1/standings';
const ACTIVE_PLAYERS_PATH = '/nfl/v1/players/active';

/** A range spanning more seasons than this reads none: every NFL game ever played is no catalog. */
const MAX_SEASONS_READ = 3;

export class NflReader {
  constructor(private readonly client: BalldontlieClient) {}

  /**
   * One season's events, when `season` names it (the events sync asks for a Season by its id here,
   * #2003); otherwise the events whose games start inside `dateRange`. An NFL season runs from
   * September into the next February, so a range reads the seasons from the year before it starts
   * to the year it ends. With neither, or a range too wide to walk, it reads none: nothing here
   * works out a season from today's date.
   */
  async upcomingEvents(dateRange?: DateRange, season?: number): Promise<SportEvent[]> {
    if (season !== undefined) return toNflSportEvents(await this.seasonGames(season));
    const games: NflGame[] = [];
    for (const each of this.seasonsFor(dateRange)) {
      games.push(...await this.seasonGames(each));
    }
    return toNflSportEvents(games)
      .filter((event) => !dateRange || (event.startDate >= dateRange.from && event.startDate <= dateRange.to));
  }

  private seasonGames(season: number): Promise<NflGame[]> {
    return this.client.getAllPages(
      GAMES_PATH,
      { 'seasons[]': [season], 'season_types[]': [NflSeasonType.REGULAR_SEASON, NflSeasonType.POSTSEASON] },
      nflGameListSchema,
    );
  }

  /**
   * The scope with its teams and games; null when the vendor has no game in it yet. A week's teams
   * are the ones playing its games. The postseason's are each conference's seeds 1 to 7 from the
   * season's standings, with their seeds, so the 1 seeds are in its field before they play (until
   * the standings seed anyone, the NFL teams its games have so far), and
   * once both conferences are seeded it carries its whole bracket (#1728).
   */
  async eventDetails(scope: NflScope): Promise<SportEventDetail | null> {
    const games = await this.gamesOf(scope);
    if (games.length === 0) return null;
    if (scope.kind === NflScopeKind.WEEK) {
      const participants = toNflFieldParticipants(games);
      return { ...toNflSportEvent(scope, games), participants, games: toNflScheduledGames(games) };
    }
    const standings = await this.client.get(STANDINGS_PATH, { season: scope.season }, nflStandingListSchema);
    const seeded = toNflPlayoffField(standings.data);
    // Before the standings seed anyone, the field is the NFL teams the games have so far.
    const participants = seeded.length > 0 ? seeded : await this.nflTeamsPlaying(games);
    const scheduled = toNflPostseasonGames(games, new Set(participants.map((team) => team.externalId)));
    const bracket = toNflPlayoffBracket(seeded, scheduled);
    return {
      ...toNflSportEvent(scope, games),
      participants,
      games: scheduled,
      ...(bracket !== null && { bracket }),
    };
  }

  /**
   * A week event's teams and games, read by its Season slots' codes (#2182): the season's games
   * whose code is one asked for, the whole code compared, never taken apart. Null when the vendor
   * has none of them yet. The event keeps the id it was asked by.
   */
  async slotDetails(eventId: string, season: number, codes: ReadonlySet<string>): Promise<SportEventDetail | null> {
    const games = await this.slotGames(season, codes);
    if (games.length === 0) return null;
    // poolmaster-allow-position: a slot's games are one week or the postseason, so any of them names it
    const scope = scopeOfGame(games[0]);
    // The postseason's field is its seeds and its bracket, read from the standings until both move
    // into the model (10h-2).
    if (scope.kind === NflScopeKind.POSTSEASON) {
      const postseason = await this.eventDetails(scope);
      return postseason === null ? null : { ...postseason, externalId: eventId };
    }
    return { ...toNflSportEvent(scope, games), externalId: eventId, participants: toNflFieldParticipants(games), games: toNflScheduledGames(games) };
  }

  /** Every game in the slots the codes name, with its teams, state and score (#2182). */
  async slotScores(eventId: string, season: number, codes: ReadonlySet<string>): Promise<LiveScoreResult> {
    return { category: 'GAME', externalEventId: eventId, games: toGameScoreUpdates(await this.slotGames(season, codes)) };
  }

  private async slotGames(season: number, codes: ReadonlySet<string>): Promise<NflGame[]> {
    return (await this.seasonGames(season)).filter((game) => codes.has(nflSlotCodeOf(game)));
  }

  /**
   * The teams of the games between two of the vendor's NFL teams, so an all-star game's sides,
   * which the vendor may list in the postseason, are no team of the field.
   */
  private async nflTeamsPlaying(games: readonly NflGame[]): Promise<ProviderParticipant[]> {
    const nflTeams = new Set((await this.teams()).map((team) => team.externalId));
    const isNflTeam = (teamId: number | undefined) => teamId !== undefined && nflTeams.has(participantFeedId(teamId));
    return toNflFieldParticipants(games.filter((game) => isNflTeam(game.home_team?.id) && isNflTeam(game.visitor_team?.id)));
  }

  /** Every NFL team. */
  async teams(): Promise<ProviderParticipant[]> {
    const page = await this.client.get(TEAMS_PATH, {}, nflTeamListSchema);
    return page.data.map((team) => toNflTeamParticipant(team, TEAMS_PATH));
  }

  /**
   * The league's roster (#2025): every active player, each with their team and position code. The
   * endpoint lists the vendor's current players and takes no season, so it answers for the
   * league's current Season, the only one the roster sync reads.
   */
  async roster(): Promise<ProviderRosterPlayer[]> {
    const players = await this.client.getAllPages(ACTIVE_PLAYERS_PATH, {}, nflPlayerListSchema);
    return players.map((player) => toNflRosterPlayer(player, ACTIVE_PLAYERS_PATH));
  }

  /** Every game of the scope, with its teams, state and score. */
  async liveScores(scope: NflScope): Promise<LiveScoreResult> {
    const games = await this.gamesOf(scope);
    return { category: 'GAME', externalEventId: nflScopeId(scope), games: toGameScoreUpdates(games) };
  }

  private gamesOf(scope: NflScope): Promise<NflGame[]> {
    return this.client.getAllPages(
      GAMES_PATH,
      {
        'seasons[]': [scope.season],
        'season_types[]': [seasonTypeOf(scope)],
        'weeks[]': scope.kind === NflScopeKind.WEEK ? [scope.week] : undefined,
      },
      nflGameListSchema,
    );
  }

  private seasonsFor(dateRange?: DateRange): number[] {
    if (!dateRange) return [];
    const first = dateRange.from.getUTCFullYear() - 1;
    const count = dateRange.to.getUTCFullYear() - first + 1;
    return count <= MAX_SEASONS_READ ? Array.from({ length: count }, (_, index) => first + index) : [];
  }
}
