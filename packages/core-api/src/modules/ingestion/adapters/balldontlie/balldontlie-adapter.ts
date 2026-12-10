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
 * A game league's event is its Season's slate (`SEASON_SLATE`): one event under the provider's
 * own season id, found by its Season. The NFL, the Premier League and the FIFA World Cup read an
 * event's games by its Season slots' places (`readSlotGames`, the games endpoint table). College
 * football, the NCAA tournaments and the series playoffs (NBA, NHL, MLB, WNBA, through
 * `seasonSlateReader`) read the Season's games, and the events sync places them on the Season's
 * slots (by date window, by bracket seat). Golf's tournaments and Formula 1's Grand Prix weekends
 * keep the vendor's own event id (`EVENT`), read by `vendorEventIdOf`.
 *
 * Plan tiers, as the vendor documents them: PGA tournaments and players are free, tournament
 * results need ALL-STAR, the field (`tournament_competitors`) needs GOAT; the NCAA bracket and the
 * World Cup's matches need GOAT. A roster (the NFL's, #2025; the NBA's, WNBA's, MLB's and NHL's, #2777) is
 * the league's active players (the NHL's season list), each with their team and position code, read by the one roster read
 * (`roster-read.ts`); every active players endpoint needs a paid plan.
 *
 * Box scores (#2026, `box-score-reader.ts`): each game league's players' stats in the games asked
 * for, from its per-game player stats endpoint (`box-score-contract.ts`), every one on a paid plan.
 *
 * This adapter only reads. A synced sport league's events are created from its event list by the
 * daily synced event creation sweep (domain-model-concepts §1 *The sync owns events*); every other league's, by an admin.
 */

import type { Clock } from '../../../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import { ProviderCode, type ProviderDateSpan, type ProviderEventScope, type ProviderPlace, type ProviderSeasonType, type ProviderLeagueSettings, type Sport } from '@poolmaster/shared/domain';
import type { GameScoreUpdate, LiveScoreResult } from '@poolmaster/shared/dto';
import { errorMessage } from '../../../../core/error-message';
import {
  ProviderLeagueRefusedError,
  ProviderLeagueUnknownError,
  ProviderSeasonNotNamedError,
  type DateRange,
  type ProviderEventListOptions,
  type ProviderParticipant,
  type ProviderBoxScoreOptions,
  type ProviderPlayerGameStats,
  type ProviderRegularSeasonGame,
  type ProviderPlayoffSeed,
  type ProviderRosterPlayer,
  type ProviderPayloadCapture,
  type ProviderPayloadCaptureSession,
  type ProviderPayloadDiagnostics,
  type SportDataProvider,
  type SportEvent,
  type SportEventDetail,
} from '../../core/provider-interface';
import { ProviderPayloadRecorder } from '../provider-payload-recorder';
import { NCAA_MEN, NCAA_WOMEN } from './ncaa-tournament-contract';
import { NcaaTournamentReader } from './ncaa-tournament-reader';
import { mlbPostseasonSource } from './mlb-mapping';
import { nbaPlayoffsSource } from './nba-mapping';
import { wnbaPlayoffsSource } from './wnba-mapping';
import { nhlPlayoffsSource } from './nhl-mapping';
import { PlayoffsReader } from './series-playoffs-reader';
import { EplReader } from './epl-reader';
import { WORLD_CUP_MATCHES_ENDPOINT } from './fifa-world-cup-contract';
import { toWorldCupGameScoreUpdates } from './fifa-world-cup-mapping';
import { WorldCupReader } from './fifa-world-cup-reader';
import { toGameScoreUpdates } from './nfl-mapping';
import { NFL_GAMES_ENDPOINT } from './nfl-contract';
import { toEplGameScoreUpdates } from './epl-mapping';
import { EPL_MATCHES_ENDPOINT } from './soccer-contract';
import { readSlotGames, type GamesEndpoint } from './provider-slot-places';
import { NflReader } from './nfl-reader';
import { NcaafReader } from './ncaaf-reader';
import { BalldontlieClient, BalldontlieRequestError, type BalldontlieConnection } from './balldontlie-client';
import { jobDeferredUntilOf } from '../../../background-jobs/job-error-type';
import type { ProviderRateLimitObserver } from '../../core/provider-call-policy';
import { BALLDONTLIE_PROVIDER_ID } from './pga-mapping';
import { PgaReader } from './pga-reader';
import { F1Reader } from './f1-reader';
import { BOX_SCORE_ENDPOINTS } from './box-score-contract';
import { BoxScoreReader } from './box-score-reader';
import { vendorEventIdOf } from './vendor-event-id';
import { BALLDONTLIE_PATHS, isBalldontlieLeagueCode, type BalldontlieLeagueCode } from './balldontlie-endpoints';

export interface BalldontlieAdapterOptions {
  /** The BALLDONTLIE Provider row's base URL and rate, read for each request (#1997). */
  connection: () => BalldontlieConnection;
  apiKey: string;
  /**
   * The Provider's enabled leagues (#1997): only these are read, and the sports they play are the
   * ones the adapter covers.
   */
  leagues: readonly Pick<ProviderLeagueSettings, 'code' | 'sport' | 'name'>[];
  /** The most tasks that run background work at once, each taking an even share of the limit; 1 when unset. */
  maxTasks?: number;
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
  liveScores(): Promise<LiveScoreResult>;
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
  events(providerSeasonId: string, season: number, seasonTypes: readonly ProviderSeasonType[], dateWindow: ProviderDateSpan | null): Promise<SportEvent[]>;
  participants(): Promise<ProviderParticipant[]>;
  /** The league's roster for a season (#2025); absent for a league whose roster is not read. */
  roster?(season: number | undefined): Promise<ProviderRosterPlayer[]>;
  /** The league's playoff seeds for a season (#2182); absent for a league whose feed sends none. */
  playoffSeeds?(season: number): Promise<ProviderPlayoffSeed[]>;
  /** The league's regular-season games starting in a span of a season (#2142); absent for a league whose regular season is not read. */
  regularSeasonGames?(season: number, span: ProviderDateSpan): Promise<ProviderRegularSeasonGame[]>;
  /** The league's players' lines in some of its games (#2026); absent for a league with no box scores. */
  boxScores?(providerGameIds: readonly string[]): Promise<ProviderPlayerGameStats[]>;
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
    details(eventId: string, season: number, games: readonly Row[]): Promise<SportEventDetail>;
    scores(games: readonly Row[]): GameScoreUpdate[];
  },
): NonNullable<LeagueReader['slotReads']> {
  return (eventId, season, places, seasonTypes, span) => ({
    details: async () => {
      const games = await readSlotGames(client, endpoint, season, places, seasonTypes, span);
      return games.length === 0 ? null : mapping.details(eventId, season, games);
    },
    liveScores: async () => ({ category: 'GAME', games: mapping.scores(await readSlotGames(client, endpoint, season, places, seasonTypes, span)) }),
  });
}

