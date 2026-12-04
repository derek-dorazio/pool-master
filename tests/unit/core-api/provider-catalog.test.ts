import { ProviderCode } from '@poolmaster/shared/domain';
import type * as ProviderCatalogModule from '../../../packages/core-api/src/adapters/provider-catalog';

const NFL = { provider: { id: 'provider-1', code: ProviderCode.BALLDONTLIE, name: 'BALLDONTLIE' }, league: { id: 'provider-league-nfl', code: 'nfl', name: 'NFL', statCorrectionHours: 120 } };

/** The catalog module fresh, with no rows set, as a task has it before the app is ready. */
function freshCatalog(): typeof ProviderCatalogModule {
  let loaded: typeof ProviderCatalogModule | undefined;
  jest.isolateModules(() => {
    loaded = jest.requireActual<typeof ProviderCatalogModule>('../../../packages/core-api/src/adapters/provider-catalog');
  });
  if (loaded === undefined) throw new Error('The provider catalog module did not load.');
  return loaded;
}

describe('the provider rows sport league reads name their sync provider from', () => {
  it('refuses to name a provider league before any rows are set, rather than reading the league as unsynced', () => {
    const { catalogProviderLeague } = freshCatalog();

    expect(() => catalogProviderLeague(NFL.league.id)).toThrow('The provider rows are not loaded');
  });

  it('answers a provider league with its provider from the rows set', () => {
    const { catalogProviderLeague, useProviderCatalog } = freshCatalog();
    useProviderCatalog({ findLeague: (id) => (id === NFL.league.id ? NFL : undefined) });

    expect(catalogProviderLeague(NFL.league.id)).toEqual(NFL);
  });

  it('refuses a provider league the rows do not hold', () => {
    const { catalogProviderLeague, useProviderCatalog } = freshCatalog();
    useProviderCatalog({ findLeague: () => undefined });

    expect(() => catalogProviderLeague('provider-league-unknown')).toThrow('Provider league provider-league-unknown is not among the provider rows this task holds.');
  });
});
