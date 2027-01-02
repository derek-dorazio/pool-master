/**
 * The provider switch's re-map job (#2032, slice 28): what it checks before a switch and what it
 * raises. The Prisma reads are the integration suite's.
 */
import type { RemapConfirmedSlotGame, RemapGameMappingWrite, RemapKickoffOverride, RemapMissingMapping, RemapPlayers, RemapProviderMapping, RemapSeasonGames, RemapUnmappedEvent } from '@poolmaster/shared/db';
import { SyncRowFailureReason, SyncWriteDisposition, SyncWriteSubject, JobStartedAs, AdminOverrideLockScope, BackgroundJobType, JobTrigger, ProviderCode, ProviderSeasonType, ProviderSyncFindingKind, ProviderSyncFindingReason, ProviderSyncFindingSeverity, ProviderSyncKind, Sport, StartPrecision, type SportLeagueSyncKindProvider, type SportLeagueSyncProviders } from '@poolmaster/shared/domain';
import type { ProviderRosterPlayer, ProviderSeasonGame } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { balldontlieLeague } from '../../support/balldontlie-provider-rows';
import { feedMappingOf, syncedBy } from '../../support/selected-mapping';
import { ProviderRemapService, type ProviderRemapResult } from '../../../packages/core-api/src/modules/ingestion/remap/provider-remap-service';
import { inParts } from '../../support/fetch-then-write';
import { ServerBusyError } from '../../../packages/core-api/src/core/unit-of-work';
import type { FailedSyncRow } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';

/** A mapping to a provider league of this code and id, under the Provider row and feed id named. */
function remapMapping(id: string, league: { id: string; code: string }, provider: { id: string; providerCode: ProviderCode; name: string; namesOurKeys?: boolean }): RemapProviderMapping {
  const providerLeague = balldontlieLeague(league.code, { id: league.id, name: 'NFL', sport: Sport.FOOTBALL });
  return {
    ...feedMappingOf({ provider: { ...providerLeague.provider, id: provider.id, name: provider.name, namesOurKeys: provider.namesOurKeys ?? false }, league: providerLeague.league }, id),
    providerCode: provider.providerCode,
    sportLeagueId: 'nfl',
    sportLeague: { name: 'NFL', sport: Sport.FOOTBALL, timeZone: 'America/New_York' },
  };
}

const CURRENT = remapMapping('mapping-old', { id: 'pl-old', code: 'nfl' }, { id: 'provider-old', providerCode: ProviderCode.BALLDONTLIE, name: 'Old Feed' });
const NEXT = remapMapping('mapping-new', { id: 'pl-new', code: 'NFL' }, { id: 'provider-new', providerCode: ProviderCode.TEST_DATA, name: 'New Feed' });

/** Another provider league of the current provider: its game, event and player ids are the same ones. */
const SAME_PROVIDER = remapMapping('mapping-same', { id: 'pl-other', code: 'nfl-alt' }, { id: 'provider-old', providerCode: ProviderCode.BALLDONTLIE, name: 'Old Feed' });

/** A provider league of a provider that names our own keys: its ids are ours, so a re-map onto it matches nothing (#3288). */
const OUR_KEYS = remapMapping('mapping-keys', { id: 'pl-keys', code: 'NFL-DOCS' }, { id: 'provider-keys', providerCode: ProviderCode.POOLMASTER, name: 'Documents', namesOurKeys: true });

const IDENTITY_ADDED = { slots: 2, positions: 0, conferences: 0, divisions: 0, seedGroups: 0, events: 0, participants: 30, games: 12, seasons: 1 };

const RUN_STARTED = new Date('2026-12-04T12:00:00Z');

interface HarnessData {
  missing?: RemapMissingMapping[];
  seasons?: RemapSeasonGames[];
  feedBySeason?: Record<string, ProviderSeasonGame[]>;
  unmappedEvents?: RemapUnmappedEvent[];
  players?: RemapPlayers;
  rosterBySeason?: Record<string, ProviderRosterPlayer[]>;
  /** The players of the new provider's roster that could not be read: none unless given. */
  unreadPlayers?: FailedSyncRow[];
  confirmed?: RemapConfirmedSlotGame[];
  /** The standing kickoff overrides of the league, as read at the new mapping. */
  kickoffOverrides?: RemapKickoffOverride[];
  selected?: string | null;
  /** The league's sync rows, when its syncs read different provider leagues; else every kind reads `selected`. */
  syncProviders?: SportLeagueSyncKindProvider[];
  /** A provider Season whose games the new provider fails to send, as a feed that is down. */
  failingSeason?: string;
}

