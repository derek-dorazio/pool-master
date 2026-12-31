import { matchPath, type Params } from 'react-router';
import type { NavigationItem, NavigationRow, NavigationWayBack } from '@/features/shared/ui';

/**
 * A param of the address, read by a map's `to` or `read`. The pattern that matched names it, so a
 * map that asks for one no pattern of its page names is a mistake in the map, said out loud here.
 */
export function routeParam(params: Params, name: string): string {
  const value = params[name];
  if (value === undefined) throw new Error(`The navigation map read the route param "${name}", which the matched pattern does not name.`);
  return value;
}

/** A route pattern as the router writes it. `end` holds it to that page alone; without it the pages under it match too. */
export type RoutePattern = { path: string; end?: boolean };

/**
 * One place in a mode's navigation. `label`, `to`, `shown` and `count` are pure functions of the
 * route's params and the mode's facts. `shown` reads a fact the API gives, never a role.
 */
export type MapItem<Facts> = {
  /** Unique within its row. */
  id: string;
  testId: string;
  label: (facts: Facts) => string;
  to: (params: Params, facts: Facts) => string;
  /** The pages that keep the item lit. Where two items of a row match, the longer match wins. */
  under: readonly RoutePattern[];
  shown?: (facts: Facts) => boolean;
  /** A number the API gives for what the item opens, and what it counts. */
  count?: (facts: Facts) => NavigationItem['count'];
  /** The item's own pages, drawn as the second row while it is chosen. Level 1 items only. */
  second?: { label: string; items: readonly MapItem<Facts>[] };
};

/** What a record's read is made with: generated query options, so the shell shares the page's cache entry. */
export type RecordRead = { queryKey: readonly unknown[] };

/** How a record's read stands: its answer once it has one, and whether it failed. */
export type RecordReadState<Answer = unknown> = { answer: Answer | undefined; failed: boolean };

/**
 * A record page (a contest, a team, an event): its way back to its list comes first in the second
 * row, then the record's own views. A record whose list depends on the record itself names one
 * read, by generated query options built from the route's params; the shell makes it, and no page
 * hands a fact up. `wayBack` may answer null while that read is out, so it never points somewhere
 * else; the row keeps its place meanwhile, and a read that failed still gets a way back.
 */
export type MapRecord<Facts> = {
  /** The level 1 item the page keeps lit. */
  under: string;
  page: RoutePattern;
  read?: (params: Params) => RecordRead;
  wayBack: (params: Params, facts: Facts, read: RecordReadState) => Omit<NavigationWayBack, 'testId'> | null;
  /** The second row's name for a screen reader. */
  label: string;
  views: readonly MapItem<Facts>[];
};

/** Declares a record whose way back reads the record: `read` and `wayBack` agree on the answer's type here, once. */
export function recordWithRead<Facts, Answer>(record: Omit<MapRecord<Facts>, 'read' | 'wayBack'> & {
  read: (params: Params) => RecordRead & { queryFn?: (...args: never[]) => Answer | Promise<Answer> };
  wayBack: (params: Params, facts: Facts, read: RecordReadState<Answer>) => Omit<NavigationWayBack, 'testId'> | null;
}): MapRecord<Facts> {
  // The shell hands `wayBack` the answer of the read this same record names.
  return { ...record, wayBack: (params, facts, read) => record.wayBack(params, facts, read as RecordReadState<Answer>) };
}

/** One mode's navigation, declared once: the bar's items, each one's second row, and the record pages. */
export type NavigationMap<Facts> = {
  /** The pattern every page of the mode sits under. */
  root: string;
  /** The landmark's name. */
  label: (facts: Facts) => string;
  items: readonly MapItem<Facts>[];
  records: readonly MapRecord<Facts>[];
};

/** How much of the address a pattern matched, and how many of the pattern's segments are fixed words rather than params. */
type Match = { length: number; fixed: number; params: Params };

/** Whether `a` is the closer match: more of the address, then, as the router ranks two routes, the pattern with more fixed words. */
const isCloser = (a: Match, b: Match) => a.length > b.length || (a.length === b.length && a.fixed > b.fixed);

/** The closest match of `patterns` to the address, with the params it read; null when none matches. */
function longestMatch(pathname: string, patterns: readonly RoutePattern[]): Match | null {
  let best: Match | null = null;
  for (const pattern of patterns) {
    const match = matchPath({ path: pattern.path, end: pattern.end ?? false }, pathname);
    if (!match) continue;
    const fixed = pattern.path.split('/').filter((segment) => segment !== '' && !segment.startsWith(':')).length;
    const found = { length: match.pathnameBase.length, fixed, params: match.params };
    if (best === null || isCloser(found, best)) best = found;
  }
  return best;
}

