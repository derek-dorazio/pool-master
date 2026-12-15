import type { DataGridOption } from '@/features/shared/ui';

/**
 * The sport leagues a list names, once each, by name: a Sport league column's filter options and
 * sort order (Findings' Open and Starting soon tabs). The column holds the league's id, so two
 * leagues of one name stay apart.
 */
export function sportLeagueFilterOptions(leagues: Iterable<{ id: string; name: string }>): DataGridOption[] {
  const names = new Map([...leagues].map((league) => [league.id, league.name]));
  return [...names].map(([value, label]) => ({ value, label })).sort((left, right) => left.label.localeCompare(right.label));
}
