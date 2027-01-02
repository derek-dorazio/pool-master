/**
 * BalldontlieAdapter — the BALLDONTLIE provider behind the `SportDataProvider` port (#1495).
 *
 * One path for every league (#2182). Each read names its league: a league's schedule is read
 * only for a Season (`getUpcomingEvents` refuses a read that names none), and an event's details
 * or scores only under the league its feed scope names (`findFeedScope`); an event with no scope,
 * or under a league that is not enabled, reads nothing. No id is built from a league's code or
 * taken apart. Which leagues it reads, their sport and their name are the Provider's league rows
 * (#1997); the adapter keeps only the vendor's league code mapped to the reader for its endpoints.
 *
 * The adapter is built once as the task starts and holds no row (#3383): each read is handed the
 * provider league it works for with its provider, and builds its league's reader over a client for
 * that provider's connection. Only the call policy lives between two reads, and it takes the row's
 * rate from each call.
 *
 * A game league's event is its Season's slate (`SEASON_SLATE`): one event under the provider's
 * own season id, found by its Season. The NFL, the soccer leagues read by matchweek and the FIFA World Cup read an
 * event's games by its Season slots' places (`readSlotGames`, the games endpoint table). College
 * football, the NCAA tournaments and the series playoffs (NBA, NHL, MLB, WNBA, through
 * `seasonSlateReader`) read the Season's games, and the events sync places them on the Season's
 * slots (by date window, by bracket seat). Golf's tournaments and Formula 1's Grand Prix weekends
 * keep the vendor's own event id (`EVENT`), read by `vendorEventIdOf`.
 *
 * Plan tiers, as the vendor documents them: PGA tournaments and players are free, tournament
 * results need ALL-STAR, the field (`tournament_competitors`) needs GOAT; the NCAA bracket and the
 * World Cup's matches need GOAT. A roster (the NFL's, #2025; the NBA's, WNBA's, MLB's and NHL's, #2777;
 * the NCAA's men's and women's basketball and college football, #2930; the soccer leagues', #3878) is
 * the league's active players (the NHL's season list; a soccer league's team by team), each with their team and position code, read by the one roster read
 * (`roster-read.ts`); every active players endpoint needs a paid plan.
 *
 * Box scores (#2026, `box-score-reader.ts`): each game league's players' stats in the games asked
 * for, from its per-game player stats endpoint (`box-score-contract.ts`), every one on a paid plan.
 *
 * This adapter only reads. A synced sport league's events are created from its event list by the
 * daily synced event creation sweep (domain-model-concepts §1 *The sync owns events*); every other league's, by an admin.
 */

import type { Clock } from '../../../../core/clock';
import type { Credential } from '../../../../core/config';
import type { FastifyBaseLogger } from 'fastify';
import { ProviderCode, type ProviderDateSpan, type ProviderEventScope, type ProviderPlace, type ProviderSeasonType, type ProviderLeagueRow, type ProviderLeagueWithProvider, type ProviderTimedStart, type ProviderWeekPoll, type Sport } from '@poolmaster/shared/domain';
import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import { eventReadSelectionOf } from '../../core/event-read-selection';
import {
  enabledLeagueOf,
  ProviderLeagueRefusedError,
  ProviderLeagueUnknownError,
  ProviderSeasonNotNamedError,
  type DateRange,
  type ProviderEventListOptions,
  type ProviderLiveScores,
  type ProviderParticipant,
  type ProviderBoxScoreOptions,
  type ProviderPlayerGameStats,
  type ProviderRegularSeasonGame,
  type ProviderPlayoffSeed,
  type ProviderRosterPlayer,
  type ProviderSeasonEvents,
  type ProviderPayloadCaptureSession,
  type ProviderPayloadDiagnostics,
  type SportDataProvider,
  type SportEventDetail,
} from '../../core/provider-interface';
import type { FeedRows } from '../../core/sync-write-diagnostics';
import { unreadGame, usableRows } from './vendor-row';
import { ProviderPayloadRecorder } from '../provider-payload-recorder';
import { NCAA_MEN, NCAA_WOMEN } from './ncaa-tournament-contract';
import { NcaaTournamentReader } from './ncaa-tournament-reader';
import { mlbPostseasonSource } from './mlb-mapping';
import { nbaPlayoffsSource } from './nba-mapping';
import { wnbaPlayoffsSource } from './wnba-mapping';
import { nhlPlayoffsSource } from './nhl-mapping';
import { PlayoffsReader } from './series-playoffs-reader';
import { SoccerMatchweekReader } from './soccer-matchweek-reader';
import { WORLD_CUP_MATCHES_ENDPOINT } from './fifa-world-cup-contract';
import { toWorldCupGameScoreUpdates } from './fifa-world-cup-mapping';
import { WorldCupReader } from './fifa-world-cup-reader';
import { toGameScoreUpdates } from './nfl-mapping';
import { NFL_GAMES_ENDPOINT } from './nfl-contract';
import type { SoccerMatchweekPaths } from './soccer-contract';
import { NCAAF_GAMES_ENDPOINT } from './ncaaf-contract';
import { toCfpGameScoreUpdates } from './ncaaf-mapping';
import { readSlotGames, type GamesEndpoint } from './provider-slot-places';
import { NflReader } from './nfl-reader';
import { NcaafReader } from './ncaaf-reader';
import { BalldontlieCalls, BalldontlieRequestError, type BalldontlieClient, type VendorRows } from './balldontlie-client';
import type { ProviderCallTuning, ProviderRateLimitObserver } from '../../core/provider-call-policy';
import { PgaReader } from './pga-reader';
import { F1Reader } from './f1-reader';
import { BOX_SCORE_ENDPOINTS } from './box-score-contract';
import { BoxScoreReader } from './box-score-reader';
import { vendorEventIdOf } from './vendor-event-id';
import { BALLDONTLIE_PATHS, isBalldontlieLeagueCode, type BalldontlieLeagueCode } from './balldontlie-endpoints';

