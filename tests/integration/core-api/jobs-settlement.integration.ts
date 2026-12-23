/**
 * The settlement jobs run twice (rules/testing-rules.md §8A): a season of two weeks is settled
 * and re-settled through the app's own routes and job runner, then each job that ran is queued
 * again, as a second writer or a sweep would, and its second run writes nothing more.
 * docs/BACKGROUND-JOBS.md's "Why a retry is safe" column is the claim each test holds the job to.
 */
import { expect } from '@jest/globals';
import { BackgroundJobStatus, BackgroundJobType, EmailSubjectKind, EmailTemplateKey, matchPlaceOf } from '@poolmaster/shared/domain';
import { createEmailOutbox, EMAIL_SETTINGS, type EmailService } from '../../../packages/core-api/src/modules/email';
import { QueuesJobs } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { ContestStandingsMomentJobPayloadSchema } from '../../../packages/core-api/src/modules/notifications/live-standings-job-requests';
import { contestStandingsMomentJobHandler } from '../../../packages/core-api/src/modules/notifications/live-standings-job-handler';
import { calledVia, TEST_JOB_START, viaJobHandler } from '../../support/in-memory-background-jobs';
import { whileTableRefuses } from '../refused-writes';
import { integrationPlanEntitlements } from '../plan-entitlements';
import type { MailDeliveryProvider } from '../../../packages/core-api/src/modules/email/mail-delivery';
import { createLiveStandings } from '../../../packages/core-api/src/modules/notifications/wiring';
import { PrismaLeagueRepository } from '../../../packages/core-api/src/adapters';
import { PlanEntitlementsService } from '../../../packages/core-api/src/modules/plans/plan-entitlements-service';
import { PLAN_SETTINGS } from '../../../packages/core-api/src/modules/plans/plan-settings';
import { deliverQueuedEmail, emailServiceOver } from '../../support/email-service';
import { fakeLogger } from '../../support/fake-logger';
import { mockFn } from '../../support/mock-fn';
import { cleanupTestData, drainBackgroundJobs, getAppPrisma, integrationBackgroundJobs, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationAdapters, integrationContestService, integrationEventFieldCache, integrationEmailOutboxDeps, endJobAnswer } from '../helpers';
import { expectJobQueuedAgainWritesNothing, expectSecondRunWritesNothing } from '../run-twice';
import { correctResult, seasonPlayed, seasonResettled, seasonSettled } from '../season-of-two-weeks';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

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
  it('[run-twice] a job left waiting from before the leaderboard cache runs, and runs again, writing nothing either time (#3114)', async () => {
    const season = await seasonSettled();
    await integrationAdapters(getAppPrisma()).backgroundJobs.enqueueReturning({
      type: BackgroundJobType.REBUILD_LEADERBOARDS, payload: { subject: 'CONTEST', id: season.contest.id }, start: TEST_JOB_START, runAt: new Date(Date.now() - 1_000),
    });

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

describe('RESETTLE_SLOT_CONTESTS job, a correction after it ran', () => {
  it('[late-data] a further correction to the slot after its automatic Re-settle ran queues a second Re-settle half an hour out, not lost on the finished one', async () => {
    const season = await seasonResettled();
    const correctedAt = new Date();

    await correctResult(season.event.id, matchPlaceOf(season.game), { winnerSideNumber: AWAY_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 27 }, { sideNumber: HOME_SIDE, score: 20 }] });
    await drainBackgroundJobs();

    const queued = await getPrisma().backgroundJob.findMany({
      where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, status: BackgroundJobStatus.QUEUED, sportEventId: season.event.id },
      select: { runAt: true, payload: true },
    });
    expect(queued).toEqual([{ runAt: expect.any(Date), payload: expect.objectContaining({ of: 'CORRECTION' }) }]);
    expect(queued[0]?.runAt.getTime()).toBeGreaterThanOrEqual(correctedAt.getTime() + 30 * 60_000);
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
  /** The live standings over `email`, each job's handler in its job's scope (#3414). */
  function liveStandingsOver(email: EmailService, readConfig = () => EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' })) {
    return calledVia(createLiveStandings(integrationAdapters(), { fieldCache: integrationEventFieldCache, leaderboards: integrationContestService(),
      email,
      jobs: integrationBackgroundJobs().queue,
      readConfig,
      appBaseUrl: 'https://app.example.test',
      logger: fakeLogger(),
      planEntitlements: new PlanEntitlementsService({ leagues: new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), readConfig: () => PLAN_SETTINGS.defaults({}) }),
    }), viaJobHandler);
  }

  /** The moments a contest's check queued, one CONTEST_STANDINGS_MOMENT job each (#3069). */
  const momentsOf = (answer: unknown) => (answer instanceof QueuesJobs ? answer.jobs.map((job) => ContestStandingsMomentJobPayloadSchema.parse(job.payload)) : []);

  it('[late-data] a week whose games went final two hours before its settle runs still sends its week results email once, timed from the settle', async () => {
    const finishedAt = new Date(Date.now() - 2 * 60 * 60_000);
    const season = await seasonPlayed(finishedAt);
    const send = mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail' }));
    const readConfig = () => EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' });
    const standings = liveStandingsOver(emailServiceOver({ providerName: 'smtp', send }), readConfig);
    /** The contest's check at `at`, then each standings job it queued, as the runner would run them (#3069). */
    const tellDue = async (at: Date) => {
      for (const about of momentsOf(await standings.tellContest(season.contest.id, at))) await standings.tellMoment(about, at);
    };
    const league = await getPrisma().league.findUniqueOrThrow({ where: { id: season.contest.leagueId }, select: { name: true } });
    // Other suites' contests may be due too; only this league's emails are this test's.
    const sentHere = () => send.mock.calls.map(([message]) => message).filter((message) => message.from.name === league.name);

    const settledFrom = new Date();
    await season.completeWeek(season.week1);
    const afterBuffer = new Date(settledFrom.getTime() + (readConfig().standingsBufferMinutes + 1) * 60_000);

    // Timed from the games' final time, the buffer would be long past: the contest's job run right at the settle sends nothing (#2849).
    await tellDue(settledFrom);
    await deliverQueuedEmail();
    expect(sentHere()).toHaveLength(0);

    await tellDue(afterBuffer);
    await deliverQueuedEmail();
    expect(sentHere().length).toBeGreaterThan(0);
    const told = sentHere().length;

    // The contest's job run again five minutes on (a later write's) finds the email already sent, and writes no row anywhere.
    await expectSecondRunWritesNothing(() => standings.tellContest(season.contest.id, new Date(afterBuffer.getTime() + 5 * 60_000)));
    await deliverQueuedEmail();
    expect(sentHere()).toHaveLength(told);
  });

  it('sends a contest\'s standings in a job apart from its check: a refused email write fails that job, keeps nothing told, and the next check queues it again (#3069)', async () => {
    const prisma = getPrisma();
    const season = await seasonPlayed(new Date(Date.now() - 2 * 60 * 60_000));
    const readConfig = () => EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' });
    // The email tables, so the refused write is a real one.
    const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(), readConfig, planEntitlements: integrationPlanEntitlements(), env: process.env, logger: fakeLogger(), wakesSender: false });
    const standings = liveStandingsOver(email, readConfig);
    await season.completeWeek(season.week1);
    const afterBuffer = new Date(Date.now() + (readConfig().standingsBufferMinutes + 1) * 60_000);
    const runner = integrationBackgroundJobs().runWith({ CONTEST_STANDINGS_MOMENT: contestStandingsMomentJobHandler(standings, () => afterBuffer) });

    const check = await standings.tellContest(season.contest.id, afterBuffer);
    const due = momentsOf(check);
    expect(due).toEqual([{ kind: EmailSubjectKind.CONTEST_SLOT, contestId: season.contest.id, contestSeasonSlotId: season.week1.input.contestSeasonSlotId }]);
    await endJobAnswer(async () => check);
    await whileTableRefuses(prisma, 'email_subject_contest_slots', 'INSERT', () => runner.drain(), `NEW.contest_id = '${season.contest.id}'`);

    await expect(prisma.emailSubjectContestSlot.count({ where: { contestId: season.contest.id } })).resolves.toBe(0);
    await expect(prisma.emailMessage.count({ where: { contestId: season.contest.id, templateKey: EmailTemplateKey.CONTEST_STANDINGS } })).resolves.toBe(0);
    const job = (await prisma.backgroundJob.findMany({ where: { type: BackgroundJobType.CONTEST_STANDINGS_MOMENT }, select: { payload: true, status: true, lastError: true } }))
      .find(({ payload }) => ContestStandingsMomentJobPayloadSchema.parse(payload).contestId === season.contest.id);
    // The refused one is kept for its retry, never marked done.
    expect(job?.status).toBe(BackgroundJobStatus.QUEUED);
    expect(job?.lastError).toContain('test refuses INSERT');
    await expect(standings.tellContest(season.contest.id, afterBuffer).then(momentsOf)).resolves.toEqual(due);
  });
});
