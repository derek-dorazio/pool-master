/**
 * A sport league's sync provider as a narrow read needs it (#1997): the id its selected provider
 * mapping's provider gives its events and that provider's name, or null when the league is not synced.
 * The read joins the mapping's provider league and its provider (#3366), so a provider league added
 * after the task started reads the same as one a migration added.
 */
import type { Prisma } from '@prisma/client';
import { providerSourceIdOf } from '@poolmaster/shared/domain';

/** A sport league's selected provider mapping with its provider league and that league's provider. */
export const SELECTED_MAPPING_SELECT = {
  id: true,
  providerLeagueId: true,
  providerLeague: {
    select: { id: true, code: true, name: true, statCorrectionHours: true, provider: { select: { id: true, code: true, name: true } } },
  },
} satisfies Prisma.SportLeagueProviderMappingSelect;

export type SelectedMappingRow = Prisma.SportLeagueProviderMappingGetPayload<{ select: typeof SELECTED_MAPPING_SELECT }>;

/** Select (or include) it beside a sport league's other columns. */
export const SYNC_PROVIDER_SELECT = {
  selectedProviderMapping: { select: SELECTED_MAPPING_SELECT },
} satisfies Prisma.SportLeagueSelect & Prisma.SportLeagueInclude;

export type SyncProviderRow = Prisma.SportLeagueGetPayload<{ select: typeof SYNC_PROVIDER_SELECT }>;

/** The league's sync provider league with its provider; null when the league is not synced. */
function syncProviderLeagueOf(row: SyncProviderRow): SelectedMappingRow['providerLeague'] | null {
  return row.selectedProviderMapping?.providerLeague ?? null;
}

/** The provider id the league's synced events carry; null when the league is not synced. */
export function syncProviderIdOf(row: SyncProviderRow): string | null {
  const synced = syncProviderLeagueOf(row);
  return synced === null ? null : providerSourceIdOf(synced.provider.code);
}

/**
 * How long after a completed event its provider still corrects it, in hours (#2357): the league's
 * provider league's `statCorrectionHours`; null when the league is not synced.
 */
export function syncCorrectionHoursOf(row: SyncProviderRow): number | null {
  return syncProviderLeagueOf(row)?.statCorrectionHours ?? null;
}

/** That provider's name (#1999), so no reader looks it up by id; null when the league is not synced. */
export function syncProviderNameOf(row: SyncProviderRow): string | null {
  return syncProviderLeagueOf(row)?.provider.name ?? null;
}
