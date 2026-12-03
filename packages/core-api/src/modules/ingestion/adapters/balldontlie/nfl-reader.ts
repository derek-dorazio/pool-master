/**
 * The BALLDONTLIE NFL reads behind the adapter (#1496): a season's games as its one event (under
 * the provider's season id, #2182), an event's games and field by its slots' codes (a postseason's
 * field from the season's standings, for its seeds), every NFL team, and the active players'
 * roster (#2025). The games, teams, standings and active players endpoints name no paid tier in
 * the vendor's document.
 */

import type { Sport } from '@poolmaster/shared/domain';
import type { ProviderParticipant, ProviderPlayoffSeed, ProviderRosterPlayer, SportEvent, SportEventDetail } from '../../core/provider-interface';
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
import { BALLDONTLIE_PATHS } from './balldontlie-endpoints';

export class NflReader {
  /** `sport` is the league's Provider league row's (#2442). */
  constructor(private readonly client: BalldontlieClient, private readonly sport: Sport) {}

  /**
   * One Season's slate, the season the events sync asks for by its Season's id (#2003). Nothing
   * here works out a season from a date.
   */
  async seasonEvents(season: number): Promise<SportEvent[]> {
    return toNflSportEvents(this.sport, season, await this.seasonGames(season));
  }

  private seasonGames(season: number): Promise<NflGame[]> {
    return this.client.getAllPages(
      BALLDONTLIE_PATHS.nfl.games,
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
  async slotDetails(eventId: string, season: number, games: readonly NflGame[]): Promise<SportEventDetail> {
    if (!allPostseason(games)) return toNflSlotDetail(this.sport, eventId, games);
    const standings = await this.client.get(BALLDONTLIE_PATHS.nfl.standings, { season }, nflStandingListSchema);
    const seeded = toNflPlayoffField(this.sport, standings.data);
    // Before the standings seed anyone, the field is the NFL teams the games have so far.
    const participants = seeded.length > 0 ? seeded : await this.nflTeamsPlaying(games);
    return toNflPostseasonDetail(this.sport, eventId, games, participants);
  }

  /**
   * The teams of the games between two of the vendor's NFL teams, so an all-star game's sides,
   * which the vendor may list in the postseason, are no team of the field.
   */
  private async nflTeamsPlaying(games: readonly NflGame[]): Promise<ProviderParticipant[]> {
    const nflTeams = new Set((await this.teams()).map((team) => team.externalId));
    const isNflTeam = (teamId: number | undefined) => teamId !== undefined && nflTeams.has(participantFeedId(teamId));
    return toNflFieldParticipants(this.sport, games.filter((game) => isNflTeam(game.home_team?.id) && isNflTeam(game.visitor_team?.id)));
  }

  /**
   * The season's playoff seeds from its standings (#2182, 10h.2c.4): read only when a root admin
   * loads the Season's seats.
   */
  async playoffSeeds(season: number): Promise<ProviderPlayoffSeed[]> {
    const standings = await this.client.get(BALLDONTLIE_PATHS.nfl.standings, { season }, nflStandingListSchema);
    return toNflPlayoffSeeds(this.sport, standings.data);
  }

  /** Every NFL team. */
  async teams(): Promise<ProviderParticipant[]> {
    const page = await this.client.get(BALLDONTLIE_PATHS.nfl.teams, {}, nflTeamListSchema);
    return page.data.map((team) => toNflTeamParticipant(this.sport, team, BALLDONTLIE_PATHS.nfl.teams));
  }

  /**
   * The league's roster (#2025): every active player, each with their team and position code. The
   * endpoint lists the vendor's current players and takes no season, so it answers for the
   * league's current Season, the only one the roster sync reads.
   */
  async roster(): Promise<ProviderRosterPlayer[]> {
    const players = await this.client.getAllPages(BALLDONTLIE_PATHS.nfl.activePlayers, {}, nflPlayerListSchema);
    return players.map((player) => toNflRosterPlayer(player, BALLDONTLIE_PATHS.nfl.activePlayers));
  }
}
