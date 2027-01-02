import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { JobStartedAs } from '@poolmaster/shared/domain';
import { expect } from '@jest/globals';
import {
  IngestionService,
  type IngestionServiceDependencies,
} from '../../../packages/core-api/src/modules/ingestion/ingestion-service';
import { SyncOrchestrator } from '../../../packages/core-api/src/modules/ingestion/core/sync-orchestrator';
import { BackgroundJobType, JobTrigger, MatchFormat, ProviderSyncKind, SlotKind, Sport, ProviderCode, ProviderSyncStart } from '../../../packages/shared/domain';
import { eventSyncedBy } from '../../factories';
import { fakeSportEventRepo } from '../../support/repo-fakes';
import { inMemorySyncRuns, type InMemorySyncRuns } from '../../support/in-memory-sync-runs';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { fakeLogger } from '../../support/fake-logger';
import { testCurrentJobStart, withTestJobStart, calledVia, viaAdmin } from '../../support/in-memory-background-jobs';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';
import { reg } from '../../support/provider-places';
import { balldontlieLeague } from '../../support/balldontlie-provider-rows';
import { feedScope } from '../../support/balldontlie-feed-scope';
import { EventSyncOf } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';
import { providerRowsReading } from '../../support/provider-rows-reading';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { ofKind } from '../../support/slot-kind-definitions';
import { ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { syncWriteDispositionDefinitions } from '../../../packages/core-api/src/composition/definitions';

type IngestionPorts = Pick<IngestionServiceDependencies, 'sportEvents' | 'syncRuns' | 'syncNowJobs' | 'sportLeagues' | 'providerSettings' | 'webhooks' | 'jobHistory'>;

function ports(overrides: Partial<Omit<IngestionPorts, 'syncRuns'>> & { syncRuns?: InMemorySyncRuns } = {}): IngestionPorts {
  const syncRuns = overrides.syncRuns ?? inMemorySyncRuns();
  return {
    sportEvents: fakeSportEventRepo(),
    syncNowJobs: new BackgroundJobQueue({ startedAs: JobStartedAs.OWN_REQUEST, now: () => new Date(), jobs: syncRuns.jobs, currentStart: testCurrentJobStart }),
    sportLeagues: { countSyncedByProvider: () => Promise.resolve(new Map()), findEventsProviderCodes: () => Promise.resolve(new Map()) },
    providerSettings: providerRowsReading([]),
    webhooks: { isOn: () => false, isSecretSet: () => false },
    jobHistory: { countByScope: () => Promise.resolve([]) },
    ...overrides,
    syncRuns,
  };
}

/** Our event's id: a job names the event by it. */
const EVENT_ID = '5d0b8f2e-7c1a-4e3b-9f60-2a4c8e1d7b35';

describe('IngestionService manual sync submission', () => {
  describe('a root admin\'s sync of one event, by its own id (#2004)', () => {
    function buildEventSyncService(findById: jest.Mock, findFeedScope: jest.Mock = jest.fn().mockResolvedValue(feedScope('nfl', null))) {
      const registry = registryWith(fakeSportDataProvider({
        providerCode: ProviderCode.BALLDONTLIE,
      }));
      const syncRuns = inMemorySyncRuns();
      const service = calledVia(new IngestionService({
        years: OPEN_CHAMPIONSHIP_YEARS,
        now: () => new Date(),
        ...ports({ syncRuns, sportEvents: fakeSportEventRepo({ findSyncDetail: findById, findFeedScope, findIdsByProviderRefs: jest.fn().mockResolvedValue([]) }) }),
        registry,
        logger: fakeLogger(),
        syncRunLedger: new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => new Date()),
        syncOrchestrator: new SyncOrchestrator({ now: () => new Date('2026-05-30T12:00:00.000Z') }),
      }), { syncSportEvent: viaAdmin('admin-1') });
      return { service, syncRuns };
    }
    const event = (overrides: Record<string, unknown> = {}) => ({
      id: EVENT_ID, sportLeagueId: 'pga-tour', sport: Sport.GOLF, status: 'SCHEDULED', syncProviderCode: ProviderCode.BALLDONTLIE,
      providerMappings: [{ providerCode: 'BALLDONTLIE', providerName: 'BALLDONTLIE', externalId: 'golf-open-2026' }],
      // Every kind from the event's provider.
      kindSyncProviders: eventSyncedBy(ProviderCode.BALLDONTLIE),
      slotDefinitions: [{ ...ofKind(SlotKind.TOURNAMENT), matchFormat: MatchFormat.FIELD }],
      ...overrides,
    });

    it('queues the sync for the id its league\'s provider has for the event', async () => {
      const { service, syncRuns } = buildEventSyncService(jest.fn().mockResolvedValue(event()));

      const result = await service.syncSportEvent(EVENT_ID, ['FIELD'], 'admin-1', 'admin@example.com');

      expect(result).toMatchObject({ sport: Sport.GOLF, eventId: 'golf-open-2026', requestedKinds: ['FIELD'] });
      expect(syncRuns.rows).toEqual([expect.objectContaining({ kind: 'FIELD', status: 'SUBMITTED' })]);
    });

    it('queues a Season slate\'s event, which holds no id of its own, for its Season\'s provider id, and refuses one with no Season id to read it by with 409 EVENT_NOT_LINKED', async () => {
      const slotFound = event({ providerMappings: [] });
      const scope = { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2026', eventGrouping: 'EVENT_PER_SLOT', slotPlaces: [{ seasonSlotId: 'slot-REG:5', place: reg(5) }] };
      const withSeason = buildEventSyncService(jest.fn().mockResolvedValue(slotFound), jest.fn().mockResolvedValue(scope));
      const withoutSeason = buildEventSyncService(jest.fn().mockResolvedValue(slotFound), jest.fn().mockResolvedValue({ ...scope, providerSeasonId: null }));

      await expect(withSeason.service.syncSportEvent(EVENT_ID, ['FIELD'], 'admin-1', 'admin@example.com')).resolves.toMatchObject({ eventId: '2026' });
      await expect(withoutSeason.service.syncSportEvent(EVENT_ID, ['FIELD'], 'admin-1', 'admin@example.com'))
        .rejects.toMatchObject({ code: 'EVENT_NOT_LINKED'});
      expect(withoutSeason.syncRuns.rows).toEqual([]);
    });

    it('refuses an event whose provider row its feed scope read as switched off, though the adapter is built here, queuing nothing', async () => {
      const on = balldontlieLeague('pga');
      const scope = { providerLeague: { ...on, provider: { ...on.provider, isEnabled: false } }, providerSeasonId: null, eventGrouping: 'ONE_EVENT', slotPlaces: [] };
      const { service, syncRuns } = buildEventSyncService(jest.fn().mockResolvedValue(event()), jest.fn().mockResolvedValue(scope));

      await expect(service.syncSportEvent(EVENT_ID, ['FIELD'], 'admin-1', 'admin@example.com')).rejects.toMatchObject({ code: 'SPORT_PROVIDER_NOT_FOUND' });
      expect(syncRuns.rows).toEqual([]);
    });

    it('refuses a test event, which no provider syncs, with 409 EVENT_NOT_LINKED, and an unknown one with 404 EVENT_NOT_FOUND, queuing nothing', async () => {
      const testEvent = buildEventSyncService(jest.fn().mockResolvedValue(event({ syncProviderCode: undefined, providerMappings: [], kindSyncProviders: [] })));
      const missing = buildEventSyncService(jest.fn().mockResolvedValue(null));

      await expect(testEvent.service.syncSportEvent(EVENT_ID, ['SCORES'], 'admin-1', 'admin@example.com'))
        .rejects.toMatchObject({ code: 'EVENT_NOT_LINKED'});
      await expect(testEvent.service.syncSportEvent(EVENT_ID, ['SCORES'], 'admin-1', 'admin@example.com'))
        .rejects.toMatchObject({ code: 'EVENT_NOT_LINKED'});
      await expect(missing.service.syncSportEvent(EVENT_ID, ['SCORES'], 'admin-1', 'admin@example.com'))
        .rejects.toMatchObject({ code: 'EVENT_NOT_FOUND'});
      expect([...testEvent.syncRuns.rows, ...missing.syncRuns.rows]).toEqual([]);
    });

    it('refuses with 422 EVENT_SYNC_KINDS_READ_DIFFERENT_PROVIDERS a Sync now of kinds whose syncs read different providers, and syncs each alone (#3288)', async () => {
      const split = event({ kindSyncProviders: [{ syncKind: ProviderSyncKind.FIELD, providerCode: ProviderCode.POOLMASTER, syncStart: ProviderSyncStart.ON_LOAD }, { syncKind: ProviderSyncKind.SCORES, providerCode: ProviderCode.BALLDONTLIE, syncStart: ProviderSyncStart.SCHEDULED }] });
      const { service, syncRuns } = buildEventSyncService(jest.fn().mockResolvedValue(split));

      await expect(service.syncSportEvent(EVENT_ID, ['FIELD', 'SCORES'], 'admin-1', 'admin@example.com'))
        .rejects.toMatchObject({ code: 'EVENT_SYNC_KINDS_READ_DIFFERENT_PROVIDERS'});
      expect(syncRuns.rows).toEqual([]);
      await expect(service.syncSportEvent(EVENT_ID, ['SCORES'], 'admin-1', 'admin@example.com')).resolves.toMatchObject({ requestedKinds: ['SCORES'] });
    });

    it('refuses with 409 EVENT_NOT_LINKED a Sync now of a kind its league syncs from no provider, queuing nothing (#3288)', async () => {
      const scoresOnly = event({ kindSyncProviders: [{ syncKind: ProviderSyncKind.SCORES, providerCode: ProviderCode.BALLDONTLIE, syncStart: ProviderSyncStart.SCHEDULED }] });
      const { service, syncRuns } = buildEventSyncService(jest.fn().mockResolvedValue(scoresOnly));

      await expect(service.syncSportEvent(EVENT_ID, ['FIELD'], 'admin-1', 'admin@example.com')).rejects.toMatchObject({ code: 'EVENT_NOT_LINKED'});
      expect(syncRuns.rows).toEqual([]);
    });

    it('refuses a sync kind the event cannot run now with 409 EVENT_SYNC_KIND_UNAVAILABLE: live scores of a cancelled event, queuing nothing', async () => {
      const { service, syncRuns } = buildEventSyncService(jest.fn().mockResolvedValue(event({ status: 'CANCELLED' })));

      await expect(service.syncSportEvent(EVENT_ID, ['FIELD', 'SCORES'], 'admin-1', 'admin@example.com'))
        .rejects.toMatchObject({ code: 'EVENT_SYNC_KIND_UNAVAILABLE'});
      expect(syncRuns.rows).toEqual([]);
    });

    it('accepts a Sync now of the scores of a draft week of games, whose pairings are the feed\'s own games (#3278)', async () => {
      const draftWeek = event({ status: 'DRAFT', sport: Sport.BASKETBALL, slotDefinitions: [{ ...ofKind(SlotKind.WEEK), matchFormat: MatchFormat.HEAD_TO_HEAD }] });
      const { service } = buildEventSyncService(jest.fn().mockResolvedValue(draftWeek));

      await expect(withTestJobStart({ trigger: JobTrigger.ADMIN, startedByUserId: 'admin-1' }, () => service.syncSportEvent(EVENT_ID, ['SCORES'], 'admin-1', 'admin@example.com')))
        .resolves.toMatchObject({ requestedKinds: ['SCORES'] });
    });

    it('refuses with 409 EVENT_SYNC_KIND_UNAVAILABLE a Sync now of the scores of a draft bracket, whose pairings can still change (#3278)', async () => {
      const draftBracket = event({ status: 'DRAFT', sport: Sport.BASKETBALL, slotDefinitions: [{ ...ofKind(SlotKind.SEMIFINAL), matchFormat: MatchFormat.HEAD_TO_HEAD }] });
      const { service, syncRuns } = buildEventSyncService(jest.fn().mockResolvedValue(draftBracket));

      await expect(service.syncSportEvent(EVENT_ID, ['SCORES'], 'admin-1', 'admin@example.com'))
        .rejects.toMatchObject({ code: 'EVENT_SYNC_KIND_UNAVAILABLE'});
      expect(syncRuns.rows).toEqual([]);
    });

    it('submits one run per distinct kind asked for, each with the job that runs it naming the event and the run, and calls no provider', async () => {
      const { service, syncRuns } = buildEventSyncService(jest.fn().mockResolvedValue(event({ status: 'IN_PROGRESS' })));

      // Inside the root admin route's scope, which the job's start comes from (#3152).
      const result = await withTestJobStart({ trigger: JobTrigger.ADMIN, startedByUserId: 'admin-1' }, () => service.syncSportEvent(EVENT_ID, ['FIELD', 'SCORES', 'SCORES'], 'admin-1', 'admin@example.com'));

      expect(result.requestedKinds).toEqual(['FIELD', 'SCORES']);
      expect(syncRuns.rows).toEqual([
        expect.objectContaining({ providerId: BALLDONTLIE_TEST_PROVIDER_ID, kind: 'FIELD', status: 'SUBMITTED', trigger: 'ADMIN', sportEventId: EVENT_ID, sportLeagueId: 'pga-tour' }),
        expect.objectContaining({ providerId: BALLDONTLIE_TEST_PROVIDER_ID, kind: 'SCORES', status: 'SUBMITTED', trigger: 'ADMIN', sportEventId: EVENT_ID, sportLeagueId: 'pga-tour' }),
      ]);
      expect(syncRuns.jobs.rows).toEqual([
        expect.objectContaining({ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: { of: EventSyncOf.SUBMITTED_RUN, sportEventId: EVENT_ID, syncRunId: syncRuns.rows[0].id }, startedByUserId: 'admin-1', dedupeKey: `${BackgroundJobType.SYNC_EVENT_FIELD}:${EventSyncOf.SUBMITTED_RUN}:${syncRuns.rows[0].id}` }),
        expect.objectContaining({ type: BackgroundJobType.SYNC_EVENT_SCORES, payload: { of: EventSyncOf.SUBMITTED_RUN, sportEventId: EVENT_ID, syncRunId: syncRuns.rows[1].id }, startedByUserId: 'admin-1', dedupeKey: `${BackgroundJobType.SYNC_EVENT_SCORES}:${EventSyncOf.SUBMITTED_RUN}:${syncRuns.rows[1].id}` }),
      ]);
    });

    it('queues live scores for an event in play, where its sync kinds include them', async () => {
      const { service, syncRuns } = buildEventSyncService(jest.fn().mockResolvedValue(event({ status: 'IN_PROGRESS' })));

      await service.syncSportEvent(EVENT_ID, ['SCORES'], 'admin-1', 'admin@example.com');

      expect(syncRuns.rows).toEqual([expect.objectContaining({ kind: 'SCORES', status: 'SUBMITTED' })]);
    });
  });

});
