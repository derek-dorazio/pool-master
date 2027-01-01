/**
 * Entry reminders (#845, catalog row D2): 48, 24 and 3 hours before a contest's picks close for
 * an event (the offsets are EMAIL_CONFIG.entryReminderHours), every league member with nothing
 * submitted for that event is told, all at the same moment, with no per-person time zone shift.
 *
 * Its sweep (`EntryRemindersSweep`, on a `DueNotificationsScheduler`) runs every five minutes and
 * queues each due contest's check as a job, which this class runs (#2848). A sweep
 * reads only the contests whose next reminder check has come (#1170): a contest is checked as it
 * opens, when its events or their times change, and at each reminder time; after a check it
 * waits for its next reminder time, so it is not looked at again in between. A reminder is queued
 * once: its outbox idempotency key is the contest, the event, the offset and the person, so a
 * check repeated after a failure, or the other server task, finds it recorded and skips.
 *
 * Who is told, per contest and event, in a format whose members pick (tiered, budget, pick'em,
 * bracket, survivor):
 * - While the contest takes entries (OPEN, undrawn, none of its events started): every active
 *   member of the league, entry or not.
 * - Later, such as week 7 of a live pick'em season, when nobody can join: the owners of the
 *   contest's entries. A survivor entry that is out has nothing left to pick, so it doesn't count.
 * Either way, a person with a submitted entry for the event is not told, and a person who owns
 * two squads, or is also a commissioner, gets one email. A person with one draft is told how far
 * along it is ("4 of 6 picked") where the format counts picks.
 *
 * A random draw deals its picks, so only members not in it yet are told, while it takes entries.
 * A squares contest's members claim boxes, so only members without a box are told, until the
 * game starts or the numbers are drawn, and nobody once the grid is full. Nothing is sent
 * within its `quietHoursAfterOpened` of the contest opening, when the "New contest open" email has just gone out.
 *
 * A commissioner can also send one by hand while the contest takes entries (#4109): the same email
 * to the same people, for the slot whose entries close next, whatever the hours left and however
 * lately the contest opened. `EntryReminderSends` decides whether they may and writes the press;
 * its job (`remindBySend`) works out who is told when it runs.
 */

import type { FastifyBaseLogger } from 'fastify';
import {
  rosterPickPoolOf,
  type RosterPickPool,
  type ContestConfigurationRepository,
  type ContestEntryRoundMatchPredictionRepository,
  type ContestEntryPickRepository,
  type ContestEntryRepository,
  type ContestEntryReminderSendRepository,
  type EntryToRemind,
  type ContestRepository,
  type ContestSquaresRepository,
  type LeagueRepository,
  type SportEventRepository,
  type SquadMembershipRepository,
  type UserRepository,
  type EmailTemplateDefinitionReader,
} from '@poolmaster/shared/db';
import type { EmailConfig } from '@poolmaster/shared/dto';
import {
  doesContestTakePicks,
  formatPersonName,
  SQUARES_GRID_SIZE,
  ContestType,
  isEntrySubmittedOn,
  getTieredRosterSize,
  type ContestWithCoverage,
  type ContestWithDraw,
  type ContestCoveredSlot,
  survivorLivesOf,
  standingPicks,
  type ContestRoundCoverage,
  type ContestRules,
  type League,
  type SportEvent,
  type User,
  hasSportEventStarted,
  contestSetChoice,
  currentCoveredSlot,
  EnteredBy,
  entryOnlySlotOf,
  EmailSubjectKind,
  soleItem,
  PickWindowScope,
  HOUR_MS,
  MINUTE_MS,
  type EmailTemplateDefinitionOf,
  EntryReminderKind,
} from '@poolmaster/shared/domain';
import {
  areContestEntriesOpen,
  contestCutoff,
  contestPickWindows,
  slotPickWindow,
  type ContestCutoff,
} from '../contests/entry-window';
import { slotLabel } from '@poolmaster/shared/display-strings';
import { loadSurvivorRecords, openWeekShapes, survivorRunOf, type SurvivorRecordsReadDeps } from '../contests/survivor-standings';
import type { EventGamesReads } from '../events/event-games-reader';
import {
  emailRecipientOf,
  buildContestUrl,
  buildEmailContestFormat,
  buildEmailEventHeader,
  type DraftProgress,
  type EmailService,
  type EntryReminderStanding,
} from '../email';
import type { EmailSubjectByTemplate } from '../email/email-subjects';
import type { SportEventTierService } from '../events/sport-event-tier-service';
import { contestPickedGames } from '../selections/prediction-engines/registry';
import { readCutoffLocks } from '../contests/cutoff-locks';
import { readEventsOnce, readOncePerKey, readTiersOnce } from '../events/event-reads';
import { summarizeContest, type ContestSummaryDeps } from './contest-summary';
import { activeLeagueMembers } from './league-members';
import { errorMessage } from '../../core/error-message';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';

