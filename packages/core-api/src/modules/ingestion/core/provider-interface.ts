/**
 * SportDataProvider — the adapter interface all data providers implement.
 *
 * The ingestion layer calls this interface — never provider APIs directly.
 * Swapping or adding a provider requires only a new adapter implementation.
 *
 * `getLiveScores` returns the typed `LiveScoreResult` discriminated union per
 * plans/117 §10.2 (pool-master-rop.78.3). Each adapter implements one
 * category; `publishLiveScoreUpdate` validates the
 * result with Zod and persists it through the event's scoring family.
 */

import type { CompetitionFormat, ProviderCode, ProviderDateSpan, ProviderEventIdKind, ProviderEventScope, ProviderPlace, ProviderSeasonType, SportEventParticipantStatus, ProviderSlotPlay, ProviderSession, Sport, SportStat, StartWithPrecision } from '@poolmaster/shared/domain';
import type { LiveScoreResult } from '@poolmaster/shared/dto';
import { JobErrorType } from '@poolmaster/shared/domain';

// --- Provider Interface ---

export interface SportDataProvider {
  /** The adapter's id, as its feed's events and sync runs name it (`balldontlie`). */
  providerId: string;
  /** The Provider row it runs for (#2073): the registry's key. */
  readonly providerCode: ProviderCode;
  providerName: string;

  /**
   * Whether the adapter reads this provider league (its own code, such as `nfl`): one of its
   * Provider's enabled leagues that it has a reader for, as it was built at startup.
   */
  servesLeague(providerLeagueCode: string): boolean;

  /**
   * The request rate the adapter holds its calls to, a minute: the provider plan's limit, from its
   * Provider row (#1997). Absent for an adapter that does not pace itself.
   */
  readonly requestsPerMinute?: number;

  /**
   * Fetch one league's events/schedule. With a `dateRange`, only events starting inside it;
   * without one, every event the provider has for the league (#402). Called by the league events
   * sync for one Season at a time (#2003). The league is the `providerLeagueCode` asked for
   * (#1797, #1997, #2005).
   */
  getUpcomingEvents(sport: Sport, dateRange: DateRange | undefined, options: ProviderEventListOptions): Promise<SportEvent[]>;

  /**
   * Fetch details for a specific event: by the provider's own id for it, or, for a game league's
   * event, by `scope`, the provider codes of its Season slots in its league and Season (#2182).
   */
  getEventDetails(eventId: string, scope: ProviderEventScope | null): Promise<SportEventDetail | null>;

  /** Fetch participant list for a sport (athletes, drivers, teams). */
  getParticipants(sport: Sport): Promise<ProviderParticipant[]>;

  /**
   * One provider league's participants (#2053): every team (or driver, or golfer) it lists, each
   * team with its conference and division as the feed codes them. The league events sync writes a
   * Season's teams from them, so the Season's team list exists before any of its events does. A
   * code the provider does not read throws `ProviderLeagueUnknownError`, and a refusal by the
   * provider's plan `ProviderLeagueRefusedError`, as the events read does. A provider with no
   * `getLeagueParticipants` writes no Season teams from the league sync.
   */
  getLeagueParticipants?(sport: Sport, options: Pick<ProviderEventListOptions, 'providerLeagueCode'>): Promise<ProviderParticipant[]>;

  /**
   * One provider league's playoff seeds for one of its seasons (#2182, 10h.2c.4): each team the feed
   * seeds, by its feed id, with its seed. Read only when a root admin loads a Season's seeds, for a
   * provider league that sends them (`ProviderLeague.playoffSeeds`); nothing seeds a seat on its own.
   * A league whose reader reads no seeds answers none, as a provider with no `getPlayoffSeeds` does;
   * a code the provider does not read throws `ProviderLeagueUnknownError`, and a refusal by the
   * provider's plan `ProviderLeagueRefusedError`.
   */
  getPlayoffSeeds?(sport: Sport, options: Required<Pick<ProviderEventListOptions, 'providerLeagueCode' | 'providerSeasonId'>>): Promise<ProviderPlayoffSeed[]>;

