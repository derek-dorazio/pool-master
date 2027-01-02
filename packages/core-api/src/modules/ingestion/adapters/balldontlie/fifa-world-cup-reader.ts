/**
 * The BALLDONTLIE FIFA World Cup reads behind the adapter (#1496, 10h.3a): an edition's matches as
 * one slate under its season id, from which the sync makes the group matchdays' events and the
 * knockout's (#2971), the edition's teams as a slot event's field, the current edition's teams,
 * an edition's group standings as its seeds, and an edition's squads as the league's roster (#3878). Every match is read by its
 * Season slots' codes through `WORLD_CUP_MATCHES_ENDPOINT`, never by an event id.
 * The matches endpoint needs the GOAT tier; the standings endpoint the ALL-STAR tier; the teams
 * endpoint names no paid tier.
 */

import { SyncWriteSubject, type ProviderDateSpan, type Sport } from '@poolmaster/shared/domain';
import type { ProviderParticipant, ProviderPlayoffSeed, ProviderRosterPlayer, ProviderSeasonEvents, SportEventDetail } from '../../core/provider-interface';
import type { FeedRows } from '../../core/sync-write-diagnostics';
import { BalldontlieContractError, type BalldontlieClient, type VendorRows } from './balldontlie-client';
import { participantFeedId } from './participant-feed-id';
import { everyRow, failedPlayerRow, partlyRead, participantRows, fieldsOf, unreadGame, usableRows } from './vendor-row';
import { fifaRosterListSchema, fifaStandingListSchema, fifaTeamListSchema, WORLD_CUP_MATCHES_ENDPOINT, type FifaMatch } from './fifa-world-cup-contract';
import { readRoster } from './roster-read';
import {
  toWorldCupGamesEvent,
  toWorldCupPlayoffSeeds,
  toWorldCupScheduledGames,
  toWorldCupSeasonEvents,
  toWorldCupTeamParticipant,
} from './fifa-world-cup-mapping';
import { unreadSlateGames } from './provider-slot-places';

/** The endpoints a group-and-knockout tournament is read from: its league's row of the vendor's paths, handed in by the adapter (#2442). */
export interface TournamentLeaguePaths {
  readonly games: string;
  readonly teams: string;
  readonly standings: string;
  readonly rosters: string;
}

export class WorldCupReader {
  /** `sport` is the league's Provider league row's (#2442). */
  constructor(private readonly client: BalldontlieClient, private readonly sport: Sport, private readonly paths: TournamentLeaguePaths) {}

  /**
   * One edition's event, the edition the events sync asks for by the provider's own id for a
   * Season (#2003), never a year worked out here, with its group matches in the Season's date
   * windows' span (`span`, #2241, the owner's `readSeasonDateWindow`). A match the vendor files
   * under another edition is left out.
   */
  async seasonEvents(season: number, span: ProviderDateSpan | null): Promise<ProviderSeasonEvents> {
    const mapped = (matches: readonly FifaMatch[]) => toWorldCupSeasonEvents(this.sport, season, matches, span);
    const listed = await this.client.getAllRows(this.paths.games, { 'seasons[]': [season] }, WORLD_CUP_MATCHES_ENDPOINT.schema);
    const yearOf = (raw: unknown) => fieldsOf(fieldsOf(raw)['season'])['year'];
    const { rows, unread } = partlyRead(usableRows({
      rows: listed.rows.filter((match) => match.season?.year === season),
      // One that could not be read is the edition's unless it names another.
      unread: listed.unread.filter(({ raw }) => typeof yearOf(raw) !== 'number' || yearOf(raw) === season),
    }, (match) => mapped([match])), this.paths.games);
    return { rows: mapped(rows), failedRows: [], unreadGames: unreadSlateGames(WORLD_CUP_MATCHES_ENDPOINT, unread) };
  }

  /**
   * A slot event's matches read by its slots' codes (#2182) and its windows (#2241): its field the
   * edition's teams (the competition's field is the feed's, 10h.3a), its games the matches read with
   * both teams decided. The event keeps the id it was asked by. A team that could not be read is
   * answered beside them, and so is each match that could not be, a match of such a team among them.
   */
  async slotDetails(eventId: string, season: number, listed: VendorRows<FifaMatch>): Promise<SportEventDetail> {
    const teams = usableRows(await this.client.getRows(this.paths.teams, { 'seasons[]': [season] }, fifaTeamListSchema.shape.data.element), (team) => toWorldCupTeamParticipant(this.sport, team, this.paths.teams));
    const participants = teams.rows.map((team) => toWorldCupTeamParticipant(this.sport, team, this.paths.teams));
    const readTeams = new Set(participants.map((team) => team.externalId));
    const mapped = (matches: readonly FifaMatch[]) => ({ ...toWorldCupGamesEvent(this.sport, eventId, matches), participants, games: toWorldCupScheduledGames(matches) });
    const { rows, unread } = usableRows(listed, (match) => {
      const unlisted = [match.home_team?.id, match.away_team?.id].filter((id) => id !== undefined && !readTeams.has(participantFeedId(id)));
      if (teams.unread.length > 0 && unlisted.length > 0) throw new BalldontlieContractError(this.paths.teams, [`the edition's teams that could be read do not list team ${unlisted.join(', ')}`]);
      return mapped([match]);
    });
    if (rows.length === 0) everyRow({ rows, unread }, this.paths.games);
    return {
      ...mapped(rows),
      failedRows: teams.unread.map((team) => failedPlayerRow(SyncWriteSubject.SPORT_EVENT_PARTICIPANT, team, (raw) => raw)),
      unreadGames: unread.map((row) => unreadGame(row)),
    };
  }

  /**
   * An edition's squads as the league's roster (#3878): every entry, each with the nation the player
   * plays for and their position code, through the one roster mapping. Named by its season, the
   * edition the roster sync asks for; with none, the endpoint's own current edition. A player's
   * nation is named from the edition's teams list.
   */
  async roster(season: number | undefined): Promise<FeedRows<ProviderRosterPlayer>> {
    const editions = season === undefined ? {} : { 'seasons[]': [season] };
    const teams = await this.client.get(this.paths.teams, editions, fifaTeamListSchema);
    const names = new Map(teams.data.flatMap((team) => (team.id === undefined ? [] : [[team.id, team.name] as const])));
    return readRoster(this.client, this.paths.rosters, editions, fifaRosterListSchema, (entry) => ({
      id: entry.player?.id,
      firstName: entry.player?.name,
      lastName: undefined,
      positionCode: entry.position ?? undefined,
      team: entry.team_id === undefined ? undefined : { id: entry.team_id, name: names.get(entry.team_id) },
    }));
  }

  /** The current edition's teams. */
  async teams(): Promise<FeedRows<ProviderParticipant>> {
    return participantRows(await this.client.getRows(this.paths.teams, {}, fifaTeamListSchema.shape.data.element), this.paths.teams, (team) => toWorldCupTeamParticipant(this.sport, team, this.paths.teams));
  }

  /**
   * An edition's group places as its seeds (10h.3a), read only when a root admin loads the Season's
   * seats. A refusal by the plan is thrown, so the admin sees it.
   */
  async playoffSeeds(season: number): Promise<ProviderPlayoffSeed[]> {
    const standings = await this.client.get(this.paths.standings, { 'seasons[]': [season] }, fifaStandingListSchema);
    return toWorldCupPlayoffSeeds(standings.data, this.paths.standings);
  }
}
