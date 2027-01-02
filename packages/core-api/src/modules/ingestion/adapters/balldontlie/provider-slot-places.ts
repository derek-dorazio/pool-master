/**
 * The one reduction of a BALLDONTLIE game to the place the vendor itself puts it in (league model
 * slice 8, #2005; #2442): its season type and the vendor's own week or round for it, typed, as
 * the sport league's SEASON_PLACE slot provider mappings name it (postseason round 3). The place
 * is the vendor's value as it stands, never PoolMaster's numbering: which slot it is, and whether a
 * place is synced at all, is the mappings' to say. A place no mapping includes (a preseason week,
 * an all-star game's week) is not synced, and the sync raises a finding for it.
 */

import { earliestStart, latestStart, ProviderSeasonType, samePlace, seasonPlace, type ProviderDateSpan, type ProviderPlace, type ProviderSlotPlay, soleItem, type StartWithPrecision, DAY_MS } from '@poolmaster/shared/domain';
import type { z } from 'zod';
import type { BalldontlieClient, BalldontlieQuery, UnreadVendorRow, VendorRows } from './balldontlie-client';
import { fieldsOf, unreadGame } from './vendor-row';
import type { UnreadSlateGame } from '../../core/provider-interface';

/**
 * How a games endpoint is asked for the games of some season types (#2442): the parameter, whether
 * it takes a list, and how the vendor spells each season type in it. Data only, the vendor's own
 * words; which season types are asked for is the league's slot mappings' to say.
 */
export type SeasonTypeRequest =
  | { param: string; list: true; spellings: ReadonlyArray<{ seasonType: ProviderSeasonType; value: string | number }> }
  | { param: string; list: false; spellings: ReadonlyArray<{ seasonType: ProviderSeasonType; value: string | number | boolean }> };

/**
 * One read of a season's games, with the season type it asks for where it asks for just one (a
 * read naming several, or none, names no one season type).
 */
export interface SeasonTypeRead {
  query: BalldontlieQuery;
  seasonType: ProviderSeasonType | null;
}

/**
 * The reads that ask an endpoint for the season types a league's slot mappings name (#2442), never
 * a per-league request. An endpoint with no season-type filter is read once, unfiltered. One with a
 * list parameter is read once for all of them; one taking a single value, once for each. A season
 * type the endpoint has no spelling for is not asked for, and none mapped means no read at all.
 */
export function seasonTypeReads(request: SeasonTypeRequest | undefined, seasonTypes: readonly ProviderSeasonType[]): SeasonTypeRead[] {
  if (request === undefined) return [{ query: {}, seasonType: null }];
  const asked = (spelling: { seasonType: ProviderSeasonType }) => seasonTypes.includes(spelling.seasonType);
  if (request.list) {
    const spelled = request.spellings.filter(asked);
    if (spelled.length === 0) return [];
    return [{ query: { [request.param]: spelled.map((spelling) => spelling.value) }, seasonType: soleItem(spelled)?.seasonType ?? null }];
  }
  return request.spellings.filter(asked).map((spelling) => ({ query: { [request.param]: spelling.value }, seasonType: spelling.seasonType }));
}

/**
 * One row of the games endpoint table (#2182): where a league's games are and which of a game's
 * fields give its place. Data only, the vendor's own words: no league is a branch anywhere.
 */
export interface GamesEndpoint<Row> {
  /** The league's games path, and the schema each of its rows is checked against. */
  path: string;
  schema: z.ZodType<Row>;
  /** The parameter naming the season, and whether the endpoint takes it as a list (`seasons[]`). */
  season: { param: string; list: boolean };
  /** The parameters every read of the season's games sends. */
  query: BalldontlieQuery;
  /** How the endpoint is asked for some season types' games; absent where it takes no such filter. */
  seasonTypeRequest?: SeasonTypeRequest;
  /**
   * The field giving a game's season type and how each of its values is spelled in a code; absent
   * for a league whose games all fall in one season type, `placeSeasonType`.
   */
  seasonType?: { field: keyof Row; spellings: ReadonlyArray<{ value: unknown; seasonType: ProviderSeasonType }> };
  /**
   * The season type of every game's place where no field gives one (`seasonType` absent): the
   * regular season unless the row says otherwise, as college football's weeks numbered on across
   * the whole season do (WHOLE_SEASON, #2165).
   */
  placeSeasonType?: ProviderSeasonType;
  /** The field giving the vendor's own week or round for a game. */
  place: keyof Row;
  /**
   * Where `place` holds an object rather than a number, the field of it that does (the World
   * Cup's `stage.order`, 10h.3a); absent where `place` is the number itself.
   */
  placeField?: string;
  /**
   * The field giving a game's start, an ISO time (#2241): read only for a game no place names, which
   * is kept where its start falls in the event's date windows (a tournament's group match); absent
   * for a league whose games are only read by their places.
   */
  start?: keyof Row;
}

