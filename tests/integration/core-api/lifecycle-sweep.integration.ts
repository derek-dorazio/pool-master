import { createEventGamesReader } from '../../../packages/core-api/src/modules/events/wiring';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
/**
 * #1303 — the event lifecycle sweep and every clock-driven email's own sweep, through the app's client
 * against real Postgres, so the missing-index check plans what each pass sends. The unit tests
 * cover what each email says and when; this file runs a whole sweep, wired as index.ts wires it.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { EmailMessageStatus, EventEmailDelivery, EventNoticeStage, JobSchedule, LeaguePlan, ContestEntryStatus, ContestStatus, PickEmMode, ContestType, SportEventStatus, SeasonSlotStatus } from '@poolmaster/shared/domain';
import { recheckRemindersJobHandler, RecheckRemindersOf } from '../../../packages/core-api/src/modules/notifications/recheck-reminders-job';
import { expectDefined } from '../../support/expect-defined';
import { passSlotKickoffs } from '../../support/clock-passes';
import { recordStatements, statementCounts, statementTarget, StatementVerb, statementsOn } from '../statement-log';
import { DISCARD_BACKGROUND_JOB, QueuesJobs } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { ContestStandingsMomentJobPayloadSchema } from '../../../packages/core-api/src/modules/notifications/live-standings-job-requests';
import { PostgresJobLock } from '../../../packages/core-api/src/core/job-lock';
import { createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import { createEmailOutbox, EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email';
import { EventLifecycleScheduler } from '../../../packages/core-api/src/modules/events/event-lifecycle-scheduler';
import { createEventLifecycleService, createSportEventServices } from '../../../packages/core-api/src/modules/events/wiring';
import { DomainEvents } from '../../../packages/core-api/src/modules/domain-events';
import {
  createContestEmailJobs,
  createContestNotices,
  createCommissionerNotices,
  createDraftEventNotices,
  createEntryReminders,
  createPlanPreviewNotices,
  createLiveStandings,
  createMemberJoinedNotices,
  DueNotificationKind,
  DueNotificationsScheduler,
} from '../../../packages/core-api/src/modules/notifications';
import { fakeLogger } from '../../support/fake-logger';
import { expectSecondRunWritesNothing } from '../run-twice';
import { LeaguePlanService } from '../../../packages/core-api/src/modules/plans/league-plan-service';
import { moveEndedPlansToFreeJobHandler } from '../../../packages/core-api/src/modules/plans/move-ended-plans-job';
import { SportEventStillDraftEmailsJobPayloadSchema } from '../../../packages/core-api/src/modules/notifications/draft-event-notices-job';
import { contestEntryRemindersJobHandler } from '../../../packages/core-api/src/modules/notifications/entry-reminders-job-handler';
import { planPreviewEndingJobHandler } from '../../../packages/core-api/src/modules/notifications/plan-preview-ending-job-handler';
import { memberJoinedNextDayJobHandler } from '../../../packages/core-api/src/modules/notifications/member-joined-job-handler';
import { commissionerNoticeJobHandler, commissionerNoticesJobHandler } from '../../../packages/core-api/src/modules/notifications/commissioner-notices-job-handler';
import { sportEventStillDraftEmailsJobHandler } from '../../../packages/core-api/src/modules/notifications/draft-event-notices-job-handler';
import { asJobUnit, cleanupTestData, createTestUser, deliverQueuedIntegrationEmail, getAppPrisma, getPrisma, integrationAdapters, integrationBackgroundJobs, integrationBoxScoreScoring, integrationContestService, integrationDueSweeps, integrationEmailConfig, integrationEmailOutboxDeps, integrationEventDerivations, integrationEventPages, integrationLockTimes, integrationNoticeOfferings, integrationOwners, integrationPlayerFieldRows, integrationSeasonSchedule, integrationSettlementWiring, integrationSlotResettles, integrationSyncFindings, integrationTiers, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { DAY, HOUR, seedEventWithField, seedFootballWeek, seedLeagueWithTeams } from '../list-route-seeds';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { expectSameStatementCount } from '../query-scaling';
import { CommissionerNoticesDue } from '../../../packages/core-api/src/modules/notifications/commissioner-notices-due';
import { contestOnEvents, contestTemplateId, entrySlotOfEventRow, standingSlotOfEventRow } from '../../support/contest-rows';
import { dateSyncedSlot, linkTestSlot, oneEventSlotId } from '../../support/test-slots';
import { PICK_EM_SCORING, newScoringConfigurationId, newTemplateScoringConfigurationIds, templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId, newTemplateRulesConfigurationId } from '../../support/rules-configuration';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { makeSeasonCurrent } from '../../support/current-season';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { runnableSweep } from '../../support/runnable-sweep';
import { PrismaUnitOfWork } from '../../../packages/core-api/src/adapters/prisma-unit-of-work';
import { emailTemplateDefinitions } from '../../support/email-template-definitions';
import { JOB_UNIT_OF_WORK, TEST_DATABASE_CREDENTIAL, TEST_TUNING } from '../../support/system-config';
import { scheduleDoorOf } from '../../support/job-schedule-doors';

let jobLock: PostgresJobLock;

beforeAll(async () => {
  await setupIntegrationTests();
  jobLock = new PostgresJobLock(TEST_DATABASE_CREDENTIAL, fakeLogger());
});
afterAll(async () => {
  await jobLock.close();
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());
// The template rows hold their sports league, which the cleanup would otherwise empty.
afterEach(() => getPrisma().contestConfigTemplate.deleteMany({ where: { templateKey: { startsWith: OFFERED_TEMPLATE_KEY } } }));

const OFFERED_TEMPLATE_KEY = 'lifecycle-sweep-offered';

/**
 * Offers a default setup on a golf event of a sports league of its own (#2020): the league's
 * current Season is the event's, its slot one the sync keeps, and a default one-slot template lists
 * that slot's definition. Returns the slot, which the commissioner emails are about.
 */
