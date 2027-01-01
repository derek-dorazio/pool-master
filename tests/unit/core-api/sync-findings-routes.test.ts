import { type FastifyInstance } from 'fastify';
import jwt from 'jsonwebtoken';
import {
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  Sport,
  type ProviderSyncFinding,
} from '@poolmaster/shared/domain';
import { globalErrorHandler } from '../../../packages/core-api/src/core/error-handler';
import { authGuard } from '../../../packages/core-api/src/plugins/auth-guard';
import { syncFindingsModule } from '../../../packages/core-api/src/modules/ingestion/findings/routes';
import { ProviderSyncFindingService } from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import type { FindingsService } from '../../../packages/core-api/src/modules/ingestion/findings/findings-service';
import { stubInstance } from '../../support/stub-instance';
import { buildTestFastify } from '../../support/test-fastify';
import { TEST_JWT_CREDENTIAL, TEST_JWT_SECRET } from '../../support/system-config';
import { withKindDefinition } from '../../support/sync-finding-definitions';

// The sync findings routes (#1999) over a scripted finding service: what reaches the service,
// and that a failure the routes do not own goes to the app's error handler. The real service and
// its refusals are covered against Postgres in sync-findings.integration.ts.

const FINDING_ID = '00000000-0000-4000-8000-0000000000f1';
const LEAGUE_ID = '00000000-0000-4000-8000-0000000000a1';

const finding: ProviderSyncFinding = withKindDefinition({
  id: FINDING_ID,
  kind: ProviderSyncFindingKind.SEASON_MISSING,
  severity: ProviderSyncFindingSeverity.ERROR,
  status: ProviderSyncFindingStatus.RESOLVED,
  sportLeague: { id: 'league-1', name: 'League', sport: Sport.GOLF, sportUrlSegment: 'golf' },
  sportEvent: null, sportLeagueSeason: null, match: null,
  provider: null,
  providerValue: null,
  providerSeasonPlace: null,
  providerValueName: null,
  reason: null,
  reasonCount: null,
  syncKind: null,
  participant: null,
  seasonSlot: null,
  cup: null,
  adminOverride: null,
  competition: null,
  waiveNote: null,
  firstSeenAt: new Date('2026-11-01T00:00:00.000Z'),
  lastSeenAt: new Date('2026-11-02T00:00:00.000Z'),
  seenCount: 2,
  statusChangedAt: new Date('2026-11-03T00:00:00.000Z'),
  statusChangedBy: null,
});

const get = jest.fn<ReturnType<ProviderSyncFindingService['get']>, Parameters<ProviderSyncFindingService['get']>>();
const countNeedingAction = jest.fn<ReturnType<FindingsService['countNeedingAction']>, Parameters<FindingsService['countNeedingAction']>>();
const changeStatus = jest.fn<ReturnType<ProviderSyncFindingService['changeStatus']>, Parameters<ProviderSyncFindingService['changeStatus']>>();
let app: FastifyInstance;

const headers = {
  authorization: `Bearer ${jwt.sign({ sub: 'root-1', email: 'root-1@example.test', isRootAdmin: true } satisfies jwt.JwtPayload, TEST_JWT_SECRET, { expiresIn: '15m' })}`,
};

beforeEach(async () => {
  get.mockReset();
  changeStatus.mockReset();
  countNeedingAction.mockReset();
  app = buildTestFastify();
  app.setErrorHandler(globalErrorHandler);
  await app.register(authGuard, { jwtSecret: TEST_JWT_CREDENTIAL });
  await app.register(syncFindingsModule, { syncFindings: stubInstance(ProviderSyncFindingService, { get, changeStatus }), findings: { countNeedingAction }, jobs: { enqueueAll: jest.fn() } });
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

describe('sync findings routes', () => {
  it('answers the count of Findings rows that need an action, in all, per sport league and about no league, as the service gives it, not reading the route as a finding id', async () => {
    countNeedingAction.mockResolvedValue({ total: 8, sportLeagues: [{ sportLeagueId: LEAGUE_ID, count: 7 }], withoutSportLeague: 1 });

    const response = await app.inject({ method: 'GET', url: '/counts', headers });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ needsAction: 8, sportLeagues: [{ sportLeagueId: LEAGUE_ID, count: 7 }], withoutSportLeague: 1 });
    expect(get).not.toHaveBeenCalled();
  });

  it('passes no waive note to the service when a status change sends none, naming the admin who made it', async () => {
    changeStatus.mockResolvedValue({ finding, actions: [], kickoffGame: null, slotStart: null, resettleQueuedAt: null });

    const response = await app.inject({ method: 'POST', url: `/${FINDING_ID}/status`, headers, payload: { action: 'RESOLVE', seenStatus: 'OPEN' } });

    expect(response.statusCode).toBe(200);
    expect(changeStatus).toHaveBeenCalledWith(FINDING_ID, { action: 'RESOLVE', seenStatus: 'OPEN', waiveNote: null, userId: 'root-1' });
  });

  it('leaves a failure that is not a finding or participant refusal to the app error handler as a 500', async () => {
    get.mockRejectedValue(new Error('database down'));

    const response = await app.inject({ method: 'GET', url: `/${FINDING_ID}`, headers });

    expect(response.statusCode).toBe(500);
  });
});
