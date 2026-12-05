import { displayString } from '@poolmaster/shared/display-strings';
import type { ChampionshipCalendarResponse, ContestResultSummaryDto } from '@/lib/api';
import { formatNumber, formatPlace } from '@/features/shared/ui';

/** How long a contest stays on League Home's More contests once it is final (#1763), before only My team lists it. */
export const RECENTLY_FINAL_DAYS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The championship years a recently final contest can be in (#2021), from the calendar: every open
 * year, and the newest closed one, which a contest going final in the last few days may have closed.
 */
export function recentlyFinalYears(calendar: ChampionshipCalendarResponse | undefined): number[] {
  const years = calendar?.years ?? [];
  const newestClosed = years.find((row) => row.isClosed);
  return [...years.filter((row) => !row.isClosed), ...(newestClosed ? [newestClosed] : [])].map((row) => row.championshipYear);
}

/**
 * The moment League Home asks for finals since (#1782): the start of the UTC day the window opens
 * on, so the read's address changes once a day rather than every minute; `pickRecentlyFinal`
 * trims the extra hours.
 */
export function recentlyFinalSince(now: Date): string {
  const opens = new Date(now.getTime() - RECENTLY_FINAL_DAYS * DAY_MS);
  // poolmaster-allow-clock-year: the start of a UTC day, not a season
  return new Date(Date.UTC(opens.getUTCFullYear(), opens.getUTCMonth(), opens.getUTCDate())).toISOString();
}

/** The contests that went final in the last few days, newest first. */
export function pickRecentlyFinal(contests: readonly ContestResultSummaryDto[], now: Date): ContestResultSummaryDto[] {
  const since = now.getTime() - RECENTLY_FINAL_DAYS * DAY_MS;
  return contests
    .filter((contest) => Date.parse(contest.completedAt) >= since)
    .sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt));
}

/** A final contest's row line: "Final · you were 5th of 14", or "Final · 14 entries" for a team not in it. */
export function describeRecentlyFinal(contest: Pick<ContestResultSummaryDto, 'rankedEntryCount' | 'squadFinish'>, locale: string): string {
  const finish = contest.squadFinish;
  if (finish) {
    return displayString('page.leagues.recentlyFinalPlace', { place: formatPlace({ position: finish.place, tied: finish.tied }), total: formatNumber(contest.rankedEntryCount, locale) });
  }
  return displayString('page.leagues.recentlyFinalEntries', { count: contest.rankedEntryCount, n: formatNumber(contest.rankedEntryCount, locale) });
}
