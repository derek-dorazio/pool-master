/**
 * The next day's "New member joined" email against Postgres (#2851): the sweep queues one
 * LEAGUE_MEMBER_JOINED_EMAILS job per league with a busy day's joins not told at once, in the same
 * statements however many leagues are due, and each job tells its own league's commissioners once.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { LeagueContextResponse } from '@poolmaster/shared/dto';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs';
import { createEmailOutbox, EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email';
import { createMemberJoinedNotices } from '../../../packages/core-api/src/modules/notifications';
import { fakeLogger } from '../../support/fake-logger';
import { asJobUnit, buildCreateLeaguePayload, cleanupTestData, createTestUser, deliverQueuedIntegrationEmail, drainBackgroundJobs, getApp, getAppPrisma, getPrisma, integrationAdapters, integrationBackgroundJobs, integrationDueSweeps, integrationEmailOutboxDeps, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { seedLeagueWithTeams } from '../list-route-seeds';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { recordStatements, statementCounts, statementsOn, StatementVerb } from '../statement-log';
import { expectSecondRunWritesNothing } from '../run-twice';
import { MemberJoinedNextDayJobPayloadSchema } from '../../../packages/core-api/src/modules/notifications/member-joined-job';
import { unitOfWork } from '../../../packages/core-api/src/core/unit-of-work';
import { waitUntilBlockedBy } from '../contest-lock';
import { JOB_UNIT_OF_WORK } from '../../support/system-config';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** 8am US Eastern on Tuesday 2026-06-02, past the overnight hour, long before any other suite's joins. */
const NOW = new Date('2026-06-02T12:00:00.000Z');
/** Noon US Eastern on Monday 2026-06-01: the day before NOW, whose joins the sweep tells of. */
const YESTERDAY_NOON = new Date('2026-06-01T16:00:00.000Z');

/** Runs a job's work as the job runner does: in one unit of work, so the league's lock holds (#3526). */
const asJob = <T>(work: () => Promise<T>) => unitOfWork(getAppPrisma(), work, JOB_UNIT_OF_WORK);

function memberJoinedNotices() {
  const prisma = getAppPrisma();
  const logger = fakeLogger();
  const readConfig = () => EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' });
  // The suite's own sender delivers what this queues, so deliverQueuedIntegrationEmail waits for it.
  const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(prisma), readConfig, planEntitlements: integrationPlanEntitlements(prisma), env: process.env, logger, wakesSender: false });
  const notices = createMemberJoinedNotices(integrationAdapters(prisma), { email, appBaseUrl: 'https://app.example.test', logger });
  // The sweep is built apart, from its due reads and the job starter only (#3415).
  const sweep = integrationDueSweeps(prisma, { jobs: integrationBackgroundJobs(prisma).queue, email, readConfig, logger }).MEMBER_JOINED_NOTICES;
  return { notices, sweep };
}

/** A league four people joined yesterday, none told at once, so its next day email is due. */
async function busyLeague() {
  const { league } = await seedLeagueWithTeams(4);
  await getPrisma().leagueMembership.updateMany({ where: { leagueId: league.id, role: 'MEMBER' }, data: { joinedAt: YESTERDAY_NOON } });
  return league;
}

const queuedFor = async (leagueIds: readonly string[]) => (await getPrisma().backgroundJob.findMany({ where: { type: 'LEAGUE_MEMBER_JOINED_EMAILS' }, select: { payload: true } }))
  .map(({ payload }) => MemberJoinedNextDayJobPayloadSchema.parse(payload).leagueId)
  .filter((leagueId) => leagueIds.includes(leagueId))
  .sort();