/** A Provider league row the adapter reads (#1997): the row's code, sport and name, with its reader. */
interface EnabledLeague extends Pick<ProviderLeagueSettings, 'code' | 'sport' | 'name'> {
  reader: LeagueReader;
}

/** The reads of a league whose every event is one whole Season's slate, read by its Season (10h.3b). */
interface SeasonSlateSource {
  seasonEvents(providerSeasonId: string, season: number, seasonTypes: readonly ProviderSeasonType[], dateWindow: ProviderDateSpan | null): Promise<SportEvent[]>;
  eventDetails(providerSeasonId: string, season: number, seasonTypes: readonly ProviderSeasonType[], dateWindow: ProviderEventScope['dateWindow']): Promise<SportEventDetail | null>;
  liveScores(season: number, seasonTypes: readonly ProviderSeasonType[], dateWindow: ProviderEventScope['dateWindow']): Promise<LiveScoreResult>;
  teams(): Promise<ProviderParticipant[]>;
  playoffSeeds?(season: number): Promise<ProviderPlayoffSeed[]>;
  /** The league's roster (#2777); absent for a league whose roster is not read. */
  roster?: ((season: number | undefined) => Promise<ProviderRosterPlayer[]>) | undefined;
  regularSeasonGames?(season: number, span: ProviderDateSpan): Promise<ProviderRegularSeasonGame[]>;
  /** A rating window's week event and its scores (26.4d); absent, with `regularSeasonGames`, for a league whose regular season is not read. */
  weekDetails?(providerSeasonId: string, season: number, weeks: readonly ProviderDateSpan[]): Promise<SportEventDetail | null>;
  weekScores?(season: number, weeks: readonly ProviderDateSpan[]): Promise<LiveScoreResult>;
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

export class BalldontlieAdapter implements SportDataProvider, ProviderPayloadDiagnostics {
  readonly providerId = BALLDONTLIE_PROVIDER_ID;
  readonly providerCode = ProviderCode.BALLDONTLIE;
  readonly providerName = 'BALLDONTLIE';
  private readonly payloads: ProviderPayloadRecorder;
  private readonly client: BalldontlieClient;
  /** The Provider's enabled leagues the adapter has a reader for, in the rows' order. */
  private readonly leagues: readonly EnabledLeague[];
  private readonly logger: FastifyBaseLogger | undefined;
  private readonly connection: () => BalldontlieConnection;

