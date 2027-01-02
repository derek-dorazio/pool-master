import type { FindingsListResponse, ProviderSyncFindingDto } from '@poolmaster/shared/dto';

/** Every sync finding the Findings list answered, those it groups into one row of overrides included, in the list's order. */
export function syncFindingsIn({ rows }: FindingsListResponse): ProviderSyncFindingDto[] {
  return rows.flatMap((row) => (row.finding === null ? row.overrideRow?.findings ?? [] : [row.finding]));
}