describe('New member joined, the next day (#2851)', () => {
  it('queues one next day job per busy league, in the same statements whether one league is due or three', async () => {
    const { sweep } = memberJoinedNotices();
    const first = await busyLeague();
    const { statements: oneDue } = await recordStatements(() => asJobUnit(() => sweep.queueDue(NOW)));
    const more = [await busyLeague(), await busyLeague()];
    const { statements: threeDue } = await recordStatements(() => asJobUnit(() => sweep.queueDue(NOW)));

    // One read of the recent joins, one of who was told that day, one of each join's own, and one insert of the jobs.
    expect(statementCounts(threeDue)).toEqual(statementCounts(oneDue));
    expect(statementsOn(threeDue, StatementVerb.INSERT, 'background_jobs')).toHaveLength(1);
    const ours = [first.id, ...more.map((league) => league.id)];
    await expect(queuedFor(ours)).resolves.toEqual([...ours].sort());
  });

  it('LEAGUE_MEMBER_JOINED_EMAILS [run-twice]: a league\'s next day email run again for the same day sends its commissioners no second email and writes nothing', async () => {
    const { notices } = memberJoinedNotices();
    const league = await busyLeague();

    const first = await asJob(() => notices.tellNextDay(league.id, '2026-06-01'));
    // The first run's email reaches the sink first, so its send is not taken for a second write.
    await deliverQueuedIntegrationEmail();
    // The second run writes no row anywhere, not only no second email.
    const second = await expectSecondRunWritesNothing(() => asJob(() => notices.tellNextDay(league.id, '2026-06-01')));

    expect(first).toMatchObject({ changedCount: 4, result: { joins: 4 } });
    expect(second).toBe(DISCARD_BACKGROUND_JOB);
    await expect(getPrisma().emailMessage.count({ where: { templateKey: 'LEAGUE_MEMBER_JOINED', leagueId: league.id } })).resolves.toBe(1);
  });
});

describe('New member joined, at once (#3446)', () => {
  /** A league, its commissioner, an unlimited invite link and someone about to join by it. */
  async function leagueWithLink() {
    const commissioner = await createTestUser({ displayName: 'At Once Commissioner' });
    const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload('At Once League') });
    expect(created.statusCode).toBe(201);
    const leagueId = created.json<LeagueContextResponse>().league.id;
    const link = await getPrisma().leagueInvitation.create({
      data: { leagueId, inviteCode: `ATONCE${randomUUID().replace(/-/g, '').slice(0, 12)}`, inviteType: 'LINK', maxUses: 0, invitedBy: commissioner.user.id, expiresAt: new Date(Date.now() + 86_400_000) },
    });
    const joiner = await createTestUser({ displayName: 'At Once Joiner' });
    const accept = () => getApp().inject({ method: 'POST', url: API_ROUTES.invitations.accept, headers: joiner.headers, payload: { inviteCode: link.inviteCode } });
    return { leagueId, joiner, accept };
  }
  const joinedNotices = (leagueId: string) => getPrisma().emailMessage.count({ where: { leagueId, templateKey: 'LEAGUE_MEMBER_JOINED' } });

  it('commits a join whose at-once email write would fail, leaving the email to a job of its own queued with the join, which sends it when it runs', async () => {
    const { leagueId, joiner, accept } = await leagueWithLink();
    // The outbox refuses the joined email while the join runs: a real write failure inside the join's transaction.
    await getPrisma().$executeRawUnsafe(`ALTER TABLE email_messages ADD CONSTRAINT test_refuses_member_joined CHECK (template_key <> 'LEAGUE_MEMBER_JOINED') NOT VALID`);
    try {
      const joined = await accept();

      expect(joined.statusCode).toBe(201);
      await expect(getPrisma().leagueMembership.count({ where: { leagueId, userId: joiner.user.id, status: 'ACTIVE' } })).resolves.toBe(1);
      await expect(getPrisma().backgroundJob.count({ where: { type: 'LEAGUE_MEMBER_JOINED_EMAIL', payload: { path: ['leagueId'], equals: leagueId } } })).resolves.toBe(1);
      await expect(joinedNotices(leagueId)).resolves.toBe(0);
    } finally {
      await getPrisma().$executeRawUnsafe('ALTER TABLE email_messages DROP CONSTRAINT IF EXISTS test_refuses_member_joined');
    }

    await drainBackgroundJobs();

    await expect(joinedNotices(leagueId)).resolves.toBe(1);
  });

  it('LEAGUE_MEMBER_JOINED_EMAIL [run-twice]: a join\'s at-once email run again sends its commissioners no second email and writes nothing', async () => {
    const { notices } = memberJoinedNotices();
    const { leagueId, joiner, accept } = await leagueWithLink();
    expect((await accept()).statusCode).toBe(201);
    // The first run is the job the join queued, which the suite's runner takes at once and which
    // sends the email; waiting for it means the run below cannot be the one that sends.
    await deliverQueuedIntegrationEmail();
    await expect(joinedNotices(leagueId)).resolves.toBe(1);

    const second = await expectSecondRunWritesNothing(() => asJob(() => notices.tellJoined(leagueId, joiner.user.id)));

    expect(second).toBe(DISCARD_BACKGROUND_JOB);
    await expect(joinedNotices(leagueId)).resolves.toBe(1);
  });
});

