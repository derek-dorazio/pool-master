import type { SportLeagueSyncRows } from '@poolmaster/shared/db';
import { ParticipantType, ProviderCode, ProviderSyncKind, Sport, type MappedProviderLeague } from '@poolmaster/shared/domain';
import { SportLeagueSyncReader, type SportLeagueSyncReaderDeps } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-sync-reader';
import { buildProviderLeaguePace, buildProviderMapping } from '../../factories';
import { balldontlieLeague } from '../../support/balldontlie-provider-rows';
import { feedMappingOf } from '../../support/selected-mapping';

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

/** A provider league as a mapping names it, under the id the mapping holds. */
function mappedLeague(providerLeagueId: string, providerLeagueName: string): MappedProviderLeague {
  const { id: mappingId, ...mapped } = buildProviderMapping({ providerLeagueId, providerLeagueName });
  expect(mappingId).toBeDefined();
  return mapped;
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

  it('answers each kind of sync with the mapping its league reads and the provider league that mapping names, and null for a league it was given no row for', async () => {
    const { reader, providers } = readerOver([league('nfl', [[ProviderSyncKind.EVENTS, 'nfl-at-feed'], [ProviderSyncKind.FIELD, 'at-ours']])]);
    const [events, field] = [mappedLeague('nfl-at-feed', 'NFL'), mappedLeague('at-ours', 'Our NFL')];
    jest.mocked(providers.findMappedLeagues).mockResolvedValue(new Map([['nfl-at-feed', events], ['at-ours', field]]));

    await expect(reader.findSyncProvidersOf('nfl')).resolves.toMatchObject({
      id: 'nfl',
      syncProviders: [
        { syncKind: ProviderSyncKind.EVENTS, mapping: { ...events, id: 'nfl:nfl-at-feed' } },
        { syncKind: ProviderSyncKind.FIELD, mapping: { ...field, id: 'nfl:at-ours' } },
      ],
    });
    await expect(readerOver([]).reader.findSyncProvidersOf('gone')).resolves.toBeNull();
  });

  it('paces a synced league by the provider league its events sync reads, not by another kind\'s', async () => {
    const { reader, providers } = readerOver([league('nfl', [[ProviderSyncKind.FIELD, 'at-ours'], [ProviderSyncKind.EVENTS, 'nfl-at-feed']])]);
    const eventsPace = buildProviderLeaguePace({ typicalGameMinutes: 200 });
    jest.mocked(providers.findPacedLeagues).mockResolvedValue(new Map([
      ['at-ours', { mapped: mappedLeague('at-ours', 'Our NFL'), pace: buildProviderLeaguePace({ typicalGameMinutes: 30 }) }],
      ['nfl-at-feed', { mapped: mappedLeague('nfl-at-feed', 'NFL'), pace: eventsPace }],
    ]));

    const [synced, ...others] = await reader.findEventSynced();

    expect(others).toEqual([]);
    expect(synced).toMatchObject({ id: 'nfl', eventsMapping: { id: 'nfl:nfl-at-feed', providerLeagueName: 'NFL' }, providerLeaguePace: eventsPace });
    expect(synced.syncProviders.map(({ syncKind, mapping }) => [syncKind, mapping.providerLeagueName])).toEqual([[ProviderSyncKind.FIELD, 'Our NFL'], [ProviderSyncKind.EVENTS, 'NFL']]);
  });

  it('answers the code of the provider each league\'s events come from, by league', async () => {
    const { reader } = readerOver([league('nfl', [[ProviderSyncKind.EVENTS, 'nfl-at-feed']]), league('ours', [[ProviderSyncKind.EVENTS, 'at-ours']])]);

    await expect(reader.findEventsProviderCodes(['nfl', 'ours'])).resolves.toEqual(new Map([['nfl', ProviderCode.BALLDONTLIE], ['ours', ProviderCode.POOLMASTER]]));
  });

  it('answers a league\'s definitions with each mapping\'s provider, and null for an unknown league without asking for a provider', async () => {
    const { reader, sportLeagues, providers } = readerOver([]);
    await expect(reader.findMappingDefinitions('gone')).resolves.toBeNull();
    expect(providers.findProvidersOfLeagues).not.toHaveBeenCalled();

    const definitions = { sportLeagueId: 'nfl', sportLeagueName: 'NFL', seasonIds: ['2026'], slots: [], positions: [], conferences: [], divisions: [], seedGroups: [] };
    jest.mocked(sportLeagues.findDefinitions).mockResolvedValue({ ...definitions, syncMappings: [{ id: 'mapping', providerLeagueId: 'at-ours' }] });

    await expect(reader.findMappingDefinitions('nfl')).resolves.toEqual({ ...definitions, syncMappings: [{ id: 'mapping', providerLeagueId: 'at-ours', provider: PROVIDERS.get('at-ours') }] });
  });

  it('answers the provider league and provider a sync calls, whole, and null for an unknown league without asking for them', async () => {
    const { reader, sportLeagues, providers } = readerOver([]);
    await expect(reader.findFeedSource('gone')).resolves.toBeNull();
    expect(providers.findLeaguesToCall).not.toHaveBeenCalled();

    const toCall = balldontlieLeague('nfl');
    const facts = { name: 'NFL', sport: Sport.FOOTBALL, participantType: ParticipantType.TEAM };
    jest.mocked(sportLeagues.findFeedLeague).mockResolvedValue({ ...facts, syncs: [{ syncKind: ProviderSyncKind.SCORES, mapping: { id: 'mapping', providerLeagueId: toCall.league.id } }] });
    jest.mocked(providers.findLeaguesToCall).mockResolvedValue(new Map([[toCall.league.id, toCall]]));

    await expect(reader.findFeedSource('nfl')).resolves.toEqual({ ...facts, syncProviders: [{ syncKind: ProviderSyncKind.SCORES, mapping: feedMappingOf(toCall, 'mapping') }] });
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
