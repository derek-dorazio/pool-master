import { randomUUID } from 'node:crypto';
import type { ApiErrorCode } from '@poolmaster/contract';
import { statusOf } from '../../support/api-error-definitions';
import type { GameNamedAtProvider, ProviderDocumentWrite, SportEventReadBy } from '@poolmaster/shared/db';
import {
  JobStartedAs,
  BackgroundJobType,
  JobTrigger,
  ProviderCode,
  ProviderSyncStart,
  ProviderWebhookEventSet,
  Sport,
  SportEventStatus,
  type BackgroundJobRequest,
  type ProviderLeagueSettings,
  ProviderSyncKind,
  type ProviderSettings,
  type SportEvent,
  type ProviderRowRef,
} from '@poolmaster/shared/domain';
import { ProviderDocumentSchema, providerDocumentExampleOf, type ProviderDocumentWire } from '@poolmaster/shared/dto';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs/background-job-queue';
import { ProviderDocumentService, requireCurrentShapeVersion } from '../../../packages/core-api/src/modules/ingestion/provider-document-service';
import { buildSportEvent } from '../../factories';
import { balldontlieTestProvider, POOLMASTER_TEST_PROVIDER_ID, providerRowOf } from '../../support/balldontlie-provider-rows';
import {
  boxScoresDocumentWire,
  DOCUMENT_LEAGUE_CODE,
  DOCUMENT_SEASON_ID,
  eventsDocumentWire,
  fieldDocumentWire,
  rosterDocumentWire,
  scoresDocumentWire,
} from '../../support/provider-documents';
import { testCurrentJobStart, withTestJobStart, calledVia, viaAdmin } from '../../support/in-memory-background-jobs';

// Loading a provider document (#3282): stored as the newest of its scope with the syncs of its
// kind, in one write, or refused naming what the document names that is not there.

const NOW = new Date('2026-07-01T12:00:00.000Z');
const ADMIN = randomUUID();

const LEAGUE: ProviderLeagueSettings = {
  id: randomUUID(),
  providerId: POOLMASTER_TEST_PROVIDER_ID,
  code: DOCUMENT_LEAGUE_CODE,
  name: 'Harbor Tour',
  sport: Sport.GOLF,
  pollRankCount: null,
  webhookEventSet: ProviderWebhookEventSet.NONE,
  quietAfterMinutes: 90,
  typicalGameMinutes: 150,
  statCorrectionHours: 120,
  loadExpectations: [],
  isEnabled: true,
  listsPlayers: true,
};

const POOLMASTER: ProviderSettings = {
  id: POOLMASTER_TEST_PROVIDER_ID,
  code: ProviderCode.POOLMASTER,
  name: 'PoolMaster',
  syncStart: ProviderSyncStart.ON_LOAD,
  connection: null,
  webhooksEnabled: false,
  hasPlayerStats: false,
  namesOurKeys: true,
  isEnabled: true,
  leagues: [LEAGUE],
};

/** An event its provider syncs, in a status that takes both event syncs. */
function syncedEvent(overrides: Partial<SportEvent> = {}): SportEvent {
  return buildSportEvent({ id: randomUUID(), status: SportEventStatus.IN_PROGRESS, syncProviderCode: ProviderCode.POOLMASTER, ...overrides });
}

/** A Game of the event, named `providerGameId` by the provider league. */
function gameOf(event: SportEvent, providerGameId: string): GameNamedAtProvider {
  return { sportLeagueId: event.sportLeagueId, sportEventId: event.id, sportEventRoundMatchGameId: randomUUID(), providerGameId };
}

/** A final game of a game scores document. */
function scoredGame(providerGameId: string) {
  return { providerGameId, homeTeamExternalId: 'home', awayTeamExternalId: 'away', state: 'FINAL' as const, homeScore: 21, awayScore: 17 };
}

