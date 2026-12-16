import { randomUUID } from 'node:crypto';
import type { ProviderDocumentGameTarget, ProviderDocumentWrite } from '@poolmaster/shared/db';
import {
  BackgroundJobType,
  JobTrigger,
  ProviderCode,
  ProviderSyncStart,
  ProviderWebhookEventSet,
  Sport,
  SportEventStatus,
  type BackgroundJobRequest,
  type ProviderLeagueSettings,
  type ProviderSyncKind,
  type ProviderSettings,
  type SportEvent,
} from '@poolmaster/shared/domain';
import { ProviderDocumentSchema, type ProviderDocumentWire } from '@poolmaster/shared/dto';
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
import { testCurrentJobStart, withTestJobStart } from '../../support/in-memory-background-jobs';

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
  webhookEventSet: ProviderWebhookEventSet.NONE,
  quietAfterMinutes: 90,
  typicalGameMinutes: 150,
  statCorrectionHours: 120,
  loadExpectations: [],
  isEnabled: true,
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
  return buildSportEvent({ id: randomUUID(), status: SportEventStatus.IN_PROGRESS, syncProviderId: 'poolmaster', ...overrides });
}

function setup({
  providers = [POOLMASTER] as ProviderSettings[], events = [] as SportEvent[], seasons = [] as { sportLeagueId: string; sportLeagueSeasonId: string }[], games = [] as ProviderDocumentGameTarget[],
  /** Whether a FIELD document is loaded for the id an event-scoped document names. */
  fieldLoaded = true,
  allowsTestData = true,
} = {}) {
  // The rows as the load's own reads find them (#3383): a league by its provider's and its own code, a provider by its code.
  const findByCode = jest.fn((code: ProviderCode) => Promise.resolve(providers.find((provider) => provider.code === code) ?? null));
  const findLeagueByCode = jest.fn((code: ProviderCode, leagueCode: string) => {
    const provider = providers.find((each) => each.code === code);
    const league = provider?.leagues.find((each) => each.code === leagueCode);
    return Promise.resolve(provider === undefined || league === undefined ? null : { provider: providerRowOf(provider), league });
  });
  const stored: { write: ProviderDocumentWrite; jobs: readonly BackgroundJobRequest[] }[] = [];
  const wake = jest.fn();
  const queue = new BackgroundJobQueue({
    jobs: { enqueueAll: jest.fn(), enqueueReturning: jest.fn(), requeueFailed: jest.fn() },
    currentStart: testCurrentJobStart,
    now: () => NOW,
    providerIdOf: (code) => providers.find((provider) => provider.code === code)?.id,
  });
  queue.wakes({ wake });
  const documents = {
    store: jest.fn((write: ProviderDocumentWrite, jobs: readonly BackgroundJobRequest[]) => { stored.push({ write, jobs }); return Promise.resolve({ id: 'doc-1' }); }),
    findSeasonTargets: jest.fn().mockResolvedValue(seasons),
    findEventTargets: jest.fn().mockResolvedValue(events.map((event) => ({ sportLeagueId: event.sportLeagueId, sportEventId: event.id }))),
    findGameTargets: jest.fn().mockResolvedValue(games),
    findNewest: jest.fn().mockResolvedValue(fieldLoaded ? { id: 'field-1', shapeVersion: 1, document: fieldDocumentWire(), loadedAt: NOW } : null),
  };
  const resolveLoadOverdueOfLoad = jest.fn((_providerId: string, _load: { sportLeagueIds: readonly string[]; syncKind: ProviderSyncKind }) => Promise.resolve(0));
  const service = new ProviderDocumentService({
    providers: { findByCode, findLeagueByCode },
    documents,
    sportEvents: { findByIds: jest.fn().mockResolvedValue(events) },
    jobs: queue,
    findings: { resolveLoadOverdueOfLoad },
    allowsTestData,
    now: () => NOW,
  });
  const load = (wire: ProviderDocumentWire) => service.load(ProviderDocumentSchema.decode(wire), ADMIN);
  return { load, stored, documents, wake, findByCode, findLeagueByCode, resolveLoadOverdueOfLoad };
}