export interface BalldontlieAdapterOptions {
  apiKey: Credential;
  tuning: ProviderCallTuning;
  /** The clock the client paces by and the readers date their reads by (#3082); for tests, the wait. */
  now: Clock;
  sleep?: (ms: number) => Promise<void>;
  /** Told how each call ends, for the Provider's rate-limit finding (league model 1c). */
  rateLimits?: ProviderRateLimitObserver;
  /**
   * Where a read the adapter can do without logs that it was refused or failed: a series
   * playoffs' standings, or one league of a sport's list (#1797).
   */
  logger?: FastifyBaseLogger;
}

/**
 * One league's reads of one of its own events: the reader recognises the id by its own shape.
 */
interface LeagueEventReads {
  details(): Promise<SportEventDetail | null>;
  liveScores(): Promise<ProviderLiveScores>;
}

/**
 * What the adapter reads for one of the vendor's leagues: its events of one Season, everyone who
 * plays in it, and one of its events. Every read names the league (10h.3b, #2182): nothing tells
 * a league's events apart by the shape of an id.
 */
interface LeagueReader {
  /**
   * The league's events of one Season, by the provider's id for it and the vendor season it names
   * (#2003), of the season types its slot mappings name (#2442), and its games no place names in
   * the Season's date windows (`dateWindow`, #2155).
   */
  events(providerSeasonId: string, season: number, seasonTypes: readonly ProviderSeasonType[], dateWindow: ProviderDateSpan | null): Promise<ProviderSeasonEvents>;
  participants(): Promise<FeedRows<ProviderParticipant>>;
  /** The league's roster for a season (#2025); absent for a league whose roster is not read. */
  roster?(season: number | undefined): Promise<FeedRows<ProviderRosterPlayer>>;
  /** The league's playoff seeds for a season (#2182); absent for a league whose feed sends none. */
  playoffSeeds?(season: number): Promise<ProviderPlayoffSeed[]>;
  /** The league's regular-season games starting in a span of a season (#2142); absent for a league whose regular season is not read. */
  regularSeasonGames?(season: number, span: ProviderDateSpan): Promise<FeedRows<ProviderRegularSeasonGame>>;
  /** The first timed start of each of its events the codes name (#2781); absent for a league whose feed times none. */
  timedStarts?(codes: readonly string[]): Promise<ProviderTimedStart[]>;
  /** The season's poll for each week the places name (#2165); absent for a league whose feed sends none. */
  weekPolls?(season: number, places: readonly ProviderPlace[]): Promise<ProviderWeekPoll[]>;
  /** The league's players' lines in some of its games (#2026); absent for a league with no box scores. */
  boxScores?(providerGameIds: readonly string[]): Promise<FeedRows<ProviderPlayerGameStats>>;
  /**
   * One of its events by the vendor's own id for it (a tournament, a Grand Prix weekend); absent
   * for a league whose events are read by their Season. Null when the id is not one of the vendor's.
   */
  event?(eventId: string): LeagueEventReads | null;
  /**
   * The reads of an event that is one whole Season of the league (#2182, 10h.2d), by the vendor's
   * season; absent for a league whose reader cannot read a Season as one event. An event playing
   * slots placed by date window (#2155) is read by their span (`dateWindow`).
   */
  seasonReads?(eventId: string, season: number, seasonTypes: readonly ProviderSeasonType[], dateWindow: ProviderEventScope['dateWindow']): LeagueEventReads;
  /**
   * The reads of a rating window's week event (#2030, 26.4d) by its calendar weeks, by the vendor's
   * season: the weeks' regular-season games and their scores; absent for a league whose regular
   * season is not read.
   */
  weekReads?(eventId: string, season: number, weeks: readonly ProviderDateSpan[]): LeagueEventReads;
  /**
   * The reads of an event by its Season slots' places (#2182), by the vendor's season, with its
   * games no place names in its date windows' span (`dateWindow`, #2241); absent for a league whose
   * events are not read by their slots.
   */
  slotReads?(eventId: string, season: number, places: readonly ProviderPlace[], seasonTypes: readonly ProviderSeasonType[], span: ProviderDateSpan | null): LeagueEventReads;
}

