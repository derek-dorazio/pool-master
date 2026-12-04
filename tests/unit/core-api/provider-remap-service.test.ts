/**
 * The provider switch's re-map job (#2032, slice 28): what it checks before a switch and what it
 * raises. The Prisma reads are the integration suite's.
 */
import type { RemapGameMappingWrite, RemapMissingMapping, RemapProviderMapping, RemapSeasonGames, RemapUnmappedEvent } from '@poolmaster/shared/db';
import { ProviderCode, ProviderSeasonType, ProviderSyncFindingKind, ProviderSyncFindingSeverity, Sport, type SportLeague } from '@poolmaster/shared/domain';
import type { ProviderSeasonGame } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { ProviderRemapService } from '../../../packages/core-api/src/modules/ingestion/remap/provider-remap-service';

const CURRENT: RemapProviderMapping = { id: 'mapping-old', sportLeagueId: 'nfl', providerRowId: 'provider-old', providerId: 'old-feed', providerCode: ProviderCode.BALLDONTLIE, providerName: 'Old Feed', providerLeagueId: 'pl-old', providerLeagueCode: 'nfl', providerLeagueName: 'NFL', sportLeague: { name: 'NFL', sport: Sport.FOOTBALL, timeZone: 'America/New_York' } };
const NEXT: RemapProviderMapping = { ...CURRENT, id: 'mapping-new', providerRowId: 'provider-new', providerId: 'new-feed', providerName: 'New Feed', providerLeagueId: 'pl-new', providerLeagueCode: 'NFL' };

const RUN_STARTED = new Date('2026-12-04T12:00:00Z');

interface HarnessData {
  missing?: RemapMissingMapping[];
  seasons?: RemapSeasonGames[];
  feedBySeason?: Record<string, ProviderSeasonGame[]>;
  unmappedEvents?: RemapUnmappedEvent[];
  selected?: string | null;
}

function harness({ missing = [], seasons = [], feedBySeason = {}, unmappedEvents = [], selected = CURRENT.id }: HarnessData) {
  const raised: unknown[] = [];
  const resolved: unknown[] = [];
  const written: RemapGameMappingWrite[] = [];
  const feedReads: string[] = [];
  const mappings = new Map([[CURRENT.id, CURRENT], [NEXT.id, NEXT]]);
  const service = new ProviderRemapService({
    remap: {
      findMapping: (_league, id) => Promise.resolve(mappings.get(id) ?? null),
      findMissingDataMappings: () => Promise.resolve(missing),
      findGamesToRemap: () => Promise.resolve(seasons),
      findEventsUnmappedAt: () => Promise.resolve(unmappedEvents),
      writeGameMappings: (_to, write) => { written.push(write); return Promise.resolve(); },
    },
    sportLeagues: { findById: () => Promise.resolve({ id: 'nfl', selectedProviderMapping: selected === null ? null : { id: selected } } as SportLeague) },
    schedule: { listSeasonGamesAt: (_league, _mapping, providerSeasonId) => { feedReads.push(providerSeasonId); return Promise.resolve(feedBySeason[providerSeasonId] ?? []); } },
    findings: {
      raise: (raises) => { raised.push(...raises); return Promise.resolve(); },
      resolveLeagueKindOfProviderNotSeenSince: (input) => { resolved.push(input); return Promise.resolve(0); },
    },
    now: () => RUN_STARTED,
  });
  return { service, raised, resolved, written, feedReads };
}

function game(id: string, eventId: string, scheduledDate: string, teams: readonly [string, string] | null, eventExternalIdAtTarget: string | null = null) {
  return { sportEventRoundMatchGameId: id, sportEventId: eventId, currentExternalId: `old-${id}`, scheduledDate: new Date(scheduledDate), teamExternalIds: teams, eventExternalIdAtTarget };
}

function theirs(providerGameId: string, providerEventId: string, startsAt: string, teams: readonly [string, string]): ProviderSeasonGame {
  return { providerGameId, providerEventId, startsAt: new Date(startsAt), teams };
}