function setup({
  providers = [POOLMASTER] as ProviderSettings[], events = [] as SportEvent[], seasons = [] as { sportLeagueId: string; sportLeagueSeasonId: string }[], games = [] as GameNamedAtProvider[],
  mappingIds = ['mapping-1'], allowsTestData = true,
} = {}) {
  // The rows as the load's own reads find them (#3383): a league by its provider's and its own code, a provider by its code.
  const findRowByCode = jest.fn((code: ProviderCode) => Promise.resolve(providers.find((provider) => provider.code === code) ?? null));
  const findLeagueByCode = jest.fn((code: ProviderCode, leagueCode: string) => {
    const provider = providers.find((each) => each.code === code);
    const league = provider?.leagues.find((each) => each.code === leagueCode);
    return Promise.resolve(provider === undefined || league === undefined ? null : { provider: providerRowOf(provider), league });
  });
  const stored: { write: ProviderDocumentWrite; jobs: readonly BackgroundJobRequest[] }[] = [];
  const wake = jest.fn();
  const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP,
    jobs: { enqueueAll: jest.fn(), enqueueReturning: jest.fn(), requeueFailed: jest.fn(), requeueFailedItems: jest.fn(), requeueFailedItem: jest.fn() },
    currentStart: testCurrentJobStart,
    now: () => NOW,
  });
  queue.wakes({ wake });
  const documents = {
    store: jest.fn((write: ProviderDocumentWrite, jobs: readonly BackgroundJobRequest[]) => { stored.push({ write, jobs }); return Promise.resolve({ id: 'doc-1' }); }),
  };
  const findMappingIdsSyncing = jest.fn((_providerLeagueId: string, _kind: ProviderSyncKind) => Promise.resolve(mappingIds));
  const findSeasons = jest.fn((_providerLeagueId: string, _kind: ProviderSyncKind, _providerSeasonId: string) => Promise.resolve(seasons));
  const findReadBy = jest.fn((_read: SportEventReadBy) => Promise.resolve(events.map((event) => ({ id: event.id, sportLeagueId: event.sportLeagueId }))));
  // The Games named by the ids asked, as the read answers them.
  const findGames = jest.fn((_providerLeagueId: string, _kind: ProviderSyncKind, ids: readonly string[]) => Promise.resolve(games.filter((game) => ids.includes(game.providerGameId))));
  const resolveLoadOverdueOfLoad = jest.fn((_provider: ProviderRowRef, _load: { sportLeagueIds: readonly string[]; syncKind: ProviderSyncKind }) => Promise.resolve(0));
  const service = calledVia(new ProviderDocumentService({
    providers: { findRowByCode, findLeagueByCode },
    documents,
    sportLeagues: { findMappingIdsSyncing },
    seasons: { findNamedAtProviderLeague: findSeasons },
    sportEvents: { findSyncDetails: jest.fn().mockResolvedValue(events), findReadBy },
    games: { findNamedAtProviderLeague: findGames },
    jobs: queue,
    findings: { resolveLoadOverdueOfLoad },
    allowsTestData,
    now: () => NOW,
  }), viaAdmin(ADMIN));
  const load = (wire: ProviderDocumentWire) => service.load(ProviderDocumentSchema.decode(wire), ADMIN);
  return { load, stored, findSeasons, findReadBy, findGames, wake, findRowByCode, findLeagueByCode, resolveLoadOverdueOfLoad };
}

