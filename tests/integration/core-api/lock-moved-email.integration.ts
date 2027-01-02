/**
 * "Entries close at a new time" (#3440), against Postgres: a lock moved before it passes queues
 * the change email's job for each open contest's pick window on the event, the job tells the lock
 * as it stands when it runs, once, holds inside the reschedule notice gap, and tells nothing for a
 * window it cannot tell of.
 */
import { randomUUID } from 'node:crypto';
import { calledVia } from '../../support/in-memory-background-jobs';
import { expect } from '@jest/globals';
import { BackgroundJobType, ContestEventChangeKind, ContestStatus, ContestType, LeaguePlan, PickEmMode, PickWindowScope, SportEventStatus } from '@poolmaster/shared/domain';
import { buildLockTimeService } from '../../../packages/core-api/src/composition/services';
import { RunAgainLater } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { DomainEvents } from '../../../packages/core-api/src/modules/domain-events';
import { createEmailOutbox, EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email';
import { ContestEventChangedEmailsJobPayloadSchema, type ContestEventChangedEmailsJobPayload } from '../../../packages/core-api/src/modules/notifications';
import { createContestEmailJobs, createContestNotices } from '../../../packages/core-api/src/modules/notifications/wiring';
import { contestOnEvents, contestTemplateId } from '../../support/contest-rows';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { cleanupTestData, getAppPrisma, getPrisma, integrationBackgroundJobs, setupIntegrationTests, teardownIntegrationTests, viaJobUnit, integrationAdapters, integrationEmailOutboxDeps, integrationTiers } from '../helpers';
import { seedFootballWeek, seedLeagueWithTeams } from '../list-route-seeds';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { expectSecondRunWritesNothing } from '../run-twice';
import { refreshEventLocks } from '../event-locks';

/** A week far ahead, so no lock has passed. */
const WEEK = new Date('2099-10-04T17:00:00.000Z');
const DAY = 24 * 60 * 60_000;

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** The lock writer, notices and change email jobs over Postgres, as index.ts builds them. */
function app() {
  const prisma = getAppPrisma();
  const logger = fakeLogger();
  const { email, sender } = createEmailOutbox({ ...integrationEmailOutboxDeps(prisma), readConfig: () => EMAIL_SETTINGS.defaults('prod'), planEntitlements: integrationPlanEntitlements(prisma), logger });
  const jobs = integrationBackgroundJobs(prisma);
  const notices = createContestNotices(integrationAdapters(prisma), { tiers: integrationTiers(), email, jobs: jobs.queue, appBaseUrl: 'https://app.example.test', logger });
  const domainEvents = new DomainEvents({ queue: jobs.queue, sportEventChanged: notices });
  const emailJobs = createContestEmailJobs(integrationAdapters(prisma), { readEmailConfig: () => ({ rescheduleNoticeGapHours: 24 }), notices, logger });
  return {
    locks: calledVia(buildLockTimeService(integrationAdapters(prisma), { domainEvents, toldOfLockMove: notices, now: () => new Date() }), viaJobUnit),
    emailJobs,
    runner: jobs.runWith({ CONTEST_EVENT_CHANGED_EMAILS: (payload, context) => emailJobs.contestEventChanged(payload, context) }),
    delivered: () => sender.drain(),
  };
}

/** An open pick'em pool on a week far ahead, its commissioner and each squad's member in the league. */
async function openPoolOnWeek() {
  const prisma = getPrisma();
  const week = await seedFootballWeek({ games: 2, startDate: WEEK, status: SportEventStatus.SCHEDULED });
  const seeded = await seedLeagueWithTeams(2);
  const contest = await prisma.contest.create({
    data: { leagueId: seeded.league.id, ...(await contestOnEvents(prisma, [week.event.id])), name: `Deadline ${seeded.suffix}`, status: ContestStatus.OPEN, contestType: ContestType.PICK_EM },
  });
  await prisma.contestConfiguration.create({
    data: { scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)), contestId: contest.id, templateId: await contestTemplateId(prisma, contest.id), rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }) },
  });
  return { week, seeded, contest };
}

/** The feed moving the week's starts by `ms`: its slot, its event and each game's kickoff, as the sync writes them. */
async function moveWeek(sportEventId: string, ms: number) {
  const prisma = getPrisma();
  const slots = await prisma.sportEventSlot.findMany({ where: { sportEventId }, select: { seasonSlot: { select: { id: true, startsAt: true, endsAt: true } } } });
  const moved = (date: Date | null) => (date === null ? null : new Date(date.getTime() + ms));
  for (const { seasonSlot } of slots) {
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: seasonSlot.id }, data: { startsAt: moved(seasonSlot.startsAt), endsAt: moved(seasonSlot.endsAt) } });
  }
  const event = await prisma.sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { startDate: true } });
  await prisma.sportEvent.update({ where: { id: sportEventId }, data: { startDate: new Date(event.startDate.getTime() + ms) } });
  for (const match of await prisma.sportEventRoundMatch.findMany({ where: { sportEventId }, select: { id: true, scheduledDate: true } })) {
    if (match.scheduledDate !== null) await prisma.sportEventRoundMatch.update({ where: { id: match.id }, data: { scheduledDate: new Date(match.scheduledDate.getTime() + ms) } });
  }
  for (const game of await prisma.sportEventRoundMatchGame.findMany({ where: { sportEventId }, select: { id: true, scheduledDate: true } })) {
    if (game.scheduledDate !== null) await prisma.sportEventRoundMatchGame.update({ where: { id: game.id }, data: { scheduledDate: new Date(game.scheduledDate.getTime() + ms) } });
  }
}