  /**
   * One provider league's roster for one of its seasons (#2025): each player with their team and
   * position code as the feed sends them. The league is the `providerLeagueCode` asked for and the
   * season the provider's own id for the league's current Season. A league whose reader reads no
   * roster answers none, as a provider with no `getRoster` does; a code the provider does not read
   * throws `ProviderLeagueUnknownError`, and a refusal by the provider's plan
   * `ProviderLeagueRefusedError`, as the events read does.
   */
  getRoster?(sport: Sport, options: Omit<ProviderEventListOptions, 'seasonTypes'>): Promise<ProviderRosterPlayer[]>;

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
  getSeasonGames?(sport: Sport, options: Required<Pick<ProviderEventListOptions, 'providerLeagueCode' | 'providerSeasonId'>>): Promise<ProviderSeasonGame[]>;

  getRegularSeasonGames?(sport: Sport, span: ProviderDateSpan, options: Required<Pick<ProviderEventListOptions, 'providerLeagueCode' | 'providerSeasonId'>>): Promise<ProviderRegularSeasonGame[]>;

  /**
   * One provider league's box scores for some of its games (#2026): each player's line in each
   * game, with the stats the feed sent. The games are the provider's own ids for them (a Game's
   * provider mapping). A league whose reader reads no box scores answers none, as a provider with
   * no `getBoxScores` does; a code the provider does not read throws `ProviderLeagueUnknownError`,
   * and a refusal by the provider's plan `ProviderLeagueRefusedError`.
   */
  getBoxScores?(sport: Sport, options: ProviderBoxScoreOptions): Promise<ProviderPlayerGameStats[]>;

