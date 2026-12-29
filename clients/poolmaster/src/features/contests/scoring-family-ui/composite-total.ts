/**
 * Composite total's leaderboard (a Clutch Card, #2030, #2054): the picks are players, not the
 * event's teams, so the board reads them by the contest's scoring definition rather than the
 * event's scoring family. After the total, a Games column: how many of the covered Games have
 * scored the player so far. A pick's total is its composite points, shown as the API's text for
 * them; null until a covered Game scores the player. Under the name, while the Stats switch is on, the player's stat line as the
 * API gives it (#2511): each stat the profile counts, in the profile's order, its summed value and
 * the points it earned, to a tenth. Nothing is sorted, filtered or added up here.
 */

import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import type { ScoredContestEntryPickDto } from '@/lib/api';
import type { LeaderboardDetailColumn, LeaderboardPickDetail, ScoringFamilyUi } from './types';

type CompositeStat = NonNullable<ScoredContestEntryPickDto['composite']>['stats'][number];

/** Stat points to a tenth when there is one: 11.6, 12. */
function statPoints(points: number): string {
  return String(Math.round(points * 10) / 10);
}

/** "2 passing touchdowns (12) · 290 passing yards (11.6)": undefined while no covered Game is played. */
function compositeStatLine(stats: readonly CompositeStat[]): string | undefined {
  if (stats.length === 0) return undefined;
  return stats.map(({ stat, value, points }) => `${String(value)} ${enumLabel('SportStat', stat).toLowerCase()} (${statPoints(points)})`).join(' · ');
}

/** A scored player's figures, wherever its pick is shown: a board's row or an entry opened alone. */
type CompositeFigures = { gameCount: number; stats: readonly CompositeStat[] };

export function compositeColumns(): LeaderboardDetailColumn[] {
  return [{ key: 'games', label: displayString('page.contests.compositeGames'), testId: 'contest-leaderboard-games-header', width: 'minmax(56px,0.3fr)' }];
}

/** One player's row after its name: the points as the API shows them, the Games column and the stat line. */
export function compositePickDetail(entryId: string, pickId: string, total: string | null, composite: CompositeFigures | null): LeaderboardPickDetail {
  return {
    total,
    detailCells: [{
      key: 'games',
      testId: `contest-leaderboard-pick-games-${entryId}-${pickId}`,
      text: composite ? String(composite.gameCount) : null,
    }],
    statLine: composite ? compositeStatLine(composite.stats) : undefined,
  };
}

export const compositeTotalUi: ScoringFamilyUi = {
  leaderboard() {
    return {
      detailColumns: compositeColumns(),
      footnote: null,
      pickDetail: (entryId, pick) => compositePickDetail(entryId, pick.pickId, pick.composite?.pointsText ?? null, pick.composite),
    };
  },
};
