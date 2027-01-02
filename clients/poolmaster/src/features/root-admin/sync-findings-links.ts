import { ProviderSyncFindingStatus, type ProviderSyncFindingSeverity } from '@poolmaster/contract';
import { encodeGridState } from '@/features/shared/ui';
import { FINDINGS_PATH } from './manage-navigation';

/** The Findings grid's link parameter, which the Sports page's Findings links fill with a sport league. */
export const FINDINGS_GRID_KEY = 'findings';

/** The grid's id for the Sport league column, which the same links filter on. */
export const FINDINGS_LEAGUE_COLUMN = 'sportLeague';

/**
 * The Open tab's link parameter for its view (#3308): absent, it shows what needs an action;
 * `FINDINGS_SHOW_ALL`, everything, the information-only findings too.
 */
export const FINDINGS_SHOW_PARAM = 'show';
export const FINDINGS_SHOW_ALL = 'all';

/**
 * Findings filtered to one sport league's OPEN findings of one severity (#1999): where the Sports
 * page's Findings chip sends each of its counts. The grid's own column filters, in its link, over
 * everything, so an information-only count lands on its rows too (#3308).
 */
export function buildLeagueOpenFindingsPath(sportLeagueId: string, severity: ProviderSyncFindingSeverity): string {
  const state = encodeGridState({
    sorting: [],
    filters: [
      { id: 'severity', value: { kind: 'enum', values: [severity], match: 'any' } },
      { id: FINDINGS_LEAGUE_COLUMN, value: { kind: 'enum', values: [sportLeagueId], match: 'any' } },
      { id: 'status', value: { kind: 'enum', values: [ProviderSyncFindingStatus.OPEN], match: 'any' } },
    ],
  });
  return `${FINDINGS_PATH}?${new URLSearchParams({ [FINDINGS_SHOW_PARAM]: FINDINGS_SHOW_ALL, [FINDINGS_GRID_KEY]: state }).toString()}`;
}

/**
 * Findings showing one sport league's that need an action now (#3409), its view when the address
 * names none: where a Season slot's count, which is of those alone, leads.
 */
export function buildLeagueNeedsActionFindingsPath(sportLeagueId: string): string {
  const state = encodeGridState({ sorting: [], filters: [{ id: FINDINGS_LEAGUE_COLUMN, value: { kind: 'enum', values: [sportLeagueId], match: 'any' } }] });
  return `${FINDINGS_PATH}?${new URLSearchParams({ [FINDINGS_GRID_KEY]: state }).toString()}`;
}
