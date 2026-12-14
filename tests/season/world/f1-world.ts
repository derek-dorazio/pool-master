/**
 * Formula 1 as the fake vendor serves it (test code): drivers, a season's weekends with their
 * sessions, each session's results and the driver standings, in the vendor's own shape
 * (`/f1/v1/...`, checked against `openapi/f1.yml` on every reply). A suite step starts a weekend's
 * sessions and finishes them with a finishing order; the routes read the world as it stands.
 */
import { pagedRoute, type FakeRequest, type FakeRoute } from '../../support/balldontlie-fake-api';
import { shiftStarts } from './starts';

export interface F1Driver {
  id: number;
  first_name: string;
  last_name: string;
  display_name: string;
  country_name: string;
  team: { name: string };
}

type SessionState = 'scheduled' | 'in_progress' | 'final';

interface F1SessionRow {
  id: number;
  eventId: number;
  type: string;
  date: string;
  state: SessionState;
  /** The finishing order, best first, once the session is final. */
  order: F1Driver[];
}

export interface F1WeekendRow {
  id: number;
  name: string;
  season: number;
  start: string;
  end: string;
  sessions: F1SessionRow[];
}

/** The vendor's `status_state` for a weekend: what its sessions say. */
function weekendState(weekend: F1WeekendRow): SessionState {
  if (weekend.sessions.every((session) => session.state === 'final')) return 'final';
  return weekend.sessions.some((session) => session.state !== 'scheduled') ? 'in_progress' : 'scheduled';
}

/** One page holding every row, for an endpoint whose rows carry no id to page by. */
function onePage(rows: readonly unknown[], request: FakeRequest) {
  return { body: { data: rows, meta: { per_page: Number(request.query.get('per_page') ?? '25') } } };
}

function onlyFilters(request: FakeRequest, known: readonly string[]): void {
  for (const name of request.query.keys()) {
    if (!known.includes(name)) throw new Error(`The F1 world does not apply ${name} on ${request.path}`);
  }
}

/** The weekend's session types, in running order: the one each scoring reads is the vendor's to name. */
const SESSION_TYPES = ['Qualifying', 'Race'] as const;

export class F1World {
  readonly drivers: F1Driver[];
  readonly weekends: F1WeekendRow[] = [];
  /** Each season's driver standings, best first: what orders a field before its first race. */
  private readonly standings = new Map<number, F1Driver[]>();
  private nextId = 600_001;

  constructor(driverCount: number) {
    this.drivers = Array.from({ length: driverCount }, (_, index) => ({
      id: 5001 + index,
      first_name: 'Driver',
      last_name: `Number ${String(index + 1)}`,
      display_name: `Driver Number ${String(index + 1)}`,
      country_name: 'Testland',
      team: { name: `Season Team ${String(Math.floor(index / 2) + 1)}` },
    }));
  }

  /** The season's driver standings, best first. */
  rank(season: number, drivers: readonly F1Driver[]): void {
    this.standings.set(season, [...drivers]);
  }

  /** Adds a weekend named `name` whose sessions start at `at`, a minute apart. */
  schedule(season: number, name: string, at: Date): F1WeekendRow {
    const id = this.nextId++;
    const sessions = SESSION_TYPES.map((type, index) => ({
      id: this.nextId++, eventId: id, type, date: new Date(at.getTime() + index * 60_000).toISOString(), state: 'scheduled' as const, order: [],
    }));
    const weekend: F1WeekendRow = { id, name, season, start: at.toISOString(), end: sessions[sessions.length - 1].date, sessions };
    this.weekends.push(weekend);
    return weekend;
  }

  /** The vendor brings the weekend forward, its first session to start at `to`, keeping the sessions' gaps; answers the last session's start. */
  bringForward(weekend: F1WeekendRow, to: Date): Date {
    const last = shiftStarts(weekend.sessions, to, (session) => new Date(session.date), (session, at) => { session.date = at.toISOString(); });
    weekend.start = weekend.sessions[0].date;
    weekend.end = last.toISOString();
    return last;
  }

  /** Every session of the weekend finishes in `order`, best first. */
  finish(weekend: F1WeekendRow, order: readonly F1Driver[]): void {
    for (const session of weekend.sessions) {
      session.state = 'final';
      session.order = [...order];
    }
  }

  routes(): Record<string, FakeRoute> {
    return {
      '/f1/v1/drivers': (request) => {
        onlyFilters(request, ['per_page', 'cursor']);
        return pagedRoute(this.drivers.map(({ team: _team, ...driver }) => driver), () => true)(request);
      },
      '/f1/v1/events': (request) => {
        onlyFilters(request, ['season', 'event_ids[]', 'per_page', 'cursor']);
        return pagedRoute(this.weekends.map((weekend) => this.vendorWeekend(weekend)), (row, query) => {
          const season = query.get('season');
          const ids = query.getAll('event_ids[]').map(Number);
          return (season === null || row.season === Number(season)) && (ids.length === 0 || ids.includes(row.id));
        })(request);
      },
      '/f1/v1/sessions': (request) => {
        onlyFilters(request, ['event_ids[]', 'per_page', 'cursor']);
        const sessions = this.weekends.flatMap((weekend) => weekend.sessions.map((session) => ({ session, weekend })));
        return pagedRoute(sessions.map(({ session, weekend }) => this.vendorSession(session, weekend)), (row, query) => {
          const ids = query.getAll('event_ids[]').map(Number);
          return ids.length === 0 || ids.includes(row.event.id);
        })(request);
      },
      '/f1/v1/session_results': (request) => {
        onlyFilters(request, ['session_ids[]', 'per_page', 'cursor']);
        const ids = request.query.getAll('session_ids[]').map(Number);
        const rows = this.weekends.flatMap((weekend) => weekend.sessions.map((session) => ({ session, weekend })))
          .filter(({ session }) => ids.includes(session.id) && session.state === 'final')
          .flatMap(({ session, weekend }) => session.order.map((driver, index) => ({ session: this.vendorSession(session, weekend), driver, position: index + 1, retired: false })));
        return onePage(rows, request);
      },
      '/f1/v1/driver_standings': (request) => {
        onlyFilters(request, ['season', 'per_page', 'cursor']);
        const ranked = this.standings.get(Number(request.query.get('season'))) ?? [];
        return onePage(ranked.map((driver, index) => ({ driver, position: index + 1 })), request);
      },
    };
  }

  private vendorSession(session: F1SessionRow, weekend: F1WeekendRow) {
    return { id: session.id, event: this.vendorWeekend(weekend), type: session.type, date: session.date, status_state: session.state };
  }

  private vendorWeekend(weekend: F1WeekendRow) {
    return {
      id: weekend.id,
      name: weekend.name,
      season: weekend.season,
      start_date: weekend.start,
      end_date: weekend.end,
      status_state: weekendState(weekend),
      location: 'Season Circuit',
      country_name: 'Testland',
    };
  }
}
