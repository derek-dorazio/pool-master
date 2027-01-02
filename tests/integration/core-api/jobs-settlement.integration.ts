import { expectDefined } from '../../support/expect-defined';
/**
 * The settlement jobs run twice (rules/testing-rules.md §8A): a season of two weeks is settled
 * and re-settled through the app's own routes and job runner, then each job that ran is queued
 * again, as a second writer or a sweep would, and its second run writes nothing more.
 * docs/BACKGROUND-JOBS.md's "Why a retry is safe" column is the claim each test holds the job to.
 */
import { expect } from '@jest/globals';
import { zActivityJobDetailResponse, zActivityJobItemListResponse, zActivityJobRetryResponse, zErrorEnvelope, zFindingsListResponse } from '@poolmaster/contract/sdk/schemas';
import { Prisma } from '@prisma/client';
import { BackgroundJobStatus, BackgroundJobType, ContestStatus, EmailSubjectKind, EmailTemplateKey, matchPlaceOf } from '@poolmaster/shared/domain';
import { createEmailOutbox, EMAIL_SETTINGS, type EmailService } from '../../../packages/core-api/src/modules/email';
import { QueuesJobs } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { ContestStandingsMomentJobPayloadSchema } from '../../../packages/core-api/src/modules/notifications/live-standings-job-requests';
import { contestStandingsMomentJobHandler } from '../../../packages/core-api/src/modules/notifications/live-standings-job-handler';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { whileTableRefuses } from '../refused-writes';
import { integrationPlanEntitlements } from '../plan-entitlements';
import type { MailDeliveryProvider } from '../../../packages/core-api/src/modules/email/mail-delivery';
import { createLiveStandings } from '../../../packages/core-api/src/modules/notifications/wiring';
import { PLAN_SETTINGS } from '../../../packages/core-api/src/modules/plans/plan-settings';
import { deliverQueuedEmail, emailServiceOver } from '../../support/email-service';
import { fakeLogger } from '../../support/fake-logger';
import { mockFn } from '../../support/mock-fn';
import { cleanupTestData, createTestUser, getApp, drainBackgroundJobs, holdingBackgroundJobs, integrationBackgroundJobs, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationAdapters, integrationContestService, integrationEmailOutboxDeps, endJobAnswer } from '../helpers';
import { expectJobQueuedAgainWritesNothing, expectSecondRunWritesNothing } from '../run-twice';
import { correctResult, seasonPlayed, seasonResettled, seasonSettled } from '../season-of-two-weeks';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { createPlanEntitlements } from '../../../packages/core-api/src/modules/plans/wiring';
import { PLAN_DEFINITION_PORTS } from '../../support/plan-entitlements';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const resultsEmails = (contestId: string) => getPrisma().emailMessage.count({ where: { contestId, templateKey: EmailTemplateKey.CONTEST_RESULTS } });

describe('SETTLE_SLOT_CONTESTS job', () => {
  it('[run-twice] queued again after its slot settled, its list finds no contest left to settle: it lists no item, freezes no second standings row, moves no status and queues no second results email', async () => {
    const season = await seasonSettled();
    await expect(resultsEmails(season.contest.id)).resolves.toBeGreaterThan(0);

    const copies = await expectJobQueuedAgainWritesNothing(BackgroundJobType.SETTLE_SLOT_CONTESTS, {});

    // No contest is due on the slot at its revision, so the second run's list is empty: the copy has no item and changed nothing.
    const again = await getPrisma().backgroundJob.findMany({ where: { id: { in: copies.map((copy) => copy.id) } }, select: { step: true, itemCount: true, changedCount: true, _count: { select: { items: true } } } });
    expect(again.length).toBeGreaterThan(0);
    expect(again).toEqual(again.map(() => ({ step: 'CLOSE', itemCount: 0, changedCount: 0, _count: { items: 0 } })));
  });
});