/**
 * A game's place (#2005, #2182, #2442), the one place it is read from a game: its season type and
 * the vendor's week or round, as its league's games endpoint row reads them. Null for a game that
 * names no place, or a season type the row does not spell: no slot's mapping can name it.
 */
export function gamePlaceOf<Row>(endpoint: GamesEndpoint<Row>, game: Row): ProviderPlace | null {
  const field: unknown = game[endpoint.place];
  const place = endpoint.placeField === undefined ? field : placeIn(field, endpoint.placeField);
  if (typeof place !== 'number') return null;
  const spelled = endpoint.seasonType;
  const seasonType = spelled === undefined
    ? endpoint.placeSeasonType ?? ProviderSeasonType.REGULAR_SEASON
    : spelled.spellings.find((spelling) => spelling.value === game[spelled.field])?.seasonType;
  return seasonType === undefined ? null : seasonPlace(seasonType, place);
}

/** The named field of a game's place object, when the place is one. */
function placeIn(field: unknown, name: string): unknown {
  return typeof field === 'object' && field !== null && name in field ? (field as Record<string, unknown>)[name] : undefined;
}

/**
 * The games of a league's season whose place is one of `places` (#2182), and those no place names
 * whose start falls in `span`, the event's date windows (#2241): the season's games read through
 * its endpoint row, each one's place read once and compared whole. With no span, or an endpoint
 * naming no start field, a game no place names is left out. A row that could not be read is one of
 * them unless what it does say puts it elsewhere.
 */
export async function readSlotGames<Row>(
  client: BalldontlieClient,
  endpoint: GamesEndpoint<Row>,
  season: number,
  places: readonly ProviderPlace[],
  seasonTypes: readonly ProviderSeasonType[],
  span: ProviderDateSpan | null,
): Promise<VendorRows<Row>> {
  const { rows, unread } = await readSeasonGames(client, endpoint, season, seasonTypes);
  const isListed = (game: Row) => {
    const place = gamePlaceOf(endpoint, game);
    if (place !== null) return places.some((each) => samePlace(each, place));
    const start = gameStartOf(endpoint, game);
    return span !== null && start !== null && startsInSpan(start, span);
  };
  // An unread row's fields are read as a game's are: each reader below takes a value of any kind.
  const saysNoPlace = (game: Row) => gamePlaceOf(endpoint, game) === null && gameStartOf(endpoint, game) === null;
  return {
    rows: rows.filter(isListed),
    unread: unread.filter(({ raw }) => {
      const game = fieldsOf(raw) as Row;
      return saysNoPlace(game) || isListed(game);
    }),
  };
}

/** A game's start in epoch milliseconds, from its endpoint row's start field; null where the row names none or the game has none. */
export function gameStartOf<Row>(endpoint: GamesEndpoint<Row>, game: Row): number | null {
  if (endpoint.start === undefined) return null;
  const value: unknown = game[endpoint.start];
  const start = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isNaN(start) ? null : start;
}

/** A season's games of the season types its league's slot mappings name, read through its endpoint row (#2442). */
export async function readSeasonGames<Row>(client: BalldontlieClient, endpoint: GamesEndpoint<Row>, season: number, seasonTypes: readonly ProviderSeasonType[]): Promise<VendorRows<Row>> {
  const reads = seasonTypeReads(endpoint.seasonTypeRequest, seasonTypes);
  const pages = await Promise.all(reads.map((read) => client.getAllRows(
    endpoint.path,
    { [endpoint.season.param]: endpoint.season.list ? [season] : season, ...endpoint.query, ...read.query },
    endpoint.schema,
  )));
  return joinedRows(pages);
}

