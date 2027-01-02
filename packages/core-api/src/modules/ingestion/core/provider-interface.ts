/**
 * SportDataProvider — the adapter interface all data providers implement.
 *
 * The ingestion layer calls this interface — never provider APIs directly.
 * Swapping or adding a provider requires only a new adapter implementation.
 *
 * An adapter is wiring (#3383): one is built per Provider code as the task starts and holds no
 * data of the Provider's or a ProviderLeague's row. Every read is handed the provider league it
 * works for, with its provider (`ProviderLeagueWithProvider`), as the caller's own read joined
 * them: in a league read's options, in an event read's scope. So what a read is paced by, where it
 * calls and whether its league is switched on are the rows as they are now.
 *
 * `getLiveScores` returns the typed `LiveScoreResult` discriminated union per
 * plans/117 §10.2 (pool-master-rop.78.3). Each adapter implements one
 * category; `publishLiveScoreUpdate` validates the
 * result with Zod and persists it through the event's scoring family.
 */

import type { ProviderCode, ProviderDateSpan, ProviderEventScope, ProviderLeagueRow, ProviderLeagueWithProvider, ProviderPlace, ProviderSeasonType, ProviderTimedStart, ProviderWeekPoll, SeasonScheduleState, Sport, StartWithPrecision } from '@poolmaster/shared/domain';
import type { LiveScoreResult, ProviderEvent, ProviderEventDetail, ProviderParticipant, ProviderPlayerGameStats, ProviderRegularSeasonGame, ProviderRosterPlayer } from '@poolmaster/shared/dto';
import { JobErrorType } from '@poolmaster/shared/domain';
import type { FailedSyncRow, FeedRows } from './sync-write-diagnostics';
import type { UnreadGame } from './short-game-list';

// --- Provider Interface ---

export interface SportDataProvider {
  /** The Provider row it runs for (#2073): the registry's key. */
  readonly providerCode: ProviderCode;

  /**
   * Whether the adapter has a reader for a provider league with this code (its own code, such as
   * `nfl`). It says nothing of the league's row: whether the league is switched on is read with
   * the work that asks (#3383).
   */
  hasReaderFor(providerLeagueCode: string): boolean;

  /**
   * Fetch one league's events/schedule. With a `dateRange`, only events starting inside it;
   * without one, every event the provider has for the league (#402). Called by the league events
   * sync for one Season at a time (#2003). The league is the `providerLeague` asked for
   * (#1797, #1997, #2005). An event, or a game of a Season's slate, that could not be read is
   * answered beside the rest (#4602); a list of which nothing reads throws.
   */
  getUpcomingEvents(sport: Sport, dateRange: DateRange | undefined, options: ProviderEventListOptions): Promise<ProviderSeasonEvents>;

  /**
   * Fetch details for a specific event: by the provider's own id for it, or, for a game league's
   * event, by `scope`, the provider codes of its Season slots in its league and Season (#2182).
   */
  getEventDetails(eventId: string, scope: ProviderEventScope | null): Promise<SportEventDetail | null>;

