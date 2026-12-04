/**
 * The provider switch's re-map job (#2032, slice 28): what it checks before a switch and what it
 * raises. The Prisma reads are the integration suite's.
 */
import type { RemapMissingMapping, RemapProviderMapping } from '@poolmaster/shared/db';
import { ProviderCode, ProviderSeasonType, ProviderSyncFindingKind, ProviderSyncFindingSeverity, type SportLeague } from '@poolmaster/shared/domain';
import { ProviderRemapService } from '../../../packages/core-api/src/modules/ingestion/remap/provider-remap-service';

const CURRENT: RemapProviderMapping = { id: 'mapping-old', sportLeagueId: 'nfl', providerRowId: 'provider-old', providerId: 'old-feed', providerCode: ProviderCode.BALLDONTLIE, providerName: 'Old Feed', providerLeagueId: 'pl-old', providerLeagueCode: 'nfl', providerLeagueName: 'NFL' };
const NEXT: RemapProviderMapping = { ...CURRENT, id: 'mapping-new', providerRowId: 'provider-new', providerId: 'new-feed', providerName: 'New Feed', providerLeagueId: 'pl-new', providerLeagueCode: 'NFL' };

function harness(missing: RemapMissingMapping[], selected: string | null = CURRENT.id) {
  const raised: unknown[] = [];
  const resolved: unknown[] = [];
  const mappings = new Map([[CURRENT.id, CURRENT], [NEXT.id, NEXT]]);
  const service = new ProviderRemapService({
    remap: {
      findMapping: (_league, id) => Promise.resolve(mappings.get(id) ?? null),
      findMissingDataMappings: () => Promise.resolve(missing),
    },
    sportLeagues: { findById: () => Promise.resolve({ id: 'nfl', selectedProviderMapping: selected === null ? null : { id: selected } } as SportLeague) },
    findings: {
      raise: (raises) => { raised.push(...raises); return Promise.resolve(); },
      resolveLeagueValuesOfProvider: (input) => { resolved.push(input); return Promise.resolve(0); },
    },
  });
  return { service, raised, resolved };
}

describe('ProviderRemapService.run', () => {
  it('raises an ERROR naming the current provider\'s value for each data mapping the new provider league lacks, and resolves the rest', async () => {
    const { service, raised, resolved } = harness([
      { providerValue: 'QB', providerSeasonPlace: null, name: 'Position QB', participantId: null },
      { providerValue: '18', providerSeasonPlace: null, name: 'Kansas City Chiefs', participantId: 'chiefs' },
      { providerValue: null, providerSeasonPlace: { seasonType: ProviderSeasonType.POSTSEASON, place: 1 }, name: 'Slot wild-card', participantId: null },
    ]);

    const result = await service.run({ sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id });

    expect(result).toEqual({ changedCount: 0, result: { missingMappings: 3 } });
    expect(raised).toEqual([
      expect.objectContaining({ kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING, severity: ProviderSyncFindingSeverity.ERROR, sportLeagueId: 'nfl', providerId: 'provider-old', providerValue: 'QB', participantId: null, providerValueName: 'Position QB: none at New Feed NFL' }),
      expect.objectContaining({ providerValue: '18', participantId: 'chiefs' }),
      expect.objectContaining({ providerValue: null, providerSeasonPlace: { seasonType: ProviderSeasonType.POSTSEASON, place: 1 } }),
    ]);
    expect(resolved).toEqual([{ kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING, sportLeagueId: 'nfl', providerId: 'provider-old', exceptProviderValues: ['QB', '18'] }]);
  });

  it('re-maps nothing and raises nothing for a league with no sync yet, or onto the mapping it already syncs', async () => {
    const unsynced = harness([{ providerValue: 'QB', providerSeasonPlace: null, name: 'Position QB', participantId: null }], null);
    expect(await unsynced.service.run({ sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id })).toEqual({ changedCount: 0, result: { missingMappings: 0 } });
    const same = harness([{ providerValue: 'QB', providerSeasonPlace: null, name: 'Position QB', participantId: null }]);
    expect(await same.service.run({ sportLeagueId: 'nfl', sportLeagueProviderMappingId: CURRENT.id })).toEqual({ changedCount: 0, result: { missingMappings: 0 } });
    expect([unsynced.raised, same.raised, unsynced.resolved, same.resolved]).toEqual([[], [], [], []]);
  });
});
