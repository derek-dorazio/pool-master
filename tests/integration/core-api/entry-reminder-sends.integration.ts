/**
 * A commissioner's "Send reminder" on a contest (#4109), through the API against Postgres: who a
 * press emails, what it refuses, the one row and one job it writes, and its job run twice.
 */
import { randomUUID } from 'node:crypto';
import { expect } from '@jest/globals';
import { ContestEntryStatus, ContestStatus, ContestType, EmailCategory, entrySlotIdsOf, LeaguePlan } from '@poolmaster/shared/domain';
import { ContestResponseSchema, type ErrorEnvelope, type LeagueContextResponse, type SendContestEntryReminderResponse } from '@poolmaster/shared/dto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { sendContestEntryReminderJobHandler } from '../../../packages/core-api/src/modules/notifications/entry-reminders-job-handler';
import { createEntryReminders } from '../../../packages/core-api/src/modules/notifications/wiring';
import { createEmailOutbox } from '../../../packages/core-api/src/modules/email/wiring';
import { EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email';
import {
  asWriteRoute,
  authHeaders,
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  deliverQueuedIntegrationEmail,
  getApp,
  getAppPrisma,
  getPrisma,
  integrationAdapters,
  integrationEmailOutboxDeps,
  integrationOwners,
  integrationTiers,
  runningEveryBackgroundJob,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
} from '../helpers';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { seedContest, seedEvent } from '../contracts/postgres-rows';
import { expectSecondRunWritesNothing } from '../run-twice';
import { recordStatements } from '../statement-log';
import { contestTemplateId } from '../../support/contest-rows';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';

const HOUR = 60 * 60_000;

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A league with a commissioner, who owns a team, made through the API. */
async function newLeague() {
  const commissioner = await createTestUser({ displayName: 'Reminding Commissioner' });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload(`Reminder League ${randomUUID().slice(0, 8)}`) });
  expect(created.statusCode).toBe(201);
  const leagueId = created.json<LeagueContextResponse>().league.id;
  return { leagueId, commissioner };
}

/** A member of the league with a team of their own. */
async function member(leagueId: string, name: string) {
  const prisma = getPrisma();
  const { user } = await createTestUser({ displayName: name });
  await prisma.leagueMembership.create({ data: { leagueId, userId: user.id, role: 'MEMBER', status: 'ACTIVE' } });
  const squad = await prisma.squad.create({ data: { leagueId, createdBy: user.id, name: `${name} ${randomUUID().slice(0, 6)}` } });
  await prisma.squadMembership.create({ data: { squadId: squad.id, leagueId, userId: user.id, status: 'ACTIVE' } });
  return { userId: user.id, headers: authHeaders(user.id, user.email), squadId: squad.id };
}

/** An open tiered contest with its rules saved, on an event a week out. */
async function openContest(leagueId: string, name: string): Promise<string> {
  const prisma = getPrisma();
  const contestId = await seedContest(leagueId, [await seedEvent()], { status: ContestStatus.OPEN, name });
  const templateId = await contestTemplateId(prisma, contestId);
  await prisma.contestConfiguration.create({
    data: {
      contestId,
      templateId,
      scoringConfigurationId: await templateScoringConfigurationId(prisma, templateId),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }),
    },
  });
  return contestId;
}

async function enter(contestId: string, squadId: string, submitted: boolean): Promise<void> {
  const contest = expectDefined(await integrationAdapters().contests.findWithDrawById(contestId), 'the contest');
  const entry = await integrationAdapters().contestEntries.create({ contestId, squadId, nameOf: () => 'Entry', contestSeasonSlotIds: entrySlotIdsOf(contest) }, { entriesPerContest: () => null, entriesPerSquad: null });
  if (entry.status !== 'created') throw new Error(`seed: entry refused (${entry.status})`);
  if (submitted) await getPrisma().contestEntrySlot.updateMany({ where: { contestEntryId: entry.entry.id }, data: { status: ContestEntryStatus.SUBMITTED, submittedAt: new Date() } });
}

function press(leagueId: string, contestId: string, headers: Record<string, string>) {
  return getApp().inject({ method: 'POST', url: `${API_ROUTES.contestManagement.detail(leagueId, contestId)}/entry-reminders`, headers: withoutJsonBodyHeaders(headers) });
}

async function offerOn(contestId: string, headers: Record<string, string>) {
  const read = await getApp().inject({ method: 'GET', url: `/api/v1/contests/${contestId}`, headers: withoutJsonBodyHeaders(headers) });
  expect(read.statusCode).toBe(200);
  return ContestResponseSchema.parse(read.json()).contest.entryReminder;
}

