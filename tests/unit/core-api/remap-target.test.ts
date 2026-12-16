import { isRemapTarget } from '../../../packages/core-api/src/modules/ingestion/remap/remap-target';

describe('isRemapTarget, the one rule for what a league may re-map onto (#2032)', () => {
  it('allows another provider league than the one the synced league syncs from, mapped to it yet or not, since the re-map maps it first (#3288)', () => {
    expect(isRemapTarget({ currentProviderLeagueId: 'pl-nfl', providerLeagueId: 'pl-ncaaf' })).toBe(true);
  });

  it('refuses the provider league the league syncs from, and any for an unsynced league', () => {
    expect(isRemapTarget({ currentProviderLeagueId: 'pl-nfl', providerLeagueId: 'pl-nfl' })).toBe(false);
    expect(isRemapTarget({ currentProviderLeagueId: null, providerLeagueId: 'pl-ncaaf' })).toBe(false);
  });
});