/**
 * The slot reads of a league whose events are read by their Season slots' places (#2182): its row
 * of the games endpoint table, read by the one generic games read, and its mapping of the games it
 * keeps into an event's teams and scores. Nothing here is a branch on the league.
 */
function slotGameReads<Row>(
  client: BalldontlieClient,
  endpoint: GamesEndpoint<Row>,
  mapping: {
    details(eventId: string, season: number, games: VendorRows<Row>): Promise<SportEventDetail>;
    scores(games: readonly Row[]): GameScoreUpdate[];
  },
): NonNullable<LeagueReader['slotReads']> {
  return (eventId, season, places, seasonTypes, span) => ({
    details: async () => {
      const games = await readSlotGames(client, endpoint, season, places, seasonTypes, span);
      // A list in which no game reads is a failed read (#4494); one the vendor leaves empty is no event.
      return games.rows.length === 0 && games.unread.length === 0 ? null : mapping.details(eventId, season, games);
    },
    liveScores: async () => {
      const { rows, unread } = usableRows(await readSlotGames(client, endpoint, season, places, seasonTypes, span), (game) => mapping.scores([game]));
      return { category: 'GAME', games: mapping.scores(rows), unreadGames: unread.map((row) => unreadGame(row)) };
    },
  });
}

/** The reads of a league whose every event is one whole Season's slate, read by its Season (10h.3b). */
interface SeasonSlateSource {
  seasonEvents(providerSeasonId: string, season: number, seasonTypes: readonly ProviderSeasonType[], dateWindow: ProviderDateSpan | null): Promise<ProviderSeasonEvents>;
  eventDetails(providerSeasonId: string, season: number, seasonTypes: readonly ProviderSeasonType[], dateWindow: ProviderEventScope['dateWindow']): Promise<SportEventDetail | null>;
  liveScores(season: number, seasonTypes: readonly ProviderSeasonType[], dateWindow: ProviderEventScope['dateWindow']): Promise<ProviderLiveScores>;
  teams(): Promise<FeedRows<ProviderParticipant>>;
  playoffSeeds?(season: number): Promise<ProviderPlayoffSeed[]>;
  /** The league's roster (#2777); absent for a league whose roster is not read. */
  roster?: ((season: number | undefined) => Promise<FeedRows<ProviderRosterPlayer>>) | undefined;
  regularSeasonGames?(season: number, span: ProviderDateSpan): Promise<FeedRows<ProviderRegularSeasonGame>>;
  /** A rating window's week event and its scores (26.4d); absent, with `regularSeasonGames`, for a league whose regular season is not read. */
  weekDetails?(providerSeasonId: string, season: number, weeks: readonly ProviderDateSpan[]): Promise<SportEventDetail | null>;
  weekScores?(season: number, weeks: readonly ProviderDateSpan[]): Promise<ProviderLiveScores>;
}