const lockJobs = async () => (await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS }, select: { id: true, payload: true }, orderBy: { createdAt: 'asc' } }))
  .map(({ id, payload }) => ({ id, payload: ContestEventChangedEmailsJobPayloadSchema.parse(payload) }))
  .filter(({ payload }) => payload.change.kind === ContestEventChangeKind.LOCK_MOVED);

const toldEmails = () => getPrisma().emailMessage.findMany({ where: { templateKey: 'CONTEST_EVENT_CHANGED' }, select: { recipientUserId: true, subject: true } });

describe('CONTEST_EVENT_CHANGED_EMAILS job: a contest\'s entry deadline moved (#3440)', () => {
  it('[run-twice] queues the job when a lock moves, tells every member the new lock once, holds a second move inside the notice gap, then tells the lock as it stands', async () => {
    const { week, seeded, contest } = await openPoolOnWeek();
    const { locks, emailJobs, runner, delivered } = app();
    const prisma = getPrisma();

    await moveWeek(week.event.id, DAY);
    await locks.refreshHeldEventLocks([week.event.id], []);
    const [first] = await lockJobs();
    const job = expectDefined(first);
    expect(job.payload).toMatchObject({ contestId: contest.id, sportEventId: week.event.id, change: { kind: ContestEventChangeKind.LOCK_MOVED } });

    await runner.drain();
    const sent = await toldEmails();
    // Entries are open, so every active member of the league hears of it, the commissioner too.
    const members = await prisma.leagueMembership.findMany({ where: { leagueId: seeded.league.id, status: 'ACTIVE' }, select: { userId: true } });
    expect(sent.map(({ recipientUserId }) => recipientUserId).sort((a, b) => String(a).localeCompare(String(b)))).toEqual(members.map(({ userId }) => userId).sort((a, b) => a.localeCompare(b)));
    expect(members.map(({ userId }) => userId)).toContain(seeded.commissioner.user.id);
    // A pick'em pool takes picks week by week, so the email names the week whose entries moved.
    expect(sent.map(({ subject }) => subject)).toEqual(sent.map(() => expect.stringMatching(new RegExp(`^New .+ deadline: ${contest.name}$`))));
    await delivered();
    await expect(expectSecondRunWritesNothing(async () => {
      const again = await emailJobs.contestEventChanged(job.payload, { jobId: job.id });
      await delivered();
      return again;
    })).resolves.toEqual({ changedCount: 0 });

    // A second move inside the gap waits for it to end rather than telling twice in a day.
    await moveWeek(week.event.id, DAY);
    await locks.refreshHeldEventLocks([week.event.id], []);
    const second = expectDefined((await lockJobs()).find(({ id }) => id !== job.id));
    expect(await emailJobs.contestEventChanged(second.payload, { jobId: second.id })).toBeInstanceOf(RunAgainLater);
    expect(await toldEmails()).toHaveLength(sent.length);

    // Once the gap has passed, the held job tells the lock as it stands then.
    await prisma.emailSubjectContestLockMoved.updateMany({ where: { contestId: contest.id }, data: { createdAt: new Date(Date.now() - 2 * DAY) } });
    await emailJobs.contestEventChanged(second.payload, { jobId: second.id });
    expect(await toldEmails()).toHaveLength(sent.length * 2);
  });

  it('tells a Free league\'s members too, since no plan leaves out a change to a contest\'s event (#4545)', async () => {
    const { week, seeded } = await openPoolOnWeek();
    await getPrisma().league.update({ where: { id: seeded.league.id }, data: { plan: LeaguePlan.FREE } });
    const { locks, runner } = app();

    await moveWeek(week.event.id, DAY);
    await locks.refreshHeldEventLocks([week.event.id], []);
    await runner.drain();

    const members = await getPrisma().leagueMembership.count({ where: { leagueId: seeded.league.id, status: 'ACTIVE' } });
    const queued = await getPrisma().emailMessage.findMany({ where: { leagueId: seeded.league.id, templateKey: 'CONTEST_EVENT_CHANGED' }, select: { skipReason: true } });
    expect(queued).toEqual(Array.from({ length: members }, () => ({ skipReason: null })));
    expect(members).toBeGreaterThan(0);
  });

  it('tells a move to an earlier deadline inside the notice gap at once, since held it could pass before the gap ends (#3471)', async () => {
    const { week } = await openPoolOnWeek();
    const { locks, emailJobs, runner } = app();

    await moveWeek(week.event.id, DAY);
    await locks.refreshHeldEventLocks([week.event.id], []);
    const [first] = await lockJobs();
    const job = expectDefined(first);
    await runner.drain();
    const sent = await toldEmails();

    await moveWeek(week.event.id, -2 * DAY);
    await locks.refreshHeldEventLocks([week.event.id], []);
    const earlier = expectDefined((await lockJobs()).find(({ id }) => id !== job.id));
    expect(await emailJobs.contestEventChanged(earlier.payload, { jobId: earlier.id })).not.toBeInstanceOf(RunAgainLater);
    expect(await toldEmails()).toHaveLength(sent.length * 2);
  });

  it('holds a later lock inside the notice gap, tells a lock moved earlier still at once, and the held job wakes at the gap\'s end to find that lock told and skips (#3471)', async () => {
    const { week } = await openPoolOnWeek();
    const { locks, emailJobs, runner } = app();
    const prisma = getPrisma();

    await moveWeek(week.event.id, DAY);
    await locks.refreshHeldEventLocks([week.event.id], []);
    await runner.drain();
    const sent = await toldEmails();

    // A later lock inside the gap is held.
    await moveWeek(week.event.id, DAY);
    await locks.refreshHeldEventLocks([week.event.id], []);
    const told = new Set((await lockJobs()).slice(0, 1).map(({ id }) => id));
    const later = expectDefined((await lockJobs()).find(({ id }) => !told.has(id)));
    expect(await emailJobs.contestEventChanged(later.payload, { jobId: later.id })).toBeInstanceOf(RunAgainLater);

    // The lock then moves earlier than the one last told: its own job tells it at once.
    await moveWeek(week.event.id, -3 * DAY);
    await locks.refreshHeldEventLocks([week.event.id], []);
    const earlier = expectDefined((await lockJobs()).find(({ id }) => !told.has(id) && id !== later.id));
    expect(await emailJobs.contestEventChanged(earlier.payload, { jobId: earlier.id })).not.toBeInstanceOf(RunAgainLater);
    expect(await toldEmails()).toHaveLength(sent.length * 2);

    // The held job wakes once the gap has ended, finds the lock as it stands already told, and tells nothing.
    // Every told row two days back, keeping their order, so the earlier lock is still the one last told.
    for (const row of await prisma.emailSubjectContestLockMoved.findMany({ where: { sportEventId: week.event.id }, select: { emailMessageId: true, createdAt: true } })) {
      await prisma.emailSubjectContestLockMoved.update({ where: { emailMessageId: row.emailMessageId }, data: { createdAt: new Date(row.createdAt.getTime() - 2 * DAY) } });
    }
    await expect(emailJobs.contestEventChanged(later.payload, { jobId: later.id })).resolves.toEqual({ changedCount: 0 });
    expect(await toldEmails()).toHaveLength(sent.length * 2);
  });

  it('tells nothing for a window the contest does not have, a contest no longer open, an event cancelled or finished, or a lock already passed, and no event moved email while picks are open', async () => {
    const { week, contest } = await openPoolOnWeek();
    const { emailJobs } = app();
    const prisma = getPrisma();
    const run = (change: ContestEventChangedEmailsJobPayload['change']) => emailJobs.contestEventChanged({ contestId: contest.id, sportEventId: week.event.id, change }, { jobId: randomUUID() });
    const wholeContest = { kind: ContestEventChangeKind.LOCK_MOVED, window: { scope: PickWindowScope.CONTEST } } as const;
    const unknownSlot = { kind: ContestEventChangeKind.LOCK_MOVED, window: { scope: PickWindowScope.SLOT, contestSeasonSlotId: randomUUID() } } as const;

    await expect(run(unknownSlot)).resolves.toEqual({ changedCount: 0 });
    // Picks still open on the event: its lock-moved email tells when they close, not "Event moved".
    await expect(run({ kind: ContestEventChangeKind.RESCHEDULED })).resolves.toEqual({ changedCount: 0 });

    await prisma.contest.update({ where: { id: contest.id }, data: { status: ContestStatus.DRAFT } });
    await expect(run(wholeContest)).resolves.toEqual({ changedCount: 0 });
    await prisma.contest.update({ where: { id: contest.id }, data: { status: ContestStatus.OPEN } });

    for (const status of [SportEventStatus.CANCELLED, SportEventStatus.COMPLETED]) {
      await prisma.sportEvent.update({ where: { id: week.event.id }, data: { status } });
      await expect(run(wholeContest)).resolves.toEqual({ changedCount: 0 });
    }
    await prisma.sportEvent.update({ where: { id: week.event.id }, data: { status: SportEventStatus.SCHEDULED } });

    // The week moved into the past while the lock-time writer ran before it, so its lock is written: by
    // the time the email job runs, that lock has passed.
    await moveWeek(week.event.id, new Date('2001-01-01T00:00:00.000Z').getTime() - WEEK.getTime());
    await refreshEventLocks([week.event.id]);
    await expect(run(wholeContest)).resolves.toEqual({ changedCount: 0 });
    expect(await toldEmails()).toEqual([]);
  });
});
