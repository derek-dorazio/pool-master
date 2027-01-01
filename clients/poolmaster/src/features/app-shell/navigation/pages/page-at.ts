import { matchRoutes, type Params } from 'react-router';
import { PAGES, type PageKey } from './registry';

/** Every page's address as a route of its own, for the router's matcher. */
const ADDRESSES = (Object.keys(PAGES) as PageKey[]).map((key) => ({ id: key, path: PAGES[key].path }));
const KEYS = new Set<string>(Object.keys(PAGES));
const isPageKey = (id: string | undefined): id is PageKey => id !== undefined && KEYS.has(id);

/**
 * The page an address is, and the params its address names; null where it is no page's. Matched
 * with the router's own matcher and ranking, against the same rows the router is built from, so
 * the two cannot disagree: `contests/new` is Create contest, not the contest whose id is "new".
 */
export function pageAt(pathname: string): { page: PageKey; params: Params } | null {
  const match = matchRoutes(ADDRESSES, pathname)?.at(-1);
  return match !== undefined && isPageKey(match.route.id) ? { page: match.route.id, params: match.params } : null;
}
