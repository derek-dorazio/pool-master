/**
 * The BALLDONTLIE FIFA World Cup reads behind the adapter (#1496, 10h.3a): an edition's matches as
 * one event under its season id, the edition's teams as a slot event's field, the current
 * edition's teams, and an edition's group standings as its seeds. Every match is read by its
 * Season slots' codes through `WORLD_CUP_MATCHES_ENDPOINT`, never by an event id.
 * The matches endpoint needs the GOAT tier; the standings endpoint the ALL-STAR tier; the teams
 * endpoint names no paid tier.
 */

import type { DateRange, ProviderParticipant, ProviderPlayoffSeed, SportEvent, SportEventDetail } from '../../core/provider-interface';
import type { BalldontlieClient } from './balldontlie-client';
import { fifaMatchListSchema, fifaStandingListSchema, fifaTeamListSchema, type FifaMatch } from './fifa-world-cup-contract';
import {
  FIFA_WC_MATCHES_PATH,
  FIFA_WC_STANDINGS_PATH,
  FIFA_WC_TEAMS_PATH,
  toWorldCupGamesEvent,
  toWorldCupPlayoffSeeds,
  toWorldCupScheduledGames,
  toWorldCupSeasonEvents,
  toWorldCupTeamParticipant,
} from './fifa-world-cup-mapping';

export class WorldCupReader {
  constructor(private readonly client: BalldontlieClient) {}

  /**
   * One edition's event, when `season` names it by the provider's own id for a Season (#2003: the
   * events sync asks by its Seasons, never by a year worked out here); otherwise the vendor's
   * current edition, which the endpoint gives when no edition is named. Either way only an event
   * starting inside `dateRange`, when one is given.
   */
  async upcomingEvents(dateRange?: DateRange, season?: number): Promise<SportEvent[]> {
    const matches = await this.client.getAllPages(FIFA_WC_MATCHES_PATH, season === undefined ? {} : { 'seasons[]': [season] }, fifaMatchListSchema);
    const bySeason = new Map<number, FifaMatch[]>();
    for (const match of matches) {
      const year = match.season?.year;
      if (year !== undefined) bySeason.set(year, [...bySeason.get(year) ?? [], match]);
    }
    return [...bySeason]
      .flatMap(([year, edition]) => toWorldCupSeasonEvents(year, edition))
      .filter((event) => !dateRange || (event.startDate >= dateRange.from && event.startDate <= dateRange.to));
  }

  /**
   * A slot event's matches read by its slots' codes (#2182): its field the edition's teams (the
   * competition's field is the feed's, 10h.3a), its games the coded matches with both teams decided.
   * The event keeps the id it was asked by.
   */
  async slotDetails(eventId: string, season: number, matches: readonly FifaMatch[]): Promise<SportEventDetail> {
    const teams = await this.client.get(FIFA_WC_TEAMS_PATH, { 'seasons[]': [season] }, fifaTeamListSchema);
    return {
      ...toWorldCupGamesEvent(eventId, eventId, matches),
      participants: teams.data.map((team) => toWorldCupTeamParticipant(team, FIFA_WC_TEAMS_PATH)),
      games: toWorldCupScheduledGames(matches),
    };
  }

  /** The current edition's teams. */
  async teams(): Promise<ProviderParticipant[]> {
    const page = await this.client.get(FIFA_WC_TEAMS_PATH, {}, fifaTeamListSchema);
    return page.data.map((team) => toWorldCupTeamParticipant(team, FIFA_WC_TEAMS_PATH));
  }

  /**
   * An edition's group places as its seeds (10h.3a), read only when a root admin loads the Season's
   * seats. A refusal by the plan is thrown, so the admin sees it.
   */
  async playoffSeeds(season: number): Promise<ProviderPlayoffSeed[]> {
    const standings = await this.client.get(FIFA_WC_STANDINGS_PATH, { 'seasons[]': [season] }, fifaStandingListSchema);
    return toWorldCupPlayoffSeeds(standings.data);
  }
}