  constructor(options: BalldontlieAdapterOptions) {
    this.payloads = new ProviderPayloadRecorder('balldontlie.request', options.now);
    this.client = new BalldontlieClient({ ...options, providerId: this.providerId, payloads: this.payloads });
    this.connection = options.connection;
    this.logger = options.logger;
    const now = () => options.now().getTime();
    // Each of the vendor's league codes with the reader for its endpoints: the vendor's own words,
    // as its endpoint paths are. Which leagues are read, their sport and their name are the
    // Provider's league rows (#1997): each reader is handed its row's sport (#2442).
    const readers: LeagueReaders = {
      // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
      pga: (sport, paths) => {
        const reader = new PgaReader(this.client, sport, paths);
        return {
          events: (_providerSeasonId, season) => reader.seasonEvents(season),
          participants: () => reader.players(),
          event: (eventId) => (vendorEventIdOf(eventId) === null
            ? null
            : { details: () => reader.tournamentDetails(eventId), liveScores: () => reader.tournamentScores(eventId) }),
        };
      },
      // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
      nfl: (sport, paths) => {
        const reader = new NflReader(this.client, sport, paths);
        // Every event is read by its slots' places (#2182), never by its id.
        return {
          events: (_providerSeasonId, season, seasonTypes) => reader.seasonEvents(season, seasonTypes),
          participants: () => reader.teams(),
          roster: () => reader.roster(),
          playoffSeeds: (season) => reader.playoffSeeds(season),
          slotReads: slotGameReads(this.client, NFL_GAMES_ENDPOINT, {
            details: (eventId, _season, games) => reader.slotDetails(eventId, games),
            scores: toGameScoreUpdates,
          }),
        };
      },
      // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
      ncaaf: (sport, paths) => {
        const reader = new NcaafReader(this.client, sport, paths, now);
        // Every event is a whole Season's slate, read by its scope's season (#2182), never by its id.
        return {
          events: (_providerSeasonId, season) => reader.seasonEvents(season),
          participants: () => reader.teams(),
          seasonReads: (_eventId, season) => ({ details: () => reader.eventDetails(season), liveScores: () => reader.liveScores() }),
        };
      },
      // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
      ncaab: (sport) => seasonSlateReader(new NcaaTournamentReader(this.client, NCAA_MEN, sport, now)),
      // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
      ncaaw: (sport) => seasonSlateReader(new NcaaTournamentReader(this.client, NCAA_WOMEN, sport, now)),
      // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
      nba: (sport, paths) => seasonSlateReader(new PlayoffsReader(nbaPlayoffsSource(this.client, paths), sport)),
      // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
      wnba: (sport, paths) => seasonSlateReader(new PlayoffsReader(wnbaPlayoffsSource(this.client, paths), sport)),
      // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
      nhl: (sport, paths) => seasonSlateReader(new PlayoffsReader(nhlPlayoffsSource(this.client, paths), sport)),
      // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
      mlb: (sport, paths) => seasonSlateReader(new PlayoffsReader(mlbPostseasonSource(this.client, paths), sport)),
      // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
      epl: (sport, paths) => {
        const reader = new EplReader(this.client, sport, paths);
        // Every matchweek is read by its slot's code (#2182), never by its id.
        return {
          events: (_providerSeasonId, season) => reader.seasonEvents(season),
          participants: () => reader.teams(),
          slotReads: slotGameReads(this.client, EPL_MATCHES_ENDPOINT, {
            details: (eventId, season, matches) => reader.slotDetails(eventId, season, matches),
            scores: toEplGameScoreUpdates,
          }),
        };
      },
      // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
      worldcup: (sport, paths) => {
        const reader = new WorldCupReader(this.client, sport, paths);
        // Every match is read by its slots' places (#2182, 10h.3a), never by an event id.
        return {
          events: (_providerSeasonId, season, _seasonTypes, dateWindow) => reader.seasonEvents(season, dateWindow),
          participants: () => reader.teams(),
          playoffSeeds: (season) => reader.playoffSeeds(season),
          slotReads: slotGameReads(this.client, WORLD_CUP_MATCHES_ENDPOINT, {
            details: (eventId, season, matches) => reader.slotDetails(eventId, season, matches),
            scores: toWorldCupGameScoreUpdates,
          }),
        };
      },
      // poolmaster-allow-league-name: which endpoint shape the vendor serves under this code
      f1: (sport, paths) => {
        const f1 = new F1Reader(this.client, sport, paths);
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
    const leagues: EnabledLeague[] = [];
    for (const league of options.leagues) {
      const reader = isBalldontlieLeagueCode(league.code) ? readerFor(readers, league.code) : undefined;
      if (reader === undefined) {
        options.logger?.error(
          { action: 'balldontlie.league.noReader', providerLeagueCode: league.code, sport: league.sport },
          'A BALLDONTLIE league row names a league the adapter has no reader for; it is not read',
        );
        continue;
      }
      // A league's box scores come from its own per-game player stats endpoint, where it has one.
      const endpoint = Object.hasOwn(BOX_SCORE_ENDPOINTS, league.code) ? BOX_SCORE_ENDPOINTS[league.code] : undefined;
      const boxScores = endpoint === undefined ? undefined : new BoxScoreReader(this.client, endpoint);
      leagues.push({
        code: league.code,
        sport: league.sport,
        name: league.name,
        reader: { ...reader(league.sport), ...(boxScores !== undefined && { boxScores: (ids: readonly string[]) => boxScores.boxScores(ids) }) },
      });
    }
    this.leagues = leagues;
  }

  /** Whether one of the leagues it reads has this code: an enabled league row it has a reader for. */
  servesLeague(providerLeagueCode: string): boolean {
    return this.leagues.some((league) => league.code === providerLeagueCode);
  }

  /** The Provider row's rate, read for each request (#1997). */
  get requestsPerMinute(): number {
    return this.connection().requestsPerMinute;
  }

  clearProviderPayloads(): void {
    this.payloads.clearProviderPayloads();
  }

  consumeProviderPayloads(): ProviderPayloadCapture[] {
    return this.payloads.consumeProviderPayloads();
  }

  beginProviderPayloadCapture(): ProviderPayloadCaptureSession {
    return this.payloads.beginProviderPayloadCapture();
  }

  /**
   * The events of the one league the code names, starting inside `dateRange`, each stamped with
   * the code. A code that names no enabled league of the sport throws `ProviderLeagueUnknownError`
   * and reads nothing (#2005); a refusal of the league by the plan throws
   * `ProviderLeagueRefusedError` (#1797).
   */
  async getUpcomingEvents(sport: Sport, _dateRange: DateRange | undefined, options: ProviderEventListOptions): Promise<SportEvent[]> {
    const code = options.providerLeagueCode;
    const league = this.leagues.find((each) => each.code === code && each.sport === sport);
    if (league === undefined) throw new ProviderLeagueUnknownError(this.providerName, code);
    // Every league's schedule is read by a Season (#2003, 10h.3b): no season is worked out from a date.
    if (options.providerSeasonId === undefined) throw new ProviderSeasonNotNamedError(this.providerName, league.name);
    try {
      const events = await league.reader.events(options.providerSeasonId, seasonOfId(options.providerSeasonId), options.seasonTypes, options.dateWindow ?? null);
      return events.map((event) => ({ ...event, providerLeagueCode: league.code }));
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

  /** Every active PGA TOUR golfer, or every team of each of the sport's enabled leagues; none for a sport the adapter does not cover. */
  async getParticipants(sport: Sport): Promise<ProviderParticipant[]> {
    return this.eachLeague(sport, this.leagues.filter((league) => league.sport === sport), (league) => league.reader.participants());
  }

  /**
   * One league's participants (#2053): the league the code names, of the sport. A code that names
   * no enabled league of the sport throws `ProviderLeagueUnknownError` and reads nothing; a refusal
   * by the plan throws `ProviderLeagueRefusedError`.
   */
  async getLeagueParticipants(sport: Sport, options: Pick<ProviderEventListOptions, 'providerLeagueCode'>): Promise<ProviderParticipant[]> {
    const code = options.providerLeagueCode;
    const league = this.leagues.find((each) => each.code === code && each.sport === sport);
    if (league === undefined) throw new ProviderLeagueUnknownError(this.providerName, code);
    try {
      return await league.reader.participants();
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
  async getPlayoffSeeds(sport: Sport, options: Required<Pick<ProviderEventListOptions, 'providerLeagueCode' | 'providerSeasonId'>>): Promise<ProviderPlayoffSeed[]> {
    const code = options.providerLeagueCode;
    const league = this.leagues.find((each) => each.code === code && each.sport === sport);
    if (league === undefined) throw new ProviderLeagueUnknownError(this.providerName, code);
    if (league.reader.playoffSeeds === undefined) return [];
    try {
      return await league.reader.playoffSeeds(seasonOfId(options.providerSeasonId));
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
  async getRegularSeasonGames(sport: Sport, span: ProviderDateSpan, options: Required<Pick<ProviderEventListOptions, 'providerLeagueCode' | 'providerSeasonId'>>): Promise<ProviderRegularSeasonGame[]> {
    const code = options.providerLeagueCode;
    const league = this.leagues.find((each) => each.code === code && each.sport === sport);
    if (league === undefined) throw new ProviderLeagueUnknownError(this.providerName, code);
    if (league.reader.regularSeasonGames === undefined) return [];
    try {
      return await league.reader.regularSeasonGames(seasonOfId(options.providerSeasonId), span);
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
  async getRoster(sport: Sport, options: Omit<ProviderEventListOptions, 'seasonTypes'>): Promise<ProviderRosterPlayer[]> {
    const code = options.providerLeagueCode;
    const league = this.leagues.find((each) => each.code === code && each.sport === sport);
    if (league === undefined) throw new ProviderLeagueUnknownError(this.providerName, code);
    if (league.reader.roster === undefined) return [];
    try {
      return await league.reader.roster(options.providerSeasonId === undefined ? undefined : seasonOfId(options.providerSeasonId));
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
  async getBoxScores(sport: Sport, options: ProviderBoxScoreOptions): Promise<ProviderPlayerGameStats[]> {
    const code = options.providerLeagueCode;
    const league = this.leagues.find((each) => each.code === code && each.sport === sport);
    if (league === undefined) throw new ProviderLeagueUnknownError(this.providerName, code);
    if (league.reader.boxScores === undefined || options.providerGameIds.length === 0) return [];
    try {
      return await league.reader.boxScores(options.providerGameIds);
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
  async getLiveScores(eventId: string, scope: ProviderEventScope | null): Promise<LiveScoreResult> {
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
    const league = scope === null ? undefined : this.leagues.find((each) => each.code === scope.providerLeagueCode);
    if (scope === null || league === undefined) return null;
    const { providerSeasonId } = scope;
    // A rating window's week event (26.4d) plays calendar-week slots alone, which no place names.
    if (providerSeasonId !== null && scope.weeks.length > 0 && scope.slotPlaces.length === 0 && league.reader.weekReads !== undefined) {
      return league.reader.weekReads(eventId, seasonOfId(providerSeasonId), scope.weeks.map(({ week }) => week));
    }
    if (providerSeasonId !== null && scope.slotPlaces.length > 0 && league.reader.slotReads !== undefined) {
      return league.reader.slotReads(eventId, seasonOfId(providerSeasonId), scope.slotPlaces.map((slot) => slot.place), scope.seasonTypes, scope.dateWindow?.span ?? null);
    }
    if (providerSeasonId !== null && league.reader.seasonReads !== undefined) return league.reader.seasonReads(eventId, seasonOfId(providerSeasonId), scope.seasonTypes, scope.dateWindow);
    return league.reader.event?.(eventId) ?? null;
  }

  /**
   * Each of a sport's leagues' teams read on its own (#1797), together. A league whose read is
   * refused or fails is left out and logged (`balldontlie.league.unavailable`), so one league's
   * plan or outage never empties its neighbours' lists; when every league fails, the first
   * failure is thrown, as a one-league sport's always is. A league the provider rate limits is
   * never left out: its refusal is thrown, so the job is deferred rather than syncing a partial list.
   */
  private async eachLeague<Item>(sport: Sport, leagues: readonly EnabledLeague[], read: (league: EnabledLeague) => Promise<Item[]>): Promise<Item[]> {
    const results = await Promise.allSettled(leagues.map(read));
    const failures = results.flatMap((result, index) => (result.status === 'rejected' ? [{ league: leagues[index], reason: result.reason as unknown }] : []));
    if (failures.length > 0 && failures.length === results.length) throw failures[0].reason;
    // A rate-limited league is not missing from the feed: leaving it out would sync a partial list
    // as if it were whole. Its refusal ends the read, and the job runs again when the provider answers.
    const rateLimited = failures.find(({ reason }) => jobDeferredUntilOf(reason) !== null);
    if (rateLimited) throw rateLimited.reason;
    for (const { league, reason } of failures) {
      this.logger?.warn(
        {
          action: 'balldontlie.league.unavailable',
          sport,
          league: league.name,
          providerLeagueCode: league.code,
          read: 'participants',
          refused: isPlanRefusal(reason),
          status: reason instanceof BalldontlieRequestError ? reason.status : null,
          path: reason instanceof BalldontlieRequestError ? reason.path : null,
          error: errorMessage(reason),
        },
        'Left a league out of the sport\'s participants: its read was refused or failed',
      );
    }
    return results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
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
