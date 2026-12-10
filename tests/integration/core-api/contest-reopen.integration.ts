/**
 * A live contest whose cutoff moved back past now goes back to OPEN (#2015): the REOPEN_EVENT_CONTESTS
 * job, against Postgres, reopens it and queues its "Picks are open again" email in the same write.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { BackgroundJobType, ContestStatus, ContestType, SportEventStatus } from '@poolmaster/shared/domain';
import { createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import { createEventLifecycleService } from '../../../packages/core-api/src/modules/events/wiring';
import { DomainEvents } from '../../../packages/core-api/src/modules/domain-events';
import { createContestNotices } from '../../../packages/core-api/src/modules/notifications/wiring';
import { createEmailOutbox, EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email';
import { fakeLogger } from '../../support/fake-logger';
import { integrationSettlementWiring, cleanupTestData, deliverQueuedIntegrationEmail, getAppPrisma, getPrisma, integrationBackgroundJobs, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { DAY, HOUR, seedFootballWeek, seedLeagueWithTeams } from '../list-route-seeds';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { contestOnEvents } from '../../support/contest-rows';
import { expectSameStatementCount } from '../query-scaling';
import { expectJobQueuedAgainWritesNothing, expectSecondRunWritesNothing } from '../run-twice';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

function lifecycle() {
  const prisma = getAppPrisma();
  const logger = fakeLogger();
  const { email } = createEmailOutbox({ prisma, readConfig: () => EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' }), planEntitlements: integrationPlanEntitlements(prisma), env: process.env, logger });
  const jobs = integrationBackgroundJobs(prisma);
  const domainEvents = new DomainEvents({ queue: jobs.queue, sportEventChanged: createContestNotices(prisma, { email, jobs: jobs.queue, appBaseUrl: 'https://app.example.test', logger }) });
  return createEventLifecycleService(prisma, { now: () => new Date(),
    domainEvents,
    logger,
    contestSettlement: createContestSettlementService(prisma, logger, { domainEvents, ...integrationSettlementWiring() }),
    jobs: jobs.queue,
    findings: integrationSyncFindings(prisma),
    goLiveJobs: jobs.queue,
  });
}

async function liveContestOn(leagueId: string, sportEventId: string) {
  return getPrisma().contest.create({
    data: {
      leagueId,
      ...(await contestOnEvents(getPrisma(), [sportEventId])),
      name: `Reopen ${randomUUID().slice(0, 8)}`,
      status: ContestStatus.ACTIVE,
      contestType: ContestType.PICK_EM,
      openedAt: new Date(0),
    },
  });
}

describe('REOPEN_EVENT_CONTESTS against Postgres (#2015)', () => {
  it('takes a live contest whose week moved later back to open and queues one "Picks are open again" email naming the new start', async () => {
    const { league } = await seedLeagueWithTeams(1);
    const newStart = new Date(Date.now() + 3 * DAY);
    const week = await seedFootballWeek({ games: 2, startDate: newStart, status: SportEventStatus.SCHEDULED });
    const contest = await liveContestOn(league.id, week.event.id);

    expect(await lifecycle().reopenEventContests({ sportEventId: week.event.id })).toEqual({ changedCount: 1 });

    await expect(getPrisma().contest.findUniqueOrThrow({ where: { id: contest.id } })).resolves.toMatchObject({ status: ContestStatus.OPEN });
    const emails = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.CONTEST_REOPENED_EMAILS, sportEventId: week.event.id }, select: { payload: true } });
    expect(emails).toEqual([{ payload: { contestId: contest.id, sportEventId: week.event.id, startsAt: newStart.toISOString() } }]);
  });

  it('[run-twice] a second run after the contest reopened reopens nothing and queues no second "Picks are open again" email', async () => {
    const { league } = await seedLeagueWithTeams(1);
    const week = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + 3 * DAY), status: SportEventStatus.SCHEDULED });
    await liveContestOn(league.id, week.event.id);
    expect(await lifecycle().reopenEventContests({ sportEventId: week.event.id })).toEqual({ changedCount: 1 });

    await expect(expectSecondRunWritesNothing(() => lifecycle().reopenEventContests({ sportEventId: week.event.id }))).resolves.toEqual({ changedCount: 0 });
  });

  it('keeps a live contest live when its week\'s start has passed', async () => {
    const { league } = await seedLeagueWithTeams(1);
    const week = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() - HOUR), status: SportEventStatus.IN_PROGRESS });
    const contest = await liveContestOn(league.id, week.event.id);

    expect(await lifecycle().reopenEventContests({ sportEventId: week.event.id })).toEqual({ changedCount: 0 });

    await expect(getPrisma().contest.findUniqueOrThrow({ where: { id: contest.id } })).resolves.toMatchObject({ status: ContestStatus.ACTIVE });
  });

  it('reopens 20 live contests on a week moved later with the same statements as 2', async () => {
    await expectSameStatementCount({
      seed: async (rows) => {
        const { league } = await seedLeagueWithTeams(1);
        const week = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + 3 * DAY), status: SportEventStatus.SCHEDULED });
        for (let index = 0; index < rows; index += 1) await liveContestOn(league.id, week.event.id);
        return { sportEventId: week.event.id, service: lifecycle() };
      },
      call: ({ sportEventId, service }) => service.reopenEventContests({ sportEventId }),
      rowsShown: ({ changedCount }) => changedCount,
    });
  });
});

describe('CONTEST_REOPENED_EMAILS job', () => {
  it('[run-twice] queued again after it sent "Picks are open again", it sends no second email', async () => {
    const { league } = await seedLeagueWithTeams(1);
    const week = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + 3 * DAY), status: SportEventStatus.SCHEDULED });
    await liveContestOn(league.id, week.event.id);
    expect(await lifecycle().reopenEventContests({ sportEventId: week.event.id })).toEqual({ changedCount: 1 });
    await deliverQueuedIntegrationEmail();

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.CONTEST_REOPENED_EMAILS, { sportEventId: week.event.id });
  });
});