const sendsOf = (contestId: string) => getPrisma().contestEntryReminderSend.findMany({ where: { contestId } });
const remindersTo = (leagueId: string) => getPrisma().emailMessage.findMany({ where: { leagueId, templateKey: 'CONTEST_ENTRY_REMINDER_SEND' }, select: { recipientUserId: true, status: true, subjectEntryReminderSends: { select: { contestEntryReminderSendId: true } } } });
const reminderJobs = async (contestId: string) => {
  const ids = (await sendsOf(contestId)).map(({ id }) => id);
  const jobs = await getPrisma().backgroundJob.findMany({ where: { type: 'SEND_CONTEST_ENTRY_REMINDER' }, select: { payload: true } });
  return jobs.filter(({ payload }) => ids.includes((payload as { contestEntryReminderSendId: string }).contestEntryReminderSendId));
};

describe('POST /leagues/:id/contest-management/contests/:contestId/entry-reminders', () => {
  it('emails the members of teams that have not entered, once each, not those who have or who turned contest updates off, and then says when the next may go', async () => {
    const { leagueId, commissioner } = await newLeague();
    const contestId = await openContest(leagueId, 'Reminded By Hand');
    const [absent, drafting, entered, optedOut] = [await member(leagueId, 'Absent'), await member(leagueId, 'Drafting'), await member(leagueId, 'Entered'), await member(leagueId, 'Opted Out')];
    await enter(contestId, drafting.squadId, false);
    await enter(contestId, entered.squadId, true);
    await getPrisma().emailOptOut.create({ data: { userId: optedOut.userId, category: EmailCategory.CONTEST_UPDATES } });
    await expect(offerOn(contestId, commissioner.headers)).resolves.toEqual({ block: null, availableAgainAt: null, unlockedBy: null });

    const pressed = await runningEveryBackgroundJob(() => press(leagueId, contestId, commissioner.headers));

    expect(pressed.statusCode).toBe(200);
    // Everyone not entered: the commissioner, the absent, the drafting and the opted-out member.
    const sent = pressed.json<SendContestEntryReminderResponse>();
    expect(sent.consequence).toEqual({ peopleCount: 4 });
    const [row, ...others] = await sendsOf(contestId);
    expect(others).toEqual([]);
    expect(row).toMatchObject({ id: sent.id, sentByUserId: commissioner.user.id });

    const emails = await remindersTo(leagueId);
    const told = emails.filter((email) => email.status !== 'SKIPPED').map((email) => email.recipientUserId);
    expect(new Set(told)).toEqual(new Set([commissioner.user.id, absent.userId, drafting.userId]));
    expect(told).toHaveLength(3);
    expect(emails.map((email) => email.recipientUserId)).not.toContain(entered.userId);
    expect(emails.every((email) => email.subjectEntryReminderSends[0]?.contestEntryReminderSendId === sent.id)).toBe(true);

    await expect(offerOn(contestId, commissioner.headers)).resolves.toEqual({ block: 'SENT_RECENTLY', availableAgainAt: new Date(expectDefined(row).sentAt.getTime() + 24 * HOUR).toISOString(), unlockedBy: null });
    await expect(offerOn(contestId, absent.headers)).resolves.toBeNull();
  });

  it('refuses a second press within the wait, and one of two pressed at once, writing one send and one job, and allows another once the wait has passed', async () => {
    const { leagueId, commissioner } = await newLeague();
    const contestId = await openContest(leagueId, 'Pressed Twice');

    const atOnce = await Promise.all([press(leagueId, contestId, commissioner.headers), press(leagueId, contestId, commissioner.headers)]);
    const third = await press(leagueId, contestId, commissioner.headers);

    expect(atOnce.map((reply) => reply.statusCode).sort((a, b) => a - b)).toEqual([200, 409]);
    expect(third.statusCode).toBe(409);
    expect(third.json<ErrorEnvelope>().error.code).toBe('CONTEST_ENTRY_REMINDER_SENT_RECENTLY');
    await expect(sendsOf(contestId)).resolves.toHaveLength(1);
    await expect(reminderJobs(contestId)).resolves.toHaveLength(1);

    await getPrisma().contestEntryReminderSend.updateMany({ where: { contestId }, data: { sentAt: new Date(Date.now() - 24 * HOUR) } });
    expect((await press(leagueId, contestId, commissioner.headers)).statusCode).toBe(200);
    await expect(sendsOf(contestId)).resolves.toHaveLength(2);
  });

  it.each<[string, { status: number; code: string }, (at: { leagueId: string; contestId: string; ownSquadId: string }) => Promise<unknown>]>([
    ['on a plan without entry reminders', { status: 403, code: 'PLAN_FEATURE_NOT_INCLUDED' }, ({ leagueId }) => getPrisma().league.update({ where: { id: leagueId }, data: { plan: LeaguePlan.FREE } })],
    ['once every member has entered', { status: 409, code: 'CONTEST_ENTRY_REMINDER_NOBODY_LEFT' }, ({ contestId, ownSquadId }) => enter(contestId, ownSquadId, true)],
    ['once the contest is live', { status: 409, code: 'CONTEST_ENTRY_REMINDER_ENTRIES_CLOSED' }, ({ contestId }) => getPrisma().contest.update({ where: { id: contestId }, data: { status: ContestStatus.ACTIVE } })],
  ])('refuses a press %s, writing no send and queueing no job', async (_case, refusal, arrange) => {
    const { leagueId, commissioner } = await newLeague();
    const contestId = await openContest(leagueId, 'Refused Reminder');
    const { squadId } = await getPrisma().squadMembership.findFirstOrThrow({ where: { leagueId, userId: commissioner.user.id } });
    await arrange({ leagueId, contestId, ownSquadId: squadId });

    const refused = await press(leagueId, contestId, commissioner.headers);

    expect(refused.statusCode).toBe(refusal.status);
    expect(refused.json<ErrorEnvelope>().error.code).toBe(refusal.code);
    await expect(sendsOf(contestId)).resolves.toEqual([]);
  });

  it('refuses a member who does not commission the league, and another league\'s commissioner, who learns nothing of the contest', async () => {
    const { leagueId } = await newLeague();
    const other = await newLeague();
    const contestId = await openContest(leagueId, 'Not Yours');
    const plain = await member(leagueId, 'Plain');

    expect((await press(leagueId, contestId, plain.headers)).statusCode).toBe(403);
    const elsewhere = await press(other.leagueId, contestId, other.commissioner.headers);
    expect(elsewhere.statusCode).toBe(404);
    expect(elsewhere.json<ErrorEnvelope>().error.code).toBe('CONTEST_NOT_FOUND');
    await expect(sendsOf(contestId)).resolves.toEqual([]);
  });

  it('costs the commissioner\'s contest page one statement more than a member\'s: the last send', async () => {
    const { leagueId, commissioner } = await newLeague();
    const contestId = await openContest(leagueId, 'Counted Page');
    await offerOn(contestId, commissioner.headers);

    const { statements } = await recordStatements(() => offerOn(contestId, commissioner.headers));

    expect(statements.filter((statement) => statement.sql.includes('contest_entry_reminder_sends'))).toHaveLength(1);
  });
});