describe('ProviderRemapService.run', () => {
  it('raises an ERROR naming the current provider\'s value for each data mapping the new provider league lacks, and resolves the rest', async () => {
    const { service, raised, resolved } = harness({ missing: [
      { providerValue: 'QB', providerSeasonPlace: null, name: 'Position QB', participantId: null },
      { providerValue: '18', providerSeasonPlace: null, name: 'Kansas City Chiefs', participantId: 'chiefs' },
      { providerValue: null, providerSeasonPlace: { seasonType: ProviderSeasonType.POSTSEASON, place: 1 }, name: 'Slot wild-card', participantId: null },
    ] });

    const result = await service.run({ sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id });

    expect(result).toEqual({ changedCount: 0, result: { missingMappings: 3, gamesMapped: 0, gamesUnmatched: 0, eventsUnmapped: 0 } });
    expect(raised).toEqual([
      expect.objectContaining({ kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING, severity: ProviderSyncFindingSeverity.ERROR, sportLeagueId: 'nfl', sportEventId: null, providerId: 'provider-old', providerValue: 'QB', participantId: null, providerValueName: 'Position QB: none at New Feed NFL' }),
      expect.objectContaining({ providerValue: '18', participantId: 'chiefs' }),
      expect.objectContaining({ providerValue: null, providerSeasonPlace: { seasonType: ProviderSeasonType.POSTSEASON, place: 1 } }),
    ]);
    expect(resolved).toEqual([
      { kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING, sportLeagueId: 'nfl', providerId: 'provider-old', runStartedAt: RUN_STARTED },
      { kind: ProviderSyncFindingKind.REMAP_GAME_UNMATCHED, sportLeagueId: 'nfl', providerId: 'provider-old', runStartedAt: RUN_STARTED },
    ]);
  });

  it('re-maps nothing and raises nothing for a league with no sync yet, or onto the mapping it already syncs', async () => {
    const missing = [{ providerValue: 'QB', providerSeasonPlace: null, name: 'Position QB', participantId: null }];
    const unsynced = harness({ missing, selected: null });
    expect(await unsynced.service.run({ sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id })).toEqual({ changedCount: 0, result: { missingMappings: 0, gamesMapped: 0, gamesUnmatched: 0, eventsUnmapped: 0 } });
    const same = harness({ missing });
    expect(await same.service.run({ sportLeagueId: 'nfl', sportLeagueProviderMappingId: CURRENT.id })).toEqual({ changedCount: 0, result: { missingMappings: 0, gamesMapped: 0, gamesUnmatched: 0, eventsUnmapped: 0 } });
    expect([unsynced.raised, same.raised, unsynced.resolved, same.resolved]).toEqual([[], [], [], []]);
  });

  it('writes each Game the new provider has exactly one game for, and its event\'s id there; raises an ERROR on the event for each Game it has none or two for', async () => {
    const { service, raised, written, feedReads } = harness({
      seasons: [
        { sportLeagueSeasonId: 'season-2026', providerSeasonIdAtTarget: '2026', games: [
          game('g1', 'week-1', '2026-09-13T17:00:00Z', ['n-kc', 'n-buf']),
          game('g2', 'week-1', '2026-09-13T20:25:00Z', ['n-dal', 'n-nyg']),
          game('g3', 'week-2', '2026-09-20T17:00:00Z', ['n-kc', 'n-den'], 'slate-2026'),
        ] },
        // No id for the Season there: its mapping finding stands for its Games, and nothing is read.
        { sportLeagueSeasonId: 'season-2027', providerSeasonIdAtTarget: null, games: [game('g9', 'week-9', '2027-09-12T17:00:00Z', ['n-kc', 'n-buf'])] },
      ],
      feedBySeason: { 2026: [
        theirs('n100', 'slate-2026', '2026-09-13T17:00:00Z', ['n-buf', 'n-kc']),
        theirs('n200', 'slate-2026', '2026-09-20T17:00:00Z', ['n-den', 'n-kc']),
      ] },
      unmappedEvents: [{ sportEventId: 'golf-open', name: 'The Open', currentExternalId: 'old-open' }],
    });

    const result = await service.run({ sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id });

    expect(feedReads).toEqual(['2026']);
    expect(written).toEqual([{
      games: [{ sportEventRoundMatchGameId: 'g1', externalId: 'n100' }, { sportEventRoundMatchGameId: 'g3', externalId: 'n200' }],
      events: [{ sportEventId: 'week-1', externalId: 'slate-2026' }],
    }]);
    expect(raised).toEqual([
      expect.objectContaining({ kind: ProviderSyncFindingKind.REMAP_GAME_UNMATCHED, severity: ProviderSyncFindingSeverity.ERROR, sportEventId: 'week-1', providerId: 'provider-old', providerValue: 'old-g2', providerValueName: 'Game old-g2 (no game of its two teams on its day): none at New Feed NFL' }),
      expect.objectContaining({ kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING, severity: ProviderSyncFindingSeverity.ERROR, sportEventId: 'golf-open', providerValue: 'old-open', providerValueName: 'Event The Open: none at New Feed NFL' }),
    ]);
    expect(result).toEqual({ changedCount: 2, result: { missingMappings: 0, gamesMapped: 2, gamesUnmatched: 1, eventsUnmapped: 1 } });
  });

  it('gives an event no id at the new provider when its matched Games sit under two different events there', async () => {
    const { service, written } = harness({
      seasons: [{ sportLeagueSeasonId: 'season-2026', providerSeasonIdAtTarget: '2026', games: [
        game('g1', 'week-1', '2026-09-13T17:00:00Z', ['n-kc', 'n-buf']),
        game('g2', 'week-1', '2026-09-14T00:20:00Z', ['n-dal', 'n-nyg']),
      ] }],
      feedBySeason: { 2026: [
        theirs('n100', 'sunday-1', '2026-09-13T17:00:00Z', ['n-buf', 'n-kc']),
        theirs('n200', 'sunday-night-1', '2026-09-14T00:20:00Z', ['n-nyg', 'n-dal']),
      ] },
    });

    await service.run({ sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id });

    expect(written).toEqual([{ games: [{ sportEventRoundMatchGameId: 'g1', externalId: 'n100' }, { sportEventRoundMatchGameId: 'g2', externalId: 'n200' }], events: [] }]);
  });
});