/** A season-slate league's week reads (26.4d), where its source reads a week's games and their scores. */
function weekReadsOf(reader: SeasonSlateSource): Pick<LeagueReader, 'weekReads'> {
  if (reader.weekDetails === undefined || reader.weekScores === undefined) return {};
  const weekDetails = reader.weekDetails.bind(reader);
  const weekScores = reader.weekScores.bind(reader);
  return {
    weekReads: (eventId, season, weeks) => ({
      details: () => weekDetails(eventId, season, weeks),
      liveScores: () => weekScores(season, weeks),
    }),
  };
}

/** A league whose events are each one whole Season's slate: read by the Season, never by an id. */
function seasonSlateReader(reader: SeasonSlateSource): LeagueReader {
  return {
    events: (providerSeasonId, season, seasonTypes, dateWindow) => reader.seasonEvents(providerSeasonId, season, seasonTypes, dateWindow),
    participants: () => reader.teams(),
    ...(reader.playoffSeeds !== undefined && { playoffSeeds: reader.playoffSeeds.bind(reader) }),
    ...(reader.roster !== undefined && { roster: reader.roster }),
    ...(reader.regularSeasonGames !== undefined && { regularSeasonGames: reader.regularSeasonGames.bind(reader) }),
    ...weekReadsOf(reader),
    seasonReads: (eventId, season, seasonTypes, dateWindow) => ({
      details: () => reader.eventDetails(eventId, season, seasonTypes, dateWindow),
      liveScores: () => reader.liveScores(season, seasonTypes, dateWindow),
    }),
  };
}

/** A vendor answer saying the plan does not include a read. */
function isPlanRefusal(error: unknown): error is BalldontlieRequestError & { status: number } {
  return error instanceof BalldontlieRequestError && (error.status === 401 || error.status === 403);
}

/**
 * Each of the vendor's league codes with the reader for its endpoints, which is handed the code's
 * own row of the endpoint table: one exhaustive record, so a code with paths and no reader fails to
 * compile (#2442).
 */
type LeagueReaders<Codes extends BalldontlieLeagueCode = BalldontlieLeagueCode> = {
  readonly [Code in Codes]: (sport: Sport, paths: (typeof BALLDONTLIE_PATHS)[Code]) => LeagueReader;
};

/**
 * A league code's reader, handed that code's row of the endpoint table: each reader is given its own
 * league's paths, so no reader or mapping names a league code (#2442).
 */
function readerFor<Code extends BalldontlieLeagueCode>(
  readers: LeagueReaders<Code>,
  code: Code,
): (sport: Sport) => LeagueReader {
  const reader = readers[code];
  return (sport) => reader(sport, BALLDONTLIE_PATHS[code]);
}

/**
 * Each of the vendor's league codes with the reader for its endpoints, over the client of one read:
 * the vendor's own words, as its endpoint paths are. Which leagues are read, their sport and their
 * name are the Provider's league rows (#1997): each reader is handed its row's sport (#2442).
 */