describe('New member joined, at once and the next day at the same moment (#3526)', () => {
  it('tells a join once when its at-once email and the next day email run at the same moment: the second waits for the league and sees what the first sent', async () => {
    const { notices } = memberJoinedNotices();
    const { league } = await seedLeagueWithTeams(1);
    await getPrisma().leagueMembership.updateMany({ where: { leagueId: league.id, role: 'MEMBER' }, data: { joinedAt: YESTERDAY_NOON } });
    const join = await getPrisma().leagueMembership.findFirstOrThrow({ where: { leagueId: league.id, role: 'MEMBER' } });
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let sentAtOnce!: (pid: number) => void;
    const holderPid = new Promise<number>((resolve) => { sentAtOnce = resolve; });

    // The at-once job has written its email and not yet committed, as a retry running at 3 am would.
    const atOnce = asJob(async () => {
      const told = await notices.tellJoined(league.id, join.userId);
      const [{ pid }] = await getAppPrisma().$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      sentAtOnce(pid);
      await released;
      return told;
    });
    const pid = await holderPid;
    const nextDay = asJob(() => notices.tellNextDay(league.id, '2026-06-01'));
    // The next day job either waits for the at-once job or, unguarded, finishes without waiting.
    await Promise.race([waitUntilBlockedBy(getPrisma(), pid).catch(() => undefined), nextDay]);
    release();

    await expect(atOnce).resolves.toEqual({ changedCount: 1, result: { joins: 1 } });
    await expect(nextDay).resolves.toBe(DISCARD_BACKGROUND_JOB);
    await expect(getPrisma().emailMessage.count({ where: { templateKey: 'LEAGUE_MEMBER_JOINED', leagueId: league.id } })).resolves.toBe(1);
  });

  it('tells a join once when the next day email holds the league first: the at-once email waits for it, sees the join told and discards', async () => {
    const { notices } = memberJoinedNotices();
    const { league } = await seedLeagueWithTeams(1);
    await getPrisma().leagueMembership.updateMany({ where: { leagueId: league.id, role: 'MEMBER' }, data: { joinedAt: YESTERDAY_NOON } });
    const join = await getPrisma().leagueMembership.findFirstOrThrow({ where: { leagueId: league.id, role: 'MEMBER' } });
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let sentNextDay!: (pid: number) => void;
    const holderPid = new Promise<number>((resolve) => { sentNextDay = resolve; });

    // The next day job has written its email and not yet committed.
    const nextDay = asJob(async () => {
      const told = await notices.tellNextDay(league.id, '2026-06-01');
      const [{ pid }] = await getAppPrisma().$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      sentNextDay(pid);
      await released;
      return told;
    });
    const pid = await holderPid;
    const atOnce = asJob(() => notices.tellJoined(league.id, join.userId));
    // The at-once job either waits for the next day job or, unguarded, finishes without waiting.
    await Promise.race([waitUntilBlockedBy(getPrisma(), pid).catch(() => undefined), atOnce]);
    release();

    await expect(nextDay).resolves.toMatchObject({ changedCount: 1, result: { joins: 1 } });
    await expect(atOnce).resolves.toBe(DISCARD_BACKGROUND_JOB);
    await expect(getPrisma().emailMessage.count({ where: { templateKey: 'LEAGUE_MEMBER_JOINED', leagueId: league.id } })).resolves.toBe(1);
  });
});