/** The item of a row the page sits under, and the params its pattern read. */
function chosenOf<Facts>(pathname: string, items: readonly MapItem<Facts>[]): ({ item: MapItem<Facts> } & Match) | null {
  let best: ({ item: MapItem<Facts> } & Match) | null = null;
  for (const item of items) {
    const match = longestMatch(pathname, item.under);
    if (match && (best === null || isCloser(match, best))) best = { item, ...match };
  }
  return best;
}

/**
 * The record page the address is, the deepest where two match. A page a bar item names in fixed
 * words is that item's and no record's, as the router ranks them: `contests/new` is Create contest,
 * not the contest whose id is "new".
 */
export function recordAt<Facts>(map: NavigationMap<Facts>, pathname: string): { record: MapRecord<Facts>; params: Params } | null {
  let best: ({ record: MapRecord<Facts> } & Match) | null = null;
  for (const record of map.records) {
    const match = longestMatch(pathname, [record.page]);
    if (match && (best === null || isCloser(match, best))) best = { record, ...match };
  }
  if (best === null) return null;
  const item = chosenOf(pathname, map.items);
  return item !== null && isCloser(item, best) ? null : best;
}

/** An address as a page's own: its path, with no query and no closing slash. */
const addressOf = (to: string) => (to.split(/[?#]/)[0] ?? '').replace(/\/+$/, '');

/** What the bar is given for one address: its rows, the chosen item of each, and the way back. */
export type ResolvedNavigation = {
  label: string;
  items: NavigationItem[];
  current: string | null;
  beneath?: boolean;
  second?: NavigationRow & { wayBack?: NavigationWayBack };
};

/**
 * The one place an address is matched against a mode's map, with the router's own matcher. Null
 * when the address is not in the mode. `recordRead` is how the read the address's record names
 * stands (no answer and not failed where it names none).
 */
export function resolveNavigation<Facts>(map: NavigationMap<Facts>, pathname: string, facts: Facts, recordRead: RecordReadState): ResolvedNavigation | null {
  const root = matchPath({ path: map.root, end: false }, pathname);
  if (!root) return null;
  const shown = (items: readonly MapItem<Facts>[]) => items.filter((item) => item.shown?.(facts) ?? true);
  const levelOne = shown(map.items);
  const record = recordAt(map, pathname);
  const chosen = record ? null : chosenOf(pathname, levelOne);
  const levelTwo = record ? shown(record.record.views) : shown(chosen?.item.second?.items ?? []);
  const chosenTwo = chosenOf(pathname, levelTwo);
  // Every pattern that matched read its own part of the address: the league, a year, a record's id.
  const params: Params = { ...root.params, ...chosen?.params, ...record?.params, ...chosenTwo?.params };
  const draw = (item: MapItem<Facts>): NavigationItem => ({
    id: item.id,
    label: item.label(facts),
    testId: item.testId,
    to: item.to(params, facts),
    ...(item.count?.(facts) === undefined ? {} : { count: item.count(facts) }),
  });
  // An item is the page only at its own address; a page under it (Create contest under Contests) is its part.
  const isBeneath = (item: MapItem<Facts> | undefined) => item !== undefined && addressOf(item.to(params, facts)) !== addressOf(pathname);
  const resolved: ResolvedNavigation = {
    label: map.label(facts),
    items: levelOne.map(draw),
    current: record ? record.record.under : chosen?.item.id ?? null,
    ...(isBeneath(chosen?.item) ? { beneath: true } : {}),
  };
  const beneathTwo = isBeneath(chosenTwo?.item) ? { beneath: true } : {};
  if (record) {
    const wayBack = record.record.wayBack(params, facts, recordRead);
    return {
      ...resolved,
      second: {
        label: record.record.label,
        items: levelTwo.map(draw),
        current: chosenTwo?.item.id ?? null,
        ...beneathTwo,
        ...(wayBack === null ? {} : { wayBack: { ...wayBack, testId: 'navigation-way-back' } }),
      },
    };
  }
  const second = chosen?.item.second;
  return second === undefined || levelTwo.length === 0
    ? resolved
    : { ...resolved, second: { label: second.label, items: levelTwo.map(draw), current: chosenTwo?.item.id ?? null, ...beneathTwo } };
}
