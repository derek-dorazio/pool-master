/**
 * The BALLDONTLIE Formula 1 reads behind the adapter (#2045): a season's Grand Prix weekends with
 * their sessions, a weekend's grid, every driver, and a weekend's session results.
 *
 * Plan tiers, as the vendor's document states them: events and drivers are free; sessions,
 * session results and driver standings need a paid tier, so a free key is refused on every read
 * but the driver list and the events sync reports the league refused.
 */

import { SyncWriteSubject, type Sport } from '@poolmaster/shared/domain';
import type { ProviderLiveScores, ProviderParticipant, ProviderSeasonEvents, SportEventDetail } from '../../core/provider-interface';
import { BalldontlieContractError, type BalldontlieClient, type VendorRows } from './balldontlie-client';
import {
  f1DriverListSchema,
  f1DriverStandingListSchema,
  f1EventListSchema,
  f1SessionListSchema,
  f1SessionResultListSchema,
  type F1DriverStanding,
  type F1Session,
} from './f1-contract';
import {
  isSchedulableF1Event,
  toF1Driver,
  toF1Event,
  toRaceSessionUpdates,
} from './f1-mapping';
import type { FeedRows } from '../../core/sync-write-diagnostics';
import { everyRow, failedPlayerRow, fieldsOf, partlyRead, participantRows, readEachRow } from './vendor-row';

/** The endpoints a race series is read from: its league's row of the vendor's paths, handed in by the adapter (#2442). */
export interface RaceLeaguePaths {
  readonly events: string;
  readonly sessions: string;
  readonly sessionResults: string;
  readonly driverStandings: string;
  readonly drivers: string;
}

export class F1Reader {
  /** `sport` is the league's Provider league row's (#2442). */
  constructor(private readonly client: BalldontlieClient, private readonly sport: Sport, private readonly paths: RaceLeaguePaths) {}

  /**
   * One season's Grand Prix weekends, the season the events sync asks for by its Season's id
   * (#2003): a Formula 1 season is its calendar year. Each weekend carries every session the
   * vendor lists for it, read in one paged request. A weekend with a session that could not be read
   * is set aside with it (#4602): its Rounds are its sessions, so it is made only from all of them.
   */
  async seasonEvents(season: number): Promise<ProviderSeasonEvents> {
    const { rows, unread } = partlyRead(await this.client.getAllRows(this.paths.events, { season }, f1EventListSchema.shape.data.element), this.paths.events);
    const events = rows.filter(isSchedulableF1Event);
    const sessions = await this.sessionRowsOf(events.map((event) => event.id));
    const issuesOf = new Map<unknown, readonly string[]>(sessions.unread.map(({ raw, issues }) => [fieldsOf(fieldsOf(raw)['event'])['id'], issues]));
    // A session naming no weekend read may be any weekend's.
    if (sessions.unread.some(({ raw }) => !events.some((event) => event.id === fieldsOf(fieldsOf(raw)['event'])['id']))) everyRow(sessions, this.paths.sessions);
    const weekends = readEachRow({ rows: events, unread }, (event) => {
      const issues = issuesOf.get(event.id);
      if (issues !== undefined) throw new BalldontlieContractError(this.paths.sessions, issues);
      return toF1Event(this.sport, event, sessions.rows.filter((session) => session.event.id === event.id));
    });
    return {
      rows: partlyRead(weekends, this.paths.events).rows,
      failedRows: weekends.unread.map((row) => failedPlayerRow(SyncWriteSubject.SPORT_EVENT, row, (raw) => raw)),
      unreadGames: [],
    };
  }

  /**
   * The weekend with its grid: the season's championship standings, or the season before's while
   * the new one has no standings yet. Null when the vendor has no such weekend.
   */
  async eventDetails(eventId: number): Promise<SportEventDetail | null> {
    const page = await this.client.get(this.paths.events, { 'event_ids[]': [eventId] }, f1EventListSchema);
    const event = page.data.find((each) => each.id === eventId);
    if (event === undefined || !isSchedulableF1Event(event)) return null;
    const [sessions, standings] = await Promise.all([this.sessionsOf([eventId]), this.standingsFor(event.season)]);
    return {
      ...toF1Event(this.sport, event, sessions),
      participants: standings.map((standing) => toF1Driver(this.sport, standing.driver, standing.position ?? undefined)),
      failedRows: [],
      unreadGames: [],
    };
  }

  /** Every driver the vendor lists. */
  async drivers(): Promise<FeedRows<ProviderParticipant>> {
    return participantRows(await this.client.getAllRows(this.paths.drivers, {}, f1DriverListSchema.shape.data.element), this.paths.drivers, (driver) => toF1Driver(this.sport, driver));
  }

  /** Every session of the weekend with each driver's result in it, read in one paged request. */
  async liveScores(eventId: number): Promise<ProviderLiveScores> {
    const sessions = await this.sessionsOf([eventId]);
    const results = sessions.length === 0
      ? []
      : await this.client.getAllPages(this.paths.sessionResults, { 'session_ids[]': sessions.map((session) => session.id) }, f1SessionResultListSchema);
    return { category: 'RACE', externalEventId: String(eventId), sessions: toRaceSessionUpdates(sessions, results) };
  }

  private async sessionsOf(eventIds: readonly number[]): Promise<F1Session[]> {
    return everyRow(await this.sessionRowsOf(eventIds), this.paths.sessions);
  }

  private async sessionRowsOf(eventIds: readonly number[]): Promise<VendorRows<F1Session>> {
    if (eventIds.length === 0) return { rows: [], unread: [] };
    return this.client.getAllRows(this.paths.sessions, { 'event_ids[]': [...eventIds] }, f1SessionListSchema.shape.data.element);
  }

  private async standingsFor(season: number): Promise<F1DriverStanding[]> {
    const current = await this.client.getAllPages(this.paths.driverStandings, { season }, f1DriverStandingListSchema);
    if (current.length > 0) return current;
    return this.client.getAllPages(this.paths.driverStandings, { season: season - 1 }, f1DriverStandingListSchema);
  }
}
