import { enumLabel } from '@poolmaster/contract/display-strings';
import type { ProviderSyncKind } from '@poolmaster/contract';
import type { SportLeagueOverviewDto } from '@/lib/api';
import { plural } from '@/lib/plural';

export type SportLeagueIssue = SportLeagueOverviewDto['issues'][number];

/** A sync failure's line, the sync named in domain words (rules/ux-rules.md §12 item 14): "Field sync failed". */
export function syncFailedText(kind: ProviderSyncKind): string {
  return `${enumLabel('ProviderSyncKind', kind)} sync failed`;
}

/** The header's line: how many sports, and how many of their leagues are on; the grid counts the leagues. */
export function sportsCountLine(overviews: readonly SportLeagueOverviewDto[]): string {
  const sports = new Set(overviews.map((overview) => overview.sport)).size;
  const on = overviews.filter((overview) => overview.isActive).length;
  return `${plural(sports, 'sport')} · ${plural(on, 'sport league')} on`;
}

