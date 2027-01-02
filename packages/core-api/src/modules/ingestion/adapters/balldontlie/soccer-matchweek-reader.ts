/**
 * The BALLDONTLIE reads of a soccer league read by matchweek (#1496, #3857): a season's matches as
 * one event under its season id, a matchweek's teams, the season's teams, a matchweek's scores, and
 * the league's roster (#3878).
 * The vendor serves every such league in one shape under its own paths, so this reader is handed
 * the league's row of the endpoint table and knows no league. The matches endpoint filters by
 * season, dates or teams but not by matchweek, so a matchweek is read as its season's matches
 * (about four pages) and picked out by round number.
 *
 * A postponed match keeps its round number when it is replayed weeks later, so its matchweek's
 * end date stretches to the replay and the matchweek stays under way until then. A linked
 * event takes no status from the feed, so this holds up no settlement: an admin settles a match
 * that is never replayed by cancelling it, as with loaded data.
 */

import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import { SyncWriteSubject, type Sport } from '@poolmaster/shared/domain';
import type { ProviderParticipant, ProviderRosterPlayer, ProviderSeasonEvents, SportEventDetail } from '../../core/provider-interface';
import type { FeedRows } from '../../core/sync-write-diagnostics';
import type { BalldontlieClient, VendorRows } from './balldontlie-client';
import { everyRow, failedPlayerRow, partlyRead, participantRows, unreadGame, usableRows } from './vendor-row';
import { unreadSlateGames, type GamesEndpoint } from './provider-slot-places';
import { readTeamRosters } from './roster-read';
import {
  toMatchweekFieldParticipants,
  toMatchweekGamesEvent,
  toMatchweekGameScoreUpdates,
  toMatchweekSeasonEvents,
  toMatchweekScheduledGames,
  toMatchweekTeamParticipant,
} from './soccer-matchweek-mapping';
import { soccerMatchweekEndpoint, soccerRosterListSchema, soccerTeamListSchema, type SoccerMatch, type SoccerMatchweekPaths } from './soccer-contract';

export class SoccerMatchweekReader {
  /** The league's games endpoint, built from its row of the endpoint table. */
  readonly matches: GamesEndpoint<SoccerMatch>;

  /** `sport` is the league's Provider league row's, and `paths` its row of the endpoint table (#2442). */
  constructor(private readonly client: BalldontlieClient, private readonly sport: Sport, private readonly paths: SoccerMatchweekPaths) {
    this.matches = soccerMatchweekEndpoint(paths);
  }

  /** One Season's slate, the season the events sync asks for by its Season's id (#2003). */
  async seasonEvents(season: number): Promise<ProviderSeasonEvents> {
    const mapped = (matches: readonly SoccerMatch[]) => toMatchweekSeasonEvents(this.matches, this.sport, season, matches);
    const { rows, unread } = partlyRead(usableRows(await this.matchesOf(season), (match) => mapped([match])), this.matches.path);
    return { rows: mapped(rows), failedRows: [], unreadGames: unreadSlateGames(this.matches, unread) };
  }

  /**
   * A matchweek event's teams from its matches (#2182): the teams playing them, named from the
   * season's teams list. The event keeps the id it was asked by. A team that could not be read is
   * answered beside them, and so is each match that could not be, a match of such a team among them.
   */
  async slotDetails(eventId: string, season: number, listed: VendorRows<SoccerMatch>): Promise<SportEventDetail> {
    const teams = usableRows(await this.client.getRows(this.paths.teams, { season }, soccerTeamListSchema.shape.data.element), (team) => toMatchweekTeamParticipant(this.sport, team, this.paths.teams));
    const mapped = (matches: readonly SoccerMatch[]) => ({
      ...toMatchweekGamesEvent(this.matches, this.sport, eventId, matches),
      participants: toMatchweekFieldParticipants(this.matches, this.sport, matches, teams.rows, this.paths.teams),
      games: toMatchweekScheduledGames(this.matches, matches),
    });
    const { rows, unread } = usableRows(listed, (match) => mapped([match]));
    if (rows.length === 0) everyRow({ rows, unread }, this.matches.path);
    return {
      ...mapped(rows),
      failedRows: teams.unread.map((team) => failedPlayerRow(SyncWriteSubject.SPORT_EVENT_PARTICIPANT, team, (raw) => raw)),
      unreadGames: unread.map((row) => unreadGame(row)),
    };
  }

  /** Each match's teams, state and score. */
  scores(matches: readonly SoccerMatch[]): GameScoreUpdate[] {
    return toMatchweekGameScoreUpdates(this.matches, matches);
  }

  /**
   * The teams of the vendor's current season: the endpoint's own default when no season is named,
   * so nothing here works out a season from today's date (#2025).
   */
  async teams(): Promise<FeedRows<ProviderParticipant>> {
    return participantRows(await this.client.getRows(this.paths.teams, {}, soccerTeamListSchema.shape.data.element), this.paths.teams, (team) => toMatchweekTeamParticipant(this.sport, team, this.paths.teams));
  }

  /**
   * The league's roster for a season (#3878): each of the season's teams' active players, with
   * their team and position code, through the one roster mapping. The endpoint answers one team at
   * a time, so the season's teams list is read first; a player the team lists as no longer active
   * is left out, as an active players endpoint leaves him out.
   */
  async roster(season: number | undefined): Promise<FeedRows<ProviderRosterPlayer>> {
    const teams = await this.client.get(this.paths.teams, season === undefined ? {} : { season }, soccerTeamListSchema);
    const names = new Map(teams.data.flatMap((team) => (team.id === undefined ? [] : [[team.id, team.name] as const])));
    return readTeamRosters(this.client, this.paths.rosters, [...names.keys()], season, soccerRosterListSchema, (entry) => (entry.is_active === false ? null : {
      id: entry.player?.id,
      firstName: entry.player?.first_name ?? undefined,
      lastName: entry.player?.last_name ?? undefined,
      positionCode: entry.position_abbreviation ?? undefined,
      team: entry.team_id === undefined ? undefined : { id: entry.team_id, name: names.get(entry.team_id) },
    }));
  }

  private matchesOf(season: number): Promise<VendorRows<SoccerMatch>> {
    return this.client.getAllRows(this.matches.path, { season }, this.matches.schema);
  }
}