describe('SETTLE_SLOT_CONTESTS job, stopped part way (#4552)', () => {
  /**
   * The season's last week completed with its jobs still queued, and the stop points a task can
   * reach in its slot's settle, each left as that task leaves the tables: the contract suite holds
   * the delivery port to these states.
   */
  async function lastWeekCompleted() {
    const prisma = getPrisma();
    const season = await seasonPlayed();
    await season.completeWeek(season.week1);
    await season.completeWeek(season.week2, { runJobs: false });
    const job = await prisma.backgroundJob.findFirstOrThrow({ where: { type: BackgroundJobType.SETTLE_SLOT_CONTESTS, status: BackgroundJobStatus.QUEUED } });
    const lapsed = new Date(Date.now() - 60_000);
    const contest = await prisma.contest.findUniqueOrThrow({ where: { id: season.contest.id }, select: { id: true, name: true } });
    /** Its list committed: one item, the contest, and the job waiting on it. */
    const listCommitted = async () => {
      await prisma.backgroundJob.update({ where: { id: job.id }, data: { status: BackgroundJobStatus.RUNNING, step: 'ITEMS', itemCount: 1, attempts: 0, startedAt: new Date(), leaseUntil: null, dedupeKey: null } });
      return prisma.jobItem.create({ data: { jobId: job.id, subjectKind: 'CONTEST', subjectId: contest.id, name: contest.name } });
    };
    /**
     * Its one item's unit of work committed, settling the contest, and no close yet: the whole job
     * run by the app, then the job's row put back to where it waited on its items. A close commits
     * the job's end with everything else it writes, so a close that stopped leaves the same rows.
     */
    const itemDone = async () => {
      await drainBackgroundJobs();
      await prisma.backgroundJob.update({ where: { id: job.id }, data: { status: BackgroundJobStatus.RUNNING, step: 'ITEMS', completedAt: null, leaseUntil: null, changedCount: null, itemErrorCount: 0, result: Prisma.DbNull } });
    };
    const stops = {
      'after its list committed': async () => { await listCommitted(); },
      'during an item, whose lease then ended': async () => {
        const item = await listCommitted();
        await prisma.jobItem.update({ where: { id: item.id }, data: { status: 'RUNNING', attempts: 1, startedAt: lapsed, leaseUntil: lapsed } });
      },
      'after its last item, before its close': itemDone,
      'during its close, whose lease then ended': async () => {
        await itemDone();
        await prisma.backgroundJob.update({ where: { id: job.id }, data: { step: 'CLOSE', attempts: 1, leaseUntil: lapsed } });
      },
    };
    return { season, jobId: job.id, stops };
  }
  type StopPoint = keyof Awaited<ReturnType<typeof lastWeekCompleted>>['stops'];

  it.each<StopPoint>(['after its list committed', 'during an item, whose lease then ended', 'after its last item, before its close', 'during its close, whose lease then ended'])(
    '[stopped-halfway] a task that stopped %s leaves the job to the next task, which finishes it: the contest is settled once, told of its results once, and the job ends Done',
    async (stop) => {
      const { season, jobId, stops } = await lastWeekCompleted();
      await stops[stop]();

      await drainBackgroundJobs();

      const prisma = getPrisma();
      const settled = await season.settled();
      expect([settled.contestStatus, settled.slotStandings.length, settled.totals.length]).toEqual([ContestStatus.COMPLETED, 2, 1]);
      await expect(prisma.backgroundJob.count({ where: { type: BackgroundJobType.CONTEST_SETTLED_EMAILS, payload: { path: ['contestId'], equals: season.contest.id } } })).resolves.toBe(1);
      await expect(prisma.backgroundJob.findUniqueOrThrow({ where: { id: jobId }, select: { status: true, step: true, itemCount: true, itemErrorCount: true, changedCount: true } }))
        .resolves.toEqual({ status: BackgroundJobStatus.SUCCEEDED, step: 'CLOSE', itemCount: 1, itemErrorCount: 0, changedCount: 2 });
      await expect(prisma.jobItem.findMany({ where: { jobId }, select: { status: true, subjectId: true } })).resolves.toEqual([{ status: 'SUCCEEDED', subjectId: season.contest.id }]);
    },
  );
});

