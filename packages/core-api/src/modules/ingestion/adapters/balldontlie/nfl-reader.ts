/**
 * The BALLDONTLIE NFL reads behind the adapter (#1496): a season's games as its one event (under
 * the provider's season id, #2182), an event's games and field by its slots' codes, the season's playoff
 * seeds from its standings, every NFL team, and the active players'
 * roster (#2025). The games, teams, standings and active players endpoints name no paid tier in
 * the vendor's document.
 */

import type { ProviderSeasonType, Sport } from '@poolmaster/shared/domain';
import type { ProviderParticipant, ProviderPlayoffSeed, ProviderRosterPlayer, SportEvent, SportEventDetail } from '../../core/provider-interface';
import type { FeedRows } from '../../core/sync-write-diagnostics';
import type { BalldontlieClient } from './balldontlie-client';
import { NFL_GAMES_ENDPOINT, nflPlayerListSchema, nflStandingListSchema, nflTeamListSchema, type NflGame } from './nfl-contract';
import {
  allPostseason,
  toNflFieldParticipants,
  toNflPlayoffSeeds,
  toNflPostseasonDetail,
  toNflSlotDetail,
  toNflSportEvents,
  toNflTeamParticipant,
} from './nfl-mapping';
import { participantFeedId } from './participant-feed-id';
import { readSeasonGames } from './provider-slot-places';
import { readRoster } from './roster-read';

/** The endpoints a weekly league with standings and a roster is read from: its league's row of the vendor's paths, handed in by the adapter (#2442). */
export interface WeeklyLeaguePaths {
  readonly teams: string;
  readonly standings: string;
  readonly activePlayers: string;
}

export class NflReader {
  /** `sport` is the league's Provider league row's (#2442). */
  constructor(private readonly client: BalldontlieClient, private readonly sport: Sport, private readonly paths: WeeklyLeaguePaths) {}

  /**
   * One Season's slate, the season the events sync asks for by its Season's id (#2003), of the
   * season types the league's slot mappings name (#2442). Nothing here works out a season from a date.
   */
  async seasonEvents(season: number, seasonTypes: readonly ProviderSeasonType[]): Promise<SportEvent[]> {
    return toNflSportEvents(this.sport, season, await readSeasonGames(this.client, NFL_GAMES_ENDPOINT, season, seasonTypes));
  }

  /**
   * An event read by its slots' codes (#2182), from its games: its field is its games' teams. A
   * postseason's field is the NFL teams its games have so far, so an all-star game's sides are no
   * team of it; a team on a bye joins it from its Season seat (#1926), and its bracket is the
   * Season's seats, which a root admin sets.
   */
  async slotDetails(eventId: string, games: readonly NflGame[]): Promise<SportEventDetail> {
    if (!allPostseason(games)) return toNflSlotDetail(this.sport, eventId, games);
    return toNflPostseasonDetail(this.sport, eventId, games, await this.nflTeamsPlaying(games));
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
    const standings = await this.client.get(this.paths.standings, { season }, nflStandingListSchema);
    return toNflPlayoffSeeds(this.sport, standings.data, this.paths.standings);
  }

  /** Every NFL team. */
  async teams(): Promise<ProviderParticipant[]> {
    const page = await this.client.get(this.paths.teams, {}, nflTeamListSchema);
    return page.data.map((team) => toNflTeamParticipant(this.sport, team, this.paths.teams));
  }

  /**
   * The league's roster (#2025): every active player, each with their team and position code. The
   * endpoint lists the vendor's current players and takes no season, so it answers for the
   * league's current Season, the only one the roster sync reads.
   */
  async roster(): Promise<FeedRows<ProviderRosterPlayer>> {
    // The vendor states an NFL player's position code in `position_abbreviation`.
    return readRoster(this.client, this.paths.activePlayers, {}, nflPlayerListSchema, (player) => ({
      id: player.id,
      firstName: player.first_name,
      lastName: player.last_name,
      positionCode: player.position_abbreviation,
      team: player.team === undefined ? undefined : { id: player.team.id, name: player.team.full_name },
    }));
  }
}