function leagueReaders(client: BalldontlieClient, now: () => number): LeagueReaders {
  /**
   * A soccer league read by matchweek (#3857): the vendor serves each in one shape under its own
   * paths, so every such code names this one reader. Every matchweek is read by its slot's place
   * (#2182), never by its id.
   */
  const soccerMatchweekLeague = (sport: Sport, paths: SoccerMatchweekPaths): LeagueReader => {
    const reader = new SoccerMatchweekReader(client, sport, paths);
    return {
      events: (_providerSeasonId, season) => reader.seasonEvents(season),
      participants: () => reader.teams(),
      roster: (season) => reader.roster(season),
      slotReads: slotGameReads(client, reader.matches, {
        details: (eventId, season, matches) => reader.slotDetails(eventId, season, matches),
        scores: (matches) => reader.scores(matches),
      }),
    };
  };
  return {
    // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
    pga: (sport, paths) => {
      const reader = new PgaReader(client, sport, paths);
      return {
        events: (_providerSeasonId, season) => reader.seasonEvents(season),
        participants: () => reader.players(),
        timedStarts: (codes) => reader.firstTeeTimes(codes),
        event: (eventId) => (vendorEventIdOf(eventId) === null
          ? null
          : { details: () => reader.tournamentDetails(eventId), liveScores: () => reader.tournamentScores(eventId) }),
      };
    },
    // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
    nfl: (sport, paths) => {
      const reader = new NflReader(client, sport, paths);
      // Every event is read by its slots' places (#2182), never by its id.
      return {
        events: (_providerSeasonId, season, seasonTypes) => reader.seasonEvents(season, seasonTypes),
        participants: () => reader.teams(),
        roster: () => reader.roster(),
        playoffSeeds: (season) => reader.playoffSeeds(season),
        slotReads: slotGameReads(client, NFL_GAMES_ENDPOINT, {
          details: (eventId, _season, games) => reader.slotDetails(eventId, games),
          scores: toGameScoreUpdates,
        }),
      };
    },
    // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
    ncaaf: (sport, paths) => {
      const reader = new NcaafReader(client, sport, paths, now);
      // Every event is read by its scope (#2182), never by its id.
      return {
        events: (_providerSeasonId, season) => reader.seasonEvents(season),
        participants: () => reader.teams(),
        roster: () => reader.roster(),
        weekPolls: (season, places) => reader.weekPolls(season, places),
        // A week event is read by its week places (#2165); the CFP, title games and bowls map none, so by the Season.
        slotReads: slotGameReads(client, NCAAF_GAMES_ENDPOINT, {
          details: (_eventId, season, games) => Promise.resolve(reader.slotDetails(season, games)),
          scores: (games) => toCfpGameScoreUpdates(games, NCAAF_GAMES_ENDPOINT.path),
        }),
        seasonReads: (_eventId, season) => ({ details: () => reader.eventDetails(season), liveScores: () => reader.liveScores() }),
      };
    },
    // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
    ncaab: (sport) => seasonSlateReader(new NcaaTournamentReader(client, NCAA_MEN, sport, now)),
    // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
    ncaaw: (sport) => seasonSlateReader(new NcaaTournamentReader(client, NCAA_WOMEN, sport, now)),
    // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
    nba: (sport, paths) => seasonSlateReader(new PlayoffsReader(nbaPlayoffsSource(client, paths), sport)),
    // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
    wnba: (sport, paths) => seasonSlateReader(new PlayoffsReader(wnbaPlayoffsSource(client, paths), sport)),
    // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
    nhl: (sport, paths) => seasonSlateReader(new PlayoffsReader(nhlPlayoffsSource(client, paths), sport)),
    // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
    mlb: (sport, paths) => seasonSlateReader(new PlayoffsReader(mlbPostseasonSource(client, paths), sport)),
    // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
    epl: soccerMatchweekLeague,
    // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
    mls: soccerMatchweekLeague,
    // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
    worldcup: (sport, paths) => {
      const reader = new WorldCupReader(client, sport, paths);
      // Every match is read by its slots' places (#2182, 10h.3a), never by an event id.
      return {
        events: (_providerSeasonId, season, _seasonTypes, dateWindow) => reader.seasonEvents(season, dateWindow),
        participants: () => reader.teams(),
        roster: (season) => reader.roster(season),
        playoffSeeds: (season) => reader.playoffSeeds(season),
        slotReads: slotGameReads(client, WORLD_CUP_MATCHES_ENDPOINT, {
          details: (eventId, season, matches) => reader.slotDetails(eventId, season, matches),
          scores: toWorldCupGameScoreUpdates,
        }),
      };
    },
    // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
    f1: (sport, paths) => {
      const f1 = new F1Reader(client, sport, paths);
      return {
        events: (_providerSeasonId, season) => f1.seasonEvents(season),
        participants: () => f1.drivers(),
        event: (eventId) => {
          const vendorId = vendorEventIdOf(eventId);
          return vendorId === null ? null : { details: () => f1.eventDetails(vendorId), liveScores: () => f1.liveScores(vendorId) };
        },
      };
    },
  };
}

export class BalldontlieAdapter implements SportDataProvider, ProviderPayloadDiagnostics {
  readonly providerCode = ProviderCode.BALLDONTLIE;
  /** The vendor's own name, for the errors its reads throw. */
  private readonly providerName = 'BALLDONTLIE';
  private readonly payloads: ProviderPayloadRecorder;
  private readonly calls: BalldontlieCalls;
  private readonly now: () => number;
  private readonly logger: FastifyBaseLogger | undefined;