describe('a root admin\'s Retry of a slot settle that left contests unsettled (#4495)', () => {
  let admin: Awaited<ReturnType<typeof createTestUser>>;
  beforeEach(async () => { admin = await createTestUser({ displayName: 'Retry Admin', isRootAdmin: true }); });

  const get = async (url: string) => {
    const res = await getApp().inject({ method: 'GET', url, headers: admin.headers });
    expect(res.statusCode).toBe(200);
    return res.json<unknown>();
  };
  const post = (url: string) => getApp().inject({ method: 'POST', url, headers: admin.headers, payload: {} });
  /** What a root admin reads of the job: its row with what a Retry would do, its items not done, and the open job rows on Findings. */
  const opened = async (jobId: string) => ({
    job: zActivityJobDetailResponse.parse(await get(`/api/v1/activity/jobs/${jobId}`)).job,
    notDone: zActivityJobItemListResponse.parse(await get(`/api/v1/activity/jobs/${jobId}/items/not-done`)).items,
    onFindings: zFindingsListResponse.parse(await get('/api/v1/ingestion/findings')).rows.flatMap((row) => (row.failedJob === null ? [] : [{ id: row.failedJob.id, severity: row.severity, needsAction: row.needsAction }])),
  });
  const storedItems = (jobId: string) => getPrisma().jobItem.findMany({ where: { jobId }, orderBy: { name: 'asc' }, select: { id: true, name: true, status: true, attempts: true, startedAt: true, completedAt: true } });
  const frozenSlots = (contestId: string) => getPrisma().contestEntrySlotStanding.count({ where: { contestId } });

  /** Runs the jobs while the database refuses the contest's frozen standings, each of its item's tries made due until the last has failed. */
  async function settleFailsFor(contestId: string, jobId: string) {
    await whileTableRefuses(getPrisma(), 'contest_entry_slot_standings', 'INSERT', async () => {
      const waiting = () => getPrisma().jobItem.updateMany({ where: { jobId, status: 'QUEUED' }, data: { runAt: new Date() } });
      await drainBackgroundJobs();
      while ((await waiting()).count > 0) await drainBackgroundJobs();
    }, `NEW.contest_id = '${contestId}'::uuid`);
  }
  /** The season's last week completed with its settle still queued, and a second contest on the same slots. */
  async function twoContestsToSettle() {
    const season = await seasonPlayed(new Date(), { secondContest: 'Zulu pool' });
    const second = expectDefined(season.second ?? undefined);
    await season.completeWeek(season.week1);
    await season.completeWeek(season.week2, { runJobs: false });
    const { id: jobId } = await getPrisma().backgroundJob.findFirstOrThrow({ where: { type: BackgroundJobType.SETTLE_SLOT_CONTESTS, status: BackgroundJobStatus.QUEUED } });
    return { season, second, jobId };
  }

  it('shows a settle that left one of two contests unsettled as one WARNING row on Findings; Retry runs that contest alone, its preview the same as what it did, a second Retry is refused while it runs, and the job then ends Done and leaves Findings', async () => {
    const { season, second, jobId } = await twoContestsToSettle();
    await settleFailsFor(second.id, jobId);

    const before = await opened(jobId);
    expect(before.job).toMatchObject({
      status: 'COMPLETED_WITH_ITEM_ERRORS', itemCount: 2, itemErrorCount: 1, canClose: true,
      items: { queued: 0, running: 0, done: 1, failed: 1 }, retryConsequence: { runs: 'FAILED_ITEMS', itemsToRun: 1, itemsDone: 1 },
    });
    expect(before.notDone).toEqual([expect.objectContaining({ subjectId: second.id, name: second.name, status: 'FAILED', attempts: 4, errorType: 'OTHER', canRetry: true })]);
    expect(before.onFindings).toEqual([{ id: jobId, severity: 'WARNING', needsAction: true }]);
    expect((await season.settled()).contestStatus).toBe(ContestStatus.COMPLETED);
    const doneItem = expectDefined((await storedItems(jobId)).find((item) => item.status === 'SUCCEEDED'));

    await holdingBackgroundJobs(async () => {
      const retried = await post(`/api/v1/activity/jobs/${jobId}/retry`);
      expect(retried.statusCode).toBe(200);
      const answer = zActivityJobRetryResponse.parse(retried.json());
      expect(answer.job).toMatchObject({ id: jobId, status: 'RUNNING', canRetry: false });
      expect(answer.consequence).toEqual(before.job.retryConsequence);
      const queued = await storedItems(jobId);

      const again = await post(`/api/v1/activity/jobs/${jobId}/retry`);
      const itemAgain = await post(`/api/v1/activity/jobs/${jobId}/items/${expectDefined(before.notDone[0]).id}/retry`);
      expect([again.statusCode, zErrorEnvelope.parse(again.json()).error.code]).toEqual([409, 'ACTIVITY_JOB_NOT_FAILED']);
      expect([itemAgain.statusCode, zErrorEnvelope.parse(itemAgain.json()).error.code]).toEqual([409, 'ACTIVITY_JOB_ITEM_NOT_FAILED']);
      expect(await storedItems(jobId)).toEqual(queued);
      expect((await opened(jobId)).onFindings).toEqual([]);
    });
    await drainBackgroundJobs();

    const after = await opened(jobId);
    expect(after.job).toMatchObject({ status: 'SUCCEEDED', itemCount: 2, itemErrorCount: 0, lastError: null, canClose: false, items: { queued: 0, running: 0, done: 2, failed: 0 }, retryConsequence: null });
    expect([after.notDone, after.onFindings]).toEqual([[], []]);
    expect(await frozenSlots(second.id)).toBe(2);
    // The contest that was settled did not run again.
    expect((await storedItems(jobId)).find((item) => item.id === doneItem.id)).toEqual(doneItem);
    await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.CONTEST_SETTLED_EMAILS, payload: { path: ['contestId'], equals: season.contest.id } } })).resolves.toBe(1);
  });

  it('shows a settle that settled no contest as one ERROR row; Retry of one of its contests settles that one and leaves the other failed, so the job ends with item errors, and Retry of the job then settles the other', async () => {
    const { season, second, jobId } = await twoContestsToSettle();
    const prisma = getPrisma();
    await prisma.backgroundJob.update({ where: { id: jobId }, data: { status: BackgroundJobStatus.RUNNING, step: 'ITEMS', itemCount: 2, attempts: 0, startedAt: new Date(), leaseUntil: null, dedupeKey: null } });
    await prisma.jobItem.createMany({ data: [season.contest, second].map((contest) => ({ jobId, subjectKind: 'CONTEST' as const, subjectId: contest.id, name: contest.name, status: 'FAILED' as const, attempts: 4, completedAt: new Date(), errorType: 'OTHER' as const, lastError: 'connection lost' })) });
    await drainBackgroundJobs();

    const before = await opened(jobId);
    expect(before.job).toMatchObject({ status: 'FAILED', itemErrorCount: 2, retryConsequence: { runs: 'FAILED_ITEMS', itemsToRun: 2, itemsDone: 0 } });
    expect(before.onFindings).toEqual([{ id: jobId, severity: 'ERROR', needsAction: true }]);

    const one = await post(`/api/v1/activity/jobs/${jobId}/items/${expectDefined(before.notDone.find((item) => item.subjectId === season.contest.id)).id}/retry`);
    expect([one.statusCode, zActivityJobRetryResponse.parse(one.json()).consequence]).toEqual([200, { runs: 'FAILED_ITEMS', itemsToRun: 1, itemsDone: 0 }]);
    await drainBackgroundJobs();

    expect((await season.settled()).contestStatus).toBe(ContestStatus.COMPLETED);
    const between = await opened(jobId);
    expect([between.job.status, between.job.lastError, between.notDone.map((item) => item.subjectId), between.onFindings]).toEqual(['COMPLETED_WITH_ITEM_ERRORS', null, [second.id], [{ id: jobId, severity: 'WARNING', needsAction: true }]]);

    expect((await post(`/api/v1/activity/jobs/${jobId}/retry`)).statusCode).toBe(200);
    await drainBackgroundJobs();
    expect((await opened(jobId)).job).toMatchObject({ status: 'SUCCEEDED', items: { queued: 0, running: 0, done: 2, failed: 0 } });
    expect(await frozenSlots(second.id)).toBe(2);
  });
});

