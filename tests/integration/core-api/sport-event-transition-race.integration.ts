import { viaJobHandler } from '../../support/in-memory-background-jobs';
import { EventGamesReader } from '../../../packages/core-api/src/modules/events/event-games-reader';
import { testDomainEvents } from '../../support/domain-events';
import { SportEventStatus, StartPrecision } from '@poolmaster/shared/domain';
import {
  PrismaContestConfigurationRepository,
  PrismaContestRepository,
  PrismaSportEventRoundMatchGameRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventRepository,
} from '../../../packages/core-api/src/adapters';
import {
  EventLifecycleService,
  type FinishedSportEventSettlement,
} from '../../../packages/core-api/src/modules/events/event-lifecycle-service';
import { asJobUnit, asWriteRoute, cleanupTestData, getAppPrisma, getPrisma, integrationBackgroundJobs, setupIntegrationTests, teardownIntegrationTests, integrationSyncFindings, asRootAdminRequest } from '../helpers';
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
 * A lifecycle service over the real event and job tables. What is counted is what the winning
 * status change writes with it: one move of the event's results version (#3113). Its contests
 * settle by their slots (18.A), so the event's own completion settles nothing.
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
      eventGames: new EventGamesReader({ matches: new PrismaSportEventRoundMatchRepository(getAppPrisma()), games: new PrismaSportEventRoundMatchGameRepository(getAppPrisma()) }),
      findings: integrationSyncFindings(),
      goLiveJobs: queue,
    },
    new PrismaSportEventRepository(getAppPrisma()),
    testDomainEvents({ queue }),
    { ...NO_SETTLE_JOBS, contestSettlement: settlement },
    () => new Date(),
    fakeLogger(),
  );
  // The winning status change moves the event's results version, which the boards read (#3113,
  // #3114); a second winner would move it twice.
  const completions = async (sportEventId: string) => (await getPrisma().sportEvent.findUniqueOrThrow({
    where: { id: sportEventId },
    select: { resultsVersion: true },
  })).resultsVersion;
  return { service, completions };
}

async function createInProgressEvent() {
  return asWriteRoute(async () => createSportEventRow(new PrismaSportEventRepository(getAppPrisma()), {
    ...(await freshEventEdition(getPrisma())),
    name: 'Race Open',
    startDate: new Date('2026-06-04T12:00:00.000Z'),
    end: { at: new Date('2026-06-07T12:00:00.000Z'), precision: StartPrecision.DATE_TIME },
    status: SportEventStatus.IN_PROGRESS,
    autoLifecycleEnabled: true,
  }));
}

describe('a sport event status change made by two callers at once', () => {
  it('moves the event\'s results version once when two callers complete the event at the same moment', async () => {
    const event = await createInProgressEvent();
    const { service, completions } = lifecycleCountingSettlements();
    const before = await completions(event.id);
    // Each caller is a job, its writes in its own unit of work (#3697).
    const complete = () => viaJobHandler(() => asJobUnit(() => service.applySportEventStatusTransition({
      sportEventId: event.id,
      toStatus: SportEventStatus.COMPLETED,
      actor: { type: 'SYSTEM' },
    })));

    await Promise.all([complete(), complete()]);

    await expect(completions(event.id)).resolves.toBe(before + 1);
    expect((await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id } })).status).toBe('COMPLETED');
  });

  it('moves the event\'s results version no second time when the scheduler completes the event after an admin already has', async () => {
    const event = await createInProgressEvent();
    const { service, completions } = lifecycleCountingSettlements();
    const before = await completions(event.id);
    await asRootAdminRequest(() => asWriteRoute(() => service.applySportEventStatusTransition({
      sportEventId: event.id,
      toStatus: SportEventStatus.COMPLETED,
      actor: { type: 'ROOT_ADMIN' },
    })));

    // The scheduler read the event as IN_PROGRESS before the admin's change landed.
    await viaJobHandler(() => asJobUnit(() => service.applySportEventStatusTransition({
      sportEventId: event.id,
      toStatus: SportEventStatus.COMPLETED,
      actor: { type: 'SYSTEM' },
      fromStatus: SportEventStatus.IN_PROGRESS,
    })));

    await expect(completions(event.id)).resolves.toBe(before + 1);
  });
});
