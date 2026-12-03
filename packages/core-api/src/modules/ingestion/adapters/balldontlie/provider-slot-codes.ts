/**
 * The one reduction of a BALLDONTLIE game to the place the vendor itself puts it in (league model
 * slice 8, #2005): its season type and the vendor's own week or round for it, as the code the
 * sport league's slot provider mappings name (`REG:5`, `POST:3`). The code is the vendor's value
 * as it stands, never PoolMaster's numbering: which slot it is, and whether a code is synced at
 * all, is the mappings' to say. A code no mapping includes (a preseason week, an all-star game's
 * week) is not synced, and the sync raises a finding for it.
 */

import type { ProviderSlotPlay } from '@poolmaster/shared/domain';
import type { z } from 'zod';
import type { BalldontlieClient, BalldontliePage, BalldontlieQuery } from './balldontlie-client';

/**
 * The vendor's season types a game's code starts with. A play-in (#2369) is a season type of its
 * own at the vendor (`playin`), whose games name no week or round: its code is the type alone.
 */
export const ProviderSeasonType = {
  REGULAR_SEASON: 'REG',
  POSTSEASON: 'POST',
  PLAY_IN: 'PLAYIN',
} as const;
export type ProviderSeasonType = (typeof ProviderSeasonType)[keyof typeof ProviderSeasonType];

/** A game's code: its season type and the vendor's week or round for it, or the type alone for a game the vendor places by type only. */
export function providerSlotCode(seasonType: ProviderSeasonType, place?: number): string {
  return place === undefined ? seasonType : `${seasonType}:${String(place)}`;
}

/**
 * One row of the games endpoint table (#2182): where a league's games are and which of a game's
 * fields give its code. Data only, the vendor's own words: no league is a branch anywhere.
 */
export interface GamesEndpoint<Row> {
  /** The league's games path, and the schema its pages are checked against. */
  path: string;
  schema: z.ZodType<BalldontliePage<Row>>;
  /** The parameter naming the season, and whether the endpoint takes it as a list (`seasons[]`). */
  season: { param: string; list: boolean };
  /** The parameters every read of the season's games sends. */
  query: BalldontlieQuery;
  /**
   * The field giving a game's season type and how each of its values is spelled in a code; absent
   * for a league whose games are all regular season.
   */
  seasonType?: { field: keyof Row; spellings: ReadonlyArray<{ value: unknown; seasonType: ProviderSeasonType }> };
  /** The field giving the vendor's own week or round for a game. */
  place: keyof Row;
  /**
   * Where `place` holds an object rather than a number, the field of it that does (the World
   * Cup's `stage.order`, 10h.3a); absent where `place` is the number itself.
   */
  placeField?: string;
}

/**
 * A game's code (#2005, #2182), the one place a code is built from a game: its season type and its
 * place, as its league's games endpoint row reads them. Null for a game that names no place, or a
 * season type the row does not spell: no slot's mapping can name it.
 */
export function gameSlotCodeOf<Row>(endpoint: GamesEndpoint<Row>, game: Row): string | null {
  const field: unknown = game[endpoint.place];
  const place = endpoint.placeField === undefined ? field : placeIn(field, endpoint.placeField);
  if (typeof place !== 'number') return null;
  const spelled = endpoint.seasonType;
  const seasonType = spelled === undefined
    ? ProviderSeasonType.REGULAR_SEASON
    : spelled.spellings.find((spelling) => spelling.value === game[spelled.field])?.seasonType;
  return seasonType === undefined ? null : providerSlotCode(seasonType, place);
}

/** The named field of a game's place object, when the place is one. */
function placeIn(field: unknown, name: string): unknown {
  return typeof field === 'object' && field !== null && name in field ? (field as Record<string, unknown>)[name] : undefined;
}

/**
 * The games of a league's season whose code is one of `codes` (#2182): the season's games read
 * through its endpoint row, each one's code built once and compared whole, never taken apart.
 */
export async function readSlotGames<Row>(client: BalldontlieClient, endpoint: GamesEndpoint<Row>, season: number, codes: ReadonlySet<string>): Promise<Row[]> {
  const games = await client.getAllPages(endpoint.path, { ...endpoint.query, [endpoint.season.param]: endpoint.season.list ? [season] : season }, endpoint.schema);
  return games.filter((game) => {
    const code = gameSlotCodeOf(endpoint, game);
    return code !== null && codes.has(code);
  });
}

/** One game as the reduction reads it: its code and its start, in epoch milliseconds. */
export interface CodedGame {
  code: string;
  start: number;
  /** The provider's own name for the games at its place (NFL Week 5), where the reduction names them. */
  name?: string;
}

/** The places an event's games are in, each once with its games' earliest and latest start, earliest first. */
export function slotPlaysOf(games: readonly CodedGame[]): ProviderSlotPlay[] {
  const byCode = new Map<string, { first: number; last: number; name?: string }>();
  for (const game of games) {
    const span = byCode.get(game.code);
    byCode.set(game.code, span === undefined
      ? { first: game.start, last: game.start, ...(game.name !== undefined && { name: game.name }) }
      : { ...span, first: Math.min(span.first, game.start), last: Math.max(span.last, game.start) });
  }
  return [...byCode]
    .map(([code, span]) => ({ code, startsAt: new Date(span.first), endsAt: new Date(span.last), ...(span.name !== undefined && { name: span.name }) }))
    .sort((left, right) => left.startsAt.getTime() - right.startsAt.getTime());
}