async function offerDefaultSetup(event: { id: string; sportLeagueId: string; sportLeagueSeasonId: string }): Promise<string> {
  const prisma = getPrisma();
  await makeSeasonCurrent(prisma, event.sportLeagueId, event.sportLeagueSeasonId);
  const { seasonSlot } = await prisma.sportEventSlot.findUniqueOrThrow({
    where: { id: await oneEventSlotId(prisma, event.id) },
    select: { seasonSlot: { select: { id: true, sportLeagueCompetitionSlotId: true } } },
  });
  const [scoringConfigurationId] = await newTemplateScoringConfigurationIds(prisma, 1);
  await prisma.contestConfigTemplate.create({
    data: {
      scoringConfigurationId: expectDefined(scoringConfigurationId),
      sportLeagueId: event.sportLeagueId,
      coverageMode: 'ONE_SLOT',
      contestType: ContestType.TIERED,
      templateKey: `${OFFERED_TEMPLATE_KEY}-${randomUUID().slice(0, 8)}`,
      name: 'Tiered: Pick 6',
      description: 'Pick a golfer from each tier.',
      sortOrder: 0,
      isDefault: true,
      rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }),
      slots: { create: [{ sportLeagueCompetitionSlotId: seasonSlot.sportLeagueCompetitionSlotId }] },
    },
  });
  return seasonSlot.id;
}

/** The coming Monday at 09:00 UTC: past the 3am Eastern digest hour, winter or summer. */
function nextMonday(): Date {
  const monday = new Date(Date.now() + 7 * DAY);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  monday.setUTCHours(9, 0, 0, 0);
  return monday;
}

function daysFromNow(instant: Date): number {
  return (instant.getTime() - Date.now()) / DAY;
}

/**
 * The sweep index.ts runs every five minutes, over the app's client, at `now`. With `wakesSender`
 * false its outbox leaves sending to the suite's own sender, so a run-twice table compare never
 * races a send this outbox started.
 */
function lifecycleSweep(now: Date, { wakesSender }: { wakesSender?: false } = {}) {
  const prisma = getAppPrisma();
  const logger = fakeLogger();
  const planEntitlements = integrationPlanEntitlements(prisma);
  const readConfig = () => EMAIL_SETTINGS.defaults('prod');
  const appBaseUrl = 'https://app.example.test';
  const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(prisma), readConfig, planEntitlements, logger, wakesSender });
  const jobs = integrationBackgroundJobs(prisma);
  const contestNotices = createContestNotices(integrationAdapters(prisma), { tiers: integrationTiers(), email, jobs: jobs.queue, appBaseUrl, logger });
  const contestEmailJobs = createContestEmailJobs(integrationAdapters(prisma), { readEmailConfig: () => ({ rescheduleNoticeGapHours: 24 }), notices: contestNotices, logger });
  // Each contest's entry reminder check is a job the reminder sweep queues (#2848).
  const entryReminders = createEntryReminders(integrationAdapters(prisma), { tiers: integrationTiers(), sends: integrationOwners(prisma).contests.contestEntryReminderSends, email, readConfig, appBaseUrl, logger });
  const commissionerNotices = createCommissionerNotices(integrationAdapters(prisma), { pageSize: TEST_TUNING.size.workPage, offerings: integrationNoticeOfferings(), email, jobs: scheduleDoorOf(jobs.queue, JobSchedule.COMMISSIONER_NOTICES), readConfig, appBaseUrl, logger, eventPages: integrationEventPages(prisma) });
  const memberJoined = createMemberJoinedNotices(integrationAdapters(prisma), { email, appBaseUrl, logger });
  const planPreviewNotices = createPlanPreviewNotices(integrationAdapters(prisma), { email, readConfig, appBaseUrl, logger, planEntitlements });
  const plans = new LeaguePlanService({ now: () => now, leagues: integrationAdapters(prisma).leagues, planEntitlements, logger });
  const runner = jobs.runWith({
    CONTEST_ENTRY_REMINDERS: contestEntryRemindersJobHandler(entryReminders, () => now),
    LEAGUE_PLAN_PREVIEW_ENDING_EMAILS: planPreviewEndingJobHandler(planPreviewNotices, () => now),
    // The move to Free is a job the preview notices sweep queues once a league's preview has ended (#3415).
    MOVE_ENDED_PLANS_TO_FREE: moveEndedPlansToFreeJobHandler(plans, () => now),
    LEAGUE_MEMBER_JOINED_EMAILS: memberJoinedNextDayJobHandler(memberJoined),
    LEAGUE_COMMISSIONER_NOTICES: commissionerNoticesJobHandler(commissionerNotices, () => now),
    LEAGUE_COMMISSIONER_NOTICE: commissionerNoticeJobHandler(commissionerNotices, () => now),
    // Each draft's warning is a job the draft event sweep queues (#2917); the notices need the event service built below.
    SPORT_EVENT_STILL_DRAFT_EMAILS: (payload) => sportEventStillDraftEmailsJobHandler(draftEventNotices, () => now)(payload),
    CONTEST_STARTED_EMAILS: (payload) => contestEmailJobs.contestStarted(payload),
    CONTEST_SETTLED_EMAILS: (payload) => contestEmailJobs.contestSettled(payload),
    CONTEST_EVENT_CHANGED_EMAILS: (payload, context) => contestEmailJobs.contestEventChanged(payload, context),
    // The go-live job the lifecycle sweep queues per event (#2913).
    ACTIVATE_EVENT_CONTESTS: (payload) => eventLifecycleService.activateEventContests(payload),
  });
  // What follows each change (#1946), as index.ts wires it.
  const domainEvents = new DomainEvents({
    queue: jobs.queue,
    sportEventChanged: contestNotices,
  });
  const eventLifecycleService = createEventLifecycleService(integrationAdapters(prisma), { goLiveRecheckMs: TEST_TUNING.checkEvery.fastMs,
    now: () => now,
    domainEvents,
    logger,
    contestSettlement: calledVia(createContestSettlementService(integrationAdapters(prisma), logger, { domainEvents, ...integrationSettlementWiring() }), viaJobHandler),
    jobs: jobs.queue,
    findings: integrationSyncFindings(prisma),
    goLiveJobs: jobs.queue,
  });
  const scheduler = runnableSweep((sweeps) => new EventLifecycleScheduler({ intervalMs: TEST_TUNING.checkEvery.regularMs, sweeps,
    unitOfWork: new PrismaUnitOfWork(getAppPrisma(), JOB_UNIT_OF_WORK),
    sportEvents: integrationOwners(prisma).events.sportEvents,
    jobs: scheduleDoorOf(jobs.queue, JobSchedule.EVENT_LIFECYCLE),
    jobLock,
    logger,
    now: () => now,
  }));
  const draftEventNotices = createDraftEventNotices(integrationAdapters(prisma), {
    email,
    appBaseUrl,
    logger,
    releaseReadiness: createSportEventServices(integrationAdapters(prisma), logger, integrationTiers(prisma), eventLifecycleService, domainEvents, integrationSyncFindings(prisma), integrationEmailConfig, undefined, integrationSeasonSchedule(prisma), integrationPlayerFieldRows(domainEvents, prisma), integrationEventDerivations(prisma), true, integrationBoxScoreScoring(prisma), integrationSlotResettles(prisma), passThroughUnitOfWork, integrationLockTimes(prisma)).sportEvents,
  });
  // Each clock-driven email on its own sweep and lock, as index.ts wires them: each sweep from its
  // due reads and the job starter only, apart from the handlers above (#3415).
  const dueSweeps = integrationDueSweeps(prisma, { jobs: jobs.queue, email, readConfig, logger });
  const dueSchedulers = Object.values(DueNotificationKind).map((kind) => ({ kind, notifications: dueSweeps[kind] })).map((due) => runnableSweep((sweeps) => new DueNotificationsScheduler({ intervalMs: TEST_TUNING.checkEvery.regularMs, sweeps, unitOfWork: new PrismaUnitOfWork(getAppPrisma(), JOB_UNIT_OF_WORK), ...due, jobLock, logger, now: () => now })));
  /** The lifecycle sweep, then every kind's sweep, as their timers would run them. */
  const sweep = async (): Promise<void> => {
    await scheduler.runSweep();
    await Promise.all(dueSchedulers.map((due) => due.runSweep()));
    // The jobs those sweeps queued, as the app's runner would run them (#2850, #2851, #2852).
    await runner.drain();
  };
  // Live standings have no sweep (#2849): the job a results write queued tells a contest its standings.
  const liveStandings = calledVia(createLiveStandings(integrationAdapters(prisma), { leaderboards: integrationContestService(), email, jobs: jobs.queue, readConfig, appBaseUrl, logger, planEntitlements }), viaJobHandler);
  return { sweep, logger, liveStandings, draftEventNotices };
}

