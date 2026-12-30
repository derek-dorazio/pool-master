import type { QueryClient } from '@tanstack/react-query';
import {
  getLeagueByCodeQueryKey,
  getLeagueQueryKey,
  listLeaguesQueryKey,
  type LeagueContextResponse,
  type LeagueDto,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';

/**
 * #202 — the two league caches and their shapes. Neither holds a bare league:
 *
 * - the leagues list read holds the list plus the viewer's own memberships among them, and the
 *   API's lists of which leagues they run and which each screen offers (A8's one set-shaped
 *   exception; #2962, #3169);
 * - the league-context read (by code or by id) holds the league plus the viewer's edges in it.
 *
 * So a write that answers with the league alone fills neither: `leagueReads` names what it makes
 * stale, and each is read again (#3613). Only an answer that is a whole league context is written
 * to a cache, by league creation and by the context read itself.
 */

/**
 * Write a league context to BOTH of its addresses (#215).
 *
 * The by-code and by-id league-context reads hold the
 * same `LeagueContextResponse`, so whichever one a page reads, the other is written from it or
 * they drift. League creation, whose 201 is a league context too, fills both from its own write.
 */
export function seedLeagueContext(
  queryClient: QueryClient,
  context: LeagueContextResponse,
) {
  queryClient.setQueryData(getLeagueByCodeQueryKey({ path: { leagueCode: context.league.leagueCode } }), context);
  queryClient.setQueryData(getLeagueQueryKey({ path: { id: context.league.id } }), context);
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

/**
 * Every read that shows a league's own row: its context at both addresses, and the viewer's
 * leagues list. What a write that answers with the changed league makes stale.
 */
export function leagueReads(league: LeagueDto) {
  return [
    ...leagueContextReads(league.leagueCode),
    readsOf(getLeagueQueryKey, { path: { id: league.id } }),
    listLeaguesQueryKey(),
  ];
}