type EntryReminderTemplate = EmailTemplateDefinitionOf<'CONTEST_ENTRY_REMINDER'>;

/**
 * The reminder due now for picks closing at `closesAt`, as its offset in hours, or null. When
 * several reminder times have passed, only the latest counts: a sweep never sends the 48-hour
 * reminder after the 24-hour one's time. A reminder more than the email's grace minutes late is not
 * sent, so a contest opened after one of its reminder times never sends that reminder: the next
 * one, if any, covers it.
 */
export function dueReminderHours(template: EntryReminderTemplate, closesAt: Date, reminderHours: readonly number[], now: Date): number | null {
  if (now >= closesAt) return null;
  const passed = reminderHours.filter((hours) => closesAt.getTime() - hours * HOUR_MS <= now.getTime());
  if (passed.length === 0) return null;
  const latest = Math.min(...passed);
  const lateBy = now.getTime() - (closesAt.getTime() - latest * HOUR_MS);
  return lateBy <= template.graceMinutes * MINUTE_MS ? latest : null;
}

export interface EntryReminderDeps {
  emailTemplateDefinitions: Pick<EmailTemplateDefinitionReader, 'definitionOf'>;
  contests: Pick<ContestRepository, 'findReminderCheckDue' | 'scheduleReminderCheck' | 'findWithDrawById'>;
  /** The manual send a job emails (#4109). */
  sends: Pick<ContestEntryReminderSendRepository, 'findById'>;
  sportEvents: Pick<SportEventRepository, 'findContestEvents'>;
  /** What the contest's entries pick by: its cutoff, a draft's roster size and which table its picks are in; and what its summary reads. */
  configurations: Pick<ContestConfigurationRepository, 'findRosterRulesByContest'> & ContestSummaryDeps['configurations'];
  /**
   * The lock of the Game a squares contest closes at, the matchups of the slots a contest picked
   * slot by slot may take picks on, and the games of a survivor season's open weeks, for who is out:
   * who won, and no score (#4052).
   */
  eventGames: Pick<EventGamesReads, 'gameLocks' | 'slotShapes' | 'slotsWithMatchupsKnown' | 'slotSchedules'>;
  /** What a survivor season's settled weeks saved, for who is out (#4052). */
  slotStandings: SurvivorRecordsReadDeps['slotStandings'];
  entries: Pick<ContestEntryRepository, 'findToRemind'>;
  /** A roster draft's picks, for its progress. */
  picks: Pick<ContestEntryPickRepository, 'countByEntriesInEvent'>;
  /** A pick'em or bracket draft's picks, for its progress, and a survivor season's, for who is out. */
  predictions: Pick<ContestEntryRoundMatchPredictionRepository, 'findByEntriesAndEvent'>;
  gamePicks: SurvivorRecordsReadDeps['gamePicks'];
  /** A tiered draft's roster size, and the tier count in the contest's rules. */
  tiers: Pick<SportEventTierService, 'countTiersOfSet' | 'salaryCaps'>;
  /** Who holds a box on a squares grid. */
  squares: Pick<ContestSquaresRepository, 'findSquares'>;
  leagues: Pick<LeagueRepository, 'findById'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findBySquads'>;
  /** The people told: every member while entries are open, later the owners of the drafts. */
  users: Pick<UserRepository, 'findActiveByLeague' | 'findActiveMembersAmong'>;
  email: Pick<EmailService, 'send'>;
  readConfig: () => Pick<EmailConfig, 'entryReminderHours'>;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}

/**
 * One window whose reminder is due: a covered slot of a contest picked slot by slot (a pick'em or
 * survivor week, 18.A0), else one event of a contest picked once.
 */
