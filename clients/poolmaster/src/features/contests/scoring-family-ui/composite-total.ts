/**
 * Composite total's leaderboard (a Clutch Card, #2030, #2054): the picks are players, not the
 * event's teams, so the lineup reads them by the block the API gives each, not the event's scoring
 * family. After the total, a Games column: how many of the covered Games have
 * scored the player so far. A pick's total is its composite points, shown as the API's text for
 * them; null until a covered Game scores the player. Under the name, the player's stat line as the
 * API gives it (#2511): each stat the profile counts, in the profile's order, its summed value and
 * the points it earned, to a tenth. Nothing is sorted, filtered or added up here.
 */

import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import type { LeaderboardKind } from '@poolmaster/contract';
import type { ContestEntryStandingDetailDto } from '@/lib/api';
import type { LeaderboardDetailColumn, LeaderboardPickDetail } from './types';

type LineupPick = Extract<ContestEntryStandingDetailDto['picks'], { kind: typeof LeaderboardKind.ROSTER }>['picks'][number];
type CompositeFigures = NonNullable<LineupPick['composite']>;

/** Stat points to a tenth when there is one: 11.6, 12. */
function statPoints(points: number): string {
  return String(Math.round(points * 10) / 10);
}

/** "2 passing touchdowns (12) · 290 passing yards (11.6)": undefined while no covered Game is played. */
function compositeStatLine(stats: CompositeFigures['stats']): string | undefined {
  if (stats.length === 0) return undefined;
  return stats.map(({ stat, value, points }) => `${String(value)} ${enumLabel('SportStat', stat).toLowerCase()} (${statPoints(points)})`).join(' · ');
}

export function compositeColumns(): LeaderboardDetailColumn[] {
  return [{ key: 'games', label: displayString('page.contests.compositeGames'), testId: 'contest-leaderboard-games-header', width: 'minmax(56px,0.3fr)' }];
}

/** One player's row after its name: the points as the API shows them, the Games column and the stat line. */
export function compositePickDetail(entryId: string, pickId: string, total: string | null, composite: CompositeFigures): LeaderboardPickDetail {
  return {
    total,
    detailCells: [{
      key: 'games',
      testId: `contest-leaderboard-pick-games-${entryId}-${pickId}`,
      text: String(composite.gameCount),
    }],
    statLine: compositeStatLine(composite.stats),
  };
}
