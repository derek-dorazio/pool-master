import { calendarDayIn, soleItem } from '@poolmaster/shared/domain';
import type { RemapGame } from '@poolmaster/shared/db';
import type { ProviderSeasonGame } from '../core/provider-interface';

/**
 * A Game with no candidate or more than one, and how many it had; or whose one candidate is
 * another of our Games' one too (`shared`), so neither can be told apart from the other.
 */
export interface RemapGameUnmatched {
  game: RemapGame;
  candidates: number;
  shared: boolean;
}

export interface RemapGameMatches {
  matched: Array<{ game: RemapGame; feed: ProviderSeasonGame }>;
  unmatched: RemapGameUnmatched[];
}

/**
 * Matches our Games to the new provider's by their two teams and the day they are played in the
 * league's time zone (Derek 2026-11-24, #2032): the teams through their provider ids, never their
 * names, and never by game number or order. Exactly one candidate matches; none or two (a
 * doubleheader) leaves the Game unmatched for a root admin.
 */
export function matchRemapGames(ours: readonly RemapGame[], feed: readonly ProviderSeasonGame[], timeZone: string): RemapGameMatches {
  const keyOf = (teams: readonly [string, string], day: number) => JSON.stringify([[...teams].sort(), day]);
  const candidatesByKey = new Map<string, ProviderSeasonGame[]>();
  for (const game of feed) {
    const key = keyOf(game.teams, calendarDayIn(game.start.at, timeZone));
    candidatesByKey.set(key, [...(candidatesByKey.get(key) ?? []), game]);
  }
  const result: RemapGameMatches = { matched: [], unmatched: [] };
  const single: Array<{ game: RemapGame; feed: ProviderSeasonGame }> = [];
  for (const game of ours) {
    const candidates = game.teamExternalIds === null || game.scheduledDate === null
      ? []
      : candidatesByKey.get(keyOf(game.teamExternalIds, calendarDayIn(game.scheduledDate, timeZone))) ?? [];
    const feed = soleItem(candidates);
    if (feed !== undefined) single.push({ game, feed });
    else result.unmatched.push({ game, candidates: candidates.length, shared: false });
  }
  const claims = new Map<string, number>();
  for (const pair of single) claims.set(pair.feed.providerGameId, (claims.get(pair.feed.providerGameId) ?? 0) + 1);
  for (const pair of single) {
    if (claims.get(pair.feed.providerGameId) === 1) result.matched.push(pair);
    else result.unmatched.push({ game: pair.game, candidates: 1, shared: true });
  }
  return result;
}