interface DueReminder {
  contest: ContestWithDraw;
  rules: ContestRules | undefined;
  /** The rounds the window picks (#2014): a pick'em week's slot, or every round a bracket covers. */
  coverage: ContestRoundCoverage;
  /** Which table the contest's roster picks are in (`rosterPickPoolOf`), for a draft's pick count. */
  pool: RosterPickPool;
  sportEvent: SportEvent;
  /** The entry slot an entry's status for the window is kept on (#2016). */
  entrySlotId: string | null;
  /** The contest's slot a week's window is, which its reminders are about (#2418); null for an event's window. */
  contestSeasonSlotId: string | null;
  closesAt: Date;
  /** Its countdown: one of the reminder offsets, or for the opened notice the whole hours left. */
  hours: number;
  /** The covered slot whose window just opened (18.C), named, for the opened notice; else null. */
  openedSlotName: string | null;
  /** The commissioner's send this is (#4109); null for an automatic reminder. */
  contestEntryReminderSendId: string | null;
  /** Whether the contest still takes entries, so members with none are told too. */
  entriesOpen: boolean;
  now: Date;
}

/** What an automatic reminder is about (#2418): its slot's opening, or its countdown on its slot or event. */
function automaticReminderAbout(due: DueReminder): EmailSubjectByTemplate['CONTEST_ENTRY_REMINDER'] {
  const contestId = due.contest.id;
  if (due.contestSeasonSlotId === null) {
    if (due.openedSlotName !== null) throw new Error('A slot\'s opened notice was due on an event\'s window');
    return { kind: EmailSubjectKind.CONTEST_EVENT_COUNTDOWN, contestId, sportEventId: due.sportEvent.id, hoursBefore: due.hours };
  }
  return due.openedSlotName === null
    ? { kind: EmailSubjectKind.CONTEST_SLOT_COUNTDOWN, contestId, contestSeasonSlotId: due.contestSeasonSlotId, hoursBefore: due.hours }
    : { kind: EmailSubjectKind.CONTEST_SLOT, contestId, contestSeasonSlotId: due.contestSeasonSlotId };
}

interface Recipient {
  user: User;
  standing: EntryReminderStanding;
}

/** Someone to remind, before the picks of their draft are counted. */
interface Told extends Recipient {
  /** Their one draft, whose progress the email gives; null with none or several. */
  onlyDraft: EntryToRemind | null;
}

/** A reminder a commissioner may send by hand now (#4109). */
export interface ManualReminder {
  /** The covered slot it is for (`manualReminderSlotOf`). */
  contestSeasonSlotId: string;
  /** How many people it would go to now, by the rule an automatic one is sent by. */
  countPeople(): Promise<number>;
}

/**
 * The covered slot a reminder sent by hand now is for (#4109): in a contest picked slot by slot the
 * one being picked, else the contest's one entry slot. The offer and the send both ask it, so the
 * wait between two sends is counted on one slot. Null for a contest covering no slot.
 */
export function manualReminderSlotOf(contest: ContestWithCoverage, now: Date): string | null {
  return contest.typeDefinition.picksSlotBySlot ? currentCoveredSlot(contest.coveredSlots, now)?.contestSeasonSlotId ?? null : entryOnlySlotOf(contest);
}

/** One contest's check, the CONTEST_ENTRY_REMINDERS job's handler (#2848). The sweep is `EntryRemindersSweep`. */
export class EntryReminders {
  /** How late a reminder may still go, and how long after the contest opens none does (#4441). */
  private readonly template: EntryReminderTemplate;

  constructor(private readonly deps: EntryReminderDeps) {
    this.template = deps.emailTemplateDefinitions.definitionOf('CONTEST_ENTRY_REMINDER');
  }

  /**
   * One contest's check, the CONTEST_ENTRY_REMINDERS job (#2848): queues the contest's reminders
   * due now and sets when it is next checked. A contest whose check is not due (another try
   * checked it, or a recheck moved it later) leaves no row. A check that throws keeps the
   * contest's check time, so the next sweep queues it again; its job handler
   * (`contestEntryRemindersJobHandler`) fails the job with no runner retry.
   */
  async remindContest(contestId: string, now: Date): Promise<BackgroundJobAnswer> {
    const reminderHours = this.deps.readConfig().entryReminderHours;
    if (reminderHours.length === 0) return DISCARD_BACKGROUND_JOB;
    const contest = await this.deps.contests.findReminderCheckDue(contestId, now);
    if (contest === null) return DISCARD_BACKGROUND_JOB;
    const at = checkAgainAt(this.template, contest, now);
    if (at !== undefined) {
      await this.deps.contests.scheduleReminderCheck({ contestId, at }, now);
      return DISCARD_BACKGROUND_JOB;
    }
    try {
      const sportEvents = await this.deps.sportEvents.findContestEvents(contest.sportEventIds);
      const deps = this.contestReads(sportEvents);
      const { due, next } = await this.remindersOf(deps, contest, sportEvents, reminderHours, now);
      for (const reminder of due) {
        await this.queueReminder(deps, reminder);
      }
      await this.deps.contests.scheduleReminderCheck({ contestId, at: next }, now);
      return { changedCount: due.length, result: { remindersDue: due.length, nextCheckAt: next?.toISOString() ?? null } };
    } catch (error) {
      this.deps.logger?.error({
        action: 'email.entryReminders.failed',
        data: { contestId: contest.id, leagueId: contest.leagueId, error: errorMessage(error) },
      }, 'Failed to queue entry reminders for a contest');
      throw error;
    }
  }