  /**
   * Fetch live/current scores for an event. Returns a typed
   * `LiveScoreResult` discriminated by sport category.
   */
  getLiveScores(eventId: string, scope: ProviderEventScope | null): Promise<LiveScoreResult>;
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

export interface ProviderPayloadDiagnostics {
  clearProviderPayloads(): void;
  consumeProviderPayloads(): ProviderPayloadCapture[];
  beginProviderPayloadCapture?(): ProviderPayloadCaptureSession;
}

export function supportsProviderPayloadDiagnostics(
  provider: SportDataProvider,
): provider is SportDataProvider & ProviderPayloadDiagnostics {
  return (
    'clearProviderPayloads' in provider
    && typeof provider.clearProviderPayloads === 'function'
    && 'consumeProviderPayloads' in provider
    && typeof provider.consumeProviderPayloads === 'function'
  );
}

// --- Shared types ---

/** Which league's events a caller of `getUpcomingEvents` wants (#1797, #2005). */
export interface ProviderEventListOptions {
  /**
   * The provider's own code for one of its leagues (a ProviderLeague's `code`, #1997). A provider
   * that reads league by league reads only that league: it throws `ProviderLeagueUnknownError` when
   * the code names none of its enabled leagues of the sport, and `ProviderLeagueRefusedError` when
   * the plan refuses it. One that cannot tell leagues apart ignores it, and the caller filters by
   * `SportEvent.providerLeagueCode`. There is no read of every league at once (#2005).
   */
  providerLeagueCode: string;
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

export interface DateRange {
  from: Date;
  to: Date;
}

/**
 * A provider's event, discriminated on what its id names (#2338, #2442): one of our events (a
 * tournament, a Grand Prix weekend) carries the feed's own name for it, a stated feed value; a
 * Season's slate carries none, since its events are named by their competitions
 * (`SportLeagueCompetition.name`) or their slots' plays.
 */
export type SportEvent = ProviderOwnEvent | ProviderSeasonSlate;

/** A provider event that is one of our events: the feed names it. */
export interface ProviderOwnEvent extends SportEventCommon {
  idKind: typeof ProviderEventIdKind.EVENT;
  name: string;
}

/**
 * One game of a provider league's Season, for a provider switch's re-map (#2032): its id, the id of
 * the event its events read lists it under, its start, and its two teams' ids at the provider.
 */
export interface ProviderSeasonGame {
  providerGameId: string;
  providerEventId: string;
  startsAt: Date;
  teams: readonly [home: string, away: string];
}

/**
 * A regular-season game (#2142, slice 26.4): the provider's id for it, when it starts, whether it
 * is completed, and its two teams by their feed ids (home first). The first-game read reads its
 * start; a rating window's week reads place it in its CALENDAR_WEEK slot.
 */
export interface ProviderRegularSeasonGame {
  providerGameId: string;
  startsAt: Date;
  completed: boolean;
  teams: readonly [home: string, away: string];
}

/** A provider event that is a Season's slate of games: the feed names none of our events by it. */
export interface ProviderSeasonSlate extends SportEventCommon {
  idKind: typeof ProviderEventIdKind.SEASON_SLATE;
  name?: never;
}

interface SportEventCommon {
  externalId: string;
  /** What `externalId` names (#2338): one of our events, or a Season's slate of games. */
  idKind: ProviderEventIdKind;
  providerId: string;
  sport: Sport;
  venue?: string;
  location?: string;
  startDate: Date;
  endDate?: Date;
  rounds?: number;
  /**
   * The provider's own code for the league the event belongs to (a ProviderLeague's `code`,
   * #1997); a sport league's sync keeps the events of its selected provider league. Absent from a
   * provider that does not read league by league.
   */
  providerLeagueCode?: string;
  /**
   * The places the event's games are in, as the provider itself names them (league model slice 8,
   * #2005): a season type and the provider's own week or round (`REG:5`, `POST:3`), or a
   * tournament id. Each comes with its games' earliest and latest start. The sync matches each
   * code to a Season slot through the league's slot provider mappings; a code no mapping includes
   * is not synced. Empty where the provider names no place (a playoff read by date window).
   */
  providerSlots: ProviderSlotPlay[];
  /**
   * The provider's feed ids of the teams the games it read for the event name, each once (#2907):
   * who plays the Season, as far as these games show. Left out where the read had no games with
   * teams (a golf tournament, a race). The events sync gives a Season team row only to a team a
   * game names (`seasonTeamIdsOfGames`), never to every team the league's list holds.
   */
  teams?: readonly string[];
  /**
   * The event's sessions, where the provider lists them (a Formula 1 weekend's practice,
   * qualifying, sprint and race, #2045). The event plays those of its league's session types as
   * Rounds; the provider lists all it has, and never chooses. Left out where it lists none.
   */
  sessions?: ProviderSession[];
  /**
   * How the event is decided, where the provider names it (#2430): BALLDONTLIE's PGA `format_type`.
   * Left out by a feed that names none; an event of a format its league's provider mapping does
   * not score is neither offered nor released.
   */
  format?: CompetitionFormat;
}

export type SportEventDetail = SportEvent & SportEventDetailParts;

interface SportEventDetailParts {
  participants: ProviderParticipant[];
  /**
   * The event's games as the provider schedules them, for an event whose games the provider lists
   * up front (a game week, #1728); left out where it does not. A synced league's event takes its
   * matches from them (`ProviderGameSlateService`).
   */
  games?: ProviderScheduledGame[];
}

/**
 * One match of an event as its provider schedules it (domain-model-concepts §1 *The sync owns events*, #1728): the provider's games of
 * it, the round it is in, both teams by the provider's external id, and its kickoff.
 */
export interface ProviderScheduledGame {
  /**
   * The provider's games of the match, each with its number (#2007): one for a single game, and
   * a best-of series' games scheduled so far, Game 1 first. The schedule sync maps each to its Game.
   */
  games: ProviderScheduledGameId[];
  /**
   * The place the provider puts the game in (postseason round 3, #2341, #2442), where the feed names
   * one: the match is then in the event's round whose Season slot that place maps to, never a round
   * counted from the games. A game whose place maps none of the event's slots is left out. Absent
   * where the feed names no place (#2442): the match is in the round of the slot a root admin
   * confirmed the game on, else the stored one its two teams hold, never a round worked out.
   */
  slotPlace?: ProviderPlace;
  /**
   * The two teams by the provider's external id, or null while the feed lists the game with its
   * teams still to come (#3252): a final scheduled before its semifinals are played. Never one
   * without the other. A teamless game gives its kickoff to its round's one match, and nothing else.
   */
  teams: ProviderGameTeams | null;
  /** Game 1's kickoff and how precise the feed sent it (#3068): a day only, or a time of day. Null when it sent none. */
  scheduledAt: StartWithPrecision | null;
}

/** A scheduled game's two teams by the provider's external id. */
export interface ProviderGameTeams {
  homeExternalId: string;
  awayExternalId: string;
}

/** A provider's id for one game of a match, with the game's number in it. */
export interface ProviderScheduledGameId {
  providerGameId: string;
  /** 1 for a single game and a series' first; a series' games in the order they are played. */
  gameNumber: number;
  /**
   * A series' later game's own scheduled start, as the feed lists it (#2773): the Game's kickoff.
   * Absent for Game 1, whose start is its match's (`ProviderScheduledGame.scheduledAt`, the one
   * source of Game 1's kickoff), and for a later game the feed lists with no start. Carries how
   * precise the feed sent it (#3068).
   */
  startsAt?: StartWithPrecision;
}

/** Which games' box scores a caller of `getBoxScores` wants (#2026). */
export interface ProviderBoxScoreOptions {
  /** The provider's own code for the league, as `ProviderEventListOptions` has it. */
  providerLeagueCode: string;
  /** The provider's own ids for the games. */
  providerGameIds: readonly string[];
}

/** One player's line in one game's box score (#2026), as the feed sends it. */
export interface ProviderPlayerGameStats {
  /** The provider's own id for the game. */
  providerGameId: string;
  /** The provider's own id for the player. */
  playerExternalId: string;
  /** The player's name as the feed sends it with the line, for a finding about them; null where it sends none. */
  playerName: string | null;
  /**
   * The provider's id for the team the player played for in this game (#2340): it places the line
   * on that team's side when the player's line is first written. Null where the feed names none.
   */
  teamExternalId: string | null;
  /** Each stat the feed sent a value for; a stat it left out or sent empty is not here. */
  stats: ReadonlyArray<{ stat: SportStat; value: number }>;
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

/** One player of a provider league's roster (#2025), as the feed sends them. */
export interface ProviderRosterPlayer {
  /** The provider's own id for the player. */
  externalId: string;
  name: string;
  /** The provider's id for the player's team; null when the feed lists them on no team, or on several with none stated (`teamsUnstated`). */
  teamExternalId: string | null;
  /**
   * True when the feed lists the player on several teams in the Season and does not say which is
   * theirs now (#2777): `teamExternalId` is then null, and the roster sync leaves the player off
   * with a warning naming them. Absent when the feed states the team, or lists none.
   */
  teamsUnstated?: true;
  /** The team's name as the feed sends it with the player, so a finding about an unmapped team names it; null when it sends none. */
  teamName: string | null;
  /** The provider's code for the player's position, mapped to a league position by its provider code rows; null when the feed sends none. */
  positionCode: string | null;
  /**
   * The player's ids at other providers, as this provider's player feed states them in a
   * cross-reference field (#2032): what a provider switch's re-map matches our players by. Read
   * as data, never worked out; omitted by a feed that states none.
   */
  crossReferenceIds?: ReadonlyArray<{ providerCode: ProviderCode; externalId: string }>;
}

export interface ProviderParticipant {
  externalId: string;
  providerId: string;
  sport: Sport;
  name: string;
  firstName?: string;
  lastName?: string;
  nationality?: string;
  /** A team's abbreviation as the feed sends it (KC, LAL); none for a player (#2025). */
  abbreviation?: string;
  /**
   * The participant's status as the feed states it: ACTIVE, or how it went out. Set only from a
   * feed field that says so (#2356); omitted, the field writer keeps the stored status (a root
   * admin's Withdrawn included) and a new row starts ACTIVE.
   */
  status?: SportEventParticipantStatus;
  /**
   * The participant's ranking as the provider's field reports it (#384). When present, an
   * event field load writes it onto the event participant; when absent, the participant keeps
   * the ranking it already has.
   */
  ranking?: number;
  /** The participant's seed in the event, where the provider seeds the field. */
  seed?: number;
  /** Odds to win, valid only for the event the provider quoted them for. */
  odds?: ProviderParticipantOdds;
  /** A team's conference and division as the feed codes them; none where the feed names none (#2052). */
  conference?: ProviderTeamConference;
  metadata: ProviderParticipantMetadata;
}

/**
 * A team's conference, and its division within it, by the provider's own codes exactly as the
 * feed sends them (#2052): BALLDONTLIE's NFL AFC and EAST. The events sync reads them through the
 * league's conference provider mappings into the team's Season row; an adapter never names the
 * league's own conference.
 */
export interface ProviderTeamConference {
  providerCode: string;
  /** Read within the conference: the NFL's EAST names the AFC East only with AFC. */
  divisionProviderCode?: string;
}

/** A participant's odds to win, and the provider's id of the event they were quoted for. */
export interface ProviderParticipantOdds {
  toWin: number;
  eventExternalId: string;
}

/**
 * Provider-specific extras on a participant that an adapter reads while it maps a feed, such
 * as a golfer's competitor id. Nothing stores them.
 */
export interface ProviderParticipantMetadata {
  [key: string]: unknown;
}