  /**
   * One provider league's participants (#2053): every team (or driver, or golfer) it lists, each
   * team with its conference and division as the feed codes them. The league events sync writes a
   * Season's teams from them, so the Season's team list exists before any of its events does. A
   * code the provider does not read throws `ProviderLeagueUnknownError`, and a refusal by the
   * provider's plan `ProviderLeagueRefusedError`, as the events read does. A provider with no
   * `getLeagueParticipants` writes no Season teams from the league sync. The Season is the one the
   * league sync is running for (#3282): a provider whose list is the same every Season ignores it.
   * A team that could not be read is answered beside the rest (#4602).
   */
  getLeagueParticipants?(sport: Sport, options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<FeedRows<ProviderParticipant>>;

  /**
   * Whether one of a provider league's seasons is its whole schedule (#2644): COMPLETE when the
   * season's list of events will have none added, INCOMPLETE while more are to be announced, null
   * where the provider does not say this time. The league events sync writes the Season's
   * schedule state from it. A provider whose feed never states it has no `getSeasonScheduleState`:
   * a root admin states it for its leagues. Errors as `getLeagueParticipants`.
   */
  getSeasonScheduleState?(sport: Sport, options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<SeasonScheduleState | null>;

  /**
   * One provider league's playoff seeds for one of its seasons (#2182, 10h.2c.4): each team the feed
   * seeds, by its feed id, with its seed. Read only when a root admin loads a Season's seeds, for a
   * provider league that sends them (`ProviderLeague.playoffSeeds`); nothing seeds a seat on its own.
   * A league whose reader reads no seeds answers none, as a provider with no `getPlayoffSeeds` does;
   * a code the provider does not read throws `ProviderLeagueUnknownError`, and a refusal by the
   * provider's plan `ProviderLeagueRefusedError`.
   */
  getPlayoffSeeds?(sport: Sport, options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<ProviderPlayoffSeed[]>;

  /**
   * One provider league's roster for one of its seasons (#2025): each player with their team and
   * position code as the feed sends them. The league is the `providerLeague` asked for and the
   * season the provider's own id for the league's current Season. A league whose reader reads no
   * roster answers none, as a provider with no `getRoster` does; a code the provider does not read
   * throws `ProviderLeagueUnknownError`, and a refusal by the provider's plan
   * `ProviderLeagueRefusedError`, as the events read does.
   */
  getRoster?(sport: Sport, options: Omit<ProviderEventListOptions, 'seasonTypes'>): Promise<FeedRows<ProviderRosterPlayer>>;

  /**
   * One provider league's regular-season games starting in a span of one of its seasons (#2142,
   * slice 26.4): each game's start and whether it is completed, asked for by the regular season's
   * season type alone, so a play-in or postseason game is never among them. The league and season
   * are named as for `getRoster`; a league whose reader reads no regular season answers none, as a
   * provider with no `getRegularSeasonGames` does. Errors as the events read.
   */
  /**
   * Every game of one provider league's Season, of every season type (#2032): what a provider
   * switch matches the league's Games against. The league and season are named as for `getRoster`;
   * a provider with no `getSeasonGames` answers none, so a re-map onto it matches no Game. Errors
   * as the events read.
   */
  getSeasonGames?(sport: Sport, options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<ProviderSeasonGame[]>;

  /**
   * The timed starts the provider has for some of one provider league's events (#2781), by the
   * codes it names their Season slots by: for each, the earliest moment its play begins, where the
   * vendor states one (a tournament's first round-one tee time). The events sync decides which
   * codes to ask for (`timedStartCodes`); the adapter only answers. A code with no time yet is left
   * out, and a provider with no `getTimedStarts`, or a league whose reader reads none, answers none.
   * Errors as the events read.
   */
  getTimedStarts?(sport: Sport, codes: readonly string[], options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<ProviderTimedStart[]>;

  /**
   * The weekly poll the provider has published for some weeks of one provider league's Season
   * (#2165), by the places it names their Season slots by: one answer per place asked, the poll's
   * ranks by the feed's own team ids, or `published: false` for a week with none yet. The events
   * sync decides which weeks to ask for (`weekPollPlan`); the adapter only answers. A failed or
   * refused read throws, as the events read does, and is never answered as no poll.
   */
  getWeekPolls?(sport: Sport, places: readonly ProviderPlace[], options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<ProviderWeekPoll[]>;

  getRegularSeasonGames?(sport: Sport, span: ProviderDateSpan, options: Required<Pick<ProviderEventListOptions, 'providerLeague' | 'providerSeasonId'>>): Promise<FeedRows<ProviderRegularSeasonGame>>;

  /**
   * One provider league's box scores for some of its games (#2026): each player's line in each
   * game, with the stats the feed sent. The games are the provider's own ids for them (a Game's
   * provider mapping). A league whose reader reads no box scores answers none, as a provider with
   * no `getBoxScores` does; a code the provider does not read throws `ProviderLeagueUnknownError`,
   * and a refusal by the provider's plan `ProviderLeagueRefusedError`.
   */
  getBoxScores?(sport: Sport, options: ProviderBoxScoreOptions): Promise<FeedRows<ProviderPlayerGameStats>>;

  /**
   * Fetch live/current scores for an event. Returns a typed
   * `LiveScoreResult` discriminated by sport category, with the rows that could not be read beside it.
   */
  getLiveScores(eventId: string, scope: ProviderEventScope | null): Promise<ProviderLiveScores>;
}

export interface ProviderPayloadCapture {
  operation: string;
  path?: string;
  capturedAt: string;
  /** The response JSON. Absent when `rawOmitted` is set. */
  raw?: unknown;
  /** Size of the response body in characters, when the adapter measured it. */
  bytes?: number;
  /**
   * The body was left out because it would have taken the run's capture past its size budget
   * (#418): only the path and size are kept. The run's payload reports `rawTruncated`.
   */
  rawOmitted?: true;
}

export interface ProviderPayloadCaptureSession {
  run<T>(work: () => Promise<T>): Promise<T>;
  consumeProviderPayloads(): ProviderPayloadCapture[];
}

/** A provider whose raw responses one sync run can keep, for the run's diagnostics. */
export interface ProviderPayloadDiagnostics {
  /** Starts one sync run's capture: the session keeps what its `run` reads, and nothing else does. */
  beginProviderPayloadCapture(): ProviderPayloadCaptureSession;
}

export function supportsProviderPayloadDiagnostics(
  provider: SportDataProvider,
): provider is SportDataProvider & ProviderPayloadDiagnostics {
  return (
    'beginProviderPayloadCapture' in provider
    && typeof provider.beginProviderPayloadCapture === 'function'
  );
}

// --- Shared types ---

/**
 * What a provider's live scores read answers: the scores, and for a golf event, whose competitors
 * a provider reads one by one (#4494), each golfer it could not read beside them. A provider that
 * checks a whole document as it is loaded answers none failed.
 */
export type ProviderLiveScores =
  | (Extract<LiveScoreResult, { category: 'GOLF' }> & {
    /** The golfers read who have no round yet: read rows too, though `rounds` holds none of theirs. */
    notStartedExternalIds: string[];
    failedRows: FailedSyncRow[];
  })
  | (Extract<LiveScoreResult, { category: 'GAME' }> & {
    /** The games the provider sent that could not be read (#4602): still listed, so none is taken as dropped. */
    unreadGames: readonly UnreadGame[];
  })
  | Extract<LiveScoreResult, { category: 'RACE' }>;

/**
 * A game of a Season's slate that could not be read (#4602): its FAILED row, and the place the
 * provider puts it in where that much of it read, so only that place's slot waits for it.
 */
export interface UnreadSlateGame {
  failedRow: FailedSyncRow;
  place: ProviderPlace | null;
}

/**
 * One Season's events as the provider lists them (#4602): those that read, each event that could
 * not be as its FAILED row, and each game of a Season's slate that could not be.
 */
export interface ProviderSeasonEvents extends FeedRows<SportEvent> {
  unreadGames: readonly UnreadSlateGame[];
}

/** Which league's events a caller of `getUpcomingEvents` wants (#1797, #2005). */
export interface ProviderEventListOptions {
  /**
   * The provider league to read, with its provider (#1997, #3383), as the caller's read joined
   * them. A provider reads only that league: it throws `ProviderLeagueUnknownError` when the league
   * is switched off, is not of the sport asked for, or is one it has no reader for, and
   * `ProviderLeagueRefusedError` when the plan refuses it. There is no read of every league at
   * once (#2005).
   */
  providerLeague: ProviderLeagueWithProvider;
  /**
   * The provider's own id for one Season (a SportLeagueSeasonProviderMapping's `providerSeasonId`,
   * #2003), when that Season's whole schedule is wanted rather than a date range. A provider that
   * reads by season reads that one; one that does not ignores it. BALLDONTLIE reads a schedule only
   * by Season (#2182), so it refuses a read without one (`ProviderSeasonNotNamedError`).
   */
  providerSeasonId?: string;
  /**
   * The season types the league's slot mappings name (#2442): a provider that asks for games by
   * season type asks for these alone, never a per-league request. Empty for a league whose
   * mappings name none (one placed by name or by window), whose reads take no season type.
   */
  seasonTypes: readonly ProviderSeasonType[];
  /**
   * The span of the Season's date windows the league's slot mappings place games by (#2155): a
   * provider whose feed names no place for those games reads them in this span alone. Null or
   * absent for a Season with none, or none set yet.
   */
  dateWindow?: ProviderDateSpan | null;
}

/**
 * A provider that reads a league's schedule only by Season was asked for one with no Season named
 * (#2182): nothing is read. Working a Season out from a date range or the clock would guess at the
 * Season the model already names.
 */
export class ProviderSeasonNotNamedError extends Error {
  /** Activity's Error column (#1861): the read was asked for wrongly. */
  readonly jobErrorType = JobErrorType.OTHER;

  constructor(
    readonly providerName: string,
    readonly league: string,
  ) {
    super(`${providerName} reads ${league}'s schedule by Season, and none was named.`);
    this.name = 'ProviderSeasonNotNamedError';
  }
}

/**
 * A provider was asked for a league it does not read (#2005): the code names none of its enabled
 * leagues of the sport, so nothing is read. Reading every league instead would hand back another
 * league's events as this one's.
 */
export class ProviderLeagueUnknownError extends Error {
  /** Activity's Error column (#1861). */
  readonly jobErrorType = JobErrorType.PROVIDER_ERROR;

  constructor(
    readonly providerName: string,
    readonly providerLeagueCode: string,
  ) {
    super(`${providerName} reads no enabled league with the code "${providerLeagueCode}" for this sport.`);
    this.name = 'ProviderLeagueUnknownError';
  }
}

/**
 * A provider refused one league's reads because the account's plan does not include them
 * (#1797): an HTTP 401 or 403 from the vendor. Thrown only for a read the caller asked of that
 * league alone; a sport's whole list leaves a refused league out instead.
 */
export class ProviderLeagueRefusedError extends Error {
  /** Activity's Error column (#1861). */
  readonly jobErrorType = JobErrorType.PROVIDER_ERROR;

  constructor(
    readonly providerName: string,
    readonly league: string,
    readonly status: number,
    options?: { cause?: unknown },
  ) {
    super(`${providerName} refused ${league}'s reads (HTTP ${String(status)}): the current plan does not include them.`, options);
    this.name = 'ProviderLeagueRefusedError';
  }
}

/**
 * The league a league read works for, when it may be read: switched on and of the sport asked for.
 * Any other throws `ProviderLeagueUnknownError`, so nothing is read: reading on would hand back
 * another league's data as this one's.
 */
export function enabledLeagueOf(sport: Sport, { provider, league }: ProviderLeagueWithProvider): ProviderLeagueRow {
  if (!league.isEnabled || league.sport !== sport) throw new ProviderLeagueUnknownError(provider.name, league.code);
  return league;
}

export interface DateRange {
  from: Date;
  to: Date;
}

/**
 * The normalized shapes a provider's reads return are defined once, by the provider document
 * schemas (`packages/shared/dto/provider-document.dto.ts`, #3282): a licensed feed's adapter and
 * a loaded document are held to the same types. They are named here as this interface names them.
 */
export type {
  ProviderGameTeams,
  ProviderOwnEvent,
  ProviderParticipant,
  ProviderParticipantOdds,
  ProviderPlayerGameStats,
  ProviderRegularSeasonGame,
  ProviderRosterPlayer,
  ProviderScheduledGame,
  ProviderScheduledGameId,
  ProviderSeasonSlate,
  ProviderTeamConference,
} from '@poolmaster/shared/dto';

/**
 * A provider's event, discriminated on what its id names (#2338, #2442): one of our events (a
 * tournament, a Grand Prix weekend) carries the feed's own name for it, a stated feed value; a
 * Season's slate carries none, since its events are named by their competitions
 * (`SportLeagueCompetition.name`) or their slots' plays.
 */
export type SportEvent = ProviderEvent;

/** One event with its field and, where the provider lists them up front, its games (#1728). */
export type SportEventDetail = ProviderEventDetail & {
  /** The competitors the provider sent that could not be read (#4494): not among `participants`, and never read as off the field. */
  failedRows: FailedSyncRow[];
  /** The games the provider sent for the event that could not be read (#4602): not among `games`, and never read as dropped from its list. */
  unreadGames: readonly UnreadGame[];
};

/**
 * One game of a provider league's Season, for a provider switch's re-map (#2032): its id, the id of
 * the event its events read lists it under, its start with the precision the feed sends it at
 * (#3068, so a re-map compares it with a kickoff by the fact's one equality), and its two teams'
 * ids at the provider.
 */
export interface ProviderSeasonGame {
  providerGameId: string;
  providerEventId: string;
  start: StartWithPrecision;
  teams: readonly [home: string, away: string];
}

/** Which games' box scores a caller of `getBoxScores` wants (#2026). */
export interface ProviderBoxScoreOptions {
  /** The provider league to read, with its provider, as `ProviderEventListOptions` has it. */
  providerLeague: ProviderLeagueWithProvider;
  /**
   * The id the games' event is read by (#3282): what `getEventDetails` and `getLiveScores` are
   * asked with for it (`feedEventIdOf`), the event's own id at the provider or its Season's.
   */
  eventReadId: string;
  /** The provider's own ids for the games. */
  providerGameIds: readonly string[];
}

/** One team's playoff seed as the feed sends it (#2182): the team's feed id and its seed. */
export interface ProviderPlayoffSeed {
  externalId: string;
  seed: number;
  /**
   * The feed's own value for the group the seed is in (10h.3a, a World Cup group's "A"), which a
   * seed group's provider mapping row reads; null for a league whose seeds have no groups.
   */
  groupValue: string | null;
}