  /** The reminder a commissioner may send for the contest by hand now, or null while it takes no entries. */
  async findManual(contest: ContestWithDraw, now: Date): Promise<ManualReminder | null> {
    const contestSeasonSlotId = manualReminderSlotOf(contest, now);
    if (contestSeasonSlotId === null) return null;
    const sportEvents = await this.deps.sportEvents.findContestEvents(contest.sportEventIds);
    const deps = this.contestReads(sportEvents);
    const reminder = await this.manualReminderOf(deps, contest, sportEvents, { contestSeasonSlotId, contestEntryReminderSendId: null }, now);
    if (reminder === null) return null;
    return {
      contestSeasonSlotId,
      countPeople: async () => {
        const [league, entries] = await Promise.all([this.deps.leagues.findById(contest.leagueId), this.deps.entries.findToRemind(contest.id)]);
        return league ? (await this.toldOf(deps, reminder, league, entries)).length : 0;
      },
    };
  }

  /**
   * One manual send, the SEND_CONTEST_ENTRY_REMINDER job (#4109): emails whoever is still to be
   * reminded as it runs, so someone who entered since the press gets nothing. Entries that have
   * closed since leave nobody to remind, and no job row.
   */
  async remindBySend(contestEntryReminderSendId: string, now: Date): Promise<BackgroundJobAnswer> {
    const send = await this.deps.sends.findById(contestEntryReminderSendId);
    const contest = send === null ? null : await this.deps.contests.findWithDrawById(send.contestId);
    if (send === null || contest === null) return DISCARD_BACKGROUND_JOB;
    const sportEvents = await this.deps.sportEvents.findContestEvents(contest.sportEventIds);
    const deps = this.contestReads(sportEvents);
    const reminder = await this.manualReminderOf(deps, contest, sportEvents, { contestSeasonSlotId: send.contestSeasonSlotId, contestEntryReminderSendId: send.id }, now);
    if (reminder === null) return DISCARD_BACKGROUND_JOB;
    const people = await this.queueReminder(deps, reminder);
    return { changedCount: people, result: { peopleReminded: people } };
  }

  /** The reminder of a manual send for one slot, or null once the contest takes no entries or the slot has closed. */
  private async manualReminderOf(
    deps: EntryReminderDeps,
    contest: ContestWithDraw,
    sportEvents: SportEvent[],
    send: { contestSeasonSlotId: string; contestEntryReminderSendId: string | null },
    now: Date,
  ): Promise<DueReminder | null> {
    const { rules, pool, open, entriesOpen } = await this.openWindowsOf(deps, contest, sportEvents, now);
    if (!entriesOpen) return null;
    const window = open
      .filter((candidate) => candidate.entrySlotId === send.contestSeasonSlotId)
      .reduce<(typeof open)[number] | null>((soonest, candidate) => (soonest === null || candidate.closesAt < soonest.closesAt ? candidate : soonest), null);
    if (window === null) return null;
    const { sportEvent, entrySlotId, contestSeasonSlotId, coverage, closesAt } = window;
    return {
      contest, rules, coverage, pool, sportEvent, entrySlotId, contestSeasonSlotId, closesAt,
      // Whole hours left, for the email only; the last hour still says one, beside its closing time.
      hours: Math.max(1, Math.floor((closesAt.getTime() - now.getTime()) / HOUR_MS)),
      openedSlotName: null,
      contestEntryReminderSendId: send.contestEntryReminderSendId,
      entriesOpen,
      now,
    };
  }

  /**
   * One contest's reads, shared by its windows: its rules, the events it already holds, and each
   * event's sport league and tiers, each read once.
   */
  private contestReads(sportEvents: SportEvent[]): EntryReminderDeps {
    return {
      ...this.deps,
      configurations: {
        findRosterRulesByContest: (contestId) => this.deps.configurations.findRosterRulesByContest(contestId),
        findSummarySettingsByContest: readOncePerKey((contestId) => this.deps.configurations.findSummarySettingsByContest(contestId)),
      },
      sportEvents: readEventsOnce(this.deps.sportEvents, sportEvents),
      tiers: readTiersOnce(this.deps.tiers),
    };
  }

