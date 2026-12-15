import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestResultSummaryDto } from '@/lib/api';
import { formatNumber, formatPlace } from '@/features/shared/ui';

/** A final contest's row line: "Final · you were 5th of 14", or "Final · 14 entries" for a team not in it. */
export function describeRecentlyFinal(contest: Pick<ContestResultSummaryDto, 'rankedEntryCount' | 'squadFinish'>, locale: string): string {
  const finish = contest.squadFinish;
  if (finish) {
    return displayString('page.leagues.recentlyFinalPlace', { place: formatPlace({ position: finish.place, tied: finish.tied }), total: formatNumber(contest.rankedEntryCount, locale) });
  }
  return displayString('page.leagues.recentlyFinalEntries', { count: contest.rankedEntryCount, n: formatNumber(contest.rankedEntryCount, locale) });
}
