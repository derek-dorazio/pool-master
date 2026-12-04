import { calendarDayIn } from '@poolmaster/shared/domain';
import type { ProviderSeasonGame } from '../core/provider-interface';

/** One of our Games a re-map looks for at the new provider (#2032). */
export interface RemapGame {
  sportEventRoundMatchGameId: string;
  sportEventId: string;
  /** The current provider's id for it, which a finding about it names. */
  currentExternalId: string;
  scheduledDate: Date | null;
  /** Its two teams' ids at the new provider; null when either has none (its mapping finding says so). */
  teamExternalIds: readonly [string, string] | null;
}

export interface RemapGameMatches {
  matched: Array<{ game: RemapGame; feed: ProviderSeasonGame }>;
  /** Each Game with no candidate or more than one, and how many it had. */
  unmatched: Array<{ game: RemapGame; candidates: number }>;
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
    const key = keyOf(game.teams, calendarDayIn(game.startsAt, timeZone));
    candidatesByKey.set(key, [...(candidatesByKey.get(key) ?? []), game]);
  }
  const result: RemapGameMatches = { matched: [], unmatched: [] };
  for (const game of ours) {
    const candidates = game.teamExternalIds === null || game.scheduledDate === null
      ? []
      : candidatesByKey.get(keyOf(game.teamExternalIds, calendarDayIn(game.scheduledDate, timeZone))) ?? [];
    if (candidates.length === 1) result.matched.push({ game, feed: candidates[0] });
    else result.unmatched.push({ game, candidates: candidates.length });
  }
  return result;
}
