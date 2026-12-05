/**
 * A sport league's sync provider as a narrow read needs it (#1997): the id its selected provider
 * mapping's provider gives its events and that provider's name, or null when the league is not synced.
 * The read selects only the mapping's provider league id; the names come from the provider rows
 * the task holds (#2063).
 */
import type { Prisma } from '@prisma/client';
import { providerSourceIdOf } from '@poolmaster/shared/domain';
import { catalogProviderLeague, type CatalogProviderLeague } from './provider-catalog';

/** Select it beside a sport league's other columns. */
export const SYNC_PROVIDER_SELECT = {
  selectedProviderMapping: { select: { providerLeagueId: true } },
} satisfies Prisma.SportLeagueSelect;

export type SyncProviderRow = Prisma.SportLeagueGetPayload<{ select: typeof SYNC_PROVIDER_SELECT }>;

/** The league's sync provider league with its provider; null when the league is not synced. */
function syncProviderLeagueOf(row: SyncProviderRow): CatalogProviderLeague | null {
  const mapping = row.selectedProviderMapping;
  return mapping === null ? null : catalogProviderLeague(mapping.providerLeagueId);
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
  return syncProviderLeagueOf(row)?.league.statCorrectionHours ?? null;
}

/** That provider's name (#1999), so no reader looks it up by id; null when the league is not synced. */
export function syncProviderNameOf(row: SyncProviderRow): string | null {
  return syncProviderLeagueOf(row)?.provider.name ?? null;
}