async function contestOn(leagueId: string, sportEventIds: readonly string[], status: ContestStatus, coveredSlotIds?: readonly string[]) {
  const coverage = await contestOnEvents(getPrisma(), sportEventIds);
  return getPrisma().contest.create({
    data: {
      leagueId,
      // Covering only the slots named, when some are.
      ...coverage,
      ...(coveredSlotIds !== undefined && { seasonSlots: { create: coveredSlotIds.map((sportLeagueSeasonCompetitionSlotId) => ({ sportLeagueSeasonCompetitionSlotId })) } }),
      name: `Sweep ${randomUUID().slice(0, 8)}`,
      status,
      contestType: ContestType.PICK_EM,
      // Opened long ago, and due a look from the entry reminder sweep, as opening it leaves it (#1170).
      ...(status === ContestStatus.DRAFT ? {} : { openedAt: new Date(0), nextReminderAt: new Date(0) }),
    },
  });
}

/**
 * Something due for each of the six kinds of clock-driven email at `monday`, and contests for the
 * lifecycle sweep to take live, beside a pick'em season whose first week just settled.
 */
async function seedEveryKindDue(monday: Date) {
  const { commissioner, league, squads } = await seedLeagueWithTeams(2);
  const digest = await seedLeagueWithTeams(0);
  // The first league's preview period ends in a week, so it is reminded; the second's ended yesterday, so it moves to Free.
  await getPrisma().league.update({ where: { id: league.id }, data: { plan: 'PREMIUM', planRenewsAt: new Date(monday.getTime() + 7 * DAY) } });
  await getPrisma().league.update({
    where: { id: digest.league.id },
    data: { eventEmailDelivery: 'WEEKLY_DIGEST', plan: 'PREMIUM', planRenewsAt: new Date(monday.getTime() - DAY) },
  });
  // One at a time: each seed upserts the sport and its sports league.
  const underWay = await seedFootballWeek({ games: 2, startDate: new Date(monday.getTime() - 2 * DAY), status: SportEventStatus.IN_PROGRESS, played: 1 });
  const started = await seedFootballWeek({ games: 2, startDate: new Date(monday.getTime() - HOUR), status: SportEventStatus.SCHEDULED });
  // A pick'em season's first week settled 45 minutes ago, past the 30-minute standings buffer, and its second is to come.
  const weekOne = await seedFootballWeek({ games: 1, startDate: new Date(monday.getTime() - 6 * DAY), status: SportEventStatus.COMPLETED, played: 1 });
  // In week one's Season, whichever year each week starts in: a season contest's weeks are one Season's.
  const weekTwo = await seedFootballWeek({ games: 1, startDate: new Date(monday.getTime() + 4 * DAY), status: SportEventStatus.SCHEDULED, sportLeagueSeasonId: weekOne.event.sportLeagueSeasonId });
  // Golf, as only the first week of a football season is told of.
  // Each in a tour of its own, with a default setup offered on its slot, which C1 and C2 are about (#2020).
  const ready = await seedEventWithField(2, { startsInDays: daysFromNow(monday) + 3, ownSportLeague: true });
  const comingUp = await seedEventWithField(2, { startsInDays: daysFromNow(monday) + 8.5, ownSportLeague: true });
  const readySlot = await offerDefaultSetup(ready.event);
  const comingUpSlot = await offerDefaultSetup(comingUp.event);
  // It locks in two hours, five minutes before its first kickoff, so the three-hour entry reminder is due (#3078).
  const closing = await seedFootballWeek({ games: 1, startDate: new Date(monday.getTime() + 2 * HOUR + 5 * 60_000), status: SportEventStatus.SCHEDULED });
  // Still a draft whose next slot starts in three days (#2049), so every active root admin is told.
  const stillDraft = await seedEventWithField(2, { startsInDays: daysFromNow(monday) + 3, status: SportEventStatus.DRAFT });
  await linkTestSlot(getPrisma(), stillDraft.event);
  const rootAdmin = await createTestUser({ isRootAdmin: true });
  const open = await contestOn(league.id, [started.event.id], ContestStatus.OPEN);
  const live = await contestOn(league.id, [underWay.event.id], ContestStatus.ACTIVE);
  const season = await contestOn(league.id, [weekOne.event.id, weekTwo.event.id], ContestStatus.ACTIVE);
  const reminded = await contestOn(league.id, [closing.event.id], ContestStatus.OPEN);
  for (const contest of [open, live, season]) {
    await getPrisma().contestEntry.createMany({
      data: squads.map((squad, index) => ({ contestId: contest.id, squadId: squad.id, entryNumber: 1, name: `Entry ${index}` })),
    });
  }
  // Standings and reminders read the contest's rules.
  await getPrisma().contestConfiguration.createMany({
    data: await Promise.all([season, reminded].map(async (contest) => ({
      scoringConfigurationId: await newScoringConfigurationId(getPrisma(), PICK_EM_SCORING),
      contestId: contest.id,
      templateId: await contestTemplateId(getPrisma(), contest.id),
      rulesConfigurationId: await newRulesConfigurationId(getPrisma(), { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }),
    }))),
  });
  const seasonEntries = await getPrisma().contestEntry.findMany({ where: { contestId: season.id }, orderBy: { name: 'asc' } });
  const weekOneSlot = await standingSlotOfEventRow(getPrisma(), season.id, weekOne.event.id);
  await getPrisma().contestEntrySlotStanding.createMany({
    data: seasonEntries.map((entry, index) => ({
      contestId: season.id,
      contestEntryId: entry.id,
      contestSeasonSlotId: weekOneSlot,
      position: index + 1,
      scoredPickCount: 1,
      totalScore: 1 - index,
      settledAt: new Date(monday.getTime() - 45 * 60_000),
    })),
  });
  // Joined yesterday, so the overnight member-joined digest has someone to tell the commissioner about.
  await getPrisma().leagueMembership.updateMany({
    where: { leagueId: league.id, role: 'MEMBER' },
    data: { joinedAt: new Date(monday.getTime() - 12 * HOUR) },
  });
  return { commissioner, league, squads, digest, started, comingUpSlot, readySlot, stillDraft, rootAdmin, open, season, reminded };
}