  constructor(options: BalldontlieAdapterOptions) {
    this.payloads = new ProviderPayloadRecorder('balldontlie.request', options.now);
    this.calls = new BalldontlieCalls({ ...options, providerCode: this.providerCode, payloads: this.payloads });
    this.now = () => options.now().getTime();
    this.logger = options.logger;
  }

  /** Whether the vendor's league codes include this one: each has its reader (`LeagueReaders`). */
  hasReaderFor(providerLeagueCode: string): boolean {
    return isBalldontlieLeagueCode(providerLeagueCode);
  }

  /**
   * The reader of the league a read works for, over a client for its provider's connection as the
   * read was handed it; null for a league row naming a league the adapter has no reader for.
   */
  private readerOf({ provider, league }: ProviderLeagueWithProvider): LeagueReader | null {
    if (!isBalldontlieLeagueCode(league.code)) {
      this.logger?.error(
        { action: 'balldontlie.league.noReader', providerLeagueCode: league.code, sport: league.sport },
        'A BALLDONTLIE league row names a league the adapter has no reader for; it is not read',
      );
      return null;
    }
    if (provider.connection === null) throw new Error(`Provider ${provider.code} is called over the network but its row has no connection.`);
    const client = this.calls.clientFor(provider.connection);
    const reader = readerFor(leagueReaders(client, this.now), league.code)(league.sport);
    // A league's box scores come from its own per-game player stats endpoint, where it has one.
    const endpoint = Object.hasOwn(BOX_SCORE_ENDPOINTS, league.code) ? BOX_SCORE_ENDPOINTS[league.code] : undefined;
    const boxScores = endpoint === undefined ? undefined : new BoxScoreReader(client, endpoint);
    return { ...reader, ...(boxScores !== undefined && { boxScores: (ids: readonly string[]) => boxScores.boxScores(ids) }) };
  }

  /**
   * The league a league read is for, with its reader: switched on, of the sport asked for, and one
   * the adapter reads. Any other throws `ProviderLeagueUnknownError` and reads nothing (#2005).
   */
  private leagueRead(sport: Sport, providerLeague: ProviderLeagueWithProvider): { league: ProviderLeagueRow; reader: LeagueReader } {
    const league = enabledLeagueOf(sport, providerLeague);
    const reader = this.readerOf(providerLeague);
    if (reader === null) throw new ProviderLeagueUnknownError(this.providerName, league.code);
    return { league, reader };
  }

  /** Starts keeping the raw BALLDONTLIE responses one sync run reads, for the run's diagnostics. */
  beginProviderPayloadCapture(): ProviderPayloadCaptureSession {
    return this.payloads.beginProviderPayloadCapture();
  }

  /**
   * The events of the one league the code names, starting inside `dateRange`, each stamped with
   * the code. A code that names no enabled league of the sport throws `ProviderLeagueUnknownError`
   * and reads nothing (#2005); a refusal of the league by the plan throws
   * `ProviderLeagueRefusedError` (#1797).
   */
  async getUpcomingEvents(sport: Sport, _dateRange: DateRange | undefined, options: ProviderEventListOptions): Promise<ProviderSeasonEvents> {
    const { league, reader } = this.leagueRead(sport, options.providerLeague);
    // Every league's schedule is read by a Season (#2003, 10h.3b): no season is worked out from a date.
    if (options.providerSeasonId === undefined) throw new ProviderSeasonNotNamedError(this.providerName, league.name);
    try {
      const events = await reader.events(options.providerSeasonId, seasonOfId(options.providerSeasonId), options.seasonTypes, options.dateWindow ?? null);
      return { ...events, rows: events.rows.map((event) => ({ ...event, providerLeagueCode: league.code })) };
    } catch (error) {
      if (isPlanRefusal(error)) throw new ProviderLeagueRefusedError(this.providerName, league.name, error.status, { cause: error });
      throw error;
    }
  }

  /**
   * The event with its field, from the enabled league whose reader knows the id; null when no
   * enabled league does, or when the vendor has no such event. Nothing is read for an id no
   * enabled league knows (#2005).
   */
  async getEventDetails(eventId: string, scope: ProviderEventScope | null): Promise<SportEventDetail | null> {
    const event = this.eventReads(eventId, scope);
    return event === null ? null : event.details();
  }

