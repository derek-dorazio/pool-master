/**
 * The provider rows a test's sport league reads name their sync provider from (#2063), as the app
 * sets its store at startup: only the provider leagues the test lists.
 */
import type { PrismaClient } from '@prisma/client';
import { setProviderCatalog, type CatalogProviderLeague } from '../../packages/core-api/src/adapters/provider-catalog';

export function setTestProviderCatalog(...leagues: CatalogProviderLeague[]): void {
  const byId = new Map(leagues.map((each) => [each.league.id, each] as const));
  setProviderCatalog({ findLeague: (providerLeagueId) => byId.get(providerLeagueId), rereadAfterMiss: () => undefined });
}

/**
 * The provider rows as the database holds them, set as the catalog, as the app does when it is
 * ready: for a test process outside the app (a functional test's worker) that writes an event of
 * a synced league through a repository.
 */
export async function setProviderCatalogFromRows(prisma: Pick<PrismaClient, 'providerLeague'>): Promise<void> {
  const rows = await prisma.providerLeague.findMany({ select: { id: true, code: true, name: true, statCorrectionHours: true, provider: { select: { id: true, code: true, name: true } } } });
  setTestProviderCatalog(...rows.map(({ provider, ...league }) => ({ provider, league })));
}