  /** The contest's pick windows, those still open, and whether it takes entries. */
  private async openWindowsOf(deps: EntryReminderDeps, contest: ContestWithDraw, contestEvents: SportEvent[], now: Date) {
    const rosterRules = await deps.configurations.findRosterRulesByContest(contest.id);
    const rules = rosterRules?.rules;
    const pool = rosterPickPoolOf(rosterRules?.coverageMode ?? null);
    const cutoff = contestCutoff(rules, contest);
    // Each window closes at the contest's cutoff on it: a squares grid's is its game's kickoff. A
    // contest picked slot by slot has a window per covered slot, its week (18.A0); any other one per
    // event.
    const windows = contestPickWindows(contest, rules, contestEvents, await readCutoffLocks(deps.eventGames, [cutoff]));
    const entriesOpen = areContestEntriesOpen(contest, windows.map(({ window }) => window), now);
    // A window with no start yet (its slot not scheduled, #2013) has no reminder until it has one.
    const open = windows.flatMap(({ window, ...scope }) => (
      hasSportEventStarted(window, now) || window.startDate === null ? [] : [{ ...scope, closesAt: window.startDate }]
    ));
    return { rules, pool, cutoff, windows, open, entriesOpen };
  }

  /**
   * The contest's reminders due now, and when its next one comes: the earliest reminder time
   * still ahead on an event whose picks are still open, or null when none is left.
   */
  private async remindersOf(
    deps: EntryReminderDeps,
    contest: ContestWithDraw,
    contestEvents: SportEvent[],
    reminderHours: readonly number[],
    now: Date,
  ): Promise<{ due: DueReminder[]; next: Date | null }> {
    const { rules, pool, cutoff, windows, open, entriesOpen } = await this.openWindowsOf(deps, contest, contestEvents, now);
    const eventsById = new Map(contestEvents.map((sportEvent) => [sportEvent.id, sportEvent]));
    const countdowns = open.flatMap(({ sportEvent, entrySlotId, contestSeasonSlotId, coverage, closesAt }) => {
      const hours = dueReminderHours(this.template, closesAt, reminderHours, now);
      return hours === null ? [] : [{ contest, rules, coverage, pool, sportEvent, entrySlotId, contestSeasonSlotId, closesAt, hours, openedSlotName: null, contestEntryReminderSendId: null, entriesOpen, now }];
    });
    // The opened notice comes before the countdown: once a slot's first reminder is due, the
    // reminders tell of it instead.
    const firstReminderMs = Math.max(...reminderHours) * HOUR_MS;
    const someClosed = windows.some(({ window }) => hasSportEventStarted(window, now));
    const openedSlot = someClosed ? await openedWindow(deps, contest, cutoff, eventsById, open.flatMap(({ coveredSlot }) => (coveredSlot === null ? [] : [coveredSlot])), now) : null;
    const opened = (openedSlot === null || openedSlot.closesAt.getTime() - now.getTime() <= firstReminderMs ? [] : [openedSlot])
      .flatMap(({ slot, closesAt }) => open
        .filter((scope) => scope.contestSeasonSlotId === slot.contestSeasonSlotId)
        .map(({ sportEvent, entrySlotId, contestSeasonSlotId, coverage }) => ({
          contest, rules, coverage, pool, sportEvent, entrySlotId, contestSeasonSlotId, closesAt,
          // Whole hours left, for the email only: not one of the reminder offsets.
          hours: Math.floor((closesAt.getTime() - now.getTime()) / HOUR_MS),
          openedSlotName: slotLabel(slot),
          contestEntryReminderSendId: null,
          entriesOpen,
          now,
        })));
    const due = [...opened, ...countdowns];
    // A contest picked slot by slot is looked at again as each slot's picks close, when the next
    // slot's opened notice can fall due.
    const ahead = open.flatMap(({ closesAt }) => [...reminderHours.map((hours) => closesAt.getTime() - hours * HOUR_MS), ...(contest.typeDefinition.picksSlotBySlot ? [closesAt.getTime()] : [])]
      .filter((at) => at > now.getTime()));
    return { due, next: ahead.length === 0 ? null : new Date(Math.min(...ahead)) };
  }