describe('SETTLE_SLOT_CONTESTS job, after a correction to its settled slot (#4553)', () => {
  it('[run-twice] queued again after it settled the corrected slot again, its list finds no contest due at the slot\'s revision: it replaces nothing twice, resolves no finding twice and sends no second "Results corrected" or root admin email', async () => {
    const season = await seasonResettled();
    const emails = () => getPrisma().emailMessage.count({ where: { templateKey: { in: [EmailTemplateKey.CONTEST_RESULTS_CORRECTED, EmailTemplateKey.SLOT_RESETTLED_AUTOMATICALLY] } } });
    const sent = await emails();
    expect(sent).toBeGreaterThan(0);

    const copies = await expectJobQueuedAgainWritesNothing(BackgroundJobType.SETTLE_SLOT_CONTESTS, { sportEventId: season.event.id });

    expect(copies.length).toBeGreaterThan(0);
    await expect(emails()).resolves.toBe(sent);
  });

  it('[late-data] a further correction to the slot after it was settled again raises its revision once more and queues a second settle half an hour out, not lost on the finished one', async () => {
    const season = await seasonResettled();
    const seasonSlotId = expectDefined(season.contest.coveredSlots.find((covered) => covered.contestSeasonSlotId === season.week1.input.contestSeasonSlotId)).seasonSlotId;
    const slot = () => getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { resultsRevision: true } });
    const before = await slot();
    const correctedAt = new Date();

    await correctResult(season.event.id, matchPlaceOf(season.game), { winnerSideNumber: AWAY_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 27 }, { sideNumber: HOME_SIDE, score: 20 }] });
    await drainBackgroundJobs();

    const queued = await getPrisma().backgroundJob.findMany({
      where: { type: BackgroundJobType.SETTLE_SLOT_CONTESTS, status: BackgroundJobStatus.QUEUED, sportEventId: season.event.id },
      select: { runAt: true, payload: true, dedupeKey: true },
    });
    expect(queued).toEqual([{ runAt: expect.any(Date), payload: expect.objectContaining({ seasonSlotId }), dedupeKey: `SETTLE_SLOT_CONTESTS:${seasonSlotId}` }]);
    expect(queued[0]?.runAt.getTime()).toBeGreaterThanOrEqual(correctedAt.getTime() + 30 * 60_000);
    expect((await slot()).resultsRevision).toBe(before.resultsRevision + 1);
  });
});

