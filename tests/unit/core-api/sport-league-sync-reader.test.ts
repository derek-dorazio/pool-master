import type { SportLeagueSyncRows } from '@poolmaster/shared/db';
import { ProviderCode, ProviderSyncKind } from '@poolmaster/shared/domain';
import { SportLeagueSyncReader, type SportLeagueSyncReaderDeps } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-sync-reader';

// How the sport catalog's sync rows and the providers' own rows are put together (#3994). What each
// read answers from the database is in the sport league reads' and the provider settings' repository tests.

const PROVIDERS = new Map([
  ['nfl-at-feed', { id: 'feed', code: ProviderCode.BALLDONTLIE, name: 'Feed', namesOurKeys: false }],
  ['nba-at-feed', { id: 'feed', code: ProviderCode.BALLDONTLIE, name: 'Feed', namesOurKeys: false }],
  ['at-ours', { id: 'ours', code: ProviderCode.POOLMASTER, name: 'Ours', namesOurKeys: true }],
  ['also-at-ours', { id: 'ours', code: ProviderCode.POOLMASTER, name: 'Ours', namesOurKeys: true }],
]);

function league(id: string, kinds: ReadonlyArray<[ProviderSyncKind, string]>): SportLeagueSyncRows {
  return { id, sportId: 'sport', name: id, currentSeasonId: null, timeZone: 'UTC', isActive: true, syncs: kinds.map(([syncKind, providerLeagueId]) => ({ syncKind, mapping: { id: `${id}:${providerLeagueId}`, providerLeagueId } })) };
}

function readerOver(rows: SportLeagueSyncRows[], providerLeagueIds: string[] = []) {
  const sportLeagues: SportLeagueSyncReaderDeps['sportLeagues'] = {
    findSyncRows: jest.fn(async () => rows),
    findSyncedRows: jest.fn(async () => rows),
    findSyncedReading: jest.fn(async () => rows.map((row) => row.id)),
    findSyncedEventsProviderLeagueIds: jest.fn(async () => new Map(rows.flatMap((row) => row.syncs.map(({ mapping }) => [row.id, mapping.providerLeagueId] as const)))),
    findSyncedProviderLeagueIds: jest.fn(async () => providerLeagueIds),
    findFeedLeague: jest.fn(async () => null),
    findDefinitions: jest.fn(async () => null),
  };
  const providers: SportLeagueSyncReaderDeps['providers'] = {
    findMappedLeagues: jest.fn(async () => new Map()),
    findPacedLeagues: jest.fn(async () => new Map()),
    findLeaguesToCall: jest.fn(async () => new Map()),
    findProvidersOfLeagues: jest.fn(async (ids: readonly string[]) => new Map([...PROVIDERS].filter(([id]) => ids.includes(id)))),
    findLeagueRef: jest.fn(async (code: ProviderCode) => (code === ProviderCode.BALLDONTLIE ? { id: 'nfl-at-feed', providerId: 'feed' } : null)),
  };
  return { reader: new SportLeagueSyncReader({ sportLeagues, providers }), sportLeagues, providers };
}

describe('SportLeagueSyncReader', () => {
  it('counts a league once for a provider two of its kinds read, by the same provider league or two of its own, and once for each other provider', async () => {
    const { reader } = readerOver([
      league('one-provider', [[ProviderSyncKind.EVENTS, 'nfl-at-feed'], [ProviderSyncKind.SCORES, 'nba-at-feed']]),
      league('two-providers', [[ProviderSyncKind.EVENTS, 'nfl-at-feed'], [ProviderSyncKind.FIELD, 'at-ours']]),
    ]);

    await expect(reader.countSyncedByProvider()).resolves.toEqual(new Map([[ProviderCode.BALLDONTLIE, 2], [ProviderCode.POOLMASTER, 1]]));
  });

  it('names each provider naming our keys once, however many of its provider leagues the syncs read, and no feed', async () => {
    const { reader } = readerOver([], ['nfl-at-feed', 'at-ours', 'also-at-ours']);

    await expect(reader.findOurKeysProviderIds('league')).resolves.toEqual(['ours']);
  });

  it('asks which leagues read a provider league only once its provider has one of that code', async () => {
    const { reader, sportLeagues } = readerOver([league('nfl', [])]);

    await expect(reader.findScoredFromProviderLeague(ProviderCode.POOLMASTER, 'nfl')).resolves.toBeNull();
    expect(sportLeagues.findSyncedReading).not.toHaveBeenCalled();
    await expect(reader.findScoredFromProviderLeague(ProviderCode.BALLDONTLIE, 'nfl')).resolves.toEqual({ provider: { id: 'feed', code: ProviderCode.BALLDONTLIE }, sportLeagueIds: ['nfl'] });
    expect(sportLeagues.findSyncedReading).toHaveBeenCalledWith('nfl-at-feed', ProviderSyncKind.SCORES);
  });

  it('leaves a league with no events sync out of the synced leagues', async () => {
    const { reader } = readerOver([league('unsynced', [])]);

    await expect(reader.findEventSynced()).resolves.toEqual([]);
  });

  it('fails, naming both, when a mapping names a provider league that was not read, rather than leaving that sync out', async () => {
    const { reader } = readerOver([league('nfl', [[ProviderSyncKind.EVENTS, 'gone']])]);

    await expect(reader.findSyncProvidersOf('nfl')).rejects.toThrow('No provider league gone, which mapping nfl:gone names');
  });
});