  /** Emails one reminder to everyone it is for; answers how many. */
  private async queueReminder(deps: EntryReminderDeps, due: DueReminder): Promise<number> {
    const { contest, sportEvent } = due;
    const [league, summary, entries] = await Promise.all([
      this.deps.leagues.findById(contest.leagueId),
      summarizeContest(deps, contest),
      this.deps.entries.findToRemind(contest.id),
    ]);
    if (!league) return 0;
    if (!summary) {
      this.deps.logger?.warn({
        action: 'email.entryReminders.skipped',
        data: { contestId: contest.id, leagueId: league.id, sportEventId: sportEvent.id },
      }, 'Skipped an entry reminder because the contest\'s rules or events are gone');
      return 0;
    }
    const recipients = await this.recipients(deps, due, league, entries);
    const contestUrl = buildContestUrl(this.deps.appBaseUrl, league.leagueCode, contest.id);
    const event = buildEmailEventHeader(this.deps.appBaseUrl, sportEvent, sportEvent.sportLeagueName);
    const format = buildEmailContestFormat(this.deps.appBaseUrl, contest.contestType);
    const entryCount = entries.filter((entry) => isEntrySubmittedOn(entry, due.entrySlotId)).length;
    const { contestEntryReminderSendId } = due;
    for (const { user, standing } of recipients) {
      const reminder = {
        to: emailRecipientOf(user),
        // A manual send's subject names only the send.
        refs: { contestId: contest.id },
        league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
        data: {
          userName: formatPersonName(user),
          leagueName: league.name,
          contestName: contest.name,
          event,
          format,
          rules: summary.rules(user.locale),
          entryCount,
          closesAt: due.closesAt,
          hoursBefore: due.hours,
          closingTimeGivenWithinHours: this.template.closingTimeGivenWithinHours,
          openedSlotName: due.openedSlotName,
          sentByCommissioner: contestEntryReminderSendId !== null,
          standing,
          contestUrl,
        },
      };
      // One email in words, two to the plans and the outbox (#4545). A send goes once per press; the
      // opened notice once per slot and person; each countdown once per offset.
      if (contestEntryReminderSendId !== null) {
        await this.deps.email.send('CONTEST_ENTRY_REMINDER_SEND', { ...reminder, about: { kind: EmailSubjectKind.CONTEST_ENTRY_REMINDER_SEND, contestEntryReminderSendId } });
      } else {
        await this.deps.email.send('CONTEST_ENTRY_REMINDER', { ...reminder, about: automaticReminderAbout(due) });
      }
    }
    // Debug: a check repeated after a failure gets here again; each email newly queued is logged
    // once, at info, as email.send.queued.
    this.deps.logger?.debug({
      action: 'email.entryReminders.due',
      data: { contestId: contest.id, leagueId: league.id, sportEventId: sportEvent.id, hours: due.hours, recipients: recipients.length },
    }, 'Entry reminder due; recorded for each recipient');
    return recipients.length;
  }

  /** The active members to remind, with how far along each one's only draft is. */
  private async recipients(deps: EntryReminderDeps, due: DueReminder, league: League, entries: EntryToRemind[]): Promise<Recipient[]> {
    const told = await this.toldOf(deps, due, league, entries);
    const progress = await this.draftProgress(deps, due, told.flatMap(({ onlyDraft }) => (onlyDraft === null ? [] : [onlyDraft])));
    return told.map(({ user, standing, onlyDraft }) => {
      const only = onlyDraft === null ? undefined : progress.get(onlyDraft.id);
      return { user, standing: standing.kind === EntryReminderKind.DRAFT && only !== undefined ? { ...standing, progress: only } : standing };
    });
  }