describe('the two entry reminders by plan (#4545)', () => {
  /** The automatic reminder of the contest, checked a day before it closes, as its job does. */
  async function remindAutomatically(contestId: string): Promise<void> {
    const prisma = getPrisma();
    const { lockAt, now } = await dayBeforeClose(contestId);
    expect(lockAt.getTime()).toBeGreaterThan(now.getTime());
    await prisma.contest.update({ where: { id: contestId }, data: { nextReminderAt: new Date(now.getTime() - HOUR) } });
    const readConfig = () => EMAIL_SETTINGS.defaults('prod');
    const logger = fakeLogger();
    const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(getAppPrisma()), readConfig, planEntitlements: integrationPlanEntitlements(prisma), logger, wakesSender: false });
    const reminders = createEntryReminders(integrationAdapters(), { tiers: integrationTiers(), sends: integrationOwners().contests.contestEntryReminderSends, email, readConfig, appBaseUrl: 'https://app.example.test', logger });
    await asWriteRoute(() => reminders.remindContest(contestId, now));
  }

  async function dayBeforeClose(contestId: string) {
    const contest = expectDefined(await integrationAdapters().contests.findWithDrawById(contestId), 'the contest');
    const event = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: expectDefined(contest.sportEventIds[0]) }, select: { startDate: true } });
    return { lockAt: event.startDate, now: new Date(event.startDate.getTime() - 24 * HOUR + 60_000) };
  }

  /** Each reminder of the league's contest, as the outbox kept it. */
  const outboxOf = (leagueId: string) => getPrisma().emailMessage.findMany({
    where: { leagueId, templateKey: { in: ['CONTEST_ENTRY_REMINDER', 'CONTEST_ENTRY_REMINDER_SEND'] } },
    select: { templateKey: true, skipReason: true },
    orderBy: { templateKey: 'asc' },
  });

  it.each([
    ['only the one sent by hand on Pro, the automatic one kept as not in the plan', LeaguePlan.PRO, 'NOT_IN_PLAN'],
    ['both on Premium', LeaguePlan.PREMIUM, null],
  ])('emails %s', async (_case, plan, automaticSkipReason) => {
    const { leagueId, commissioner } = await newLeague();
    await getPrisma().league.update({ where: { id: leagueId }, data: { plan } });
    const contestId = await openContest(leagueId, 'Reminded By Plan');
    await expect(offerOn(contestId, commissioner.headers)).resolves.toEqual({ block: null, availableAgainAt: null, unlockedBy: null });

    const pressed = await runningEveryBackgroundJob(() => press(leagueId, contestId, commissioner.headers));
    await remindAutomatically(contestId);

    expect(pressed.statusCode).toBe(200);
    await expect(outboxOf(leagueId)).resolves.toEqual([
      { templateKey: 'CONTEST_ENTRY_REMINDER', skipReason: automaticSkipReason },
      { templateKey: 'CONTEST_ENTRY_REMINDER_SEND', skipReason: null },
    ]);
  });

  it('offers Free neither: the page names Pro as the plan with the button, and a press is refused naming the feature', async () => {
    const { leagueId, commissioner } = await newLeague();
    await getPrisma().league.update({ where: { id: leagueId }, data: { plan: LeaguePlan.FREE } });
    const contestId = await openContest(leagueId, 'Free Reminder');

    await expect(offerOn(contestId, commissioner.headers)).resolves.toEqual({ block: 'NOT_IN_PLAN', availableAgainAt: null, unlockedBy: LeaguePlan.PRO });
    const refused = await press(leagueId, contestId, commissioner.headers);

    expect(refused.statusCode).toBe(403);
    expect(refused.json<ErrorEnvelope>().error).toMatchObject({ code: 'PLAN_FEATURE_NOT_INCLUDED', details: { feature: 'EMAIL_CONTEST_ENTRY_REMINDER_SEND' } });
    await expect(outboxOf(leagueId)).resolves.toEqual([]);
  });
});

