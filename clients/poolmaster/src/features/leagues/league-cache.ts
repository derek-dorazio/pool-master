import type { QueryClient } from '@tanstack/react-query';
import {
  getLeagueByCodeQueryKey,
  getLeagueQueryKey,
  listLeaguesQueryKey,
  type LeagueContextResponse,
  type LeagueDto,
  type LeagueListResponse,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';

/**
 * #202 — the two league caches and their shapes.
 *
 * `toLeagueSummary()` is gone. It hand-projected `LeagueDetailDto` down to `LeagueSummaryDto`,
 * field by field, in the client — the shadow-projection problem replicated on this side of the
 * wire, and cited in access rule A8 as evidence the two DTOs were one. With `LeagueDto` it is
 * the identity function, so a league written to one cache can be written to the other without a
 * conversion that could silently drop a field.
 *
 * What did change is that neither cache holds a bare league any more, because neither read
 * returns one:
 *
 * - the leagues list read holds `{ leagues, memberships, commissionerLeagueIds, ... }` — the list
 *   plus the viewer's own memberships among them, and the API's lists of which leagues they run
 *   and which each screen offers (A8's one set-shaped exception; #2962, #3169). A cache write
 *   never works those lists out: it only replaces a league already listed, or drops one.
 * - the league-context read (by code or by id) holds the league-context response — the league plus
 *   the viewer's edges in it.
 *
 * So writing a changed league into either cache replaces only its league part. The viewer's
 * edges are not ours to invent here, and a commissioner renaming their league does not change
 * their membership in it.
 */
export type LeagueListCache = LeagueListResponse;

/** The list with a listed league's row replaced; a league the list does not hold waits for its next read. */
export function upsertLeague(
  cache: LeagueListCache | undefined,
  nextLeague: LeagueDto,
): LeagueListCache | undefined {
  if (!cache) return undefined;

  const existingIndex = cache.leagues.findIndex((league) => league.id === nextLeague.id);
  if (existingIndex === -1) return cache;

  const nextLeagues = [...cache.leagues];
  nextLeagues[existingIndex] = nextLeague;
  return { ...cache, leagues: nextLeagues };
}

export function removeLeague(
  cache: LeagueListCache | undefined,
  leagueId: string,
): LeagueListCache | undefined {
  if (!cache) return undefined;

  const others = (ids: readonly string[]) => ids.filter((id) => id !== leagueId);
  return {
    ...cache,
    leagues: cache.leagues.filter((league) => league.id !== leagueId),
    memberships: cache.memberships.filter((membership) => membership.leagueId !== leagueId),
    commissionerLeagueIds: others(cache.commissionerLeagueIds),
    offeredLeagueIds: others(cache.offeredLeagueIds),
    runningLeagueIds: others(cache.runningLeagueIds),
  };
}

/**
 * Write a league context to BOTH of its addresses (#215).
 *
 * The by-code and by-id league-context reads hold the
 * same `LeagueContextResponse`, so anything that obtains one writes both or they drift. Two
 * callers now: the context read itself, and league creation, whose 201 carries the context
 * because creating a league also creates the creator's membership in it.
 */
export function seedLeagueContext(
  queryClient: QueryClient,
  context: LeagueContextResponse,
) {
  queryClient.setQueryData(getLeagueByCodeQueryKey({ path: { leagueCode: context.league.leagueCode } }), context);
  queryClient.setQueryData(getLeagueQueryKey({ path: { id: context.league.id } }), context);
}

export function syncLeagueCaches(queryClient: QueryClient, league: LeagueDto) {
  queryClient.setQueryData<LeagueListCache>(listLeaguesQueryKey(), (current) => upsertLeague(current, league));
  queryClient.setQueryData<LeagueContextResponse>(
    getLeagueByCodeQueryKey({ path: { leagueCode: league.leagueCode } }),
    (current) => (current ? { ...current, league } : undefined),
  );
}

/**
 * The context read of every league, for a write whose request names its league by id alone. It
 * is wide because the context read is keyed by league code, which neither that request nor its
 * answer carries; only the league on screen reads again. Not a pattern for a page that shows
 * several leagues at once: there the answer must carry the code.
 */
export function leagueContextReadsOfEveryLeague() {
  return [readsOf(getLeagueByCodeQueryKey)];
}

/**
 * A league's context read, by its code: what a write to the league's settings, plan, members or
 * teams makes stale (the league context carries its counts and the viewer's own role).
 */
export function leagueContextReads(leagueCode: string) {
  return [readsOf(getLeagueByCodeQueryKey, { path: { leagueCode } })];
}
