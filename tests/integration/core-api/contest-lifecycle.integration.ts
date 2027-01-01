/**
 * #1949 — contests move through the one contest writer, `ContestLifecycle`, and the league's
 * emails follow from the handler map as jobs written with the move (settlement's final results
 * job is checked in contest-settlement.integration.ts). An event's start can take
 * hundreds of contests live at once, so the handlers read nothing per contest: the same
 * statements go to the database for 2 contests as for 20 (`rules/testing-rules.md` §9B).
 */
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { BackgroundJobType, ContestStatus, ContestType, SportEventStatus } from '@poolmaster/shared/domain';
import { createEventLifecycleService } from '../../../packages/core-api/src/modules/events/wiring';
import { testDomainEvents } from '../../support/domain-events';
import { expectDefined } from '../../support/expect-defined';
import {
  cleanupTestData,
  getPrisma,
  integrationBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
  integrationSyncFindings,
  integrationAdapters,
  integrationEmailConfig,
  integrationEmailOutboxDeps,
  integrationTiers,
  integrationOwners,
} from '../helpers';
import { createEmailOutbox } from '../../../packages/core-api/src/modules/email';
import { createContestEmailJobs } from '../../../packages/core-api/src/modules/notifications';
import { createContestNotices } from '../../../packages/core-api/src/modules/notifications/wiring';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { fakeLogger } from '../../support/fake-logger';
import { seedEventWithField, seedLeagueWithTeams } from '../list-route-seeds';
import { expectSameStatementCount } from '../query-scaling';
import { NO_SETTLE_JOBS } from '../../support/event-settlement';
import { contestOnEvents, contestTemplateId, writeFixtureConfiguration } from '../../support/contest-rows';
import { TEST_SCORING } from '../../support/scoring-fixtures';
import { testRules } from '../../support/rules-configuration';
import { TEST_TUNING } from '../../support/system-config';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** An event under way with `contests` open contests on it, each in a league of its own, so a read per league shows too. */
async function seedOpenContests(contests: number, { status = ContestStatus.OPEN }: { status?: ContestStatus } = {}) {
  const prisma = getPrisma();
  const seeded = await seedEventWithField(0, { startsInDays: -1, status: SportEventStatus.IN_PROGRESS });
  // The event as the lifecycle reads it, the domain shape rather than the row.
  const event = expectDefined((await integrationOwners().events.sportEvents.findContestEvents([seeded.event.id])).at(0));
  const contestIds: string[] = [];
  for (let index = 0; index < contests; index += 1) {
    const { league, suffix } = await seedLeagueWithTeams(0);
    const contest = await prisma.contest.create({
      data: {
        leagueId: league.id,
        ...(await contestOnEvents(prisma, [event.id])),
        name: `Lifecycle ${suffix}`,
        status,
        contestType: ContestType.TIERED,
      },
    });
    contestIds.push(contest.id);
  }
  return { event, contestIds };
}

function jobsOf(type: BackgroundJobType, contestIds: readonly string[]) {
  return getPrisma().backgroundJob.findMany({ where: { type, dedupeKey: { in: contestIds.map((contestId) => `${type}:${contestId}`) } } });
}

function lifecycle() {
  const { queue } = integrationBackgroundJobs();
  // Its go-live is the ACTIVATE_EVENT_CONTESTS job's.
  return calledVia(createEventLifecycleService(integrationAdapters(), { goLiveRecheckMs: TEST_TUNING.checkEvery.fastMs, now: () => new Date(), domainEvents: testDomainEvents({ queue }), ...NO_SETTLE_JOBS, findings: integrationSyncFindings(), goLiveJobs: queue }), viaJobHandler);
}

describe('ContestLifecycle through the event lifecycle', () => {
  it('takes every open contest on a started event live and writes one "Contest is live" job per contest with the move', async () => {
    const { event, contestIds } = await seedOpenContests(3);

    await lifecycle().activateEventContests({ sportEventId: event.id });

    const contests = await getPrisma().contest.findMany({ where: { id: { in: contestIds } } });
    expect(contests.map((contest) => contest.status)).toEqual(contestIds.map(() => ContestStatus.ACTIVE));
    const jobs = await jobsOf(BackgroundJobType.CONTEST_STARTED_EMAILS, contestIds);
    expect(jobs.map((job) => job.payload).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))))
      .toEqual(contestIds.map((contestId) => ({ contestId, sportEventId: event.id })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
  });

  it('writes no job for a contest another caller already took live, so a second sweep tells nobody twice', async () => {
    const { event, contestIds } = await seedOpenContests(2, { status: ContestStatus.ACTIVE });

    await lifecycle().activateEventContests({ sportEventId: event.id });

    expect(await jobsOf(BackgroundJobType.CONTEST_STARTED_EMAILS, contestIds)).toEqual([]);
  });

  it('costs the same statements to take 2 contests live as 20: the handlers read nothing per contest', async () => {
    await expectSameStatementCount({
      seed: (rows) => seedOpenContests(rows),
      call: async ({ event, contestIds }) => {
        await lifecycle().activateEventContests({ sportEventId: event.id });
        return getPrisma().contest.count({ where: { id: { in: contestIds }, status: ContestStatus.ACTIVE } });
      },
      rowsShown: (moved) => moved,
    });
  });
});

/**
 * The contest emails' jobs as app.ts wires them: the app's own contest notices over the outbox.
 * Its email waits in the outbox, as on an API-only task, so the sender's delivery stays out of the count.
 */
function contestEmailJobs() {
  const logger = fakeLogger();
  const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(), readConfig: integrationEmailConfig, planEntitlements: integrationPlanEntitlements(), env: process.env, logger, wakesSender: false });
  const notices = createContestNotices(integrationAdapters(), { tiers: integrationTiers(), email, jobs: integrationBackgroundJobs().queue, appBaseUrl: 'https://app.example.test', logger });
  return createContestEmailJobs(integrationAdapters(), { notices, logger, readEmailConfig: () => ({ rescheduleNoticeGapHours: 24 }) });
}

/** A live contest on an event under way, in a league of `members` members and its commissioner. */
async function seedLiveContestOfMembers(members: number) {
  const prisma = getPrisma();
  const seeded = await seedEventWithField(0, { startsInDays: -1, status: SportEventStatus.IN_PROGRESS });
  const { league, suffix } = await seedLeagueWithTeams(members);
  const contest = await prisma.contest.create({
    data: { leagueId: league.id, ...(await contestOnEvents(prisma, [seeded.event.id])), name: `Started ${suffix}`, status: ContestStatus.ACTIVE, contestType: ContestType.TIERED },
  });
  // The rules the email states, as the contest's create writes them.
  await writeFixtureConfiguration(prisma, { contestId: contest.id, templateId: await contestTemplateId(prisma, contest.id), rules: testRules(ContestType.TIERED), scoring: TEST_SCORING });
  return { contestId: contest.id, sportEventId: seeded.event.id };
}

describe('the contest is live email', () => {
  it('CONTEST_STARTED_EMAILS tells every member of a league of 2 and of 20 in the same statements: the members, their settings and the emails are read and written together', async () => {
    await expectSameStatementCount({
      seed: seedLiveContestOfMembers,
      call: async ({ contestId, sportEventId }) => {
        await contestEmailJobs().contestStarted({ contestId, sportEventId });
        return getPrisma().emailMessage.count({ where: { contestId } });
      },
      rowsShown: (told) => told,
    });
  });
});