describe('ContestEntryReminderSendRepository', () => {
  const repository = () => integrationOwners().contests.contestEntryReminderSends;

  it('keeps each slot\'s newest send apart from another slot\'s, finds one by its id, and answers null for a slot never reminded and an unknown id', async () => {
    const { leagueId, commissioner } = await newLeague();
    const contestId = await seedContest(leagueId, [await seedEvent(), await seedEvent()], { contestType: ContestType.PICK_EM });
    const slots = await getPrisma().contestSeasonSlot.findMany({ where: { contestId }, select: { id: true } });
    const [one, two] = [expectDefined(slots[0]).id, expectDefined(slots[1]).id];
    const send = { id: randomUUID(), contestId, contestSeasonSlotId: one, sentByUserId: commissioner.user.id };
    const newest = new Date('2026-12-02T12:00:00.000Z');

    await asWriteRoute(async () => {
      await repository().lockContest(contestId);
      await repository().record({ ...send, sentAt: newest }, []);
      await repository().record({ ...send, id: randomUUID(), sentAt: new Date('2026-12-01T12:00:00.000Z') }, []);
    });

    await expect(repository().findNewestSentAt(contestId, one)).resolves.toEqual(newest);
    await expect(repository().findNewestSentAt(contestId, two)).resolves.toBeNull();
    await expect(repository().findById(send.id)).resolves.toEqual({ id: send.id, contestId, contestSeasonSlotId: one });
    await expect(repository().findById(randomUUID())).resolves.toBeNull();
  });
});

describe('SEND_CONTEST_ENTRY_REMINDER job', () => {
  it('[run-twice] emails each person of one send once, and a second run writes nothing', async () => {
    const prisma = getAppPrisma();
    const { leagueId, commissioner } = await newLeague();
    const contestId = await openContest(leagueId, 'Run Twice Reminder');
    await member(leagueId, 'Absent');
    const contest = expectDefined(await integrationAdapters().contests.findWithDrawById(contestId), 'the contest');
    const sends = integrationOwners().contests.contestEntryReminderSends;
    const id = randomUUID();
    await asWriteRoute(() => sends.record({ id, contestId, contestSeasonSlotId: expectDefined(entrySlotIdsOf(contest)[0]), sentAt: new Date(), sentByUserId: commissioner.user.id }, []));
    const readConfig = () => EMAIL_SETTINGS.defaults('prod');
    const logger = fakeLogger();
    const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(prisma), readConfig, planEntitlements: integrationPlanEntitlements(getPrisma()), logger, wakesSender: false });
    const job = sendContestEntryReminderJobHandler(createEntryReminders(integrationAdapters(), { tiers: integrationTiers(), sends, email, readConfig, appBaseUrl: 'https://app.example.test', logger }), () => new Date());

    await expect(asWriteRoute(async () => job({ contestEntryReminderSendId: id }))).resolves.toMatchObject({ changedCount: 2 });
    await deliverQueuedIntegrationEmail();
    await expectSecondRunWritesNothing(async () => job({ contestEntryReminderSendId: id }));

    await expect(remindersTo(leagueId)).resolves.toHaveLength(2);
  });
});