describe('ProviderDocumentService.load', () => {
  it('stores an EVENTS document as it was sent, under its Season, with one events sync for each Season it is for, in one write', async () => {
    const seasons = [{ sportLeagueId: randomUUID(), sportLeagueSeasonId: randomUUID() }, { sportLeagueId: randomUUID(), sportLeagueSeasonId: randomUUID() }];
    const { load, stored, findSeasons, wake } = setup({ seasons });
    const wire = eventsDocumentWire();

    const loaded = await load(wire);

    expect(loaded).toEqual({ providerDocumentId: 'doc-1', syncsQueued: 2, gamesNotHeld: [] });
    expect(findSeasons).toHaveBeenCalledWith(LEAGUE.id, ProviderSyncKind.EVENTS, DOCUMENT_SEASON_ID);
    expect(stored).toHaveLength(1);
    expect(stored[0].write).toEqual({ providerLeagueId: LEAGUE.id, scope: { syncKind: 'EVENTS', providerSeasonId: DOCUMENT_SEASON_ID }, shapeVersion: 4, document: wire, loadedByUserId: ADMIN, loadedAt: NOW });
    expect(stored[0].jobs.map((job) => [job.type, job.payload])).toEqual(seasons.map((season) => [BackgroundJobType.SYNC_LEAGUE_EVENTS, { of: 'SEASON', ...season }]));
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('stores exactly the checked shape: a key the document schema does not name is not stored', async () => {
    const { load, stored } = setup({ seasons: [{ sportLeagueId: randomUUID(), sportLeagueSeasonId: randomUUID() }] });
    const wire = eventsDocumentWire();

    await load({ ...wire, notInTheSchema: 'x'.repeat(100) } as ProviderDocumentWire);

    expect(stored[0].write.document).toEqual(wire);
  });

  it('refuses a document for a provider league that is switched off (409 PROVIDER_LEAGUE_DISABLED), storing nothing and reading no target', async () => {
    const { load, stored, findSeasons } = setup({ providers: [{ ...POOLMASTER, leagues: [{ ...LEAGUE, isEnabled: false }] }] });

    await expect(load(eventsDocumentWire())).rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_DISABLED', message: expect.stringContaining(LEAGUE.name) as unknown });
    expect(stored).toEqual([]);
    expect(findSeasons).not.toHaveBeenCalled();
  });

  it('starts every sync as the admin who loaded the document, keyed to the document\'s provider', async () => {
    const { load, stored } = setup({ seasons: [{ sportLeagueId: randomUUID(), sportLeagueSeasonId: randomUUID() }] });

    // Inside the root admin route's scope, which the job's start comes from (#3152).
    await withTestJobStart({ trigger: JobTrigger.ADMIN, startedByUserId: ADMIN }, () => load(eventsDocumentWire()));

    expect(stored[0].jobs[0]).toMatchObject({ start: { trigger: JobTrigger.ADMIN, startedByUserId: ADMIN }, startedAs: JobStartedAs.FOLLOW_UP });
  });

  it('queues one roster sync for a league, however many of its Seasons the provider names by the document\'s id', async () => {
    const sportLeagueId = randomUUID();
    const { load, stored } = setup({ seasons: [{ sportLeagueId, sportLeagueSeasonId: randomUUID() }, { sportLeagueId, sportLeagueSeasonId: randomUUID() }] });

    await expect(load(rosterDocumentWire())).resolves.toMatchObject({ syncsQueued: 1 });
    expect(stored[0].jobs.map((job) => [job.type, job.payload])).toEqual([[BackgroundJobType.SYNC_LEAGUE_ROSTER, { sportLeagueId }]]);
  });

  it('queues a FIELD sync for each event of a Season read by the document\'s id, and none for one whose status takes no field sync', async () => {
    const [first, second] = [syncedEvent(), syncedEvent({ status: SportEventStatus.SCHEDULED })];
    const cancelled = syncedEvent({ status: SportEventStatus.CANCELLED });
    const season = { sportLeagueId: first.sportLeagueId, sportLeagueSeasonId: randomUUID() };
    const { load, stored, findReadBy } = setup({ events: [first, second, cancelled], seasons: [season] });

    const loaded = await load(fieldDocumentWire({ eventReadId: DOCUMENT_SEASON_ID }));

    expect(loaded.syncsQueued).toBe(2);
    expect(findReadBy).toHaveBeenCalledWith({ sportLeagueProviderMappingIds: ['mapping-1'], kind: ProviderSyncKind.FIELD, eventReadId: DOCUMENT_SEASON_ID, sportLeagueSeasonIds: [season.sportLeagueSeasonId] });
    expect(stored[0].write.scope).toEqual({ syncKind: 'FIELD', eventReadId: DOCUMENT_SEASON_ID });
    expect(stored[0].jobs.map((job) => [job.type, job.payload])).toEqual([first, second].map((event) => [BackgroundJobType.SYNC_EVENT_FIELD, { of: 'OWN_RUN', sportEventId: event.id }]));
  });

  it('asks for no event and no Season when no league syncs the kind from the provider league, and refuses the document', async () => {
    const { load, stored, findSeasons, findReadBy } = setup({ events: [syncedEvent()], mappingIds: [] });

    await expect(load(fieldDocumentWire())).rejects.toMatchObject({ code: 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN' });

    expect(findSeasons).not.toHaveBeenCalled();
    expect(findReadBy).not.toHaveBeenCalled();
    expect(stored).toEqual([]);
  });

  it('queues a SCORES sync only for the events that take scores now', async () => {
    const playing = syncedEvent();
    const cancelled = syncedEvent({ status: SportEventStatus.CANCELLED });
    const { load, stored } = setup({ events: [playing, cancelled], games: [gameOf(playing, 'game-1'), gameOf(cancelled, 'game-2')] });

    await load(scoresDocumentWire({ scores: { category: 'GAME', games: [scoredGame('game-1'), scoredGame('game-2')] } }));

    expect(stored[0].jobs.map((job) => [job.type, job.payload])).toEqual([[BackgroundJobType.SYNC_EVENT_SCORES, { of: 'OWN_RUN', sportEventId: playing.id }]]);
  });

  it('queues one box score sync for each event the document\'s lines name a Game of, with that event\'s Games in id order', async () => {
    const [eventA, eventB, sportLeagueId] = [randomUUID(), randomUUID(), randomUUID()];
    const games = [
      { sportLeagueId, sportEventId: eventA, sportEventRoundMatchGameId: randomUUID(), providerGameId: 'game-1' },
      { sportLeagueId, sportEventId: eventA, sportEventRoundMatchGameId: randomUUID(), providerGameId: 'game-1' },
      { sportLeagueId, sportEventId: eventB, sportEventRoundMatchGameId: randomUUID(), providerGameId: 'game-2' },
    ];
    const line = (providerGameId: string) => ({ providerGameId, playerExternalId: 'p-1', playerName: null, teamExternalId: null, stats: [] });
    const { load, stored, findGames } = setup({ games });

    await load(boxScoresDocumentWire({ lines: [line('game-1'), line('game-1'), line('game-2')] }));

    expect(findGames).toHaveBeenCalledWith(LEAGUE.id, ProviderSyncKind.BOX_SCORES, ['game-1', 'game-2']);
    expect(stored[0].jobs.map((job) => [job.type, job.payload])).toEqual([
      [BackgroundJobType.SYNC_EVENT_BOX_SCORES, { sportLeagueId, sportEventId: eventA, sportEventRoundMatchGameIds: [games[0].sportEventRoundMatchGameId, games[1].sportEventRoundMatchGameId].sort() }],
      [BackgroundJobType.SYNC_EVENT_BOX_SCORES, { sportLeagueId, sportEventId: eventB, sportEventRoundMatchGameIds: [games[2].sportEventRoundMatchGameId] }],
    ]);
  });

  it('reads the league with its provider once for a load, and the provider alone only to say which of the two is missing', async () => {
    const seasons = [{ sportLeagueId: randomUUID(), sportLeagueSeasonId: randomUUID() }];
    const found = setup({ seasons });
    const unknown = setup({ providers: [{ ...POOLMASTER, leagues: [] }] });

    await expect(found.load(eventsDocumentWire())).resolves.toEqual({ providerDocumentId: 'doc-1', syncsQueued: 1, gamesNotHeld: [] });
    await expect(unknown.load(eventsDocumentWire())).rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_NOT_FOUND' });

    expect(found.findLeagueByCode).toHaveBeenCalledTimes(1);
    expect(found.findRowByCode).not.toHaveBeenCalled();
    expect(unknown.findRowByCode).toHaveBeenCalledTimes(1);
  });

  it('syncs game scores only for the events whose own Games the document names, with no FIELD document loaded, and lists each game no Game holds; scores not by game need no Game (#3288)', async () => {
    const [named, unnamed] = [syncedEvent(), syncedEvent()];
    const games = setup({ events: [named, unnamed], games: [gameOf(named, 'game-1')] });
    const strokePlay = setup({ events: [named] });

    const loaded = await games.load(scoresDocumentWire({ scores: { category: 'GAME', games: [scoredGame('game-1'), scoredGame('game-9'), scoredGame('game-1')] } }));
    const golf = await strokePlay.load(scoresDocumentWire({ scores: { category: 'GOLF', externalEventId: '2026', rounds: [] } }));

    expect(games.findGames).toHaveBeenCalledWith(LEAGUE.id, ProviderSyncKind.SCORES, ['game-1', 'game-9']);
    expect(games.stored[0].jobs.map((job) => job.payload)).toEqual([{ of: 'OWN_RUN', sportEventId: named.id }]);
    expect(loaded).toEqual({ providerDocumentId: 'doc-1', syncsQueued: 1, gamesNotHeld: ['game-9'] });
    expect(strokePlay.findGames).not.toHaveBeenCalled();
    expect(golf).toEqual({ providerDocumentId: 'doc-1', syncsQueued: 1, gamesNotHeld: [] });
  });

  it('resolves the load overdue findings about its kind in the leagues it is for, each league once, under the provider\'s row', async () => {
    const sportLeagueId = randomUUID();
    const seasons = [{ sportLeagueId, sportLeagueSeasonId: randomUUID() }, { sportLeagueId, sportLeagueSeasonId: randomUUID() }];
    const { load, resolveLoadOverdueOfLoad } = setup({ seasons });

    await load(eventsDocumentWire());

    expect(resolveLoadOverdueOfLoad.mock.calls).toEqual([[expect.objectContaining({ id: POOLMASTER.id, code: ProviderCode.POOLMASTER }), { sportLeagueIds: [sportLeagueId], syncKind: 'EVENTS' }]]);
  });

  it('resolves an event document\'s kind for the league of every event read by its id, whether or not the event takes a sync now', async () => {
    const playing = syncedEvent();
    const cancelled = syncedEvent({ status: SportEventStatus.CANCELLED });
    const { load, resolveLoadOverdueOfLoad } = setup({ events: [playing, cancelled] });

    await load(fieldDocumentWire());

    expect(resolveLoadOverdueOfLoad.mock.calls).toEqual([[expect.objectContaining({ id: POOLMASTER.id, code: ProviderCode.POOLMASTER }), { sportLeagueIds: [...new Set([playing.sportLeagueId, cancelled.sportLeagueId])], syncKind: 'FIELD' }]]);
  });

  describe('a test data document (#3282)', () => {
    const TEST_DATA: ProviderSettings = { ...POOLMASTER, id: randomUUID(), code: ProviderCode.TEST_DATA, name: 'Test data' };
    const seasons = [{ sportLeagueId: randomUUID(), sportLeagueSeasonId: randomUUID() }];

    it('loads where the environment allows test data', async () => {
      const { load, stored } = setup({ providers: [TEST_DATA], seasons });

      await expect(load(eventsDocumentWire({ providerCode: 'TEST_DATA' }))).resolves.toEqual({ providerDocumentId: 'doc-1', syncsQueued: 1, gamesNotHeld: [] });
      expect(stored).toHaveLength(1);
    });

    it('is refused with 403 TEST_DATA_NOT_ALLOWED where it does not, storing nothing, queueing nothing and resolving nothing', async () => {
      const { load, stored, wake, findSeasons, resolveLoadOverdueOfLoad } = setup({ providers: [TEST_DATA], seasons, allowsTestData: false });

      await expect(load(eventsDocumentWire({ providerCode: 'TEST_DATA' }))).rejects.toMatchObject({ code: 'TEST_DATA_NOT_ALLOWED' });
      expect(stored).toEqual([]);
      expect(wake).not.toHaveBeenCalled();
      expect(findSeasons).not.toHaveBeenCalled();
      expect(resolveLoadOverdueOfLoad).not.toHaveBeenCalled();
    });

    it('does not hold back another provider\'s document where test data is not allowed', async () => {
      const { load, stored } = setup({ seasons, allowsTestData: false });

      await load(eventsDocumentWire());

      expect(stored).toHaveLength(1);
    });
  });

  describe('a refused load stores nothing and queues nothing', () => {
    const refusals: readonly (readonly [string, Parameters<typeof setup>[0], ProviderDocumentWire, number, string, string])[] = [
      ['a provider with no row', { providers: [] }, eventsDocumentWire(), 404, 'PROVIDER_NOT_FOUND', 'There is no provider POOLMASTER.'],
      ['a provider the API calls over the network', {}, eventsDocumentWire({ providerCode: 'BALLDONTLIE', providerLeagueCode: 'pga' }), 422, 'PROVIDER_TAKES_NO_DOCUMENTS', 'BALLDONTLIE is read over the network, so it takes no loaded documents.'],
      ['a league code the provider has none of', {}, eventsDocumentWire({ providerLeagueCode: 'elsewhere' }), 404, 'PROVIDER_LEAGUE_NOT_FOUND', 'PoolMaster has no league with the code "elsewhere".'],
      ['a Season id no syncing league has', {}, eventsDocumentWire(), 422, 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN', 'No league syncing from PoolMaster Harbor Tour has a Season with the provider id "2026". Give the Season that id first.'],
      ['an id no synced event is read by', {}, fieldDocumentWire(), 422, 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN', 'No event synced from PoolMaster Harbor Tour is read by the id "open-1". Load the EVENTS document that states it first.'],
      ['an event whose status takes no sync of the kind', { events: [syncedEvent({ status: SportEventStatus.CANCELLED })] }, fieldDocumentWire(), 409, 'PROVIDER_DOCUMENT_NOTHING_TO_SYNC', 'No event read by the id "open-1" takes a FIELD sync now.'],
      ['game scores none of whose games is a Game of the events read by the id', { events: [syncedEvent()] }, scoresDocumentWire({ scores: { category: 'GAME', games: [scoredGame('game-9')] } }), 409, 'PROVIDER_DOCUMENT_NOTHING_TO_SYNC', 'None of the document\'s games is a Game of an event read by the id "2026".'],
      ['box score lines naming no synced Game', {}, boxScoresDocumentWire(), 422, 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN', 'No Game synced from PoolMaster Harbor Tour has one of the game ids the document\'s lines name. Load the FIELD document that states the games first.'],
    ];

    it.each(refusals)('refuses a document for %s, saying which', async (_what, world, wire, statusCode, code, message) => {
      const { load, stored, wake, resolveLoadOverdueOfLoad } = setup({ providers: [POOLMASTER, balldontlieTestProvider()], ...world });

      await expect(load(wire)).rejects.toMatchObject({ code, message });
      expect(statusOf(code as ApiErrorCode)).toBe(statusCode);
      expect(stored).toEqual([]);
      expect(wake).not.toHaveBeenCalled();
      expect(resolveLoadOverdueOfLoad).not.toHaveBeenCalled();
    });
  });
});

describe('ProviderDocumentService.load of a sample (#3283)', () => {
  /** A sample as its download answers it: the kind's example with the header filled from a scope. */
  function sampleOf<Kind extends ProviderSyncKind>(kind: Kind) {
    return { ...providerDocumentExampleOf(kind), providerLeagueCode: DOCUMENT_LEAGUE_CODE };
  }

  it.each(Object.values(ProviderSyncKind))('refuses a %s sample sent back with its body unchanged (422 PROVIDER_DOCUMENT_IS_THE_SAMPLE), storing nothing and reading nothing', async (kind) => {
    const { load, stored, findLeagueByCode } = setup();

    await expect(load(sampleOf(kind))).rejects.toMatchObject({ code: 'PROVIDER_DOCUMENT_IS_THE_SAMPLE' });

    expect(findLeagueByCode).not.toHaveBeenCalled();
    expect(stored).toEqual([]);
  });

  it('refuses an unchanged sample whatever its header names, and however its dates are spelled', async () => {
    const { load } = setup();
    const sample = sampleOf(ProviderSyncKind.EVENTS);
    const respelled = { ...sample, providerSeasonId: DOCUMENT_SEASON_ID, events: sample.events.map((event) => ({ ...event, startDate: event.startDate.replace('.000Z', 'Z') })) };

    await expect(load(respelled)).rejects.toMatchObject({ code: 'PROVIDER_DOCUMENT_IS_THE_SAMPLE' });
  });

  it('loads a sample whose body was edited, as any document', async () => {
    const event = syncedEvent();
    const { load, stored } = setup({ events: [event] });
    const sample = sampleOf(ProviderSyncKind.FIELD);
    const edited = { ...sample, eventReadId: 'open-1', event: { ...sample.event, participants: [{ externalId: 'g-1', name: 'Ada Stone' }] } };

    await expect(load(edited)).resolves.toMatchObject({ syncsQueued: 1 });
    expect(stored).toHaveLength(1);
  });
});

describe('requireCurrentShapeVersion', () => {
  it('passes a document written in its kind\'s current shape version', () => {
    expect(() => requireCurrentShapeVersion({ kind: 'FIELD', shapeVersion: 4 })).not.toThrow();
  });

  it('refuses another version with 422, naming the kind and both versions', () => {
    const refused = (): unknown => {
      try {
        requireCurrentShapeVersion({ kind: 'FIELD', shapeVersion: 3 });
        return null;
      } catch (error) {
        return error;
      }
    };

    expect(refused()).toMatchObject({
      code: 'PROVIDER_DOCUMENT_SHAPE_VERSION',
      message: 'FIELD documents are shape version 4, and this one is written in version 3.',
    });
  });
});