  // No getSeasonScheduleState (#2644): no endpoint of the vendor, nor any response recorded from
  // it, says a season's schedule is whole (its F1 seasons list names only a year), so its leagues'
  // Seasons are stated complete by a root admin. Nothing infers it from the events listed.

  /**
   * One league's participants (#2053): the league the code names, of the sport. A code that names
   * no enabled league of the sport throws `ProviderLeagueUnknownError` and reads nothing; a refusal
   * by the plan throws `ProviderLeagueRefusedError`. The vendor lists a league's teams once, not
   * by Season, so the Season asked for is not read.
   */
  async getLeagueParticipants(sport: Sport, options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<FeedRows<ProviderParticipant>> {
    const { league, reader } = this.leagueRead(sport, options.providerLeague);
    try {
      return await reader.participants();
    } catch (error) {
      if (isPlanRefusal(error)) throw new ProviderLeagueRefusedError(this.providerName, league.name, error.status, { cause: error });
      throw error;
    }
  }

  /**
   * One league's playoff seeds for a season (#2182, 10h.2c.4): the league the code names, of the
   * sport; none for a league whose seeds the adapter does not read. Read only on a root admin's
   * press. A code that names no enabled league of the sport throws `ProviderLeagueUnknownError` and
   * reads nothing; a refusal by the plan throws `ProviderLeagueRefusedError`.
   */
  async getPlayoffSeeds(sport: Sport, options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<ProviderPlayoffSeed[]> {
    const { league, reader } = this.leagueRead(sport, options.providerLeague);
    if (reader.playoffSeeds === undefined) return [];
    try {
      return await reader.playoffSeeds(seasonOfId(options.providerSeasonId));
    } catch (error) {
      if (isPlanRefusal(error)) throw new ProviderLeagueRefusedError(this.providerName, league.name, error.status, { cause: error });
      throw error;
    }
  }

  /**
   * The timed starts of some of one league's events (#2781), by the codes the events sync names
   * their slots by: the league the code names, of the sport; none for a league whose feed times
   * none. The vendor's tee times are not by Season, so the Season asked for is not read. Errors as
   * `getPlayoffSeeds`.
   */
  async getTimedStarts(sport: Sport, codes: readonly string[], options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<ProviderTimedStart[]> {
    const { league, reader } = this.leagueRead(sport, options.providerLeague);
    if (reader.timedStarts === undefined || codes.length === 0) return [];
    try {
      return await reader.timedStarts(codes);
    } catch (error) {
      if (isPlanRefusal(error)) throw new ProviderLeagueRefusedError(this.providerName, league.name, error.status, { cause: error });
      throw error;
    }
  }

  /**
   * The weekly polls of some weeks of one league's Season (#2165), by the places the events sync
   * names them by: the league the code names, of the sport; none for a league whose feed sends no
   * poll. Errors as `getPlayoffSeeds`: a refused read is never answered as no poll.
   */
  async getWeekPolls(sport: Sport, places: readonly ProviderPlace[], options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<ProviderWeekPoll[]> {
    const { league, reader } = this.leagueRead(sport, options.providerLeague);
    if (reader.weekPolls === undefined || places.length === 0) return [];
    try {
      return await reader.weekPolls(seasonOfId(options.providerSeasonId), places);
    } catch (error) {
      if (isPlanRefusal(error)) throw new ProviderLeagueRefusedError(this.providerName, league.name, error.status, { cause: error });
      throw error;
    }
  }

  /**
   * One league's regular-season games starting in a span of a season (#2142, slice 26.4): the
   * league the code names, of the sport; none for a league whose regular season the adapter does
   * not read. Errors as `getPlayoffSeeds`.
   */
  async getRegularSeasonGames(sport: Sport, span: ProviderDateSpan, options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<FeedRows<ProviderRegularSeasonGame>> {
    const { league, reader } = this.leagueRead(sport, options.providerLeague);
    if (reader.regularSeasonGames === undefined) return { rows: [], failedRows: [] };
    try {
      return await reader.regularSeasonGames(seasonOfId(options.providerSeasonId), span);
    } catch (error) {
      if (isPlanRefusal(error)) throw new ProviderLeagueRefusedError(this.providerName, league.name, error.status, { cause: error });
      throw error;
    }
  }

  /**
   * One league's roster for a season (#2025): the league the code names, of the sport; none for a
   * league whose roster the adapter does not read. A code that names no enabled league of the sport
   * throws `ProviderLeagueUnknownError` and reads nothing; a refusal by the plan throws
   * `ProviderLeagueRefusedError`.
   */
  async getRoster(sport: Sport, options: Omit<ProviderEventListOptions, 'seasonTypes'>): Promise<FeedRows<ProviderRosterPlayer>> {
    const { league, reader } = this.leagueRead(sport, options.providerLeague);
    if (reader.roster === undefined) return { rows: [], failedRows: [] };
    try {
      return await reader.roster(options.providerSeasonId === undefined ? undefined : seasonOfId(options.providerSeasonId));
    } catch (error) {
      if (isPlanRefusal(error)) throw new ProviderLeagueRefusedError(this.providerName, league.name, error.status, { cause: error });
      throw error;
    }
  }

  /**
   * One league's box scores for some of its games (#2026): the league the code names, of the
   * sport; none for a league with no box scores, or when no game is asked for. A code that names
   * no enabled league of the sport throws `ProviderLeagueUnknownError` and reads nothing; a refusal
   * by the plan (every box score endpoint needs a paid one) throws `ProviderLeagueRefusedError`.
   */
  async getBoxScores(sport: Sport, options: ProviderBoxScoreOptions): Promise<FeedRows<ProviderPlayerGameStats>> {
    const { league, reader } = this.leagueRead(sport, options.providerLeague);
    if (reader.boxScores === undefined || options.providerGameIds.length === 0) return { rows: [], failedRows: [] };
    try {
      return await reader.boxScores(options.providerGameIds);
    } catch (error) {
      if (isPlanRefusal(error)) throw new ProviderLeagueRefusedError(this.providerName, league.name, error.status, { cause: error });
      throw error;
    }
  }

  /**
   * The event's scores, from the enabled league whose reader knows the id: a game league's games in
   * the GAME category, or every started round of every golfer in a stroke-play tournament. An id no
   * enabled league knows, a tournament id the vendor does not know, or a tournament of another
   * format fails the sync rather than returning nothing.
   */
  async getLiveScores(eventId: string, scope: ProviderEventScope | null): Promise<ProviderLiveScores> {
    const event = this.eventReads(eventId, scope);
    if (event === null) throw new Error(`BALLDONTLIE reads no enabled league with an event ${eventId}.`);
    return event.liveScores();
  }

  /**
   * The reads of an event, only from the enabled league its scope names (10h.3b, #2182): by its
   * calendar weeks for a rating window's week event (26.4d); by its Season slots' places where the
   * league reads its events so; by its Season where the league reads
   * a whole Season as one event (10h.2d); otherwise by the vendor's own id for it. Null for an
   * event with no scope, or one naming no enabled league: nothing reads an event by the shape of
   * its id.
   */
  private eventReads(eventId: string, scope: ProviderEventScope | null): LeagueEventReads | null {
    if (scope === null || !scope.providerLeague.league.isEnabled) return null;
    const reader = this.readerOf(scope.providerLeague);
    if (reader === null) return null;
    const selection = eventReadSelectionOf(scope, { weeks: reader.weekReads !== undefined, slotPlaces: reader.slotReads !== undefined, season: reader.seasonReads !== undefined });
    switch (selection.by) {
      case 'WEEKS':
        return reader.weekReads?.(eventId, seasonOfId(selection.providerSeasonId), selection.weeks) ?? null;
      case 'SLOT_PLACES':
        return reader.slotReads?.(eventId, seasonOfId(selection.providerSeasonId), selection.places, selection.seasonTypes, selection.span) ?? null;
      case 'SEASON':
        return reader.seasonReads?.(eventId, seasonOfId(selection.providerSeasonId), selection.seasonTypes, selection.dateWindow) ?? null;
      case 'OWN_ID':
        return reader.event?.(eventId) ?? null;
    }
  }
}

/** A BALLDONTLIE season id: the four-digit year the season is numbered by. */
const SEASON_ID_PATTERN = /^\d{4}$/;

/** The vendor season a Season's provider id names; an id that is not a vendor season number throws. */
function seasonOfId(providerSeasonId: string): number {
  if (!SEASON_ID_PATTERN.test(providerSeasonId)) {
    throw new Error(`BALLDONTLIE has no season with the id "${providerSeasonId}"`);
  }
  return Number(providerSeasonId);
}
