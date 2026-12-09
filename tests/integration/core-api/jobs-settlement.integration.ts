/**
 * The settlement jobs run twice (rules/testing-rules.md §8A): a season of two weeks is settled
 * and re-settled through the app's own routes and job runner, then each job that ran is queued
 * again, as a second writer or a sweep would, and its second run writes nothing more.
 * docs/BACKGROUND-JOBS.md's "Why a retry is safe" column is the claim each test holds the job to.
 */
import { expect } from '@jest/globals';
import { BackgroundJobStatus, BackgroundJobType, ContestStatus, EmailTemplateKey, matchPlaceOf } from '@poolmaster/shared/domain';
import { EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email';
import type { MailDeliveryProvider } from '../../../packages/core-api/src/modules/email/mail-delivery';
import { createLiveStandings } from '../../../packages/core-api/src/modules/notifications/wiring';
import { PrismaLeagueRepository, PrismaSportEventRoundMatchRepository } from '../../../packages/core-api/src/adapters';
import { PlanEntitlementsService } from '../../../packages/core-api/src/modules/plans/plan-entitlements-service';
import { PLAN_SETTINGS } from '../../../packages/core-api/src/modules/plans/plan-settings';
import { deliverQueuedEmail, emailServiceOver } from '../../support/email-service';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { mockFn } from '../../support/mock-fn';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { cleanupTestData, createTestUser, drainBackgroundJobs, getApp, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { expectJobQueuedAgainWritesNothing } from '../run-twice';
import { matchResults, seasonPlayed } from '../season-of-two-weeks';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** Both weeks of the season completed through the root admin's slot status, and every job that followed run. */
async function seasonSettled() {
  const season = await seasonPlayed();
  await season.completeWeek(season.week1);
  await season.completeWeek(season.week2);
  expect((await season.settled()).contestStatus).toBe(ContestStatus.COMPLETED);
  return season;
}

/**
 * The settled season with week 1's first game corrected and re-settled by a root admin, every job
 * run, the close job's first look, ten minutes on, included.
 */
async function seasonResettled() {
  const season = await seasonSettled();
  const week1Slot = expectDefined(season.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === season.week1.input.contestSeasonSlotId));
  const game = expectDefined((await new PrismaSportEventRoundMatchRepository(getAppPrisma()).findBySportEvent(season.event.id)).find((match) => match.id === season.week1.games[0]?.id));
  await matchResults().recordResult(season.event.id, matchPlaceOf(game), { winnerSideNumber: AWAY_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 24 }, { sideNumber: HOME_SIDE, score: 20 }] });
  await drainBackgroundJobs();
  const admin = await createTestUser({ displayName: 'Re-settle Twice Admin', isRootAdmin: true });
  const res = await getApp().inject({ method: 'POST', url: `/api/v1/events/${season.event.id}/slots/${week1Slot.seasonSlotId}/resettle`, headers: admin.headers, payload: {} });
  expect(res.statusCode).toBe(200);
  await drainBackgroundJobs();
  await getPrisma().backgroundJob.updateMany({ where: { type: BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS, status: BackgroundJobStatus.QUEUED }, data: { runAt: new Date() } });
  await drainBackgroundJobs();
  return season;
}

const resultsEmails = (contestId: string) => getPrisma().emailMessage.count({ where: { contestId, templateKey: EmailTemplateKey.CONTEST_RESULTS } });

describe('SETTLE_SLOT_CONTESTS job', () => {
  it('[run-twice] queued again after its slot settled, it queues no second contest job and settles nothing more', async () => {
    await seasonSettled();

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.SETTLE_SLOT_CONTESTS, {});
  });
});

describe('SETTLE_CONTEST job', () => {
  it('[run-twice] queued again for a settled contest, it freezes no second standings row, moves no status and queues no second results email', async () => {
    const season = await seasonSettled();
    await expect(resultsEmails(season.contest.id)).resolves.toBeGreaterThan(0);

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.SETTLE_CONTEST, {});
  });
});

describe('REBUILD_LEADERBOARDS job', () => {
  it('[run-twice] queued again over unchanged data, it stores no board again and queues no second contest rebuild', async () => {
    await seasonSettled();

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.REBUILD_LEADERBOARDS, {});
  });
});

describe('RESETTLE_SLOT_CONTESTS job', () => {
  it('[run-twice] queued again after its contests were re-settled, the contest jobs it queues again settle nothing and send no second "Results corrected" email', async () => {
    await seasonResettled();

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.RESETTLE_SLOT_CONTESTS, {}, {
      mayQueue: {
        [BackgroundJobType.RESETTLE_CONTEST]: 'a retry queues each contest job again, and the contest job skips a contest re-settled since the request',
        [BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS]: 'a retry queues the close job again, due ten minutes out; it resolves only open findings',
      },
    });
  });
});

describe('RESETTLE_CONTEST job', () => {
  it('[run-twice] queued again for a contest re-settled since the request, it settles nothing more and sends no second "Results corrected" email', async () => {
    await seasonResettled();

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.RESETTLE_CONTEST, {});
  });
});

describe('CLOSE_RESETTLED_SLOT_FINDINGS job', () => {
  it('[run-twice] queued again after it resolved the slot\'s findings, it resolves nothing twice', async () => {
    await seasonResettled();

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS, {});
  });
});

describe('SETTLE_CONTEST job, settling a week long after it finished', () => {
  it('[late-data] a week whose games went final two hours before its settle runs still sends its week results email once, timed from the settle', async () => {
    const finishedAt = new Date(Date.now() - 2 * 60 * 60_000);
    const season = await seasonPlayed(finishedAt);
    const send = mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail' }));
    const readConfig = () => EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' });
    const standings = createLiveStandings(getAppPrisma(), {
      email: emailServiceOver({ providerName: 'smtp', send }),
      readConfig,
      appBaseUrl: 'https://app.example.test',
      logger: fakeLogger(),
      planEntitlements: new PlanEntitlementsService({ leagues: new PrismaLeagueRepository(getAppPrisma()), readConfig: () => PLAN_SETTINGS.defaults({}) }),
    });
    const league = await getPrisma().league.findUniqueOrThrow({ where: { id: season.contest.leagueId }, select: { name: true } });
    // Other suites' contests may be due too; only this league's emails are this test's.
    const sentHere = () => send.mock.calls.map(([message]) => message).filter((message) => message.from.name === league.name);

    const settledFrom = new Date();
    await season.completeWeek(season.week1);
    const afterBuffer = new Date(settledFrom.getTime() + (readConfig().standingsBufferMinutes + 1) * 60_000);

    await standings.queueDue(afterBuffer);
    await deliverQueuedEmail();
    expect(sentHere().length).toBeGreaterThan(0);
    const told = sentHere().length;

    // The next sweep, five minutes on, finds the email already sent.
    await standings.queueDue(new Date(afterBuffer.getTime() + 5 * 60_000));
    await deliverQueuedEmail();
    expect(sentHere()).toHaveLength(told);
  });
});
