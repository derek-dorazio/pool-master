/**
 * Entry reminders (#845, catalog row D2): which reminder is due, who is told, and that a second
 * sweep never sends one twice. The contest world is in memory; the email service is the real one
 * over an in-memory outbox, so the tests assert on the emails recorded.
 */
import { gameReadersOver, inMemoryMatchReads } from '../../support/in-memory-match-reads';
import { legacyMatch, MatchSide, squaresGameOf } from '../../support/match-sides';
import type { ContestEntryReminderSendRow, ContestEntrySeasonPrediction } from '@poolmaster/shared/db';
import {
  JobSchedule,
  JobStartedAs, LeagueStatus,
  BackgroundJobType,
  BackgroundJobStatus,
  ContestEntryStatus,
  ContestStatus,
  entryOnlySlotOf,
  LeagueMembershipStatus,
  MatchStatus,
  ContestType,
  EmailSubjectKind,
  SlotKind,
  SportEventStatus,
  type Contest,
  type ContestEntrySquare,
  type SportEventRoundMatchResults,
  UserStatus,
} from '@poolmaster/shared/domain';
import { EMAIL_SETTINGS, EmailService } from '../../../packages/core-api/src/modules/email';
import { EntryRemindersSweep, EntryReminders, dueReminderHours } from '../../../packages/core-api/src/modules/notifications';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { contestEntryRemindersJobHandler, sendContestEntryReminderJobHandler } from '../../../packages/core-api/src/modules/notifications/entry-reminders-job-handler';
import { fakeLogger } from '../../support/fake-logger';
import { BackgroundJobQueue, BackgroundJobRunner, PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs';
import { inMemoryBackgroundJobs, jobHandlers, testCurrentJobStart, type InMemoryBackgroundJobs, testJobStarts, calledVia, viaSweep } from '../../support/in-memory-background-jobs';
import { inMemoryEmailMessages, inMemoryEmailOptOuts, inMemoryEmailSuppressions, type InMemoryEmailMessages } from '../../support/in-memory-email-messages';
import { TEST_UNSUBSCRIBE, TEST_PLAN_ENTITLEMENTS } from '../../support/email-service';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { slotOfRound } from '../../support/round-slots';
import { expectDefined } from '../../support/expect-defined';
import { ContestEntryRemindersJobPayloadSchema } from '../../../packages/core-api/src/modules/notifications/entry-reminder-job';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { TEST_JOB_RUNNER_TUNING } from '../../support/system-config';
import { emailTemplateDefinitions, emailTemplateOf } from '../../support/email-template-definitions';
import { scheduleDoorOf } from '../../support/job-schedule-doors';

const HOUR = 60 * 60_000;
const CLOSES_AT = new Date('2026-04-09T11:40:00.000Z');
const HOURS = [48, 24, 3];

function before(closesAt: Date, hours: number, plusMinutes = 0): Date {
  return new Date(closesAt.getTime() - hours * HOUR + plusMinutes * 60_000);
}

describe('dueReminderHours', () => {
  const REMINDER = emailTemplateOf('CONTEST_ENTRY_REMINDER');

  it('is the 48-hour reminder once its time has come, and nothing before it', () => {
    expect(dueReminderHours(REMINDER, CLOSES_AT, HOURS, before(CLOSES_AT, 48, -1))).toBeNull();
    expect(dueReminderHours(REMINDER, CLOSES_AT, HOURS, before(CLOSES_AT, 48))).toBe(48);
    expect(dueReminderHours(REMINDER, CLOSES_AT, HOURS, before(CLOSES_AT, 48, 5))).toBe(48);
  });

  it('is only the latest reminder whose time has passed, so a late sweep never sends an older one', () => {
    expect(dueReminderHours(REMINDER, CLOSES_AT, HOURS, before(CLOSES_AT, 24, 5))).toBe(24);
    expect(dueReminderHours(REMINDER, CLOSES_AT, HOURS, before(CLOSES_AT, 3, 5))).toBe(3);
  });

  it('skips a reminder more than an hour late, such as one whose time passed before the contest opened', () => {
    expect(dueReminderHours(REMINDER, CLOSES_AT, HOURS, before(CLOSES_AT, 48, 61))).toBeNull();
    expect(dueReminderHours(REMINDER, CLOSES_AT, HOURS, before(CLOSES_AT, 30))).toBeNull();
  });

  it('is nothing once the picks have closed', () => {
    expect(dueReminderHours(REMINDER, CLOSES_AT, [48, 24, 3, 1], CLOSES_AT)).toBeNull();
  });

  it('reads the offsets in any order', () => {
    expect(dueReminderHours(REMINDER, CLOSES_AT, [3, 48, 24], before(CLOSES_AT, 24, 1))).toBe(24);
  });
});

describe('EntryRemindersSweep.queueDue and EntryReminders.remindContest', () => {
  let world: InMemoryContestWorld;
  let outbox: InMemoryEmailMessages;
  let matches: SportEventRoundMatchResults[];
  /** Batched match reads: the cutoff windows of a contest's events come from one. */
  let predictions: ContestEntrySeasonPrediction[];
  let boxes: ContestEntrySquare[];
  let logger: ReturnType<typeof fakeLogger>;
  /** The commissioners' manual sends (#4109), as their jobs read them. */
  let sends: Map<string, ContestEntryReminderSendRow>;
  /** The sweeps' reads of rules and shared event data, as "<read>:<ids>". */
  let reads: string[];
  /** The job table the sweeps queue each contest's check on (#2848). */
  let jobRows: InMemoryBackgroundJobs;

  beforeEach(() => {
    sends = new Map();
    reads = [];
    jobRows = inMemoryBackgroundJobs();
    world = new InMemoryContestWorld();
    outbox = inMemoryEmailMessages();
    matches = [];
    predictions = [];
    boxes = [];
    logger = fakeLogger();
  });

  /** The settings the latest `reminders` was built with, which the sweep reads too. */
  let sweepConfig = EMAIL_SETTINGS.defaults('prod');

  const games = () => gameReadersOver(inMemoryMatchReads(async () => matches)).eventGames;

  function reminders(config = EMAIL_SETTINGS.defaults('prod')): EntryReminders {
    sweepConfig = config;
    const email = new EmailService({ emailTemplateDefinitions, now: () => new Date(),
      messages: outbox,
      providerName: 'smtp',
      readConfig: () => config,
      planEntitlements: TEST_PLAN_ENTITLEMENTS,
      senderAddress: 'noreply@poolmaster.test',
      suppressions: inMemoryEmailSuppressions(),
      optOuts: inMemoryEmailOptOuts(),
      unsubscribe: TEST_UNSUBSCRIBE,
      logger,
    });
    return new EntryReminders({ emailTemplateDefinitions,
      contests: world.contestRepo(),
      sends: { findById: async (id) => sends.get(id) ?? null },
      sportEvents: {
        findContestEvents: async (ids) => {
          reads.push(`events:${ids.join(',')}`);
          return world.sportEventRepo().findContestEvents(ids);
        },
      },
      configurations: {
        findRosterRulesByContest: async (contestId) => {
          reads.push(`rules:${contestId}`);
          return world.configurationRepo().findRosterRulesByContest(contestId);
        },
        findSummarySettingsByContest: async (contestId) => {
          reads.push(`summary:${contestId}`);
          return world.configurationRepo().findSummarySettingsByContest(contestId);
        },
      },
      eventGames: {
        gameLocks: async (gameIds) => {
          reads.push(`gameLocks:${gameIds.join(',')}`);
          return games().gameLocks(gameIds);
        },
        slotsWithMatchupsKnown: async (sportEventIds, seasonSlotIds) => {
          reads.push(`slotsWithMatchupsKnown:${seasonSlotIds.join(',')}`);
          return games().slotsWithMatchupsKnown(sportEventIds, seasonSlotIds);
        },
        slotShapes: async (sportEventIds, seasonSlotIds) => {
          reads.push(`slotShapes:${seasonSlotIds.join(',')}`);
          return games().slotShapes(sportEventIds, seasonSlotIds);
        },
        slotSchedules: (sportEventIds, seasonSlotIds) => games().slotSchedules(sportEventIds, seasonSlotIds),
      },
      slotStandings: world.slotStandingRepo(),
      entries: world.entryRepo(),
      picks: world.rosterPickReads(),
      predictions: {
        findByEntriesAndEvent: async (entryIds, sportEventId) =>
          predictions.filter((pick) => entryIds.includes(pick.contestEntryId) && pick.sportEventId === sportEventId),
      },
      gamePicks: {
        findByEntriesAndEvents: async (entryIds, sportEventIds) =>
          predictions.filter((pick) => entryIds.includes(pick.contestEntryId) && sportEventIds.includes(pick.sportEventId)),
      },
      tiers: {
        countTiersOfSet: async (sportEventId) =>
          (world.eventTiers.get(sportEventId) ?? []).length,
        salaryCaps: async () => new Map(),
      },
      squares: { findSquares: async (contestId) => boxes.filter((box) => box.contestId === contestId) },
      leagues: world.leagueRepo(),
      squadMemberships: world.squadMembershipRepo(),
      users: world.userRepo(),
      email,
      readConfig: () => config,
      appBaseUrl: 'https://app.example.test/',
      logger,
    });
  }

  /**
   * One sweep at `now` as the app runs it (#2848): the sweep queues each due contest's check as a
   * CONTEST_ENTRY_REMINDERS job, and the runner then runs every job queued, each at the same time.
   * The sweep is built apart, from its due read and the job starter only (#3415).
   */
  async function sweep(service: EntryReminders, now: Date): Promise<void> {
    await calledVia(new EntryRemindersSweep({
      contests: world.contestRepo(),
      readConfig: () => sweepConfig,
      jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }), JobSchedule.ENTRY_REMINDERS),
    }), viaSweep).queueDue(now);
    await new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: () => new Date(),
      unitOfWork: passThroughUnitOfWork,
      jobs: jobRows,
      handlers: jobHandlers({ CONTEST_ENTRY_REMINDERS: contestEntryRemindersJobHandler(service, () => now) }),
      logger: fakeLogger(),
    }).drain();
  }

  /** A member of the league who owns a squad of their own. */
  function member(leagueId: string, firstName: string, options: { membership?: LeagueMembershipStatus; status?: UserStatus } = {}) {
    const user = world.addUser({ firstName, lastName: 'Member', status: options.status ?? UserStatus.ACTIVE });
    world.addMember(leagueId, user.id, { status: options.membership ?? LeagueMembershipStatus.ACTIVE });
    const squad = world.addSquad(leagueId, `${firstName}'s Squad`);
    world.addSquadMember(squad.id, user.id);
    return { user, squad };
  }

  async function enter(contestId: string, squadId: string, submittedFor?: string) {
    const created = await world.entryRepo().create({ contestId, squadId, nameOf: () => 'Entry 1', contestSeasonSlotIds: world.entrySlotIdsOfContest(contestId) }, { entriesPerContest: () => null, entriesPerSquad: null });
    if (created.status !== 'created') throw new Error('entry not created');
    if (submittedFor) {
      world.setEntryEventStatus(created.entry.id, submittedFor, ContestEntryStatus.SUBMITTED, new Date());
    }
    return created.entry;
  }

  /** A contest with its rules saved, as every contest has; the reminder's card states them. */
  function contestWithRules(leagueId: string, overrides: Partial<Contest>): Contest {
    const contest = world.addContest(leagueId, overrides);
    world.addConfiguration(contest.id);
    return contest;
  }

  function remindedUserIds(): string[] {
    return outbox.rows.map((row) => row.recipientUserId ?? '').sort();
  }

  /** What each recorded email is about, in the order recorded. */
  function abouts() {
    return outbox.rows.map((row) => outbox.abouts.get(row.id));
  }

  it('reminds every active member of an open contest with nothing submitted, entered or not, and nobody who submitted, with the contest card and the entries so far', async () => {
    const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
    // The in-memory sport leagues are named by their ids.
    const masters = world.addSportEvent({ name: 'The Masters', sportLeagueId: 'PGA Tour', startDate: CLOSES_AT });
    const contest = contestWithRules(league.id, { name: 'Masters Pick 6', sportEventIds: [masters.id] });
    const notEntered = member(league.id, 'Nora');
    const drafting = member(league.id, 'Dana');
    const submitted = member(league.id, 'Sam');
    member(league.id, 'Gone', { membership: LeagueMembershipStatus.INACTIVE });
    member(league.id, 'Closed', { status: UserStatus.INACTIVE });
    await enter(contest.id, drafting.squad.id);
    await enter(contest.id, submitted.squad.id, masters.id);

    await sweep(reminders(), before(CLOSES_AT, 48, 3));

    expect(remindedUserIds()).toEqual([drafting.user.id, notEntered.user.id].sort());
    const byUser = new Map(outbox.rows.map((row) => [row.recipientUserId, row]));
    expect(byUser.get(notEntered.user.id)?.textBody).toContain('You haven\'t entered Masters Pick 6 for The Masters yet.');
    expect(byUser.get(drafting.user.id)?.textBody).toContain('Your The Masters entry is saved as a draft.');
    expect(byUser.get(drafting.user.id)?.textBody).toContain(`Make your picks: https://app.example.test/league/OFFICE24/contests/${contest.id}`);
    expect(byUser.get(drafting.user.id)?.textBody).toContain('Picks close soon\nThe Masters (PGA Tour), Thu, Apr 9, 2026');
    expect(byUser.get(drafting.user.id)?.textBody).toContain('Masters Pick 6 (Tiered)\nPick 1 golfer from each of the event\'s tiers. The best 4 scores count. Each round a golfer does not play, after a missed cut or a withdrawal, counts as 8 over par.\n1 entry so far');
    expect(outbox.rows.every((row) => row.templateKey === 'CONTEST_ENTRY_REMINDER' && row.fromName === 'Office League')).toBe(true);
  });

  it('queues no contest\'s check while no reminder hours are set, and the same contest\'s once they are', async () => {
    const league = world.addLeague({ name: 'Office League' });
    const masters = world.addSportEvent({ name: 'The Masters', startDate: CLOSES_AT });
    contestWithRules(league.id, { name: 'Masters Pick 6', sportEventIds: [masters.id] });
    member(league.id, 'Nora');
    const at = before(CLOSES_AT, 48, 3);

    await sweep(reminders({ ...EMAIL_SETTINGS.defaults('prod'), entryReminderHours: [] }), at);
    expect(jobRows.rows).toEqual([]);
    expect(outbox.rows).toEqual([]);

    await sweep(reminders(), at);
    expect(outbox.rows).toHaveLength(1);
  });

  it('reminds nobody in an inactive league, which is read-only, and reminds again at the next time once the league is active', async () => {
    const league = world.addLeague({ status: LeagueStatus.INACTIVE });
    const event = world.addSportEvent({ startDate: CLOSES_AT });
    const contest = contestWithRules(league.id, { sportEventIds: [event.id] });
    const nora = member(league.id, 'Nora');
    const service = reminders();

    await sweep(service, before(CLOSES_AT, 48, 3));
    expect(outbox.rows).toEqual([]);

    world.contests.set(contest.id, { ...contest, leagueStatus: LeagueStatus.ACTIVE });
    await sweep(service, before(CLOSES_AT, 24, 3));
    expect(remindedUserIds()).toEqual([nora.user.id]);
  });

  it('queues each reminder once however many sweeps run in its hour, then the next one at its own time', async () => {
    const league = world.addLeague();
    const event = world.addSportEvent({ startDate: CLOSES_AT });
    contestWithRules(league.id, { sportEventIds: [event.id] });
    const nora = member(league.id, 'Nora');
    const service = reminders();

    await sweep(service, before(CLOSES_AT, 48, 1));
    await sweep(service, before(CLOSES_AT, 48, 6));
    await sweep(service, before(CLOSES_AT, 48, 55));
    expect(outbox.rows).toHaveLength(1);

    await sweep(service, before(CLOSES_AT, 24, 1));
    await sweep(service, before(CLOSES_AT, 3, 1));
    expect(remindedUserIds()).toEqual([nora.user.id, nora.user.id, nora.user.id]);
    expect(abouts()).toEqual([48, 24, 3].map((hoursBefore) =>
      ({ kind: EmailSubjectKind.CONTEST_EVENT_COUNTDOWN, contestId: [...world.contests.keys()][0], sportEventId: event.id, hoursBefore })));
  });

  it('sends no reminder twice when the lock moves two days later after it went, and the next reminder at the new lock\'s own time', async () => {
    const league = world.addLeague();
    const event = world.addSportEvent({ startDate: CLOSES_AT });
    const contest = contestWithRules(league.id, { sportEventIds: [event.id] });
    const nora = member(league.id, 'Nora');
    const service = reminders();
    await sweep(service, before(CLOSES_AT, 48, 1));
    await sweep(service, before(CLOSES_AT, 24, 1));
    expect(outbox.rows).toHaveLength(2);

    // The game moves two days later before the lock passed, and the lock follows it.
    const movedLock = new Date(CLOSES_AT.getTime() + 48 * 60 * 60_000);
    const moved = expectDefined(world.contests.get(contest.id), 'the contest');
    world.contests.set(contest.id, { ...moved, coveredSlots: moved.coveredSlots.map((slot) => ({ ...slot, locksAt: movedLock })) });

    await sweep(service, before(movedLock, 48, 1));
    await sweep(service, before(movedLock, 24, 1));
    expect(outbox.rows).toHaveLength(2);

    await sweep(service, before(movedLock, 3, 1));
    expect(remindedUserIds()).toEqual([nora.user.id, nora.user.id, nora.user.id]);
    expect(abouts()).toEqual([48, 24, 3].map((hoursBefore) =>
      ({ kind: EmailSubjectKind.CONTEST_EVENT_COUNTDOWN, contestId: contest.id, sportEventId: event.id, hoursBefore })));
  });

  it('logs at info only the sweep that queues a reminder, not the later sweeps in its grace hour', async () => {
    const league = world.addLeague();
    const event = world.addSportEvent({ startDate: CLOSES_AT });
    contestWithRules(league.id, { sportEventIds: [event.id] });
    member(league.id, 'Nora');
    member(league.id, 'Dana');
    const service = reminders();

    await sweep(service, before(CLOSES_AT, 48, 1));
    expect(logger.info).toHaveBeenCalledTimes(2);
    logger.info.mockClear();
    await sweep(service, before(CLOSES_AT, 48, 6));

    expect(logger.info).not.toHaveBeenCalled();
    expect(outbox.rows).toHaveLength(2);
  });

  it('sends one email to a person who owns two squads, and none when either squad submitted', async () => {
    const league = world.addLeague();
    const event = world.addSportEvent({ startDate: CLOSES_AT });
    const golf = contestWithRules(league.id, { name: 'Golf', sportEventIds: [event.id] });
    const both = member(league.id, 'Bo');
    const secondSquad = world.addSquad(league.id, 'Bo\'s Second Squad');
    world.addSquadMember(secondSquad.id, both.user.id);
    const coOwner = world.addUser({ firstName: 'Cory' });
    world.addMember(league.id, coOwner.id);
    world.addSquadMember(secondSquad.id, coOwner.id);
    await enter(golf.id, both.squad.id);
    await enter(golf.id, secondSquad.id, event.id);

    await sweep(reminders(), before(CLOSES_AT, 24, 1));

    expect(outbox.rows).toHaveLength(0);
  });

  it('reminds only the entry owners whose week is still a draft once a pick\'em season is live, since nobody can join it', async () => {
    const league = world.addLeague();
    const week6 = world.addSportEvent({ name: 'Week 6', status: SportEventStatus.COMPLETED, startDate: new Date('2026-10-15T00:15:00.000Z') });
    const week7 = world.addSportEvent({ name: 'Week 7', startDate: CLOSES_AT });
    const contest = contestWithRules(league.id, {
      status: ContestStatus.ACTIVE,
      contestType: ContestType.PICK_EM,
      sportEventIds: [week6.id, week7.id],
    });
    member(league.id, 'Nora');
    const drafting = member(league.id, 'Dana');
    const submitted = member(league.id, 'Sam');
    await enter(contest.id, drafting.squad.id, week6.id);
    await enter(contest.id, submitted.squad.id, week7.id);

    await sweep(reminders(), before(CLOSES_AT, 3, 2));

    expect(remindedUserIds()).toEqual([drafting.user.id]);
    expect(outbox.rows[0]?.textBody).toContain('Your Week 7 entry is saved as a draft.');
  });

  /** A live pick'em season: Week 6's picks closed, Week 7's closing at `week7ClosesAt`. */
  function liveSeason(week7ClosesAt: Date) {
    const league = world.addLeague();
    const week6 = world.addSportEvent({ name: 'Week 6', status: SportEventStatus.COMPLETED, startDate: new Date(week7ClosesAt.getTime() - 7 * 24 * HOUR) });
    const week7 = world.addSportEvent({ name: 'Week 7', startDate: week7ClosesAt });
    const seeded = contestWithRules(league.id, { status: ContestStatus.ACTIVE, contestType: ContestType.PICK_EM, sportEventIds: [week6.id, week7.id] });
    // The season's slots are its weeks, named by their week number.
    const contest = { ...seeded, coveredSlots: seeded.coveredSlots.map((slot, index) => ({ ...slot, slotKind: SlotKind.WEEK, weekNumber: 6 + index })) };
    world.contests.set(contest.id, contest);
    return { league, week6, week7, contest };
  }

  it('tells the owners whose next week is not submitted that its picks are open, once, as soon as the week before has closed', async () => {
    const week7ClosesAt = new Date(CLOSES_AT.getTime() + 5 * 24 * HOUR);
    const { league, week6, week7, contest } = liveSeason(week7ClosesAt);
    const drafting = member(league.id, 'Dana');
    const submitted = member(league.id, 'Sam');
    await enter(contest.id, drafting.squad.id, week6.id);
    await enter(contest.id, submitted.squad.id, week7.id);

    await sweep(reminders(), CLOSES_AT);
    // Only the week still ahead is asked about, and no Game's lock: a week closes at its slot's own.
    expect(reads.filter((read) => /^(slotShapes|slotsWithMatchupsKnown|gameLocks):/.test(read))).toEqual([`slotsWithMatchupsKnown:${expectDefined(contest.coveredSlots.at(1)).seasonSlotId}`]);
    await sweep(reminders(), new Date(CLOSES_AT.getTime() + 10 * 60_000));

    expect(remindedUserIds()).toEqual([drafting.user.id]);
    expect(outbox.rows[0]?.subject).toContain('Week 7 picks are open');
    expect(abouts()).toEqual([{ kind: EmailSubjectKind.CONTEST_SLOT, contestId: contest.id, contestSeasonSlotId: expectDefined(world.entrySlotIdsOfContest(contest.id).at(1)) }]);
  });

  it('sends no opened notice for a week whose first reminder is already due, which tells of it instead', async () => {
    const { league, week6, contest } = liveSeason(CLOSES_AT);
    const drafting = member(league.id, 'Dana');
    await enter(contest.id, drafting.squad.id, week6.id);

    await sweep(reminders(), before(CLOSES_AT, 48, 1));

    expect(outbox.rows).toHaveLength(1);
    expect(abouts()).toEqual([expect.objectContaining({ kind: EmailSubjectKind.CONTEST_SLOT_COUNTDOWN, hoursBefore: 48 })]);
  });

  it('sends no opened notice for a contest\'s first week, which the new contest email told of, nor for a later week while it is still being picked, and reads no matchups to know it', async () => {
    const league = world.addLeague();
    const week6 = world.addSportEvent({ name: 'Week 6', startDate: new Date(CLOSES_AT.getTime() + 5 * 24 * HOUR) });
    const week7 = world.addSportEvent({ name: 'Week 7', startDate: new Date(CLOSES_AT.getTime() + 12 * 24 * HOUR) });
    const contest = contestWithRules(league.id, { status: ContestStatus.OPEN, contestType: ContestType.PICK_EM, sportEventIds: [week6.id, week7.id] });
    member(league.id, 'Dana');

    await sweep(reminders(), CLOSES_AT);

    expect(outbox.rows).toEqual([]);
    expect(reads.filter((read) => /^(slotShapes|slotsWithMatchupsKnown|gameLocks):/.test(read))).toEqual([]);
    expect(world.reminderChecks.get(contest.id)).toEqual(before(week6.startDate, 48));
  });

  it('looks again at a contest picked week by week when a week\'s picks close, so the next week\'s opened notice goes then', async () => {
    const week7ClosesAt = new Date(CLOSES_AT.getTime() + 5 * 24 * HOUR);
    const league = world.addLeague();
    const week6 = world.addSportEvent({ name: 'Week 6', status: SportEventStatus.COMPLETED, startDate: new Date(CLOSES_AT.getTime() - 2 * 24 * HOUR) });
    const week7 = world.addSportEvent({ name: 'Week 7', startDate: week7ClosesAt });
    const week8 = world.addSportEvent({ name: 'Week 8', startDate: new Date(week7ClosesAt.getTime() + 7 * 24 * HOUR) });
    const contest = contestWithRules(league.id, { status: ContestStatus.ACTIVE, contestType: ContestType.PICK_EM, sportEventIds: [week6.id, week7.id, week8.id] });

    await sweep(reminders(), CLOSES_AT);

    expect(world.reminderChecks.get(contest.id)).toEqual(before(week7ClosesAt, 48));
    await sweep(reminders(), before(week7ClosesAt, 3, 5));
    expect(world.reminderChecks.get(contest.id)).toEqual(week7ClosesAt);
  });

  it('sends no reminder within 6 hours of the contest opening, when the new contest email has just gone out', async () => {
    const league = world.addLeague();
    const event = world.addSportEvent({ startDate: CLOSES_AT });
    const now = before(CLOSES_AT, 24, 1);
    contestWithRules(league.id, { sportEventIds: [event.id], openedAt: new Date(now.getTime() - 5 * HOUR) });
    const settled = contestWithRules(league.id, { sportEventIds: [event.id], openedAt: new Date(now.getTime() - 6 * HOUR) });
    const nora = member(league.id, 'Nora');

    await sweep(reminders(), now);

    expect(remindedUserIds()).toEqual([nora.user.id]);
    expect(abouts()).toEqual([expect.objectContaining({ contestId: settled.id })]);
  });

  it('leaves out drawn contests and contests not yet open', async () => {
    const league = world.addLeague();
    const event = world.addSportEvent({ startDate: CLOSES_AT });
    world.addContest(league.id, { drawnAt: new Date('2026-04-01T00:00:00.000Z'), sportEventIds: [event.id] });
    world.addContest(league.id, { status: ContestStatus.DRAFT, sportEventIds: [event.id] });
    member(league.id, 'Nora');

    await sweep(reminders(), before(CLOSES_AT, 48, 1));

    expect(outbox.rows).toHaveLength(0);
  });

  function pick(entryId: string, sportEventId: string, sportEventRoundMatchId: string, participantId: string): ContestEntrySeasonPrediction {
    return {
      id: `prediction-${String(predictions.length + 1)}`,
      contestEntryId: entryId,
      sportEventId,
      seasonSlotId: expectDefined(matches.find((match) => match.id === sportEventRoundMatchId)).slot.seasonSlotId,
      sportEventRoundMatchId,
      sportEventParticipantId: `field-${participantId}`,
      fedSeasonSeatId: null,
      participantId,
      confidence: null,
      pickedAt: new Date('2026-03-01T00:00:00.000Z'),
      void: null,
      settled: null,
      createdAt: new Date('2026-03-01T00:00:00.000Z'),
      updatedAt: new Date('2026-03-01T00:00:00.000Z'),
    };
  }

  it('says how far along a member\'s only draft is: a tiered roster\'s picks of its size', async () => {
    const league = world.addLeague();
    const masters = world.addSportEvent({ name: 'The Masters', startDate: CLOSES_AT });
    const contest = world.addContest(league.id, { sportEventIds: [masters.id] });
    world.addConfiguration(contest.id);
    world.addEventTiers(masters.id, 6);
    const dana = member(league.id, 'Dana');
    const entry = await enter(contest.id, dana.squad.id);
    for (const golfer of ['a', 'b', 'c', 'd']) world.addPick(entry.id, `golfer-${golfer}`, masters.id);

    await sweep(reminders(), before(CLOSES_AT, 24, 1));

    expect(outbox.rows[0]?.textBody).toContain('Your The Masters entry is a draft with 4 of 6 picked.');
  });

  it('says how far along a pick\'em week\'s draft is, counting only its covered slots\' games not cancelled', async () => {
    const league = world.addLeague();
    const week = world.addSportEvent({ name: 'Week 7', startDate: CLOSES_AT });
    const contest = world.addContest(league.id, { contestType: ContestType.PICK_EM, sportEventIds: [week.id] });
    world.addConfiguration(contest.id, {
      rules: { contestType: ContestType.PICK_EM, mode: 'STRAIGHT_UP', rankedTopN: null },
    });
    // The week's games play its Season slot, which the contest covers.
    const seasonSlotId = expectDefined(world.seasonSlotIdsOfEvent(week.id).at(0));
    const slotDefinitionId = expectDefined(world.seasonSlots.get(seasonSlotId)).slotDefinitionId;
    matches = [1, 2, 3].map((matchNumber) => legacyMatch({
      id: `game-${String(matchNumber)}`,
      sportEventId: week.id,
      roundNumber: 1, slot: { ...slotOfRound(1), seasonSlotId, slotDefinitionId },
      matchNumber,
      status: matchNumber === 3 ? MatchStatus.CANCELLED : MatchStatus.SCHEDULED,
    }));
    // A game of a slot the contest leaves out, such as a play-in, is no pick of the week.
    matches.push(legacyMatch({ id: 'game-uncovered', sportEventId: week.id, roundNumber: 1, slot: slotOfRound(1), matchNumber: 4, status: MatchStatus.SCHEDULED }));
    const dana = member(league.id, 'Dana');
    const entry = await enter(contest.id, dana.squad.id);
    predictions = [pick(entry.id, week.id, 'game-1', 'bears')];

    await sweep(reminders(), before(CLOSES_AT, 24, 1));

    expect(outbox.rows[0]?.textBody).toContain('Your Week 7 entry is a draft with 1 of 2 picked.');
  });

  it('counts a member\'s drafts instead of showing one draft\'s progress when they have two', async () => {
    const league = world.addLeague();
    const masters = world.addSportEvent({ name: 'The Masters', startDate: CLOSES_AT });
    const contest = world.addContest(league.id, { sportEventIds: [masters.id] });
    world.addConfiguration(contest.id);
    world.addEventTiers(masters.id, 6);
    const bo = member(league.id, 'Bo');
    const second = world.addSquad(league.id, 'Bo\'s Second Squad');
    world.addSquadMember(second.id, bo.user.id);
    await enter(contest.id, bo.squad.id);
    await enter(contest.id, second.id);

    await sweep(reminders(), before(CLOSES_AT, 24, 1));

    expect(remindedUserIds()).toEqual([bo.user.id]);
    expect(outbox.rows[0]?.textBody).toContain('You have 2 draft entries for The Masters.');
  });

  it('reminds survivor entries still standing whose week is a draft, and nobody whose entries are out', async () => {
    const league = world.addLeague();
    const week1 = world.addSportEvent({ name: 'Week 1', status: SportEventStatus.COMPLETED, startDate: new Date('2026-04-02T17:00:00.000Z') });
    const week2 = world.addSportEvent({ name: 'Week 2', startDate: CLOSES_AT });
    const contest = contestWithRules(league.id, {
      status: ContestStatus.ACTIVE,
      contestType: ContestType.SURVIVOR,
      sportEventIds: [week1.id, week2.id],
    });
    matches = [legacyMatch({
      id: 'week1-game',
      sportEventId: week1.id,
      // Each week's game is in its event's Season slot (#2016).
      roundNumber: 1, slot: { ...slotOfRound(1), seasonSlotId: expectDefined(world.seasonSlotIdsOfEvent(week1.id).at(0)) },
      status: MatchStatus.COMPLETED,
      winnerSide: MatchSide.HOME,
      homeSportEventParticipantId: 'field-bears',
      awaySportEventParticipantId: 'field-lions',
      scheduledDate: week1.startDate,
    }), legacyMatch({
      id: 'week2-game',
      sportEventId: week2.id,
      roundNumber: 1, slot: { ...slotOfRound(1), seasonSlotId: expectDefined(world.seasonSlotIdsOfEvent(week2.id).at(0)) },
      status: MatchStatus.SCHEDULED,
      scheduledDate: CLOSES_AT,
    })];
    const standing = member(league.id, 'Sam');
    const beaten = member(league.id, 'Lou');
    const missed = member(league.id, 'Mo');
    const survivor = await enter(contest.id, standing.squad.id, week1.id);
    const loser = await enter(contest.id, beaten.squad.id, week1.id);
    await enter(contest.id, missed.squad.id);
    predictions = [pick(survivor.id, week1.id, 'week1-game', 'bears'), pick(loser.id, week1.id, 'week1-game', 'lions')];

    await sweep(reminders(), before(CLOSES_AT, 24, 1));

    expect(remindedUserIds()).toEqual([standing.user.id]);
    expect(outbox.rows[0]?.textBody).toContain('Your Week 2 entry is saved as a draft.');
  });

  it('asks only members not yet in a random draw to join it, while it takes entries', async () => {
    const league = world.addLeague();
    const masters = world.addSportEvent({ name: 'The Masters', startDate: CLOSES_AT });
    const contest = contestWithRules(league.id, { name: 'Sweepstake', contestType: ContestType.RANDOM_DRAW, sportEventIds: [masters.id] });
    const joined = member(league.id, 'Sam');
    const nora = member(league.id, 'Nora');
    await enter(contest.id, joined.squad.id);

    await sweep(reminders(), before(CLOSES_AT, 48, 1));

    expect(remindedUserIds()).toEqual([nora.user.id]);
    expect(outbox.rows[0]?.textBody).toContain('Just join Sweepstake before entries close.');
    expect(outbox.rows[0]?.textBody).toContain('Join the contest: ');
  });

  it('sends no squares reminder once every box on the grid is claimed, since there is nothing left to claim', async () => {
    const league = world.addLeague();
    const week = world.addSportEvent({ name: 'Super Bowl', startDate: new Date('2026-04-09T10:00:00.000Z') });
    const contest = world.addContest(league.id, {
      contestType: ContestType.SQUARES,
      sportEventIds: [week.id],
      squaresGame: squaresGameOf('big-game'),
    });
    world.addConfiguration(contest.id, {
      rules: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 100 },
    });
    matches = [legacyMatch({ id: 'big-game', sportEventId: week.id, roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.SCHEDULED, scheduledDate: CLOSES_AT })];
    const holder = member(league.id, 'Sam');
    member(league.id, 'Nora');
    const holding = await enter(contest.id, holder.squad.id);
    boxes = Array.from({ length: 100 }, (_, index) => ({
      contestId: contest.id,
      contestEntryId: holding.id,
      rowIndex: Math.floor(index / 10),
      columnIndex: index % 10,
      claimedByUserId: holder.user.id,
      claimedAt: new Date(),
    }));

    await sweep(reminders(), before(CLOSES_AT, 24, 1));

    expect(outbox.rows).toHaveLength(0);
  });

  it('asks squares members without a box to claim one before the game\'s kickoff, and nobody once the numbers are drawn', async () => {
    const league = world.addLeague();
    const week = world.addSportEvent({ name: 'Super Bowl', startDate: new Date('2026-04-09T10:00:00.000Z') });
    const contest = world.addContest(league.id, {
      name: 'Super Bowl Squares',
      contestType: ContestType.SQUARES,
      sportEventIds: [week.id],
      squaresGame: squaresGameOf('big-game'),
    });
    world.addConfiguration(contest.id, {
      rules: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 },
    });
    matches = [legacyMatch({ id: 'big-game', sportEventId: week.id, roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.SCHEDULED, scheduledDate: CLOSES_AT })];
    const holder = member(league.id, 'Sam');
    const nora = member(league.id, 'Nora');
    const holding = await enter(contest.id, holder.squad.id);
    boxes = [{ contestId: contest.id, contestEntryId: holding.id, rowIndex: 0, columnIndex: 0, claimedByUserId: holder.user.id, claimedAt: new Date() }];

    await sweep(reminders(), before(CLOSES_AT, 24, 1));

    expect(remindedUserIds()).toEqual([nora.user.id]);
    expect(outbox.rows[0]?.textBody).toContain('You haven\'t claimed a box on the Super Bowl Squares grid yet.');
    expect(outbox.rows[0]?.textBody).toContain('Game starts in 1 day: Thu, Apr 9, 2026');
    expect(reads.filter((read) => /^(slotShapes|slotsWithMatchupsKnown|gameLocks):/.test(read))).toEqual(['gameLocks:big-game-g1']);

    world.contests.set(contest.id, { ...contest, drawnAt: new Date() });
    await sweep(reminders(), before(CLOSES_AT, 3, 1));
    expect(outbox.rows).toHaveLength(1);
  });

  it('still reminds for an event the feed calls under way before its posted start, whose picks close only at that start (#3010)', async () => {
    const league = world.addLeague();
    const event = world.addSportEvent({ status: SportEventStatus.IN_PROGRESS, startDate: CLOSES_AT });
    contestWithRules(league.id, { sportEventIds: [event.id] });
    member(league.id, 'Nora');

    await sweep(reminders(), before(CLOSES_AT, 3, 1));

    expect(outbox.rows).toHaveLength(1);
  });

  it('checks each due contest in a job of its own, reading only its own rules and events and what the email\'s summary words, each once, with no games for a bracket closing at the event\'s start', async () => {
    const tournament = world.addSportEvent({
      name: 'March Madness',
      sportLeagueId: 'NCAA',
      startDate: CLOSES_AT,
    });
    const contests = [1, 2, 3].map((index) => {
      const league = world.addLeague();
      member(league.id, `Member${String(index)}`);
      const contest = world.addContest(league.id, { contestType: ContestType.BRACKET, sportEventIds: [tournament.id] });
      world.addConfiguration(contest.id, {
        rules: { contestType: ContestType.BRACKET },
      });
      return contest;
    });

    await sweep(reminders(), before(CLOSES_AT, 24, 1));

    expect(outbox.rows).toHaveLength(3);
    expect(jobRows.rows.filter((row) => row.type === BackgroundJobType.CONTEST_ENTRY_REMINDERS).map((row) => row.payload))
      .toEqual(contests.map((contest) => ({ contestId: contest.id })));
    expect([...reads].sort()).toEqual(contests.flatMap((contest) => [`events:${tournament.id}`, `rules:${contest.id}`, `summary:${contest.id}`]).sort());
  });

  it('checks each contest once, then reads nothing until its next reminder time, which it stores on the contest (#1170)', async () => {
    const league = world.addLeague();
    const soon = world.addSportEvent({ startDate: CLOSES_AT });
    const later = world.addSportEvent({ startDate: new Date(CLOSES_AT.getTime() + 72 * HOUR) });
    const due = contestWithRules(league.id, { sportEventIds: [soon.id] });
    const notYet = contestWithRules(league.id, { sportEventIds: [later.id] });
    member(league.id, 'Nora');

    await sweep(reminders(), before(CLOSES_AT, 48, 1));

    expect(outbox.rows).toHaveLength(1);
    expect(world.reminderChecks.get(due.id)).toEqual(before(CLOSES_AT, 24));
    expect(world.reminderChecks.get(notYet.id)).toEqual(before(later.startDate, 48));

    reads = [];
    await sweep(reminders(), before(CLOSES_AT, 48, 6));

    expect(reads).toEqual([]);
    expect(outbox.rows).toHaveLength(1);
  });

  it('sends the next reminder when its time comes, and stores none once the last one is sent (#1170)', async () => {
    const league = world.addLeague();
    const event = world.addSportEvent({ startDate: CLOSES_AT });
    const contest = contestWithRules(league.id, { sportEventIds: [event.id] });
    member(league.id, 'Nora');

    for (const hours of [48, 24, 3]) {
      await sweep(reminders(), before(CLOSES_AT, hours, 1));
    }

    expect(abouts().map((about) => about !== undefined && 'hoursBefore' in about ? about.hoursBefore : null)).toEqual([48, 24, 3]);
    expect(world.reminderChecks.get(contest.id)).toBeNull();
  });

  it('keeps the check of a contest whose reminders fail to queue, so the next sweep tries it again, and fails its job for good with no runner retry, while the others move on (#1170, #2848)', async () => {
    const failing = world.addLeague();
    const fine = world.addLeague();
    const event = world.addSportEvent({ startDate: CLOSES_AT });
    const stuck = contestWithRules(failing.id, { sportEventIds: [event.id] });
    const sent = contestWithRules(fine.id, { sportEventIds: [event.id] });
    member(failing.id, 'Nora');
    member(fine.id, 'Omar');
    const leagues = world.leagueRepo();
    jest.spyOn(world, 'leagueRepo').mockReturnValue({
      ...leagues,
      findById: async (id) => {
        if (id === failing.id) throw new Error('league read failed');
        return leagues.findById(id);
      },
    });

    await sweep(reminders(), before(CLOSES_AT, 48, 1));

    expect(world.reminderChecks.get(stuck.id)).toEqual(new Date(0));
    expect(world.reminderChecks.get(sent.id)).toEqual(before(CLOSES_AT, 24));
    // The sweep is the retry: the failed job is not queued again by the runner.
    const stuckJobs = jobRows.rows.filter((row) => row.type === BackgroundJobType.CONTEST_ENTRY_REMINDERS && ContestEntryRemindersJobPayloadSchema.parse(row.payload).contestId === stuck.id);
    expect(stuckJobs.map(({ status, attempts }) => ({ status, attempts }))).toEqual([{ status: BackgroundJobStatus.FAILED, attempts: 1 }]);
  });

  it('keeps a recheck made while the contest\'s job ran, instead of the time it worked out from the times it read (#1170)', async () => {
    const league = world.addLeague();
    const event = world.addSportEvent({ startDate: CLOSES_AT });
    const contest = contestWithRules(league.id, { sportEventIds: [event.id] });
    member(league.id, 'Nora');
    const sweptAt = before(CLOSES_AT, 48, 1);
    const rechecked = new Date(sweptAt.getTime() + 1000);
    const contests = world.contestRepo();
    jest.spyOn(world, 'contestRepo').mockReturnValue({
      ...contests,
      findReminderCheckDue: async (contestId, now) => {
        const due = await contests.findReminderCheckDue(contestId, now);
        // An admin moves the event's start just after the job read its contest.
        await contests.recheckRemindersOnEvent(event.id, rechecked);
        return due;
      },
    });

    await sweep(reminders(), sweptAt);

    expect(outbox.rows).toHaveLength(1);
    expect(world.reminderChecks.get(contest.id)).toEqual(rechecked);
  });

  it('clears the check of a contest no longer open or live without reading its rules (#1170)', async () => {
    const league = world.addLeague();
    const event = world.addSportEvent({ startDate: CLOSES_AT });
    const contest = contestWithRules(league.id, { sportEventIds: [event.id] });
    world.contests.set(contest.id, { ...contest, status: ContestStatus.COMPLETED });
    member(league.id, 'Nora');

    await sweep(reminders(), before(CLOSES_AT, 48, 1));

    expect(outbox.rows).toHaveLength(0);
    expect(reads.filter((read) => read.startsWith('rules:'))).toEqual([]);
    expect(world.reminderChecks.get(contest.id)).toBeNull();
  });

  it('looks again at a contest opened less than 6 hours ago when its quiet hours end, and sends the reminder still due then (#1170)', async () => {
    const league = world.addLeague();
    const event = world.addSportEvent({ startDate: CLOSES_AT });
    const openedAt = before(CLOSES_AT, 48, -5 * 60);
    const contest = contestWithRules(league.id, { sportEventIds: [event.id], openedAt });
    member(league.id, 'Nora');

    await sweep(reminders(), before(CLOSES_AT, 48, 1));

    expect(outbox.rows).toHaveLength(0);
    expect(world.reminderChecks.get(contest.id)).toEqual(new Date(openedAt.getTime() + 6 * HOUR));
  });

  it('follows the offsets a root admin saved in EMAIL_CONFIG', async () => {
    const league = world.addLeague();
    const event = world.addSportEvent({ startDate: CLOSES_AT });
    contestWithRules(league.id, { sportEventIds: [event.id] });
    member(league.id, 'Nora');
    const config = { ...EMAIL_SETTINGS.defaults('prod'), entryReminderHours: [72] };

    await sweep(reminders(config), before(CLOSES_AT, 72, 1));
    expect(abouts()).toEqual([expect.objectContaining({ hoursBefore: 72 })]);

    await sweep(reminders(config), before(CLOSES_AT, 48, 1));
    expect(outbox.rows).toHaveLength(1);
  });

  describe('a reminder a commissioner sends by hand (#4109)', () => {
    /** The contest as its repository reads it now, and its reminder's job for a press on its entry slot. */
    async function manualOn(contestId: string) {
      const contest = expectDefined(await world.contestRepo().findWithDrawById(contestId), 'the contest');
      return { contest, slotId: expectDefined(entryOnlySlotOf(contest), 'its entry slot') };
    }
    function press(id: string, contestId: string, contestSeasonSlotId: string): string {
      sends.set(id, { id, contestId, contestSeasonSlotId });
      return id;
    }

    it('counts and emails only the members with nothing submitted, days before the automatic reminders start, each email about the send and saying a commissioner sent it', async () => {
      const league = world.addLeague({ name: 'Office League' });
      const event = world.addSportEvent({ name: 'The Masters', startDate: CLOSES_AT });
      const { id } = contestWithRules(league.id, { name: 'Masters Pick 6', sportEventIds: [event.id] });
      const nora = member(league.id, 'Nora');
      const dana = member(league.id, 'Dana');
      const sam = member(league.id, 'Sam');
      await enter(id, dana.squad.id);
      await enter(id, sam.squad.id, event.id);
      const at = before(CLOSES_AT, 100);
      const service = reminders();
      const { contest, slotId } = await manualOn(id);

      const manual = expectDefined(await service.findManual(contest, at), 'the reminder');
      expect(manual.contestSeasonSlotId).toBe(slotId);
      await expect(manual.countPeople()).resolves.toBe(2);

      const answer = await service.remindBySend(press('send-1', id, slotId), at);
      expect(answer).toEqual({ changedCount: 2, result: { peopleReminded: 2 } });
      expect(remindedUserIds()).toEqual([nora.user.id, dana.user.id].sort());
      expect(abouts()).toEqual([1, 2].map(() => ({ kind: EmailSubjectKind.CONTEST_ENTRY_REMINDER_SEND, contestEntryReminderSendId: 'send-1' })));
      expect(outbox.rows.every((row) => row.textBody?.includes('Your league\'s commissioner sent you this reminder.'))).toBe(true);
      expect(outbox.rows.map((row) => row.templateKey)).toEqual(['CONTEST_ENTRY_REMINDER_SEND', 'CONTEST_ENTRY_REMINDER_SEND']);
    });

    it('sends one press once however often its job runs, a second press again, and leaves the automatic reminder to go at its own time', async () => {
      const league = world.addLeague();
      const event = world.addSportEvent({ startDate: CLOSES_AT });
      const { id } = contestWithRules(league.id, { sportEventIds: [event.id] });
      member(league.id, 'Nora');
      const service = reminders();
      const { slotId } = await manualOn(id);

      await service.remindBySend(press('send-1', id, slotId), before(CLOSES_AT, 100));
      await service.remindBySend('send-1', before(CLOSES_AT, 99));
      expect(outbox.rows).toHaveLength(1);

      await service.remindBySend(press('send-2', id, slotId), before(CLOSES_AT, 72));
      expect(outbox.rows).toHaveLength(2);

      await sweep(service, before(CLOSES_AT, 48, 1));
      expect(outbox.rows.map((row) => row.templateKey)).toEqual(['CONTEST_ENTRY_REMINDER_SEND', 'CONTEST_ENTRY_REMINDER_SEND', 'CONTEST_ENTRY_REMINDER']);
      expect(outbox.rows.at(-1)?.textBody).not.toContain('commissioner sent you');
    });

    it('goes within 6 hours of the contest opening, when an automatic reminder waits', async () => {
      const league = world.addLeague();
      const event = world.addSportEvent({ startDate: CLOSES_AT });
      const at = before(CLOSES_AT, 48, 1);
      const { id } = contestWithRules(league.id, { sportEventIds: [event.id], openedAt: new Date(at.getTime() - HOUR) });
      member(league.id, 'Nora');
      const service = reminders();
      const { slotId } = await manualOn(id);

      await sweep(service, at);
      expect(outbox.rows).toEqual([]);
      await service.remindBySend(press('send-1', id, slotId), at);
      expect(outbox.rows).toHaveLength(1);
    });

    it('is not offered once entries close, and a press whose contest closed or went before its job ran emails nobody and leaves no job row', async () => {
      const league = world.addLeague();
      const event = world.addSportEvent({ startDate: CLOSES_AT });
      const { id } = contestWithRules(league.id, { sportEventIds: [event.id] });
      member(league.id, 'Nora');
      const service = reminders();
      const { contest, slotId } = await manualOn(id);

      await expect(service.findManual(contest, CLOSES_AT)).resolves.toBeNull();
      await expect(service.remindBySend(press('send-1', id, slotId), CLOSES_AT)).resolves.toBe(DISCARD_BACKGROUND_JOB);
      await expect(service.remindBySend('no-such-send', before(CLOSES_AT, 48))).resolves.toBe(DISCARD_BACKGROUND_JOB);
      world.contests.delete(id);
      await expect(service.remindBySend('send-1', before(CLOSES_AT, 48))).resolves.toBe(DISCARD_BACKGROUND_JOB);
      expect(outbox.rows).toEqual([]);
    });

    it('leaves a send whose emails could not be queued to the runner to try again, where a contest\'s own check fails for good', async () => {
      const now = before(CLOSES_AT, 48);
      const outage = new Error('The database is down');
      const remindBySend = jest.fn().mockRejectedValue(outage);
      const remindContest = jest.fn().mockRejectedValue(outage);

      await expect(sendContestEntryReminderJobHandler({ remindBySend }, () => now)({ contestEntryReminderSendId: 'send-1' })).rejects.toBe(outage);
      expect(remindBySend).toHaveBeenCalledWith('send-1', now);
      await expect(contestEntryRemindersJobHandler({ remindContest }, () => now)({ contestId: 'contest-1' })).rejects.toBeInstanceOf(PermanentBackgroundJobError);
    });
  });
});