describe('SETTLE_SLOT_CONTESTS job, settling a week long after it finished', () => {
  /** The live standings over `email`, each job's handler in its job's scope (#3414). */
  function liveStandingsOver(email: EmailService, readConfig = () => EMAIL_SETTINGS.defaults('prod')) {
    return calledVia(createLiveStandings(integrationAdapters(), { leaderboards: integrationContestService(),
      email,
      jobs: integrationBackgroundJobs().queue,
      readConfig,
      appBaseUrl: 'https://app.example.test',
      logger: fakeLogger(),
      planEntitlements: createPlanEntitlements({ leagues: integrationAdapters().leagues, ...PLAN_DEFINITION_PORTS }, () => PLAN_SETTINGS.defaults('test')),
    }), viaJobHandler);
  }

  /** The moments a contest's check queued, one CONTEST_STANDINGS_MOMENT job each (#3069). */
  const momentsOf = (answer: unknown) => (answer instanceof QueuesJobs ? answer.jobs.map((job) => ContestStandingsMomentJobPayloadSchema.parse(job.payload)) : []);

  it('[late-data] a week whose games went final two hours before its settle runs still sends its week results email once, timed from the settle', async () => {
    const finishedAt = new Date(Date.now() - 2 * 60 * 60_000);
    const season = await seasonPlayed(finishedAt);
    const send = mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail' }));
    const readConfig = () => EMAIL_SETTINGS.defaults('prod');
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
    const readConfig = () => EMAIL_SETTINGS.defaults('prod');
    // The email tables, so the refused write is a real one.
    const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(), readConfig, planEntitlements: integrationPlanEntitlements(), logger: fakeLogger(), wakesSender: false });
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
