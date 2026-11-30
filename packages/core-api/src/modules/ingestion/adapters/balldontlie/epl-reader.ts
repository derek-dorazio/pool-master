/**
 * The BALLDONTLIE Premier League reads behind the adapter (#1496): a season's matches grouped
 * into matchweek events, a matchweek's teams, the season's teams, and a matchweek's scores. The
 * matches endpoint filters by season, dates or teams but not by matchweek, so a matchweek is read
 * as its season's matches (about four pages) and picked out by round number. The matches and
 * teams endpoints name no paid tier in the vendor's document.
 *
 * A postponed match keeps its round number when it is replayed weeks later, so its matchweek's
 * end date stretches to the replay and the matchweek stays under way until then. A linked
 * event takes no status from the feed, so this holds up no settlement: an admin settles a match
 * that is never replayed by cancelling it, as with loaded data.
 */

import type { LiveScoreResult } from '@poolmaster/shared/dto';
import type { DateRange, ProviderParticipant, SportEvent, SportEventDetail } from '../../core/provider-interface';
import type { BalldontlieClient } from './balldontlie-client';
import {
  EPL_MATCHES_PATH,
  EPL_TEAMS_PATH,
  eplMatchweekOf,
  eplSlotCodeOf,
  toEplFieldParticipants,
  toEplGameScoreUpdates,
  toEplMatchweekEvent,
  toEplMatchweekEvents,
  toEplScheduledGames,
  toEplTeamParticipant,
} from './epl-mapping';
import { soccerMatchListSchema, soccerTeamListSchema, type SoccerMatch } from './soccer-contract';

/** A range spanning more seasons than this reads none. */
const MAX_SEASONS_READ = 3;

export class EplReader {
  constructor(private readonly client: BalldontlieClient) {}

  /**
   * One season's matchweeks, when `season` names it (the events sync asks for a Season by its id,
   * #2003); otherwise the matchweeks that start inside `dateRange`. A season runs from August into
   * the next May, so a range reads the seasons starting the year before it to the year it ends.
   * With neither, or a range too wide to walk, it reads none.
   */
  async upcomingEvents(dateRange?: DateRange, season?: number): Promise<SportEvent[]> {
    const events: SportEvent[] = [];
    for (const each of season === undefined ? this.seasonsFor(dateRange) : [season]) {
      events.push(...toEplMatchweekEvents(each, await this.matchesOf(each)));
    }
    return events.filter((event) => season !== undefined || !dateRange || (event.startDate >= dateRange.from && event.startDate <= dateRange.to));
  }

  /**
   * A matchweek event's teams, read by its Season slots' codes (#2182): the season's matches whose
   * code is one asked for, the whole code compared. Null when the vendor has none of them. The event
   * keeps the id it was asked by.
   */
  async slotDetails(eventId: string, season: number, codes: ReadonlySet<string>): Promise<SportEventDetail | null> {
    const matches = await this.slotMatches(season, codes);
    if (matches.length === 0) return null;
    // poolmaster-allow-position: a slot's matches are one matchweek, so any of them names it
    const first = matches[0];
    const teams = await this.client.get(EPL_TEAMS_PATH, { season }, soccerTeamListSchema);
    const participants = toEplFieldParticipants(matches, teams.data);
    return { ...toEplMatchweekEvent({ season, matchweek: eplMatchweekOf(first) }, matches), externalId: eventId, participants, games: toEplScheduledGames(matches) };
  }

  /**
   * The teams of the vendor's current season: the endpoint's own default when no season is named,
   * so nothing here works out a season from today's date (#2025).
   */
  async teams(): Promise<ProviderParticipant[]> {
    const page = await this.client.get(EPL_TEAMS_PATH, {}, soccerTeamListSchema);
    return page.data.map(toEplTeamParticipant);
  }

  /** Every match in the slots the codes name, with its teams, state and score (#2182). */
  async slotScores(eventId: string, season: number, codes: ReadonlySet<string>): Promise<LiveScoreResult> {
    return { category: 'GAME', externalEventId: eventId, games: toEplGameScoreUpdates(await this.slotMatches(season, codes)) };
  }

  private async slotMatches(season: number, codes: ReadonlySet<string>): Promise<SoccerMatch[]> {
    // A match with no round number is in no matchweek, so no slot asks for it.
    return (await this.matchesOf(season)).filter((match) => match.round_number !== undefined && match.round_number !== null && codes.has(eplSlotCodeOf(match)));
  }

  private matchesOf(season: number): Promise<SoccerMatch[]> {
    return this.client.getAllPages(EPL_MATCHES_PATH, { season }, soccerMatchListSchema);
  }

  private seasonsFor(dateRange?: DateRange): number[] {
    if (!dateRange) return [];
    const first = dateRange.from.getUTCFullYear() - 1;
    const count = dateRange.to.getUTCFullYear() - first + 1;
    return count <= MAX_SEASONS_READ ? Array.from({ length: count }, (_, index) => first + index) : [];
  }
}