describe('event lifecycle sweep through the app client (#1303)', () => {
  it('takes the contests live on an event covering a slot whose start has passed, leaving the event to its slots (#2013), queues each of the five kinds of clock-driven email that is due, moves an ended preview to Free, and logs no failure from any step, while a settled week\'s standings come from its contest\'s job', async () => {
    const monday = nextMonday();
    const { commissioner, league, squads, digest, started, comingUpSlot, readySlot, stillDraft, rootAdmin, open, season, reminded } = await seedEveryKindDue(monday);
    const { sweep, logger, liveStandings } = lifecycleSweep(monday);

    await sweep();
    // The week's settlement wrote its results, which queued the season contest's check for 30 minutes
    // later; the check queues one job per moment due, and each tells its standings (#3069).
    const due = await liveStandings.tellContest(season.id, monday);
    for (const job of due instanceof QueuesJobs ? due.jobs : []) {
      await liveStandings.tellMoment(ContestStandingsMomentJobPayloadSchema.parse(job.payload), monday);
    }

    expect(logger.error).not.toHaveBeenCalled();
    // The event starts when its slot does, on the feed's first score; its contest goes live on the clock.
    await expect(getPrisma().sportEvent.findUniqueOrThrow({ where: { id: started.event.id } })).resolves.toMatchObject({ status: SportEventStatus.SCHEDULED });
    await expect(getPrisma().contest.findUniqueOrThrow({ where: { id: open.id } })).resolves.toMatchObject({ status: ContestStatus.ACTIVE });
    // Each email names its template and what it is about: the contest, or the league's slot set.
    const told = async (leagueId: string | null, userId: string) => (await getPrisma().emailMessage.findMany({ where: { leagueId, recipientUserId: userId } }))
      .map((message) => `${message.templateKey}:${message.subjectKind}:${message.contestId ?? ''}`)
      .sort();
    await expect(told(league.id, commissioner.user.id)).resolves.toEqual([
      `CONTEST_ENTRY_REMINDER:CONTEST_SLOT_COUNTDOWN:${reminded.id}`,
      `CONTEST_STANDINGS:CONTEST_SLOT:${season.id}`,
      'EVENT_NOTICE:LEAGUE_SLOT_SET:',
      'EVENT_NOTICE:LEAGUE_SLOT_SET:',
      'LEAGUE_MEMBER_JOINED:LEAGUE_DAY:',
      'LEAGUE_PLAN_PREVIEW_ENDING:LEAGUE_PLAN_RENEWAL:',
    ]);
    await expect(getPrisma().emailSubjectLeagueSlotSet.findMany({ where: { leagueId: league.id, recipientKey: commissioner.user.id }, select: { stage: true, seasonSlotIds: true }, orderBy: { stage: 'asc' } }))
      .resolves.toEqual([{ stage: EventNoticeStage.COMING_UP, seasonSlotIds: [comingUpSlot] }, { stage: EventNoticeStage.READY, seasonSlotIds: [readySlot] }]);
    // The standings go to the commissioner alone, as no member has an entry placed on the week's
    // board; the reminder goes to every member too, as no squad has an entry in that contest yet.
    // The season's first week has closed and its second's games are known, so each entry's owner,
    // with nothing submitted for it, is told its picks are open (18.C).
    for (const squad of squads) {
      const owner = await getPrisma().squadMembership.findFirstOrThrow({ where: { squadId: squad.id } });
      await expect(told(league.id, owner.userId)).resolves.toEqual([
        `CONTEST_ENTRY_REMINDER:CONTEST_SLOT_COUNTDOWN:${reminded.id}`,
        `CONTEST_ENTRY_REMINDER:CONTEST_SLOT:${season.id}`,
      ].sort());
    }
    await expect(told(digest.league.id, digest.commissioner.user.id)).resolves.toEqual(['EVENT_WEEKLY_DIGEST:LEAGUE_DAY:']);
    await expect(told(null, rootAdmin.user.id)).resolves.toEqual(['EVENT_STILL_DRAFT:EVENT_COUNTDOWN:']);
    await expect(getPrisma().emailSubjectEventCountdown.findMany({ where: { recipientKey: rootAdmin.user.id }, select: { sportEventId: true } }))
      .resolves.toEqual([{ sportEventId: stillDraft.event.id }]);
    await expect(getPrisma().league.findUniqueOrThrow({ where: { id: digest.league.id } })).resolves.toMatchObject({ plan: 'FREE' });
  });

  it('tells a league of one slot set when it is coming up and again when it is ready, each once however often the sweep runs, as being told the first leaves the second still to tell (#4562)', async () => {
    const monday = nextMonday();
    const { commissioner, league } = await seedLeagueWithTeams(0);
    const event = await seedEventWithField(2, { startsInDays: daysFromNow(monday) + 8.5, ownSportLeague: true });
    const slotId = await offerDefaultSetup(event.event);
    const told = async () => (await getPrisma().emailSubjectLeagueSlotSet.findMany({
      where: { leagueId: league.id, recipientKey: commissioner.user.id }, select: { stage: true, seasonSlotIds: true }, orderBy: { stage: 'asc' },
    }));
    const comingUp = { stage: EventNoticeStage.COMING_UP, seasonSlotIds: [slotId] };

    await lifecycleSweep(monday).sweep();
    await lifecycleSweep(new Date(monday.getTime() + HOUR)).sweep();
    await expect(told()).resolves.toEqual([comingUp]);

    const inItsLastWeek = new Date(monday.getTime() + 4 * DAY);
    await lifecycleSweep(inItsLastWeek).sweep();
    await lifecycleSweep(new Date(inItsLastWeek.getTime() + HOUR)).sweep();

    await expect(told()).resolves.toEqual([comingUp, { stage: EventNoticeStage.READY, seasonSlotIds: [slotId] }]);
  });

  it('sends both stages of the event notice, and the weekly digest in their place, on a plan with that one feature, and none of the three on a plan without it (#4562)', async () => {
    const monday = nextMonday();
    const seedOn = async (plan: LeaguePlan, eventEmailDelivery: EventEmailDelivery) => {
      const { league } = await seedLeagueWithTeams(0);
      await getPrisma().league.update({ where: { id: league.id }, data: { plan, eventEmailDelivery } });
      return league.id;
    };
    const withNotices = await seedOn(LeaguePlan.PRO, EventEmailDelivery.PER_EVENT);
    const withDigest = await seedOn(LeaguePlan.PRO, EventEmailDelivery.WEEKLY_DIGEST);
    const withoutNotices = await seedOn(LeaguePlan.FREE, EventEmailDelivery.PER_EVENT);
    const withoutDigest = await seedOn(LeaguePlan.FREE, EventEmailDelivery.WEEKLY_DIGEST);
    for (const daysAhead of [3, 8.5]) {
      await offerDefaultSetup((await seedEventWithField(2, { startsInDays: daysFromNow(monday) + daysAhead, ownSportLeague: true })).event);
    }

    await lifecycleSweep(monday).sweep();

    const sent = async (leagueId: string) => (await getPrisma().emailMessage.findMany({
      where: { leagueId, status: { not: EmailMessageStatus.SKIPPED } }, select: { templateKey: true, subjectLeagueSlotSets: { select: { stage: true } } },
    })).map((message) => message.subjectLeagueSlotSets.at(0)?.stage ?? message.templateKey).sort();
    await expect(sent(withNotices)).resolves.toEqual([EventNoticeStage.COMING_UP, EventNoticeStage.READY]);
    await expect(sent(withDigest)).resolves.toEqual(['EVENT_WEEKLY_DIGEST']);
    await expect(sent(withoutNotices)).resolves.toEqual([]);
    await expect(sent(withoutDigest)).resolves.toEqual([]);
  });

  it('finds what each of the six kinds of clock-driven email has due and writes nothing but the jobs that act on it: no email, no plan move, no contest change (#3415)', async () => {
    const monday = nextMonday();
    await seedEveryKindDue(monday);
    const prisma = getAppPrisma();
    const readConfig = () => EMAIL_SETTINGS.defaults('prod');
    const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(prisma), readConfig, planEntitlements: integrationPlanEntitlements(prisma), logger: fakeLogger(), wakesSender: false });
    // A queue with no runner, so only the sweeps' own statements are recorded.
    const sweeps = integrationDueSweeps(prisma, { jobs: integrationBackgroundJobs(prisma).queue, email, readConfig, logger: fakeLogger() });
    const queuedSince = new Date();

    const { statements } = await recordStatements(async () => {
      for (const kind of Object.values(DueNotificationKind)) await asJobUnit(() => sweeps[kind].queueDue(monday));
    });

    const writes = [...new Set(statements.map(statementTarget).filter((target) => target !== null && !target.startsWith(StatementVerb.SELECT)))];
    expect(writes).toEqual([`${StatementVerb.INSERT} background_jobs`]);
    // Each kind found something due, so the test is not passing on sweeps that did nothing.
    const queued = await getPrisma().backgroundJob.findMany({ where: { createdAt: { gte: queuedSince } }, select: { type: true }, distinct: ['type'] });
    expect(queued.map(({ type }) => type)).toEqual(expect.arrayContaining([
      'CONTEST_ENTRY_REMINDERS',
      'LEAGUE_COMMISSIONER_NOTICES',
      'SPORT_EVENT_STILL_DRAFT_EMAILS',
      'LEAGUE_MEMBER_JOINED_EMAILS',
      'LEAGUE_PLAN_PREVIEW_ENDING_EMAILS',
      'MOVE_ENDED_PLANS_TO_FREE',
    ]));
  });

  it('takes a contest on an event whose automatic lifecycle is held live once its covered slot is under way, leaving the held event\'s status alone (#2642)', async () => {
    const { league } = await seedLeagueWithTeams(1);
    const week = await seedFootballWeek({ games: 1, startDate: new Date(Date.now() - 2 * HOUR), status: SportEventStatus.SCHEDULED });
    await getPrisma().sportEvent.update({ where: { id: week.event.id }, data: { autoLifecycleEnabled: false } });
    const { sportLeagueSeasonCompetitionSlotId: slotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: week.event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    await setSlotStatusByHand(getPrisma(), [slotId], SeasonSlotStatus.IN_PROGRESS, (await createTestUser({ isRootAdmin: true })).user.id);
    const contest = await contestOn(league.id, [week.event.id], ContestStatus.OPEN);

    const { sweep, logger } = lifecycleSweep(new Date());
    await sweep();

    expect(logger.error).not.toHaveBeenCalled();
    await expect(getPrisma().contest.findUniqueOrThrow({ where: { id: contest.id }, select: { status: true } })).resolves.toEqual({ status: ContestStatus.ACTIVE });
    await expect(getPrisma().sportEvent.findUniqueOrThrow({ where: { id: week.event.id }, select: { status: true } })).resolves.toEqual({ status: SportEventStatus.SCHEDULED });
  });

  it('keeps a contest open on an event under way until the slot it covers locks at its posted start, though the feed calls the slot under way early, then takes it live at that lock (#2013, #3010, #3078)', async () => {
    const { league } = await seedLeagueWithTeams(1);
    const slotStart = new Date(Date.now() + 3 * HOUR);
    // The event is under way on an earlier slot; the covered week's games kick off at its posted start.
    const weeks = await Promise.all([1, 2].map(() => seedFootballWeek({ games: 1, startDate: slotStart, status: SportEventStatus.IN_PROGRESS })));
    const contests = [];
    for (const week of weeks) {
      const { sportLeagueSeasonCompetitionSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: week.event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
      contests.push({ slotId: sportLeagueSeasonCompetitionSlotId, contest: await contestOn(league.id, [week.event.id], ContestStatus.OPEN) });
    }
    const [byClock, earlyFeed] = contests;
    const statusOf = async (id: string) => getPrisma().contest.findUniqueOrThrow({ where: { id }, select: { status: true } });

    await lifecycleSweep(new Date()).sweep();
    for (const { contest } of contests) expect((await statusOf(contest.id)).status).toBe(ContestStatus.OPEN);

    // The feed calls one slot under way before its posted start: it has not locked, so its contest stays open.
    await setSlotStatusByHand(getPrisma(), [earlyFeed.slotId], SeasonSlotStatus.IN_PROGRESS, (await createTestUser({ isRootAdmin: true })).user.id);
    await lifecycleSweep(new Date()).sweep();
    for (const { contest } of contests) expect((await statusOf(contest.id)).status).toBe(ContestStatus.OPEN);

    await lifecycleSweep(new Date(slotStart.getTime() + HOUR)).sweep();
    expect(await statusOf(byClock.contest.id)).toEqual({ status: ContestStatus.ACTIVE });
    expect(await statusOf(earlyFeed.contest.id)).toEqual({ status: ContestStatus.ACTIVE });
  });

  it('keeps a contest open on an event under way whose covered round the sync has not scheduled yet, so it has no lock, rather than at the event\'s start or when the feed calls the round under way, and takes it live once the round\'s posted kickoff passes its lock (#2013, #3010, #3078)', async () => {
    const { league } = await seedLeagueWithTeams(1);
    // The event is under way in its first round; its later round is in a slot the feed has not dated
    // yet, its game with no kickoff, so the lock-time writer gives neither a lock.
    const week = await seedFootballWeek({ games: 1, startDate: new Date(Date.now() - 2 * HOUR), status: SportEventStatus.IN_PROGRESS, undatedRound: true });
    const slotId = expectDefined(week.undated).seasonSlotId;
    const contest = await contestOn(league.id, [week.event.id], ContestStatus.OPEN, [slotId]);
    const statusOf = async () => getPrisma().contest.findUniqueOrThrow({ where: { id: contest.id }, select: { status: true } });

    await lifecycleSweep(new Date(Date.now() + 24 * HOUR)).sweep();
    expect((await statusOf()).status).toBe(ContestStatus.OPEN);

    await setSlotStatusByHand(getPrisma(), [slotId], SeasonSlotStatus.IN_PROGRESS, (await createTestUser({ isRootAdmin: true })).user.id);
    await lifecycleSweep(new Date()).sweep();
    expect((await statusOf()).status).toBe(ContestStatus.OPEN);

    await passSlotKickoffs(getPrisma(), week.event.id, slotId);
    await lifecycleSweep(new Date()).sweep();
    expect((await statusOf()).status).toBe(ContestStatus.ACTIVE);
  });

  it('starts no contest on a cancelled covered slot whose first game\'s time has passed (#2013)', async () => {
    const { league } = await seedLeagueWithTeams(1);
    const week = await seedFootballWeek({ games: 1, startDate: new Date(Date.now() - 2 * HOUR), status: SportEventStatus.IN_PROGRESS });
    const { sportLeagueSeasonCompetitionSlotId: slotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: week.event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    // The slot started an hour ago and a root admin called it off.
    await dateSyncedSlot(getPrisma(), slotId, { startsAt: new Date(Date.now() - HOUR), endsAt: new Date(Date.now() + 2 * HOUR) });
    await setSlotStatusByHand(getPrisma(), [slotId], SeasonSlotStatus.CANCELLED, (await createTestUser({ isRootAdmin: true })).user.id);
    const contest = await contestOn(league.id, [week.event.id], ContestStatus.OPEN);

    await lifecycleSweep(new Date()).sweep();

    expect((await getPrisma().contest.findUniqueOrThrow({ where: { id: contest.id }, select: { status: true } })).status).toBe(ContestStatus.OPEN);
  });

  it('tells, once, the owners with nothing submitted for a pick\'em season\'s next week that its picks are open, when a write to the week\'s games has the reminder sweep look again (18.C)', async () => {
    const now = new Date();
    const { league, squads } = await seedLeagueWithTeams(2);
    const weekOne = await seedFootballWeek({ games: 1, startDate: new Date(now.getTime() - 3 * DAY), status: SportEventStatus.COMPLETED, played: 1 });
    const weekTwo = await seedFootballWeek({ games: 1, startDate: new Date(now.getTime() + 4 * DAY), status: SportEventStatus.SCHEDULED, sportLeagueSeasonId: weekOne.event.sportLeagueSeasonId });
    const season = await contestOn(league.id, [weekOne.event.id, weekTwo.event.id], ContestStatus.ACTIVE);
    await getPrisma().contestConfiguration.create({
      data: {
        scoringConfigurationId: await templateScoringConfigurationId(getPrisma(), await contestTemplateId(getPrisma(), season.id)),
        contestId: season.id,
        templateId: await contestTemplateId(getPrisma(), season.id),
        rulesConfigurationId: await newRulesConfigurationId(getPrisma(), { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }),
      },
    });
    const weekTwoSlot = await entrySlotOfEventRow(getPrisma(), season.id, weekTwo.event.id);
    const [drafting, submitted] = await Promise.all(squads.map((squad, index) => getPrisma().contestEntry.create({
      data: { contestId: season.id, squadId: squad.id, entryNumber: 1, name: `Entry ${String(index)}` },
    })));
    await getPrisma().contestEntrySlot.createMany({
      data: [
        { contestId: season.id, contestEntryId: expectDefined(drafting).id, contestSeasonSlotId: weekTwoSlot },
        { contestId: season.id, contestEntryId: expectDefined(submitted).id, contestSeasonSlotId: weekTwoSlot, status: ContestEntryStatus.SUBMITTED, submittedAt: now },
      ],
    });
    // Swept already: the contest's next look is days away, so only the games write brings it back.
    await getPrisma().contest.update({ where: { id: season.id }, data: { nextReminderAt: new Date(now.getTime() + 2 * DAY) } });
    const { sweep } = lifecycleSweep(now);
    const reminders = () => getPrisma().emailMessage.findMany({ where: { leagueId: league.id, templateKey: 'CONTEST_ENTRY_REMINDER' } });

    await sweep();
    await expect(reminders()).resolves.toEqual([]);

    await asJobUnit(() => recheckRemindersJobHandler(integrationAdapters().contests, () => now)({ of: RecheckRemindersOf.EVENT, sportEventId: weekTwo.event.id }));
    await sweep();
    await sweep();

    const drafter = await getPrisma().squadMembership.findFirstOrThrow({ where: { squadId: expectDefined(drafting).squadId } });
    const sent = await reminders();
    expect(sent.map((message) => message.recipientUserId)).toEqual([drafter.userId]);
    expect(sent[0]?.subject).toMatch(/ picks are open: /);
    await expect(getPrisma().emailSubjectContestSlot.findMany({ where: { emailMessageId: expectDefined(sent[0]).id }, select: { contestId: true, contestSeasonSlotId: true } }))
      .resolves.toEqual([{ contestId: season.id, contestSeasonSlotId: weekTwoSlot }]);
  });

  it('queues one go-live job per event with an open contest past its start in the same number of statements for one event as for three, and none more on a second sweep before they run (#2913)', async () => {
    const { league } = await seedLeagueWithTeams(1);
    const dueWeeks = async (count: number) => {
      const weeks = await Promise.all(Array.from({ length: count }, () => seedFootballWeek({ games: 1, startDate: new Date(Date.now() - 2 * HOUR), status: SportEventStatus.IN_PROGRESS })));
      for (const week of weeks) await contestOn(league.id, [week.event.id], ContestStatus.OPEN);
      return weeks.map((week) => week.event.id);
    };
    const goLiveJobs = async (sportEventIds: readonly string[]) => (await getPrisma().backgroundJob.findMany({
      where: { type: 'ACTIVATE_EVENT_CONTESTS', sportEventId: { in: [...sportEventIds] } },
      select: { sportEventId: true },
    })).map((job) => job.sportEventId ?? '').sort((a, b) => a.localeCompare(b));

    const one = await dueWeeks(1);
    // No runner here, so every job the sweep queues is still waiting when the next sweep comes.
    const scheduler = runnableSweep((sweeps) => new EventLifecycleScheduler({ intervalMs: TEST_TUNING.checkEvery.regularMs, sweeps, now: () => new Date(), unitOfWork: new PrismaUnitOfWork(getAppPrisma(), JOB_UNIT_OF_WORK), sportEvents: integrationOwners().events.sportEvents, jobs: scheduleDoorOf(integrationBackgroundJobs().queue, JobSchedule.EVENT_LIFECYCLE), jobLock, logger: fakeLogger() }));
    const { statements: forOne } = await recordStatements(() => scheduler.runSweep());
    const three = await dueWeeks(3);
    const { statements: forFour } = await recordStatements(() => scheduler.runSweep());
    await scheduler.runSweep();

    expect(await goLiveJobs([...one, ...three])).toEqual([...one, ...three].sort((a, b) => a.localeCompare(b)));
    expect(forFour.length).toBe(forOne.length);
  });

  it('runs a sweep with nothing due as a no-op, sending no email and logging no failure', async () => {
    const { league } = await seedLeagueWithTeams(1);
    const { sweep, logger } = lifecycleSweep(new Date());

    await sweep();

    expect(logger.error).not.toHaveBeenCalled();
    await expect(getPrisma().emailMessage.count({ where: { leagueId: league.id } })).resolves.toBe(0);
  });
});

describe('draft event notices, a job per draft (#2917)', () => {
  /** Drafts starting in three and a half days, each with its slot, so each is due its warning at `monday` and for some hours after. */
  async function draftsDue(count: number, monday: Date) {
    const drafts = [];
    // One at a time: each seed upserts the sport and its sports league.
    for (let index = 0; index < count; index += 1) {
      const draft = await seedEventWithField(1, { startsInDays: daysFromNow(monday) + 3.5, status: SportEventStatus.DRAFT });
      await linkTestSlot(getPrisma(), draft.event);
      drafts.push(draft.event.id);
    }
    return drafts;
  }

  it('queues one job per draft due in the same statements however many are due, and none more while they wait', async () => {
    const monday = nextMonday();
    const first = await draftsDue(2, monday);
    // A queue with no runner, so only the sweep's own statements are recorded. The sweep never asks what a draft still needs.
    // The sweep is built from its due reads and the job starter only (#3415), so it cannot ask what a draft still needs.
    const draftEventNotices = integrationDueSweeps(getAppPrisma(), {
      email: createEmailOutbox({ ...integrationEmailOutboxDeps(getAppPrisma()), readConfig: () => EMAIL_SETTINGS.defaults('prod'), planEntitlements: integrationPlanEntitlements(getAppPrisma()), logger: fakeLogger() }).email,
      jobs: integrationBackgroundJobs(getAppPrisma()).queue,
      readConfig: () => EMAIL_SETTINGS.defaults('prod'),
      logger: fakeLogger(),
    }).DRAFT_EVENT_NOTICES;
    const queuedForOurs = async (ours: readonly string[]) => (await getPrisma().backgroundJob.findMany({ where: { type: 'SPORT_EVENT_STILL_DRAFT_EMAILS' }, select: { payload: true } }))
      .map(({ payload }) => SportEventStillDraftEmailsJobPayloadSchema.parse(payload).sportEventId)
      .filter((sportEventId) => ours.includes(sportEventId))
      .sort();

    const { statements: twoDue } = await recordStatements(() => asJobUnit(() => draftEventNotices.queueDue(monday)));
    const more = await draftsDue(2, monday);
    const { statements: fourDue } = await recordStatements(() => asJobUnit(() => draftEventNotices.queueDue(monday)));
    await asJobUnit(() => draftEventNotices.queueDue(monday));

    // One read of the drafts, one of their slots and one insert of their jobs, whether two are due or four.
    expect(statementCounts(fourDue)).toEqual(statementCounts(twoDue));
    expect(statementsOn(fourDue, StatementVerb.INSERT, 'background_jobs')).toHaveLength(1);
    await expect(queuedForOurs([...first, ...more])).resolves.toEqual([...first, ...more].sort());
  });

  it('SPORT_EVENT_STILL_DRAFT_EMAILS [run-twice]: a draft\'s job run again the same day tells each root admin once and writes nothing the second time', async () => {
    const monday = nextMonday();
    const [draftId] = await draftsDue(1, monday);
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const { draftEventNotices } = lifecycleSweep(monday, { wakesSender: false });

    const first = await draftEventNotices.noticeEvent(expectDefined(draftId), monday);
    // The first run's email reaches the sink first, so its send is not taken for a second write.
    await deliverQueuedIntegrationEmail();
    // The second run writes no row anywhere, not only no second email.
    const second = await expectSecondRunWritesNothing(() => draftEventNotices.noticeEvent(expectDefined(draftId), new Date(monday.getTime() + HOUR)));

    expect(first).toMatchObject({ changedCount: expect.any(Number) });
    expect(second).toBe(DISCARD_BACKGROUND_JOB);
    await expect(getPrisma().emailMessage.count({ where: { templateKey: 'EVENT_STILL_DRAFT', recipientUserId: rootAdmin.user.id } })).resolves.toBe(1);
  });
});

describe('commissioner notices, a page of leagues at a time (#2825)', () => {
  it('COMMISSIONER_NOTICES_PAGE [run-twice]: a page run again at the sweep\'s moment queues the same league jobs and writes nothing itself', async () => {
    const { league } = await seedLeagueWithTeams(0);
    // A golf event in 8.5 days with a default setup offered on its slot, so every league is due C1.
    const comingUp = await seedEventWithField(2, { startsInDays: 8.5, ownSportLeague: true });
    await offerDefaultSetup(comingUp.event);
    const prisma = getAppPrisma();
    const readConfig = () => EMAIL_SETTINGS.defaults('prod');
    const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(prisma), readConfig, planEntitlements: integrationPlanEntitlements(prisma), logger: fakeLogger(), wakesSender: false });
    // Called as its job handler calls it, so the jobs it asks for know what started them.
    const notices = calledVia(createCommissionerNotices(integrationAdapters(prisma), { pageSize: TEST_TUNING.size.workPage,
      offerings: integrationNoticeOfferings(), email, jobs: scheduleDoorOf(integrationBackgroundJobs(prisma).queue, JobSchedule.COMMISSIONER_NOTICES), readConfig, appBaseUrl: 'https://app.example.test', logger: fakeLogger(), eventPages: integrationEventPages(prisma),
    }), viaJobHandler);
    // The page starts at this league: the one before it in id order is the page before's last.
    const before = await getPrisma().league.findFirst({ where: { id: { lt: league.id } }, orderBy: { id: 'desc' }, select: { id: true } });
    const page = { at: new Date().toISOString(), afterLeagueId: before?.id ?? '00000000-0000-0000-0000-000000000000' };
    const jobsOf = (answer: unknown) => (answer instanceof QueuesJobs ? answer.jobs : []);

    const first = await notices.noticePage(page);
    const second = await expectSecondRunWritesNothing(() => notices.noticePage(page));

    expect(jobsOf(first).filter((job) => job.type === 'LEAGUE_COMMISSIONER_NOTICES').map((job) => job.payload)).toContainEqual({ leagueId: league.id });
    expect(jobsOf(second)).toEqual(jobsOf(first));
  });

  it('finds the slot sets due C1 in the same statements for 2 sport leagues with a default setup coming up as for 20 (#3955)', async () => {
    const prisma = getAppPrisma();
    const readConfig = () => EMAIL_SETTINGS.defaults('prod');
    const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(prisma), readConfig, planEntitlements: integrationPlanEntitlements(prisma), logger: fakeLogger(), wakesSender: false });
    const adapters = integrationAdapters(prisma);
    const due = new CommissionerNoticesDue({ emailTemplateDefinitions,
      sportEvents: adapters.sportEvents,
      contests: adapters.contests,
      eventGames: createEventGamesReader(adapters),
      leagues: adapters.leagues,
      favorites: adapters.leagueFavoriteSportLeagues,
      offerings: integrationNoticeOfferings(prisma),
      pageSize: TEST_TUNING.size.workPage,
      readConfig,
      email,
    });
    await seedLeagueWithTeams(0);

    await expectSameStatementCount({
      seed: async (rows) => {
        // Each its own sport league's event, coming up in 8.5 days, with that league's default setup on it.
        for (let index = 0; index < rows; index += 1) await offerDefaultSetup((await seedEventWithField(2, { startsInDays: 8.5, ownSportLeague: true })).event);
        return new Date();
      },
      call: (now) => asJobUnit(() => due.eventNotices(due.runFor(now, null))),
      rowsShown: (sends) => sends.length,
    });
  });

  it('builds the offerings of only the default setups starting within the notices\' two weeks: an event further out is never read, though its default setup is offered, and the league is still queued its job for the event coming up (#3955)', async () => {
    const { league } = await seedLeagueWithTeams(0);
    const comingUp = await seedEventWithField(2, { startsInDays: 8.5, ownSportLeague: true });
    await offerDefaultSetup(comingUp.event);
    const later = await seedEventWithField(2, { startsInDays: 40, ownSportLeague: true });
    await offerDefaultSetup(later.event);
    const prisma = getAppPrisma();
    const readConfig = () => EMAIL_SETTINGS.defaults('prod');
    const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(prisma), readConfig, planEntitlements: integrationPlanEntitlements(prisma), logger: fakeLogger(), wakesSender: false });
    const jobs = integrationBackgroundJobs(prisma);
    const sweeps = integrationDueSweeps(prisma, { jobs: jobs.queue, email, readConfig, logger: fakeLogger() });
    const queuedSince = new Date();

    const { statements } = await recordStatements(() => asJobUnit(() => sweeps[DueNotificationKind.COMMISSIONER_NOTICES].queueDue(new Date())));

    expect(statements.some((statement) => statement.params.includes(comingUp.event.id))).toBe(true);
    expect(statements.filter((statement) => statement.params.includes(later.event.id))).toEqual([]);
    const queued = await getPrisma().backgroundJob.findMany({ where: { createdAt: { gte: queuedSince }, type: 'LEAGUE_COMMISSIONER_NOTICES' }, select: { payload: true } });
    expect(queued.map(({ payload }) => payload)).toContainEqual({ leagueId: league.id });
  });
});