/** Several reads of one list as one. */
export function joinedRows<Row>(reads: readonly VendorRows<Row>[]): VendorRows<Row> {
  return { rows: reads.flatMap(({ rows }) => rows), unread: reads.flatMap(({ unread }) => unread) };
}

/** A season's games that could not be read, each with its place where that much of it reads (#4602). */
export function unreadSlateGames<Row>(endpoint: GamesEndpoint<Row>, unread: readonly UnreadVendorRow[]): UnreadSlateGame[] {
  // A row's fields are read as a game's are: the place reader takes a value of any kind.
  return unread.map((row) => ({ failedRow: unreadGame(row).failedRow, place: gamePlaceOf(endpoint, fieldsOf(row.raw) as Row) }));
}

/** One game as the reduction reads it: its place, and its start as precisely as the feed states it (#3097). */
export interface PlacedGame {
  place: ProviderPlace;
  start: StartWithPrecision;
}

/** The places an event's games are in, each once with its games' earliest and latest start, earliest first. */
export function slotPlaysOf(games: readonly PlacedGame[]): ProviderSlotPlay[] {
  const spans: Array<{ place: ProviderPlace; starts: StartWithPrecision[] }> = [];
  for (const game of games) {
    const { start } = game;
    const span = spans.find((each) => samePlace(each.place, game.place));
    if (span === undefined) spans.push({ place: game.place, starts: [start] });
    else span.starts.push(start);
  }
  return spans
    .map((span) => {
      const first = earliestStart(span.starts);
      const last = latestStart(span.starts);
      return { place: span.place, startsAt: first.at, startsAtPrecision: first.precision, endsAt: last.at, endsAtPrecision: last.precision };
    })
    .sort((left, right) => left.startsAt.getTime() - right.startsAt.getTime());
}

/**
 * The vendor's `postseason` filter, where a league's games endpoint takes one (MLB's, the NHL's):
 * true asks for the postseason's games, false for the regular season's.
 */
export const POSTSEASON_FLAG_REQUEST: SeasonTypeRequest = {
  param: 'postseason',
  list: false,
  spellings: [{ seasonType: ProviderSeasonType.REGULAR_SEASON, value: false }, { seasonType: ProviderSeasonType.POSTSEASON, value: true }],
};

/**
 * How a games endpoint is asked for the games of some days (#2142, 26.4): a first and a last day
 * (`RANGE`), or each day listed (`DATES`). Data only, the vendor's own parameter names.
 */
export type DateSpanRequest =
  | { kind: 'RANGE'; start: string; end: string }
  | { kind: 'DATES'; param: string };

/** The vendor's `start_date` and `end_date`, where a league's games endpoint takes a range of days. */
export const START_END_DATE_REQUEST: DateSpanRequest = { kind: 'RANGE', start: 'start_date', end: 'end_date' };


/** A moment's calendar day, as the vendor's date parameters take it (UTC). */
export function calendarDate(moment: Date): string {
  return moment.toISOString().slice(0, 10);
}

/**
 * The query asking an endpoint for a span's days: every calendar day (UTC) the span touches, from
 * its start to the moment before its end. The days can hold games just outside the span, so the
 * reader keeps only games that start in it.
 */
export function dateSpanQuery(request: DateSpanRequest, span: ProviderDateSpan): BalldontlieQuery {
  const first = calendarDate(span.startsAt);
  const last = calendarDate(new Date(span.endsAt.getTime() - 1));
  if (request.kind === 'RANGE') return { [request.start]: first, [request.end]: last };
  const days: string[] = [];
  for (let day = Date.parse(first); day <= Date.parse(last); day += DAY_MS) days.push(calendarDate(new Date(day)));
  return { [request.param]: days };
}

/** Whether a start, in epoch milliseconds, falls in a span (its start inclusive, its end exclusive). */
export function startsInSpan(start: number, span: ProviderDateSpan): boolean {
  return start >= span.startsAt.getTime() && start < span.endsAt.getTime();
}