function harness({ missing = [], seasons = [], feedBySeason = {}, unmappedEvents = [], players = { providerSeasonIdAtTarget: null, players: [], externalIdsMappedAtTarget: [] }, rosterBySeason = {}, unreadPlayers = [], confirmed = [], kickoffOverrides = [], selected = CURRENT.id, syncProviders, failingSeason }: HarnessData) {
  const raised: unknown[] = [];
  const resolved: unknown[] = [];
  const written: RemapGameMappingWrite[] = [];
  const playersWritten: unknown[] = [];
  const confirmedWritten: unknown[] = [];
  const feedReads: string[] = [];
  const identityWrites: unknown[] = [];
  const mapsMade: string[] = [];
  const locks: { kind: string; ids: string[] }[] = [];
  const mappings = new Map([[CURRENT.id, CURRENT], [NEXT.id, NEXT], [SAME_PROVIDER.id, SAME_PROVIDER], [OUR_KEYS.id, OUR_KEYS]]);
  const service = new ProviderRemapService({
    remap: {
      findMapping: (_league, id) => Promise.resolve(mappings.get(id) ?? null),
      findMappingOfProviderLeague: (_league, providerLeagueId) => Promise.resolve([...mappings.values()].find((mapping) => mapping.providerLeagueId === providerLeagueId) ?? null),
      findMissingDataMappings: () => Promise.resolve(missing),
      // The league's Seasons: each one a row of the test names, in id order.
      findSeasonIds: () => Promise.resolve([...new Set([...seasons, ...unmappedEvents, ...confirmed, ...kickoffOverrides].map((row) => row.sportLeagueSeasonId))].sort()),
      findGamesToRemap: (_from, _to, seasonIds) => Promise.resolve(seasons.filter((season) => seasonIds.includes(season.sportLeagueSeasonId))),
      findEventsUnmappedAt: (_from, _to, seasonIds) => Promise.resolve(unmappedEvents.filter((event) => seasonIds.includes(event.sportLeagueSeasonId))),
      writeGameMappings: (_to, write) => { written.push(write); return Promise.resolve(); },
      findPlayersToRemap: () => Promise.resolve(players),
      findConfirmedSlotGamesToRemap: (_from, _to, seasonIds) => Promise.resolve(confirmed.filter((game) => seasonIds.includes(game.sportLeagueSeasonId))),
      writeConfirmedSlotGames: (_to, rows) => { confirmedWritten.push(...rows); return Promise.resolve(); },
      writePlayerMappings: (_to, rows) => { playersWritten.push(...rows); return Promise.resolve(); },
      findKickoffOverridesAt: (_to, seasonIds) => Promise.resolve(kickoffOverrides.filter((override) => seasonIds.includes(override.sportLeagueSeasonId))),
    },
    sportLeagues: { findSyncProvidersOf: () => Promise.resolve({ id: 'nfl', syncProviders: syncProviders ?? syncedBy(selected === null ? null : mappings.get(selected) ?? { id: selected }) } as SportLeagueSyncProviders) },
    schedule: {
      listSeasonGamesAt: (_league, _mapping, providerSeasonId) => {
        feedReads.push(providerSeasonId);
        if (providerSeasonId === failingSeason) return Promise.reject(new Error(`The new provider did not answer for Season ${providerSeasonId}`));
        return Promise.resolve(feedBySeason[providerSeasonId] ?? []);
      },
      listSeasonRosterAt: (_league, _mapping, providerSeasonId) => Promise.resolve({ rows: rosterBySeason[providerSeasonId] ?? [], failedRows: unreadPlayers }),
    },
    findings: {
      raise: (raises) => { raised.push(...raises); return Promise.resolve(); },
      resolveOfLeagueOfProviderNotSeenSince: (provider, input) => { resolved.push({ providerRowId: provider.id, ...input }); return Promise.resolve(0); },
    },
    // The switch's own refusal for a provider league that does not exist; any other is mapped when it is not yet.
    providerLeagues: {
      mapForRemap: (_league, providerLeagueId) => {
        if (providerLeagueId === 'pl-unknown') return Promise.reject(Object.assign(new Error('Provider league pl-unknown was not found.'), { code: 'PROVIDER_LEAGUE_NOT_FOUND'}));
        mapsMade.push(providerLeagueId);
        if (![...mappings.values()].some((mapping) => mapping.providerLeagueId === providerLeagueId)) {
          mappings.set(`mapping-of-${providerLeagueId}`, { ...NEXT, id: `mapping-of-${providerLeagueId}`, providerLeagueId });
        }
        return Promise.resolve();
      },
    },
    eventRows: { lockForWrite: (ids) => { locks.push({ kind: AdminOverrideLockScope.SPORT_EVENT, ids: [...ids] }); return Promise.resolve(); } },
    participants: { lockForFacts: (ids) => { locks.push({ kind: AdminOverrideLockScope.PARTICIPANT, ids: [...ids] }); return Promise.resolve(); } },
    identity: { applyAt: (sportLeagueId, target) => { identityWrites.push({ sportLeagueId, ...target }); return Promise.resolve(IDENTITY_ADDED); } },
    ownRequestJobs: {
      startedAs: JobStartedAs.OWN_REQUEST,
      request: (type, payload, options) => ({ type, payload, dedupeKey: options.dedupeKey ?? undefined, runAt: options.runAt, start: { trigger: JobTrigger.SCHEDULE }, startedAs: JobStartedAs.FOLLOW_UP }),
    },
    now: () => RUN_STARTED,
  });
  return { service, raised, resolved, written, feedReads, playersWritten, confirmedWritten, identityWrites, mapsMade, locks };
}

/** A re-map job as the runner runs it: its plan, each part's fetch then write, then its close. */
async function runRemap(service: ProviderRemapService, payload: Parameters<ProviderRemapService['parts']>[0]): Promise<ProviderRemapResult> {
  return await inParts(service.parts(payload)) as ProviderRemapResult;
}

