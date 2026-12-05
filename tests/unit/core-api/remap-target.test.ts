import { isRemapTarget } from '../../../packages/core-api/src/modules/ingestion/remap/remap-target';

describe('isRemapTarget, the one rule for what a league may re-map onto (#2032)', () => {
  it('allows another provider league the synced league is already mapped to', () => {
    expect(isRemapTarget({ selectedProviderLeagueId: 'pl-nfl', providerLeagueId: 'pl-ncaaf', mapped: true })).toBe(true);
  });

  it('refuses the provider league the league syncs from, one it has no mapping to, and any for an unsynced league', () => {
    expect(isRemapTarget({ selectedProviderLeagueId: 'pl-nfl', providerLeagueId: 'pl-nfl', mapped: true })).toBe(false);
    expect(isRemapTarget({ selectedProviderLeagueId: 'pl-nfl', providerLeagueId: 'pl-ncaaf', mapped: false })).toBe(false);
    expect(isRemapTarget({ selectedProviderLeagueId: null, providerLeagueId: 'pl-ncaaf', mapped: true })).toBe(false);
  });
});
