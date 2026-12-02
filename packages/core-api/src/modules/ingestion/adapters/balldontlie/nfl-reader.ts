/**
 * The BALLDONTLIE NFL reads behind the adapter (#1496): a season's games as its one event (under
 * the provider's season id, #2182), an event's games and field by its slots' codes (a postseason's
 * field from the season's standings, for its seeds), every NFL team, and the active players'
 * roster (#2025). The games, teams, standings and active players endpoints name no paid tier in
 * the vendor's document.
 */

import type { DateRange, ProviderParticipant, ProviderPlayoffSeed, ProviderRosterPlayer, SportEvent, SportEventDetail } from '../../core/provider-interface';
import type { BalldontlieClient } from './balldontlie-client';
import { NflSeasonType, nflGameListSchema, nflPlayerListSchema, nflStandingListSchema, nflTeamListSchema, type NflGame } from './nfl-contract';
import {
  allPostseason,
  toNflFieldParticipants,
  toNflPlayoffField,
  toNflPlayoffSeeds,
  toNflPostseasonDetail,
  toNflRosterPlayer,
  toNflSlotDetail,
  toNflSportEvents,
  toNflTeamParticipant,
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
   * #2003); otherwise the events whose games are played inside `dateRange`. An NFL season runs from
   * September into the next February, so a range reads the seasons from the year before it starts
   * to the year it ends. With neither, or a range too wide to walk, it reads none: nothing here
   * works out a season from today's date.
   */
  async upcomingEvents(dateRange?: DateRange, season?: number): Promise<SportEvent[]> {
    if (season !== undefined) return toNflSportEvents(season, await this.seasonGames(season));
    const events: SportEvent[] = [];
    for (const each of this.seasonsFor(dateRange)) {
      events.push(...toNflSportEvents(each, await this.seasonGames(each)));
    }
    // A season's regular season is one event, so it is in the range while any of its games is.
    return events.filter((event) => !dateRange || (event.startDate <= dateRange.to && (event.endDate ?? event.startDate) >= dateRange.from));
  }

  private seasonGames(season: number): Promise<NflGame[]> {
    return this.client.getAllPages(
      GAMES_PATH,
      { 'seasons[]': [season], 'season_types[]': [NflSeasonType.REGULAR_SEASON, NflSeasonType.POSTSEASON] },
      nflGameListSchema,
    );
  }

  /**
   * An event read by its slots' codes (#2182), from its games. A postseason event's teams are each
   * conference's seeded teams from the season's standings, so the 1 seeds are in its field before
   * they play (until the standings seed anyone, the NFL teams its games have so far); its bracket is
   * the Season's seats, which a root admin sets. A week's teams are its games'.
   */
  async slotDetails(eventId: string, season: number, games: readonly NflGame[], codes: ReadonlySet<string>): Promise<SportEventDetail> {
    if (!allPostseason(games)) return toNflSlotDetail(eventId, games);
    const standings = await this.client.get(STANDINGS_PATH, { season }, nflStandingListSchema);
    const seeded = toNflPlayoffField(standings.data);
    // Before the standings seed anyone, the field is the NFL teams the games have so far.
    const participants = seeded.length > 0 ? seeded : await this.nflTeamsPlaying(games);
    return toNflPostseasonDetail(eventId, games, codes, participants);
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

  /**
   * The season's playoff seeds from its standings (#2182, 10h.2c.4): read only when a root admin
   * loads the Season's seats.
   */
  async playoffSeeds(season: number): Promise<ProviderPlayoffSeed[]> {
    const standings = await this.client.get(STANDINGS_PATH, { season }, nflStandingListSchema);
    return toNflPlayoffSeeds(standings.data);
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

  private seasonsFor(dateRange?: DateRange): number[] {
    if (!dateRange) return [];
    const first = dateRange.from.getUTCFullYear() - 1;
    const count = dateRange.to.getUTCFullYear() - first + 1;
    return count <= MAX_SEASONS_READ ? Array.from({ length: count }, (_, index) => first + index) : [];
  }
}
