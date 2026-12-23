import { viaJobHandler } from '../../support/in-memory-background-jobs';
import { testDomainEvents } from '../../support/domain-events';
import { BackgroundJobType, SportEventStatus, StartPrecision } from '@poolmaster/shared/domain';
import {
  PrismaContestConfigurationRepository,
  PrismaContestRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventRepository,
} from '../../../packages/core-api/src/adapters';
import {
  EventLifecycleService,
  type FinishedSportEventSettlement,
} from '../../../packages/core-api/src/modules/events/event-lifecycle-service';
import { cleanupTestData, getAppPrisma, getPrisma, integrationBackgroundJobs, setupIntegrationTests, teardownIntegrationTests, integrationSyncFindings, asRootAdminRequest } from '../helpers';
import { createSportEventRow } from '../../support/sport-event-rows';
import { freshEventEdition } from '../../support/event-edition';
import { fakeLogger } from '../../support/fake-logger';
import { NO_SETTLE_JOBS } from '../../support/event-settlement';
import { rowLocksOver } from '../../support/lock-code';

// Two server tasks (prod runs two) can each try the same status change at once (#1159). Only
// one write may win, and only the winner may run the side effects, settlement above all.
// Real Postgres: the race is between two reads and two writes, which a fake cannot interleave.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/**
 * A lifecycle service over the real event and job tables. What is counted is the jobs the winning
 * status change writes with it: the rebuild of the event's boards (#1466). Its contests settle by
 * their slots (18.A), so the event's own completion settles nothing.
 */
function lifecycleCountingSettlements() {
  const settlement: FinishedSportEventSettlement = {
    contestIdsToSettleOnSlot: async () => [],
    squaresContestsToSettleOnGame: async () => ({ contestIds: [], gameCancelled: false }),
    settleGameContest: async () => false,
  };
  const { queue } = integrationBackgroundJobs();
  const service = new EventLifecycleService(
    {
      contests: new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
      configurations: new PrismaContestConfigurationRepository(getAppPrisma()),
      matches: new PrismaSportEventRoundMatchRepository(getAppPrisma()),
      findings: integrationSyncFindings(),
      goLiveJobs: queue,
    },
    new PrismaSportEventRepository(getAppPrisma()),
    testDomainEvents({ queue }),
    { ...NO_SETTLE_JOBS, contestSettlement: settlement },
    () => new Date(),
    fakeLogger(),
  );
  const completionJobs = async () => (await getPrisma().backgroundJob.findMany({
    where: { type: BackgroundJobType.REBUILD_LEADERBOARDS },
    select: { payload: true },
  })).map(({ payload }) => (payload as { id: string }).id);
  return { service, completionJobs };
}

async function createInProgressEvent() {
  return createSportEventRow(new PrismaSportEventRepository(getAppPrisma()), {
    ...(await freshEventEdition(getPrisma())),
    name: 'Race Open',
    startDate: new Date('2026-06-04T12:00:00.000Z'),
    end: { at: new Date('2026-06-07T12:00:00.000Z'), precision: StartPrecision.DATE_TIME },
    status: SportEventStatus.IN_PROGRESS,
    autoLifecycleEnabled: true,
  });
}

describe('a sport event status change made by two callers at once', () => {
  it('writes the completion\'s jobs once when two callers complete the event at the same moment', async () => {
    const event = await createInProgressEvent();
    const { service, completionJobs } = lifecycleCountingSettlements();
    const complete = () => viaJobHandler(() => service.applySportEventStatusTransition({
      sportEventId: event.id,
      toStatus: SportEventStatus.COMPLETED,
      actor: { type: 'SYSTEM' },
    }));

    await Promise.all([complete(), complete()]);

    await expect(completionJobs()).resolves.toEqual([event.id]);
    expect((await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id } })).status).toBe('COMPLETED');
  });

  it('writes no second set of the completion\'s jobs when the scheduler completes the event after an admin already has', async () => {
    const event = await createInProgressEvent();
    const { service, completionJobs } = lifecycleCountingSettlements();
    await asRootAdminRequest(() => service.applySportEventStatusTransition({
      sportEventId: event.id,
      toStatus: SportEventStatus.COMPLETED,
      actor: { type: 'ROOT_ADMIN' },
    }));

    // The scheduler read the event as IN_PROGRESS before the admin's change landed.
    await viaJobHandler(() => service.applySportEventStatusTransition({
      sportEventId: event.id,
      toStatus: SportEventStatus.COMPLETED,
      actor: { type: 'SYSTEM' },
      fromStatus: SportEventStatus.IN_PROGRESS,
    }));

    await expect(completionJobs()).resolves.toEqual([event.id]);
  });
});