  /** The active members to remind, each once, with why they are told: who a send goes to, and who the count is of. */
  private async toldOf(deps: EntryReminderDeps, due: DueReminder, league: League, entries: EntryToRemind[]): Promise<Told[]> {
    const owners = await this.deps.squadMemberships.findBySquads([...new Set(entries.map((entry) => entry.squadId))]);
    const ownersBySquad = new Map<string, string[]>();
    for (const owner of owners) {
      ownersBySquad.set(owner.squadId, [...(ownersBySquad.get(owner.squadId) ?? []), owner.userId]);
    }
    const ownersOf = (entry: EntryToRemind): string[] => ownersBySquad.get(entry.squadId) ?? [];

    // Who has entered is the rule the entered count and "Yet to enter" go by (#4151).
    switch (due.contest.typeDefinition.enteredBy) {
      case EnteredBy.JOINING: {
        if (!due.entriesOpen) return [];
        const joined = new Set(entries.flatMap(ownersOf));
        return (await activeLeagueMembers(this.deps.users, league.id))
          .filter((user) => !joined.has(user.id))
          .map((user) => ({ user, standing: { kind: EntryReminderKind.NOT_JOINED }, onlyDraft: null }));
      }
      case EnteredBy.HOLDING_A_BOX: {
        if (!due.entriesOpen) return [];
        const boxes = await this.deps.squares.findSquares(due.contest.id);
        // A full grid has nothing left to claim.
        if (boxes.length >= SQUARES_GRID_SIZE * SQUARES_GRID_SIZE) return [];
        const boxEntryIds = new Set(boxes.map((box) => box.contestEntryId));
        const holding = new Set(entries.filter((entry) => boxEntryIds.has(entry.id)).flatMap(ownersOf));
        return (await activeLeagueMembers(this.deps.users, league.id))
          .filter((user) => !holding.has(user.id))
          .map((user) => ({ user, standing: { kind: EntryReminderKind.NO_BOX }, onlyDraft: null }));
      }
      case EnteredBy.SUBMITTING:
        return this.pickingTold(deps, due, league, entries, ownersOf);
    }
  }

  /**
   * In a format whose members pick: everyone while entries are open, else the owners of entries
   * still in play, less anyone with a submitted entry for the event.
   */
  private async pickingTold(
    deps: EntryReminderDeps,
    due: DueReminder,
    league: League,
    entries: EntryToRemind[],
    ownersOf: (entry: EntryToRemind) => string[],
  ): Promise<Told[]> {
    const out = due.contest.contestType === ContestType.SURVIVOR
      ? await this.survivorEntriesOut(deps, due, entries)
      : new Set<string>();
    const submitted = new Set<string>();
    const drafts = new Map<string, EntryToRemind[]>();
    for (const entry of entries.filter((candidate) => !out.has(candidate.id))) {
      const isSubmitted = isEntrySubmittedOn(entry, due.entrySlotId);
      for (const userId of ownersOf(entry)) {
        if (isSubmitted) submitted.add(userId);
        else drafts.set(userId, [...(drafts.get(userId) ?? []), entry]);
      }
    }

    const told = due.entriesOpen
      ? (await activeLeagueMembers(this.deps.users, league.id)).filter((user) => !submitted.has(user.id))
      : await this.deps.users.findActiveMembersAmong(league.id, [...drafts.keys()].filter((userId) => !submitted.has(userId)));
    return told.map((user): Told => {
      const own = drafts.get(user.id) ?? [];
      return own.length === 0
        ? { user, standing: { kind: EntryReminderKind.NOT_ENTERED }, onlyDraft: null }
        : { user, standing: { kind: EntryReminderKind.DRAFT, drafts: own.length }, onlyDraft: soleItem(own) ?? null };
    });
  }

  /**
   * The survivor entries already out: their last life lost (#1754) to a loss, a tie, a week started
   * with no pick, or no team left. An entry that lost a life it stays in with is still reminded.
   */
  private async survivorEntriesOut(deps: EntryReminderDeps, due: DueReminder, entries: EntryToRemind[]): Promise<Set<string>> {
    const records = await loadSurvivorRecords(deps, due.contest, entries.map((entry) => entry.id), due.now, openWeekShapes(deps.eventGames));
    const lives = survivorLivesOf(due.rules);
    return new Set(entries
      .filter((entry) => survivorRunOf(entry, records, lives).eliminatedAt !== null)
      .map((entry) => entry.id));
  }