/** The plan's part of that name, run as the runner runs it: its fetch, then the write it answers. */
async function partOf(service: ProviderRemapService, payload: Parameters<ProviderRemapService['parts']>[0], name: string) {
  const plan = await service.parts(payload);
  const part = plan.parts.find((each) => each.name === name);
  if (part === undefined) throw new Error(`No part ${name} in ${plan.parts.map((each) => each.name).join(', ')}`);
  return { plan, write: part.fetch === undefined ? part.write : await part.fetch() };
}

const TO_NEXT = { sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id, fromSportLeagueProviderMappingId: CURRENT.id };

function game(id: string, eventId: string, scheduledDate: string, teams: readonly [string, string] | null, eventExternalIdAtTarget: string | null = null) {
  return { sportEventRoundMatchGameId: id, sportEventId: eventId, currentExternalId: `old-${id}`, scheduledDate: new Date(scheduledDate), teamExternalIds: teams, eventExternalIdAtTarget };
}

function theirs(providerGameId: string, providerEventId: string, startsAt: string, teams: readonly [string, string]): ProviderSeasonGame {
  return { providerGameId, providerEventId, start: { at: new Date(startsAt), precision: StartPrecision.DATE_TIME }, teams };
}

describe('ProviderRemapService.remapJob', () => {
  it('answers the league\'s re-map onto the mapping of the provider league asked for, for the admin route to queue', async () => {
    const { service } = harness({});
    const job = await service.remapJob({ sportLeagueId: 'nfl', syncProviderLeagueId: NEXT.providerLeagueId });
    expect(job).toEqual(expect.objectContaining({
      type: BackgroundJobType.REMAP_PROVIDER,
      payload: { sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id, fromSportLeagueProviderMappingId: CURRENT.id },
    }));
  });

  it('re-maps from the mapping the syncs asked for read now, and refuses with 422 PROVIDER_REMAP_KINDS_DIFFER syncs that read different provider leagues now (#3288)', async () => {
    const { service } = harness({});
    const scores = await service.remapJob({ sportLeagueId: 'nfl', syncProviderLeagueId: NEXT.providerLeagueId, syncKinds: [ProviderSyncKind.SCORES] });
    expect(scores.payload).toEqual({ sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id, fromSportLeagueProviderMappingId: CURRENT.id });

    const split = harness({ syncProviders: [{ syncKind: ProviderSyncKind.EVENTS, mapping: CURRENT }, { syncKind: ProviderSyncKind.SCORES, mapping: NEXT }] });
    await expect(split.service.remapJob({ sportLeagueId: 'nfl', syncProviderLeagueId: NEXT.providerLeagueId })).rejects.toMatchObject({ code: 'PROVIDER_REMAP_KINDS_DIFFER'});
    const events = await split.service.remapJob({ sportLeagueId: 'nfl', syncProviderLeagueId: NEXT.providerLeagueId, syncKinds: [ProviderSyncKind.EVENTS] });
    expect(events.payload).toEqual({ sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id, fromSportLeagueProviderMappingId: CURRENT.id });
  });

  it('maps the league to a provider league it is not mapped to yet and re-maps onto that mapping (#3288); refuses one that does not exist as the switch does, with 404, and one it already syncs from, or a league that syncs from none, with 409 PROVIDER_REMAP_NOT_A_SWITCH, mapping nothing', async () => {
    const { service, mapsMade } = harness({});
    const fresh = await service.remapJob({ sportLeagueId: 'nfl', syncProviderLeagueId: 'pl-fresh' });
    expect(fresh.payload).toEqual({ sportLeagueId: 'nfl', sportLeagueProviderMappingId: 'mapping-of-pl-fresh', fromSportLeagueProviderMappingId: CURRENT.id });
    expect(mapsMade).toEqual(['pl-fresh']);

    await expect(service.remapJob({ sportLeagueId: 'nfl', syncProviderLeagueId: 'pl-unknown' })).rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_NOT_FOUND'});
    await expect(service.remapJob({ sportLeagueId: 'nfl', syncProviderLeagueId: CURRENT.providerLeagueId })).rejects.toMatchObject({ code: 'PROVIDER_REMAP_NOT_A_SWITCH'});
    const unsynced = harness({ selected: null });
    await expect(unsynced.service.remapJob({ sportLeagueId: 'nfl', syncProviderLeagueId: NEXT.providerLeagueId })).rejects.toMatchObject({ code: 'PROVIDER_REMAP_NOT_A_SWITCH'});
    expect(unsynced.mapsMade).toEqual([]);
    expect(mapsMade).toEqual(['pl-fresh']);
  });
});