describe('ProviderDocumentService.load', () => {
  it('stores an EVENTS document as it was sent, under its Season, with one events sync for each Season it is for, in one write', async () => {
    const seasons = [{ sportLeagueId: randomUUID(), sportLeagueSeasonId: randomUUID() }, { sportLeagueId: randomUUID(), sportLeagueSeasonId: randomUUID() }];
    const { load, stored, documents, wake } = setup({ seasons });
    const wire = eventsDocumentWire();

    const loaded = await load(wire);

    expect(loaded).toEqual({ providerDocumentId: 'doc-1', syncsQueued: 2 });
    expect(documents.findSeasonTargets).toHaveBeenCalledWith(LEAGUE.id, DOCUMENT_SEASON_ID);
    expect(stored).toHaveLength(1);
    expect(stored[0].write).toEqual({ providerLeagueId: LEAGUE.id, scope: { syncKind: 'EVENTS', providerSeasonId: DOCUMENT_SEASON_ID }, shapeVersion: 1, document: wire, loadedByUserId: ADMIN, loadedAt: NOW });
    expect(stored[0].jobs.map((job) => [job.type, job.payload])).toEqual(seasons.map((season) => [BackgroundJobType.SYNC_LEAGUE_EVENTS, { of: 'SEASON', ...season }]));
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('stores exactly the checked shape: a key the document schema does not name is not stored', async () => {
    const { load, stored } = setup({ seasons: [{ sportLeagueId: randomUUID(), sportLeagueSeasonId: randomUUID() }] });
    const wire = eventsDocumentWire();

    await load({ ...wire, notInTheSchema: 'x'.repeat(100) } as ProviderDocumentWire);

    expect(stored[0].write.document).toEqual(wire);
  });

  it('refuses a document for a provider league that is switched off (422 PROVIDER_LEAGUE_DISABLED), storing nothing and reading no target', async () => {
    const { load, stored, documents } = setup({ providers: [{ ...POOLMASTER, leagues: [{ ...LEAGUE, isEnabled: false }] }] });

    await expect(load(eventsDocumentWire())).rejects.toMatchObject({ statusCode: 422, code: 'PROVIDER_LEAGUE_DISABLED', message: expect.stringContaining(LEAGUE.name) as unknown });
    expect(stored).toEqual([]);
    expect(documents.findSeasonTargets).not.toHaveBeenCalled();
  });

  it('starts every sync as the admin who loaded the document, keyed to the document\'s provider', async () => {
    const { load, stored } = setup({ seasons: [{ sportLeagueId: randomUUID(), sportLeagueSeasonId: randomUUID() }] });

    // Inside the root admin route's scope, which the job's start comes from (#3152).
    await withTestJobStart({ trigger: JobTrigger.ADMIN, startedByUserId: ADMIN }, () => load(eventsDocumentWire()));

    expect(stored[0].jobs[0]).toMatchObject({ start: { trigger: JobTrigger.ADMIN, startedByUserId: ADMIN }, providerId: POOLMASTER_TEST_PROVIDER_ID });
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
    const { load, stored, documents } = setup({ events: [first, second, cancelled] });

    const loaded = await load(fieldDocumentWire({ eventReadId: DOCUMENT_SEASON_ID }));

    expect(loaded.syncsQueued).toBe(2);
    expect(documents.findEventTargets).toHaveBeenCalledWith(LEAGUE.id, DOCUMENT_SEASON_ID);
    expect(stored[0].write.scope).toEqual({ syncKind: 'FIELD', eventReadId: DOCUMENT_SEASON_ID });
    expect(stored[0].jobs.map((job) => [job.type, job.payload])).toEqual([first, second].map((event) => [BackgroundJobType.SYNC_EVENT_FIELD, { of: 'OWN_RUN', sportEventId: event.id }]));
  });

  it('queues a SCORES sync only for the events that take scores now', async () => {
    const playing = syncedEvent();
    const cancelled = syncedEvent({ status: SportEventStatus.CANCELLED });
    const { load, stored } = setup({ events: [playing, cancelled] });

    await load(scoresDocumentWire());

    expect(stored[0].jobs.map((job) => [job.type, job.payload])).toEqual([[BackgroundJobType.SYNC_EVENT_SCORES, { of: 'OWN_RUN', sportEventId: playing.id }]]);
  });

  it('queues one box score sync for each event the document\'s lines name a Game of, with that event\'s Games in id order', async () => {
    const [eventA, eventB, sportLeagueId] = [randomUUID(), randomUUID(), randomUUID()];
    const games = [
      { sportLeagueId, sportEventId: eventA, sportEventRoundMatchGameId: randomUUID() },
      { sportLeagueId, sportEventId: eventA, sportEventRoundMatchGameId: randomUUID() },
      { sportLeagueId, sportEventId: eventB, sportEventRoundMatchGameId: randomUUID() },
    ];
    const line = (providerGameId: string) => ({ providerGameId, playerExternalId: 'p-1', playerName: null, teamExternalId: null, stats: [] });
    const { load, stored, documents } = setup({ games });

    await load(boxScoresDocumentWire({ lines: [line('game-1'), line('game-1'), line('game-2')] }));

    expect(documents.findGameTargets).toHaveBeenCalledWith(LEAGUE.id, ['game-1', 'game-2']);
    expect(stored[0].jobs.map((job) => [job.type, job.payload])).toEqual([
      [BackgroundJobType.SYNC_EVENT_BOX_SCORES, { sportLeagueId, sportEventId: eventA, sportEventRoundMatchGameIds: [games[0].sportEventRoundMatchGameId, games[1].sportEventRoundMatchGameId].sort() }],
      [BackgroundJobType.SYNC_EVENT_BOX_SCORES, { sportLeagueId, sportEventId: eventB, sportEventRoundMatchGameIds: [games[2].sportEventRoundMatchGameId] }],
    ]);
  });

  it('reads the league with its provider once for a load, and the provider alone only to say which of the two is missing', async () => {
    const seasons = [{ sportLeagueId: randomUUID(), sportLeagueSeasonId: randomUUID() }];
    const found = setup({ seasons });
    const unknown = setup({ providers: [{ ...POOLMASTER, leagues: [] }] });

    await expect(found.load(eventsDocumentWire())).resolves.toEqual({ providerDocumentId: 'doc-1', syncsQueued: 1 });
    await expect(unknown.load(eventsDocumentWire())).rejects.toMatchObject({ statusCode: 404, code: 'PROVIDER_LEAGUE_NOT_FOUND' });

    expect(found.findLeagueByCode).toHaveBeenCalledTimes(1);
    expect(found.findByCode).not.toHaveBeenCalled();
    expect(unknown.findByCode).toHaveBeenCalledTimes(1);
  });

  it('takes game scores once a FIELD document is loaded under the same id, and scores that are not by game with none', async () => {
    const playing = syncedEvent();
    const withField = setup({ events: [playing] });
    const strokePlay = setup({ events: [playing], fieldLoaded: false });

    await withField.load(scoresDocumentWire());
    await strokePlay.load(scoresDocumentWire({ scores: { category: 'GOLF', externalEventId: '2026', rounds: [] } }));

    expect(withField.documents.findNewest).toHaveBeenCalledWith([LEAGUE.id], { syncKind: 'FIELD', eventReadId: '2026' });
    expect(withField.stored).toHaveLength(1);
    expect(strokePlay.documents.findNewest).not.toHaveBeenCalled();
    expect(strokePlay.stored).toHaveLength(1);
  });

  it('resolves the load overdue findings about its kind in the leagues it is for, each league once, under the provider\'s row', async () => {
    const sportLeagueId = randomUUID();
    const seasons = [{ sportLeagueId, sportLeagueSeasonId: randomUUID() }, { sportLeagueId, sportLeagueSeasonId: randomUUID() }];
    const { load, resolveLoadOverdueOfLoad } = setup({ seasons });

    await load(eventsDocumentWire());

    expect(resolveLoadOverdueOfLoad.mock.calls).toEqual([[POOLMASTER.id, { sportLeagueIds: [sportLeagueId], syncKind: 'EVENTS' }]]);
  });

  it('resolves an event document\'s kind for the league of every event read by its id, whether or not the event takes a sync now', async () => {
    const playing = syncedEvent();
    const cancelled = syncedEvent({ status: SportEventStatus.CANCELLED });
    const { load, resolveLoadOverdueOfLoad } = setup({ events: [playing, cancelled] });

    await load(fieldDocumentWire());

    expect(resolveLoadOverdueOfLoad.mock.calls).toEqual([[POOLMASTER.id, { sportLeagueIds: [...new Set([playing.sportLeagueId, cancelled.sportLeagueId])], syncKind: 'FIELD' }]]);
  });

  describe('a test data document (#3282)', () => {
    const TEST_DATA: ProviderSettings = { ...POOLMASTER, id: randomUUID(), code: ProviderCode.TEST_DATA, name: 'Test data' };
    const seasons = [{ sportLeagueId: randomUUID(), sportLeagueSeasonId: randomUUID() }];

    it('loads where the environment allows test data', async () => {
      const { load, stored } = setup({ providers: [TEST_DATA], seasons });

      await expect(load(eventsDocumentWire({ providerCode: 'TEST_DATA' }))).resolves.toEqual({ providerDocumentId: 'doc-1', syncsQueued: 1 });
      expect(stored).toHaveLength(1);
    });

    it('is refused with 403 TEST_DATA_NOT_ALLOWED where it does not, storing nothing, queueing nothing and resolving nothing', async () => {
      const { load, stored, wake, documents, resolveLoadOverdueOfLoad } = setup({ providers: [TEST_DATA], seasons, allowsTestData: false });

      await expect(load(eventsDocumentWire({ providerCode: 'TEST_DATA' }))).rejects.toMatchObject({ name: 'ProviderDocumentError', statusCode: 403, code: 'TEST_DATA_NOT_ALLOWED' });
      expect(stored).toEqual([]);
      expect(wake).not.toHaveBeenCalled();
      expect(documents.findSeasonTargets).not.toHaveBeenCalled();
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
      ['an event whose status takes no sync of the kind', { events: [syncedEvent({ status: SportEventStatus.CANCELLED })] }, fieldDocumentWire(), 422, 'PROVIDER_DOCUMENT_NOTHING_TO_SYNC', 'No event read by the id "open-1" takes a FIELD sync now.'],
      ['game scores under an id with no FIELD document loaded', { events: [syncedEvent()], fieldLoaded: false }, scoresDocumentWire(), 422, 'PROVIDER_DOCUMENT_FIELD_NOT_LOADED', 'No FIELD document is loaded for PoolMaster Harbor Tour under the id "2026". Load it first: it names the games these scores are for.'],
      ['box score lines naming no synced Game', {}, boxScoresDocumentWire(), 422, 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN', 'No Game synced from PoolMaster Harbor Tour has one of the game ids the document\'s lines name. Load the FIELD document that states the games first.'],
    ];

    it.each(refusals)('refuses a document for %s, saying which', async (_what, world, wire, statusCode, code, message) => {
      const { load, stored, wake, resolveLoadOverdueOfLoad } = setup({ providers: [POOLMASTER, balldontlieTestProvider()], ...world });

      await expect(load(wire)).rejects.toMatchObject({ name: 'ProviderDocumentError', statusCode, code, message });
      expect(stored).toEqual([]);
      expect(wake).not.toHaveBeenCalled();
      expect(resolveLoadOverdueOfLoad).not.toHaveBeenCalled();
    });
  });
});

describe('requireCurrentShapeVersion', () => {
  it('passes a document written in its kind\'s current shape version', () => {
    expect(() => requireCurrentShapeVersion({ kind: 'FIELD', shapeVersion: 1 })).not.toThrow();
  });

  it('refuses another version with 422, naming the kind and both versions', () => {
    const refused = (): unknown => {
      try {
        requireCurrentShapeVersion({ kind: 'FIELD', shapeVersion: 2 });
        return null;
      } catch (error) {
        return error;
      }
    };

    expect(refused()).toMatchObject({
      statusCode: 422,
      code: 'PROVIDER_DOCUMENT_SHAPE_VERSION',
      message: 'FIELD documents are shape version 1, and this one is written in version 2.',
    });
  });
});