  /**
   * How far along each draft is for the event, by entry, where the format counts picks: a
   * roster's picks of its size, or a pick'em week's or a bracket's picks of its games. A survivor
   * week is one pick, so it has none.
   */
  private async draftProgress(deps: EntryReminderDeps, due: DueReminder, drafts: EntryToRemind[]): Promise<Map<string, DraftProgress>> {
    const { rules, sportEvent } = due;
    if (drafts.length === 0 || rules === undefined) return new Map();
    const ids = drafts.map((entry) => entry.id);
    let made: Map<string, number>;
    let of: number;
    switch (rules.contestType) {
      case ContestType.TIERED:
      case ContestType.CLUTCH_CARD:
      case ContestType.BUDGET_PICK: {
        made = await this.deps.picks.countByEntriesInEvent(ids, sportEvent.id, due.pool);
        // A tiered roster is a pick per tier of the set it picks from (#2044, #2030).
        of = rules.contestType === ContestType.BUDGET_PICK
          ? rules.rosterSize
          : getTieredRosterSize(await deps.tiers.countTiersOfSet(sportEvent.id, contestSetChoice(due.contest.typeDefinition, due.coverage.slotDefinitionIds)), rules.picksPerTier);
        break;
      }
      case ContestType.PICK_EM:
      case ContestType.BRACKET: {
        // The slots of this event the draft picks: a pick'em week's one, or every round a bracket covers.
        const seasonSlotIds = due.contest.coveredSlots
          .filter((slot) => slot.sportEventId === sportEvent.id && due.coverage.slotDefinitionIds.includes(slot.slotDefinitionId))
          .map((slot) => slot.seasonSlotId);
        const allGames = await deps.eventGames.slotSchedules([sportEvent.id], seasonSlotIds);
        // The games the entry picks, as its pick screen has them (#2014, #2016), and its picks that stand.
        const games = contestPickedGames(rules.contestType, allGames, due.coverage);
        const gameIds = new Set(games.map((game) => game.id));
        const predictions = standingPicks(await this.deps.predictions.findByEntriesAndEvent(ids, sportEvent.id))
          .filter((prediction) => gameIds.has(prediction.sportEventRoundMatchId));
        made = countBy(predictions.map((prediction) => prediction.contestEntryId));
        of = games.length;
        break;
      }
      case ContestType.SURVIVOR:
      case ContestType.RANDOM_DRAW:
      case ContestType.SQUARES:
        return new Map();
    }
    if (of === 0) return new Map();
    return new Map(ids.map((id) => [id, { made: made.get(id) ?? 0, of }]));
  }
}

/**
 * When to look at the contest again instead of now, or undefined to look now (#1170): never
 * (null) for a contest no longer taking picks or a random draw already dealt, which has nothing
 * to pick, and the end of the email's quiet hours for one that has only just opened.
 */
function checkAgainAt(template: EntryReminderTemplate, contest: ContestWithDraw, now: Date): Date | null | undefined {
  if (!doesContestTakePicks(contest.status)) return null;
  if (contest.drawnAt !== undefined) return null;
  if (contest.openedAt === undefined) return undefined;
  const quietUntil = contest.openedAt.getTime() + template.quietHoursAfterOpened * HOUR_MS;
  return now.getTime() < quietUntil ? new Date(quietUntil) : undefined;
}

/**
 * The covered slot of a contest picked slot by slot whose opened notice is due (18.C): of
 * `slotsAhead`, its covered slots not closed yet, the one that takes picks (`slotPickWindow`: its
 * matchups known) and closes soonest; null when there is none, as for a contest picked once. Asked
 * once some covered slot's picks have closed: before then the "New contest open" email has told
 * everyone of the first slot. Only the soonest is told, so a season whose games are all known from
 * the start (a regular season) sends each week's notice as the week before it closes, not every
 * week at once.
 */
async function openedWindow(
  deps: { eventGames: Pick<EventGamesReads, 'slotsWithMatchupsKnown'> },
  contest: ContestWithDraw,
  cutoff: ContestCutoff,
  eventsById: ReadonlyMap<string, SportEvent>,
  slotsAhead: readonly ContestCoveredSlot[],
  now: Date,
): Promise<{ slot: ContestCoveredSlot; closesAt: Date } | null> {
  if (slotsAhead.length === 0) return null;
  const eventIds = [...new Set(slotsAhead.flatMap((slot) => slot.sportEventId ?? []))];
  const matchupsKnown = await deps.eventGames.slotsWithMatchupsKnown(eventIds, slotsAhead.map((slot) => slot.seasonSlotId));
  const open = slotsAhead.flatMap((slot) => {
    const sportEvent = slot.sportEventId === null ? undefined : eventsById.get(slot.sportEventId);
    // A contest picked slot by slot closes at its slots' own locks, so no Game's lock is read.
    const window = slotPickWindow(contest, cutoff, slot, sportEvent, matchupsKnown, [], now, PickWindowScope.SLOT);
    return window.isOpen && window.closesAt !== null ? [{ slot, closesAt: window.closesAt }] : [];
  });
  return open.reduce<{ slot: ContestCoveredSlot; closesAt: Date } | null>(
    (soonest, candidate) => (soonest === null || candidate.closesAt < soonest.closesAt ? candidate : soonest),
    null,
  );
}

function countBy(keys: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}
