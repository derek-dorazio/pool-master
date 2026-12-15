/**
 * The Provider and ProviderLeague rows this task holds in memory (#2063), for the reads that name
 * a sport league's sync provider. A sport league or event read selects only its provider mapping's
 * `providerLeagueId` and takes the provider league's code, name and correction window, and its
 * provider's code and name, from these rows, rather than reading the provider league and the
 * provider again on every request.
 *
 * The task's `ProviderSettingsStore` is the catalog: it reads every provider row once the app is
 * ready and again every minute, and takes an edit saved on the Providers page at once. A called
 * provider's leagues are reference data a migration adds; a league added through the API to the
 * provider of loaded documents (#3282) is held by the task that added it at once and by the others
 * from their next read. A lookup that misses one fails and tells the store, which reads the rows
 * again (`rereadAfterMiss`), so the lookup after that finds it.
 */
import type { ProviderLeagueSettings, ProviderSettings } from '@poolmaster/shared/domain';

/** A provider league with its provider, as the catalog holds them. */
export interface CatalogProviderLeague {
  provider: Pick<ProviderSettings, 'id' | 'code' | 'name'>;
  league: Pick<ProviderLeagueSettings, 'id' | 'code' | 'name' | 'statCorrectionHours'>;
}

export interface ProviderCatalog {
  findLeague(providerLeagueId: string): CatalogProviderLeague | undefined;
  /**
   * Told of a lookup that missed (#3282): starts reading the rows again, without being waited
   * for, so the same lookup finds a league another task just added once that read has settled.
   */
  rereadAfterMiss(providerLeagueId: string): void;
}

/**
 * Module state, set once per process: the adapters that name a sync provider are built in more than
 * fifty places from a Prisma client alone, and the rows are the same for every one of them in a
 * task, so they read the one catalog rather than each being handed the store. `index.ts` sets it
 * as the app starts; any other entry point that reads sport leagues or events (a script, a test
 * app) must call `setProviderCatalog` first, or those reads throw.
 */
let catalog: ProviderCatalog | undefined;

/** Sets the rows the reads take provider names from: the app's store at startup, a test's own store. */
export function setProviderCatalog(rows: ProviderCatalog): void {
  catalog = rows;
}

/**
 * The provider league with this id and its provider. A mapping naming a provider league the
 * catalog does not hold is an error, never a league read as unsynced.
 */
export function catalogProviderLeague(providerLeagueId: string): CatalogProviderLeague {
  if (catalog === undefined) {
    throw new Error('The provider rows are not loaded: the app sets them before it reads a sport league.');
  }
  const found = catalog.findLeague(providerLeagueId);
  if (found === undefined) {
    // The read fails as it always has: no fallback value, no skipped row. The rows are read again so the next one need not.
    catalog.rereadAfterMiss(providerLeagueId);
    throw new Error(`Provider league ${providerLeagueId} is not among the provider rows this task holds.`);
  }
  return found;
}
