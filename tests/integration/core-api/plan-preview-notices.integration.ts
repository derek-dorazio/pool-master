/**
 * The Premium preview ending reminders against Postgres (#2852): the sweep queues one
 * LEAGUE_PLAN_PREVIEW_ENDING_EMAILS job per league due a reminder, in the same statements however
 * many are due, and each job reminds its own league's commissioners once.
 */
import { expect } from '@jest/globals';
import { LeaguePlan } from '@poolmaster/shared/domain';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs';
import { createEmailOutbox, EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email';
import { createPlanPreviewNotices } from '../../../packages/core-api/src/modules/notifications';
import { fakeLogger } from '../../support/fake-logger';
import { cleanupTestData, deliverQueuedIntegrationEmail, getAppPrisma, getPrisma, integrationBackgroundJobs, setupIntegrationTests, teardownIntegrationTests, integrationAdapters, integrationEmailOutboxDeps } from '../helpers';
import { DAY, seedLeagueWithTeams } from '../list-route-seeds';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { recordStatements, statementCounts, statementsOn, StatementVerb } from '../statement-log';
import { expectSecondRunWritesNothing } from '../run-twice';
import { PlanPreviewEndingJobPayloadSchema } from '../../../packages/core-api/src/modules/notifications/plan-preview-ending-job';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

// Past the overnight hour in US Eastern time (3am by default), long before any other suite's league ends.
const NOW = new Date('2026-06-01T12:00:00.000Z');

function planPreviewNotices() {
  const prisma = getAppPrisma();
  const logger = fakeLogger();
  const readConfig = () => EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' });
  const planEntitlements = integrationPlanEntitlements(prisma);
  // The suite's own sender delivers what this queues, so deliverQueuedIntegrationEmail waits for it.
  const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(prisma), readConfig, planEntitlements, env: process.env, logger, wakesSender: false });
  return createPlanPreviewNotices(integrationAdapters(prisma), { email, jobs: integrationBackgroundJobs(prisma).queue, readConfig, appBaseUrl: 'https://app.example.test', logger, planEntitlements });
}

/** A league on Premium whose preview period ends a week after NOW, so its 7-day reminder is due. */
async function endingLeague() {
  const { league } = await seedLeagueWithTeams(0);
  await getPrisma().league.update({ where: { id: league.id }, data: { plan: LeaguePlan.PREMIUM, planRenewsAt: new Date(NOW.getTime() + 7 * DAY) } });
  return league;
}

const queuedFor = async (leagueIds: readonly string[]) => (await getPrisma().backgroundJob.findMany({ where: { type: 'LEAGUE_PLAN_PREVIEW_ENDING_EMAILS' }, select: { payload: true } }))
  .map(({ payload }) => PlanPreviewEndingJobPayloadSchema.parse(payload).leagueId)
  .filter((leagueId) => leagueIds.includes(leagueId))
  .sort();

describe('Premium preview ending reminders (#2852)', () => {
  it('queues one reminder job per league due one, in the same statements whether one league is due or three', async () => {
    const notices = planPreviewNotices();
    const first = await endingLeague();
    const { statements: oneDue } = await recordStatements(() => notices.queueDue(NOW));
    const more = [await endingLeague(), await endingLeague()];
    const { statements: threeDue } = await recordStatements(() => notices.queueDue(NOW));

    // One read of the ending leagues, one of who was told, and one insert of their jobs, whether one is due or three.
    expect(statementCounts(threeDue)).toEqual(statementCounts(oneDue));
    expect(statementsOn(threeDue, StatementVerb.INSERT, 'background_jobs')).toHaveLength(1);
    const ours = [first.id, ...more.map((league) => league.id)];
    await expect(queuedFor(ours)).resolves.toEqual([...ours].sort());
  });

  it('LEAGUE_PLAN_PREVIEW_ENDING_EMAILS [run-twice]: a league\'s reminder run again the same day sends its commissioners no second email and writes nothing', async () => {
    const notices = planPreviewNotices();
    const league = await endingLeague();

    const first = await notices.remindLeague(league.id, NOW);
    // The first run's email reaches the sink first, so its send is not taken for a second write.
    await deliverQueuedIntegrationEmail();
    // The second run writes no row anywhere, not only no second email.
    const second = await expectSecondRunWritesNothing(() => notices.remindLeague(league.id, NOW));

    expect(first).toMatchObject({ changedCount: 1, result: { reminderDays: 7, daysLeft: 7 } });
    expect(second).toBe(DISCARD_BACKGROUND_JOB);
    await expect(getPrisma().emailMessage.count({ where: { templateKey: 'LEAGUE_PLAN_PREVIEW_ENDING', leagueId: league.id } })).resolves.toBe(1);
  });
});