describe('ProviderRemapService.parts', () => {
  it('onto a provider naming our keys matches nothing and reads no feed: it writes the identity rows at the new mapping through the identity action, raises nothing, resolves what an earlier run raised and answers the rows added (#3288)', async () => {
    const { service, raised, resolved, written, feedReads, identityWrites } = harness({
      // What a feed match would have raised, were it run.
      missing: [{ providerValue: 'QB', providerSeasonPlace: null, reason: ProviderSyncFindingReason.POSITION_NOT_AT_TARGET, participantId: null }],
      seasons: [{ sportLeagueSeasonId: 'season-2026', providerSeasonIdAtTarget: null, games: [game('g1', 'e1', '2026-09-10T20:20:00Z', null)] }],
    });

    const result = await runRemap(service, { sportLeagueId: 'nfl', sportLeagueProviderMappingId: OUR_KEYS.id, fromSportLeagueProviderMappingId: CURRENT.id });

    expect(identityWrites).toEqual([{ sportLeagueId: 'nfl', sportLeagueProviderMappingId: OUR_KEYS.id, providerRowId: 'provider-keys', providerCode: ProviderCode.POOLMASTER }]);
    expect(result.changedCount).toBe(45);
    expect(result.result).toEqual({ missingMappings: 0, gamesMapped: 0, gamesUnmatched: 0, eventsUnmapped: 0, slotGamesConfirmed: 0, slotGamesUnmatched: 0, playersMapped: 0, playersUnmatched: 0, kickoffOverrides: [], identityMappingsAdded: IDENTITY_ADDED });
    expect(raised).toEqual([]);
    expect(written).toEqual([]);
    expect(feedReads).toEqual([]);
    expect(resolved).toEqual([
      { providerRowId: 'provider-old', kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING, sportLeagueId: 'nfl', lastSeenBefore: RUN_STARTED },
      { providerRowId: 'provider-old', kind: ProviderSyncFindingKind.REMAP_GAME_UNMATCHED, sportLeagueId: 'nfl', lastSeenBefore: RUN_STARTED },
      { providerRowId: 'provider-keys', kind: ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED, sportLeagueId: 'nfl', lastSeenBefore: RUN_STARTED },
    ]);
  });

  it('onto a vendor provider still matches by its feed and writes no identity rows', async () => {
    const { service, identityWrites, feedReads } = harness({ seasons: [{ sportLeagueSeasonId: 'season-2026', providerSeasonIdAtTarget: 'S2026', games: [] }] });

    await runRemap(service, { sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id, fromSportLeagueProviderMappingId: CURRENT.id });

    expect(identityWrites).toEqual([]);
    expect(feedReads).toEqual(['S2026']);
  });

  it('plans without reading the new provider, then a part per Season reads that Season\'s games in its fetch and locks only its own events in its write, and the roster\'s part locks the players, each in its own write (#3005)', async () => {
    const seasons = [
      { sportLeagueSeasonId: 'season-2026', providerSeasonIdAtTarget: 'S2026', games: [game('g1', 'week-1', '2026-09-13T17:00:00Z', ['n-kc', 'n-buf'])] },
      { sportLeagueSeasonId: 'season-2027', providerSeasonIdAtTarget: 'S2027', games: [game('g2', 'week-27', '2027-09-12T17:00:00Z', ['n-kc', 'n-buf'])] },
    ];
    const players = { providerSeasonIdAtTarget: 'S2027', players: [{ participantId: 'p1', name: 'P', currentExternalId: '1', teamExternalIdAtTarget: 'n-kc', inOpenContest: false }], externalIdsMappedAtTarget: [] };
    const { service, feedReads, locks } = harness({ seasons, players, feedBySeason: { S2026: [theirs('n1', 'nw1', '2026-09-13T17:00:00Z', ['n-kc', 'n-buf'])] } });

    const plan = await service.parts(TO_NEXT);
    expect(plan.parts.map((part) => part.name)).toEqual(['mappings', 'season:season-2026', 'season:season-2027', 'roster']);
    expect([feedReads, locks]).toEqual([[], []]);

    const { write } = await partOf(service, TO_NEXT, 'season:season-2026');
    expect(feedReads).toEqual(['S2026']);
    expect(locks).toEqual([]);
    await write();
    expect(locks).toEqual([{ kind: AdminOverrideLockScope.SPORT_EVENT, ids: ['week-1'] }]);

    await (await partOf(service, TO_NEXT, 'roster')).write();
    expect(locks).toEqual([{ kind: AdminOverrideLockScope.SPORT_EVENT, ids: ['week-1'] }, { kind: AdminOverrideLockScope.PARTICIPANT, ids: ['p1'] }]);
  });

  it('fails a Season\'s part with a retry, writing nothing, when a Game of an event the plan did not see is there by its write, since its lock was not taken', async () => {
    const seasons = [{ sportLeagueSeasonId: 'season-2026', providerSeasonIdAtTarget: 'S2026', games: [game('g1', 'week-1', '2026-09-13T17:00:00Z', ['n-kc', 'n-buf'])] }];
    const { service, written, raised } = harness({ seasons, feedBySeason: { S2026: [theirs('n1', 'nw1', '2026-09-13T17:00:00Z', ['n-kc', 'n-buf'])] } });

    const { write } = await partOf(service, TO_NEXT, 'season:season-2026');
    seasons[0]?.games.push(game('g2', 'week-2', '2026-09-20T17:00:00Z', ['n-kc', 'n-buf']));

    await expect(write()).rejects.toBeInstanceOf(ServerBusyError);
    expect(written).toEqual([]);
    expect(raised).toEqual([]);
  });

  it('fails the roster\'s part, mapping no player, when the new provider\'s roster has a player that could not be read, since one missing from it is matched to nobody (#4494)', async () => {
    const players = { providerSeasonIdAtTarget: 'S2026', players: [{ participantId: 'p1', name: 'P', currentExternalId: '1', teamExternalIdAtTarget: 'n-kc', inOpenContest: false }], externalIdsMappedAtTarget: [] };
    const unread: FailedSyncRow = { entityType: SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM_ROSTER_PLAYER, disposition: SyncWriteDisposition.FAILED, failureReason: SyncRowFailureReason.UNREADABLE, error: 'a player has no name', providerCode: ProviderCode.BALLDONTLIE };
    const { service, playersWritten } = harness({ players, unreadPlayers: [unread] });

    await expect(partOf(service, TO_NEXT, 'roster')).rejects.toThrow('1 rows that could not be read, the first: a player has no name');
    expect(playersWritten).toEqual([]);
  });

  it('fails the roster\'s part with a retry, writing nothing, when its write meets a player the plan did not see', async () => {
    const players = { providerSeasonIdAtTarget: 'S2026', players: [{ participantId: 'p1', name: 'P', currentExternalId: '1', teamExternalIdAtTarget: 'n-kc', inOpenContest: false }], externalIdsMappedAtTarget: [] };
    const { service, playersWritten } = harness({ players });

    const { write } = await partOf(service, TO_NEXT, 'roster');
    players.players.push({ participantId: 'p2', name: 'Q', currentExternalId: '2', teamExternalIdAtTarget: 'n-kc', inOpenContest: false });

    await expect(write()).rejects.toBeInstanceOf(ServerBusyError);
    expect(playersWritten).toEqual([]);
  });

  it('still runs the other parts when a Season\'s part fails, and its close resolves nothing and counts only the parts that ran; a retry maps the rest and then resolves (#3005)', async () => {
    const seasons = [
      { sportLeagueSeasonId: 'season-2026', providerSeasonIdAtTarget: 'S2026', games: [game('g1', 'week-1', '2026-09-13T17:00:00Z', ['n-kc', 'n-buf'])] },
      { sportLeagueSeasonId: 'season-2027', providerSeasonIdAtTarget: 'S2027', games: [game('g2', 'week-27', '2027-09-12T17:00:00Z', ['n-kc', 'n-buf'])] },
    ];
    const feedBySeason = { S2026: [theirs('n1', 'nw1', '2026-09-13T17:00:00Z', ['n-kc', 'n-buf'])], S2027: [theirs('n2', 'nw27', '2027-09-12T17:00:00Z', ['n-kc', 'n-buf'])] };
    const down = harness({ seasons, feedBySeason, failingSeason: 'S2026' });

    const plan = await down.service.parts(TO_NEXT);
    for (const part of plan.parts) await (part.fetch === undefined ? part.write() : (await part.fetch().catch(() => null))?.());
    const closed = await plan.close([{ name: 'season:season-2026', error: new Error('The new provider did not answer') }]) as ProviderRemapResult;

    expect(down.written).toEqual([{ games: [{ sportEventRoundMatchGameId: 'g2', externalId: 'n2' }], events: [{ sportEventId: 'week-27', externalId: 'nw27' }] }]);
    expect(down.resolved).toEqual([]);
    expect([closed.changedCount, closed.result.gamesMapped]).toEqual([1, 1]);
    await expect(runRemap(down.service, TO_NEXT)).rejects.toThrow('The new provider did not answer for Season S2026');

    // The retry: Season 2027's Game is mapped now, so only Season 2026's is left to map.
    const retry = harness({ seasons: seasons.slice(0, 1), feedBySeason });
    const done = await runRemap(retry.service, TO_NEXT);
    expect(retry.written).toEqual([{ games: [{ sportEventRoundMatchGameId: 'g1', externalId: 'n1' }], events: [{ sportEventId: 'week-1', externalId: 'nw1' }] }]);
    expect(done.changedCount).toBe(1);
    expect(retry.resolved).toHaveLength(3);
  });

  it('answers no finished re-map when a Season it planned no part for gains a Game to re-map during the run, so the retry plans again, and resolves nothing (#3684)', async () => {
    const seasons: RemapSeasonGames[] = [];
    const { service, resolved } = harness({ seasons });

    const plan = await service.parts(TO_NEXT);
    for (const part of plan.parts) await (part.fetch === undefined ? part.write() : (await part.fetch())());
    seasons.push({ sportLeagueSeasonId: 'season-2027', providerSeasonIdAtTarget: 'S2027', games: [game('g1', 'week-1', '2027-09-12T17:00:00Z', ['n-kc', 'n-buf'])] });

    await expect(plan.close([])).rejects.toBeInstanceOf(ServerBusyError);
    expect(resolved).toEqual([]);
  });

  it('answers a finished re-map when the Seasons it planned no part for still have nothing to re-map by its close', async () => {
    const { service } = harness({ seasons: [{ sportLeagueSeasonId: 'season-2026', providerSeasonIdAtTarget: 'S2026', games: [] }] });

    await expect(runRemap(service, TO_NEXT)).resolves.toEqual(expect.objectContaining({ changedCount: 0 }));
  });

  it('raises an ERROR naming the current provider\'s value for each data mapping the new provider league lacks, and resolves the rest', async () => {
    const { service, raised, resolved } = harness({ missing: [
      { providerValue: 'QB', providerSeasonPlace: null, reason: ProviderSyncFindingReason.POSITION_NOT_AT_TARGET, participantId: null },
      { providerValue: '18', providerSeasonPlace: null, reason: ProviderSyncFindingReason.TEAM_NOT_AT_TARGET, participantId: 'chiefs' },
      { providerValue: null, providerSeasonPlace: { seasonType: ProviderSeasonType.POSTSEASON, place: 1 }, reason: ProviderSyncFindingReason.SLOT_NOT_AT_TARGET, participantId: null },
    ] });

    const result = await runRemap(service, { sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id, fromSportLeagueProviderMappingId: CURRENT.id });

    expect(result).toEqual({ changedCount: 0, result: { missingMappings: 3, gamesMapped: 0, gamesUnmatched: 0, eventsUnmapped: 0, slotGamesConfirmed: 0, slotGamesUnmatched: 0, playersMapped: 0, playersUnmatched: 0, kickoffOverrides: [], identityMappingsAdded: null } });
    expect(raised).toEqual([
      expect.objectContaining({ kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING, severity: ProviderSyncFindingSeverity.ERROR, sportLeagueId: 'nfl', sportEventId: null, providerId: 'provider-old', providerValue: 'QB', participantId: null, providerValueName: null, reason: ProviderSyncFindingReason.POSITION_NOT_AT_TARGET, reasonCount: null }),
      expect.objectContaining({ providerValue: '18', participantId: 'chiefs', reason: ProviderSyncFindingReason.TEAM_NOT_AT_TARGET }),
      expect.objectContaining({ providerValue: null, providerSeasonPlace: { seasonType: ProviderSeasonType.POSTSEASON, place: 1 }, reason: ProviderSyncFindingReason.SLOT_NOT_AT_TARGET }),
    ]);
    expect(resolved).toEqual([
      { providerRowId: 'provider-old', kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING, sportLeagueId: 'nfl', lastSeenBefore: RUN_STARTED },
      { providerRowId: 'provider-old', kind: ProviderSyncFindingKind.REMAP_GAME_UNMATCHED, sportLeagueId: 'nfl', lastSeenBefore: RUN_STARTED },
      { providerRowId: 'provider-new', kind: ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED, sportLeagueId: 'nfl', lastSeenBefore: RUN_STARTED },
    ]);
  });

  it('re-maps nothing and raises nothing for a league with no sync yet, or onto the mapping it already syncs', async () => {
    const missing = [{ providerValue: 'QB', providerSeasonPlace: null, reason: ProviderSyncFindingReason.POSITION_NOT_AT_TARGET, participantId: null }];
    const unsynced = harness({ missing, selected: null });
    expect(await runRemap(unsynced.service, { sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id, fromSportLeagueProviderMappingId: CURRENT.id })).toEqual({ changedCount: 0, result: { missingMappings: 0, gamesMapped: 0, gamesUnmatched: 0, eventsUnmapped: 0, slotGamesConfirmed: 0, slotGamesUnmatched: 0, playersMapped: 0, playersUnmatched: 0, kickoffOverrides: [], identityMappingsAdded: null } });
    const same = harness({ missing });
    expect(await runRemap(same.service, { sportLeagueId: 'nfl', sportLeagueProviderMappingId: CURRENT.id, fromSportLeagueProviderMappingId: CURRENT.id })).toEqual({ changedCount: 0, result: { missingMappings: 0, gamesMapped: 0, gamesUnmatched: 0, eventsUnmapped: 0, slotGamesConfirmed: 0, slotGamesUnmatched: 0, playersMapped: 0, playersUnmatched: 0, kickoffOverrides: [], identityMappingsAdded: null } });
    expect([unsynced.raised, same.raised, unsynced.resolved, same.resolved]).toEqual([[], [], [], []]);
  });

  it('raises a Game the new provider has two games of its two teams on its day for with the reason GAME_AMBIGUOUS_ON_DAY and their count, naming no feed name', async () => {
    const { service, raised } = harness({
      seasons: [{ sportLeagueSeasonId: 'season-2026', providerSeasonIdAtTarget: '2026', games: [game('g1', 'week-1', '2026-09-13T17:00:00Z', ['n-kc', 'n-buf'])] }],
      feedBySeason: { 2026: [
        theirs('n100', 'slate-2026', '2026-09-13T17:00:00Z', ['n-buf', 'n-kc']),
        theirs('n101', 'slate-2026', '2026-09-13T21:00:00Z', ['n-kc', 'n-buf']),
      ] },
    });

    await runRemap(service, { sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id, fromSportLeagueProviderMappingId: CURRENT.id });

    expect(raised).toEqual([expect.objectContaining({
      kind: ProviderSyncFindingKind.REMAP_GAME_UNMATCHED, providerValue: 'old-g1', providerValueName: null,
      reason: ProviderSyncFindingReason.GAME_AMBIGUOUS_ON_DAY, reasonCount: 2,
    })]);
  });

  it('compares each standing kickoff override on a Game the new provider has an id for with its kickoff there, reading each Season once, and leaves out one with no game or Season there (#3288)', async () => {
    const kickoff = (adminOverrideId: string, at: string, externalIdAtTarget: string | null, providerSeasonIdAtTarget: string | null = '2026') => ({ adminOverrideId, sportEventId: 'week-1', sportLeagueSeasonId: 'season-2026', kickoff: { at: new Date(at), precision: StartPrecision.DATE_TIME }, externalIdAtTarget, providerSeasonIdAtTarget });
    const { service, feedReads } = harness({
      seasons: [{ sportLeagueSeasonId: 'season-2026', providerSeasonIdAtTarget: '2026', games: [game('g1', 'week-1', '2026-09-13T17:00:00Z', ['n-kc', 'n-buf'])] }],
      feedBySeason: { 2026: [theirs('n100', 'slate-2026', '2026-09-13T17:00:00Z', ['n-buf', 'n-kc']), theirs('n300', 'slate-2026', '2026-09-27T20:00:00Z', ['n-lv', 'n-kc'])] },
      kickoffOverrides: [
        kickoff('agrees', '2026-09-13T17:00:00Z', 'n100'),
        kickoff('differs', '2026-09-27T17:00:00Z', 'n300'),
        kickoff('no-game-there', '2026-10-04T17:00:00Z', null),
        kickoff('not-in-feed', '2026-10-11T17:00:00Z', 'n999'),
        kickoff('no-season-there', '2027-09-12T17:00:00Z', 'n100', null),
      ],
    });

    const result = await runRemap(service, { sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id, fromSportLeagueProviderMappingId: CURRENT.id });

    expect(result.result.kickoffOverrides).toEqual([{ adminOverrideId: 'agrees', agrees: true }, { adminOverrideId: 'differs', agrees: false }]);
    expect(feedReads).toEqual(['2026']);
  });

  it('compares a kickoff override by the fact\'s one equality: the same instant at day precision is not the same kickoff, and a Game with no kickoff agrees with nothing (#3288)', async () => {
    const { service } = harness({
      feedBySeason: { 2026: [theirs('n100', 'slate-2026', '2026-09-13T00:00:00Z', ['n-buf', 'n-kc'])] },
      kickoffOverrides: [
        { adminOverrideId: 'day-only', sportEventId: 'week-1', sportLeagueSeasonId: 'season-2026', kickoff: { at: new Date('2026-09-13T00:00:00Z'), precision: StartPrecision.DATE }, externalIdAtTarget: 'n100', providerSeasonIdAtTarget: '2026' },
        { adminOverrideId: 'no-kickoff', sportEventId: 'week-1', sportLeagueSeasonId: 'season-2026', kickoff: null, externalIdAtTarget: 'n100', providerSeasonIdAtTarget: '2026' },
      ],
    });

    const result = await runRemap(service, { sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id, fromSportLeagueProviderMappingId: CURRENT.id });

    expect(result.result.kickoffOverrides).toEqual([{ adminOverrideId: 'day-only', agrees: false }, { adminOverrideId: 'no-kickoff', agrees: false }]);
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
      unmappedEvents: [{ sportEventId: 'golf-open', sportLeagueSeasonId: 'season-2026', name: 'The Open', weekName: null, currentExternalId: 'old-open' }],
    });

    const result = await runRemap(service, { sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id, fromSportLeagueProviderMappingId: CURRENT.id });

    expect(feedReads).toEqual(['2026']);
    expect(written).toEqual([{
      games: [{ sportEventRoundMatchGameId: 'g1', externalId: 'n100' }, { sportEventRoundMatchGameId: 'g3', externalId: 'n200' }],
      events: [{ sportEventId: 'week-1', externalId: 'slate-2026' }],
    }]);
    expect(raised).toEqual([
      expect.objectContaining({ kind: ProviderSyncFindingKind.REMAP_GAME_UNMATCHED, severity: ProviderSyncFindingSeverity.ERROR, sportEventId: 'week-1', providerId: 'provider-old', providerValue: 'old-g2', providerValueName: null, reason: ProviderSyncFindingReason.GAME_NONE_ON_DAY, reasonCount: null }),
      expect.objectContaining({ kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING, severity: ProviderSyncFindingSeverity.ERROR, sportEventId: 'golf-open', providerValue: 'old-open', providerValueName: null, reason: ProviderSyncFindingReason.EVENT_NOT_AT_TARGET }),
    ]);
    expect(result).toEqual({ changedCount: 2, result: { missingMappings: 0, gamesMapped: 2, gamesUnmatched: 1, eventsUnmapped: 1, slotGamesConfirmed: 0, slotGamesUnmatched: 0, playersMapped: 0, playersUnmatched: 0, kickoffOverrides: [], identityMappingsAdded: null } });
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

    await runRemap(service, { sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id, fromSportLeagueProviderMappingId: CURRENT.id });

    expect(written).toEqual([{ games: [{ sportEventRoundMatchGameId: 'g1', externalId: 'n100' }, { sportEventRoundMatchGameId: 'g2', externalId: 'n200' }], events: [] }]);
  });

  it('maps a player only to the one new-provider player on his team who states his current id, never by name; raises an ERROR for an unmatched player an open contest counts and a WARNING on each new-provider player left over', async () => {
    const mahomes = { participantId: 'mahomes', name: 'Patrick Mahomes', weekName: null, currentExternalId: 'old-15', teamExternalIdAtTarget: 'n-kc', inOpenContest: true };
    // Two players named Josh Allen: the new provider states neither's old id, so neither is guessed.
    const allenBuf = { participantId: 'allen-buf', name: 'Josh Allen', weekName: null, currentExternalId: 'old-17', teamExternalIdAtTarget: 'n-buf', inOpenContest: true };
    const allenJax = { participantId: 'allen-jax', name: 'Josh Allen', weekName: null, currentExternalId: 'old-41', teamExternalIdAtTarget: 'n-jax', inOpenContest: false };
    // Traded: the new provider states his old id, but on another team.
    const traded = { participantId: 'traded', name: 'Traded Player', weekName: null, currentExternalId: 'old-80', teamExternalIdAtTarget: 'n-den', inOpenContest: false };
    const roster = (externalId: string, name: string, teamExternalId: string, oldId?: string): ProviderRosterPlayer => ({
      externalId, name, teamExternalId, teamName: teamExternalId, positionCode: 'QB',
      ...(oldId !== undefined && { crossReferenceIds: [{ providerCode: ProviderCode.BALLDONTLIE, externalId: oldId }] }),
    });
    const { service, raised, playersWritten } = harness({
      players: { providerSeasonIdAtTarget: '2026', players: [mahomes, allenBuf, allenJax, traded], externalIdsMappedAtTarget: ['n-already'] },
      rosterBySeason: { 2026: [
        roster('n-15', 'Patrick Mahomes', 'n-kc', 'old-15'),
        roster('n-17', 'Josh Allen', 'n-buf'),
        roster('n-41', 'Josh Allen', 'n-jax'),
        roster('n-80', 'Traded Player', 'n-kc', 'old-80'),
        roster('n-already', 'Mapped Before', 'n-kc'),
      ] },
    });

    const result = await runRemap(service, { sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id, fromSportLeagueProviderMappingId: CURRENT.id });

    expect(playersWritten).toEqual([{ participantId: 'mahomes', externalId: 'n-15' }]);
    expect(raised).toEqual([
      expect.objectContaining({ kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING, severity: ProviderSyncFindingSeverity.ERROR, providerId: 'provider-old', providerValue: 'old-17', participantId: 'allen-buf', providerValueName: null, reason: ProviderSyncFindingReason.PLAYER_NOT_AT_TARGET }),
      expect.objectContaining({ kind: ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED, severity: ProviderSyncFindingSeverity.WARNING, providerId: 'provider-new', providerValue: 'n-17', providerValueName: 'Josh Allen' }),
      expect.objectContaining({ kind: ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED, providerValue: 'n-41' }),
      expect.objectContaining({ kind: ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED, providerValue: 'n-80' }),
    ]);
    expect(result.result).toEqual(expect.objectContaining({ playersMapped: 1, playersUnmatched: 3 }));
  });

  it('maps neither of two of our players whose stated id points at the same new-provider player', async () => {
    const player = (participantId: string) => ({ participantId, name: 'Same Id', weekName: null, currentExternalId: 'old-9', teamExternalIdAtTarget: 'n-kc', inOpenContest: false });
    const { service, playersWritten, raised } = harness({
      players: { providerSeasonIdAtTarget: '2026', players: [player('a'), player('b')], externalIdsMappedAtTarget: [] },
      rosterBySeason: { 2026: [{ externalId: 'n-9', name: 'Same Id', teamExternalId: 'n-kc', teamName: 'KC', positionCode: 'QB', crossReferenceIds: [{ providerCode: ProviderCode.BALLDONTLIE, externalId: 'old-9' }] }] },
    });

    await runRemap(service, { sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id, fromSportLeagueProviderMappingId: CURRENT.id });

    expect(playersWritten).toEqual([]);
    expect(raised).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED, providerValue: 'n-9' })]);
  });

  it('copies each Game\'s id unchanged onto another provider league of the same provider, whose ids are the same, and re-maps no event or player and reads no feed', async () => {
    const { service, raised, written, playersWritten, feedReads } = harness({
      seasons: [{ sportLeagueSeasonId: 'season-2026', providerSeasonIdAtTarget: '2026', games: [game('g1', 'week-1', '2026-09-13T17:00:00Z', ['n-kc', 'n-buf'])] }],
      unmappedEvents: [{ sportEventId: 'week-1', sportLeagueSeasonId: 'season-2026', name: 'Week 1', weekName: null, currentExternalId: 'slate' }],
      players: { providerSeasonIdAtTarget: '2026', players: [{ participantId: 'p', name: 'P', currentExternalId: '1', teamExternalIdAtTarget: 'n-kc', inOpenContest: true }], externalIdsMappedAtTarget: [] },
    });

    const result = await runRemap(service, { sportLeagueId: 'nfl', sportLeagueProviderMappingId: SAME_PROVIDER.id, fromSportLeagueProviderMappingId: CURRENT.id });

    expect([raised, playersWritten, feedReads]).toEqual([[], [], []]);
    expect(written).toEqual([{ games: [{ sportEventRoundMatchGameId: 'g1', externalId: 'old-g1' }], events: [] }]);
    expect(result.changedCount).toBe(1);
  });

  it('confirms each slot game a root admin confirmed for the new provider league as the same game there, and raises an ERROR naming the slot for one whose Game is not matched', async () => {
    const { service, raised, confirmedWritten } = harness({
      confirmed: [
        { seasonSlotId: 'rose-bowl', sportLeagueSeasonId: 'season-2026', currentExternalId: 'old-501', externalIdAtTarget: 'n-501' },
        { seasonSlotId: 'sugar-bowl', sportLeagueSeasonId: 'season-2026', currentExternalId: 'old-502', externalIdAtTarget: null },
      ],
    });

    const result = await runRemap(service, { sportLeagueId: 'nfl', sportLeagueProviderMappingId: NEXT.id, fromSportLeagueProviderMappingId: CURRENT.id });

    expect(confirmedWritten).toEqual([{ seasonSlotId: 'rose-bowl', externalId: 'n-501' }]);
    expect(raised).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.REMAP_GAME_UNMATCHED, severity: ProviderSyncFindingSeverity.ERROR, seasonSlotId: 'sugar-bowl', sportEventId: null, providerValue: 'old-502' })]);
    expect(result.result).toEqual(expect.objectContaining({ slotGamesConfirmed: 1, slotGamesUnmatched: 1 }));
  });
});
