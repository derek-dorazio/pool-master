import {
  cleanupTestData,
  getAppPrisma,
  getPrisma,
  getProviderRegistry,
  integrationProviderSettings,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { randomUUID } from 'crypto';
import { ProviderCode, Sport } from '@poolmaster/shared/domain';
import { PrismaSportLeagueRepository } from '../../../packages/core-api/src/adapters';
import { setProviderCatalog } from '../../../packages/core-api/src/adapters/provider-catalog';
import type * as ProviderCatalogModule from '../../../packages/core-api/src/adapters/provider-catalog';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { syncLeagueTo } from '../../support/league-sync';
import { rowLocksOver } from '../../support/lock-code';

// A sport league read names its sync provider from the Provider rows the task holds (#2063),
// against real Postgres and the provider store the app loads.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A golf sport league synced to BALLDONTLIE's PGA TOUR provider league. */
async function syncedGolfLeagueId(): Promise<string> {
  const league = await insertTestSportLeague(getPrisma(), { sport: Sport.GOLF, name: `Catalog ${randomUUID().slice(0, 8)}` });
  await syncLeagueTo(getPrisma(), league.id, 'pga');
  return league.id;
}

/** Puts back the rows the app loaded, as `setupIntegrationTests` set them. */
async function restoreLoadedCatalog(): Promise<void> {
  const { store } = await integrationProviderSettings(getPrisma(), getProviderRegistry());
  setProviderCatalog(store);
}

describe('the provider rows a sport league read names its sync provider from', () => {
  it('names a synced league\'s provider and provider league from the rows the app loaded', async () => {
    const leagueId = await syncedGolfLeagueId();

    const league = await new PrismaSportLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findById(leagueId);

    expect(league?.selectedProviderMapping).toMatchObject({ providerCode: ProviderCode.BALLDONTLIE, providerName: 'BALLDONTLIE', providerLeagueCode: 'pga' });
  });

  it('refuses to read a synced league whose provider league the loaded rows do not hold, rather than reading it as unsynced', async () => {
    const leagueId = await syncedGolfLeagueId();
    setProviderCatalog({ findLeague: () => undefined, rereadAfterMiss: () => undefined });
    try {
      await expect(new PrismaSportLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findById(leagueId)).rejects.toThrow('is not among the provider rows this task holds');
    } finally {
      await restoreLoadedCatalog();
    }
  });

  it('refuses to name a provider league in a task that has not loaded the provider rows', () => {
    let fresh: typeof ProviderCatalogModule | undefined;
    jest.isolateModules(() => {
      fresh = jest.requireActual<typeof ProviderCatalogModule>('../../../packages/core-api/src/adapters/provider-catalog');
    });

    expect(() => fresh?.catalogProviderLeague('provider-league-nfl')).toThrow('The provider rows are not loaded');
  });
});
