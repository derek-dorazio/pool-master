/**
 * Entry reminders (#845, catalog row D2): 48, 24 and 3 hours before a contest's picks close for
 * an event (the offsets are EMAIL_CONFIG.entryReminderHours), every league member with nothing
 * submitted for that event is told, all at the same moment, with no per-person time zone shift.
 *
 * Its sweep (`DueNotificationsScheduler`) calls `queueDue` every five minutes. A sweep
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
 * within 6 hours of the contest opening, when the "New contest open" email has just gone out.
 */

import type { FastifyBaseLogger } from 'fastify';
import type {
  ContestConfigurationRepository,
  ContestEntryRoundMatchPredictionRepository,
  ContestEntryPickRepository,
  ContestEntryRepository,
  ContestRepository,
  ContestSquaresRepository,
  LeagueRepository,
  SportEventRoundMatchRepository,
  SportEventRepository,
  SportLeagueRepository,
  SquadMembershipRepository,
} from '@poolmaster/shared/db';
import type { EmailConfig } from '@poolmaster/shared/dto';
import {
  formatPersonName,
  ContestEntryStatus,
  ContestStatus,
  SQUARES_GRID_SIZE,
  ContestType,
  contestEntrySlotStatus,
  entryOnlySlotOf,
  entrySlotScope,
  getTieredRosterSize,
  picksSlotBySlot,
  type Contest,
  type ContestCoveredSlot,
  type ContestEntry,
  survivorLivesOf,
  standingPicks,
  type ContestRoundCoverage,
  contestRoundCoverage,
  type ContestRules,
  type League,
  type SportEvent,
  type SportEventRoundMatch,
  type User,
  hasSportEventStarted,
  contestSetChoice,
  EmailSubjectKind,
} from '@poolmaster/shared/domain';
import {
  ContestCutoffKind,
  PickWindowScope,
  areContestEntriesOpen,
  contestCutoff,
  cutoffTiming,
  slotPickWindow,
  type ContestCutoff,
} from '../contests/entry-window';
import { slotLabel } from '@poolmaster/shared/display-strings';
import { loadSurvivorWeeks, survivorPicksByEntry, survivorWeeksOf, type SurvivorSeasonPick } from '../contests/survivor-standings';
import {
  emailRecipientOf,
  EntryReminderKind,
  buildContestUrl,
  buildEmailContestFormat,
  buildEmailEventHeader,
  type DraftProgress,
  type EmailService,
  type EntryReminderStanding,
} from '../email';
import type { EmailSubjectByTemplate } from '../email/email-subjects';
import type { DueNotifications } from './due-notifications-scheduler';
import type { SportEventTierService } from '../events/sport-event-tier-service';
import { contestPickedGames } from '../selections/prediction-engines/registry';
import { survivorRun } from '../scoring-families/head-to-head/survivor';
import { readEventMatchesOnce, readEventsOnce, readOncePerKey, readTiersOnce } from '../events/event-reads';
import { summarizeContest } from './contest-summary';
import { activeLeagueMembers, type LeagueMemberDeps } from './league-members';
import { errorMessage } from '../../core/error-message';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { contestEntryRemindersJob } from './entry-reminder-job';

/**
 * How late a reminder may still go after its time. The scheduler sweeps every 5 minutes, and a
 * deploy can pause it; past this, the reminder's moment is gone. A contest opened after one of
 * its reminder times so never sends that reminder: the next one, if any, covers it.
 */
const ENTRY_REMINDER_GRACE_MS = 60 * 60_000;

const HOUR_MS = 60 * 60_000;

/**
 * No reminder lands this soon after the "New contest open" email (D1): a contest opened the day
 * before its picks close has just told everyone, and a reminder hours later is noise.
 */
const AFTER_OPENED_QUIET_MS = 6 * HOUR_MS;

/**
 * The reminder due now for picks closing at `closesAt`, as its offset in hours, or null. When
 * several reminder times have passed, only the latest counts: a sweep never sends the 48-hour
 * reminder after the 24-hour one's time. A reminder more than the grace period late is not sent.
 */
export function dueReminderHours(closesAt: Date, reminderHours: readonly number[], now: Date): number | null {
  if (now >= closesAt) return null;
  const passed = reminderHours.filter((hours) => closesAt.getTime() - hours * HOUR_MS <= now.getTime());
  if (passed.length === 0) return null;
  const latest = Math.min(...passed);
  const lateBy = now.getTime() - (closesAt.getTime() - latest * HOUR_MS);
  return lateBy <= ENTRY_REMINDER_GRACE_MS ? latest : null;
}

export interface EntryReminderDeps extends LeagueMemberDeps {
  contests: Pick<ContestRepository, 'findReminderCheckIdsDue' | 'findReminderCheckDue' | 'scheduleReminderCheck'>;
  /** Where the sweep queues each contest's check (#2848). */
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  sportEvents: Pick<SportEventRepository, 'findByIds'>;
  /** The contest's rules: its cutoff, and a draft's roster size. */
  configurations: Pick<ContestConfigurationRepository, 'findByContest'>;
  /** By event for cutoffs and a week's games; across events for a survivor season. */
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent' | 'findBySportEvents'>;
  entries: Pick<ContestEntryRepository, 'findByContest'>;
  /** A roster draft's picks, for its progress. */
  picks: Pick<ContestEntryPickRepository, 'findByEntriesWithParticipant'>;
  /** A pick'em or bracket draft's picks, for its progress, and a survivor season's, for who is out. */
  predictions: Pick<ContestEntryRoundMatchPredictionRepository, 'findByEntriesAndEvent' | 'findByEntriesAndEvents'>;
  /** A tiered draft's roster size, and the tier count in the contest's rules. */
  tiers: Pick<SportEventTierService, 'getEffectiveTiersForSportEvent' | 'salaryCaps'>;
  /** The event's sport league, named on the email. */
  sportLeagues: Pick<SportLeagueRepository, 'findById'>;
  /** Who holds a box on a squares grid. */
  squares: Pick<ContestSquaresRepository, 'findSquares'>;
  leagues: Pick<LeagueRepository, 'findById'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findBySquads'>;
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
  contest: Contest;
  rules: ContestRules | undefined;
  /** The rounds the window picks (#2014): a pick'em week's slot, or every round a bracket covers. */
  coverage: ContestRoundCoverage;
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
  /** Whether the contest still takes entries, so members with none are told too. */
  entriesOpen: boolean;
  now: Date;
}

/** What a due reminder is about (#2418): its slot's opening, or its countdown on its slot or event. */
function reminderAbout(due: DueReminder): EmailSubjectByTemplate['CONTEST_ENTRY_REMINDER'] {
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

export class EntryReminders implements DueNotifications {
  constructor(private readonly deps: EntryReminderDeps) {}

  /**
   * The sweep: queues one CONTEST_ENTRY_REMINDERS job per contest whose check has come (#2848), in
   * one insert, and works out no contest's reminders itself, so its cost does not grow with the
   * contests due and one slow or failing contest holds up no other. A contest whose job is still
   * waiting queues nothing more.
   */
  async queueDue(now: Date): Promise<void> {
    if (this.deps.readConfig().entryReminderHours.length === 0) return;
    // Only the contests whose check has come are read (#1170), not every open and live contest.
    const contestIds = await this.deps.contests.findReminderCheckIdsDue(now);
    if (contestIds.length === 0) return;
    // poolmaster-allow-direct-job: the entry reminder sweep's timer starts each contest's check
    const queuedCount = await this.deps.jobs.enqueueAll(contestIds.map((contestId) => contestEntryRemindersJob(this.deps.jobs, contestId)));
    this.deps.logger?.debug({ action: 'email.entryReminders.swept', data: { dueCount: contestIds.length, queuedCount } }, 'Entry reminder sweep queued its contests\' checks');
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
    const at = checkAgainAt(contest, now);
    if (at !== undefined) {
      await this.deps.contests.scheduleReminderCheck({ contestId, at }, now);
      return DISCARD_BACKGROUND_JOB;
    }
    try {
      const sportEvents = await this.deps.sportEvents.findByIds(contest.sportEventIds);
      const deps = this.contestReads(sportEvents);
      const { due, next } = await this.remindersOf(deps, contest, sportEvents, reminderHours, now);
      for (const reminder of due) {
        await this.queueReminder(deps, reminder, now);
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

  /**
   * One contest's reads, shared by its windows: its rules, the events it already holds, and each
   * event's matches, sport league and tiers, each read once.
   */
  private contestReads(sportEvents: SportEvent[]): EntryReminderDeps {
    return {
      ...this.deps,
      configurations: { findByContest: readOncePerKey((contestId) => this.deps.configurations.findByContest(contestId)) },
      sportEvents: readEventsOnce(this.deps.sportEvents, sportEvents),
      matches: readEventMatchesOnce(this.deps.matches),
      sportLeagues: { findById: readOncePerKey((id) => this.deps.sportLeagues.findById(id)) },
      tiers: readTiersOnce(this.deps.tiers),
    };
  }

  /**
   * The contest's reminders due now, and when its next one comes: the earliest reminder time
   * still ahead on an event whose picks are still open, or null when none is left.
   */
  private async remindersOf(
    deps: EntryReminderDeps,
    contest: Contest,
    contestEvents: SportEvent[],
    reminderHours: readonly number[],
    now: Date,
  ): Promise<{ due: DueReminder[]; next: Date | null }> {
    const configuration = await deps.configurations.findByContest(contest.id);
    const rules = configuration?.rules;
    const cutoff = contestCutoff(rules, contest);
    // Each window closes at the contest's cutoff on it: a squares grid's is its game's kickoff. A
    // contest picked slot by slot has a window per covered slot, its week (18.A0); any other one per event.
    const eventsById = new Map(contestEvents.map((sportEvent) => [sportEvent.id, sportEvent]));
    const scopes = picksSlotBySlot(contest)
      ? contest.coveredSlots.flatMap((slot) => {
        const scope = entrySlotScope(contest, slot.contestSeasonSlotId);
        const sportEvent = scope === null ? undefined : eventsById.get(scope.sportEventId);
        return scope === null || sportEvent === undefined ? [] : [{
          sportEvent,
          entrySlotId: slot.contestSeasonSlotId,
          contestSeasonSlotId: slot.contestSeasonSlotId,
          coverage: scope.coverage,
          cutoff: contestCutoff(rules, { ...contest, coveredSlots: scope.coveredSlots }),
        }];
      })
      : contestEvents.map((sportEvent) => ({ sportEvent, entrySlotId: entryOnlySlotOf(contest), contestSeasonSlotId: null, coverage: contestRoundCoverage(contest), cutoff }));
    // A slot's window opens once its matchups are known (`slotPickWindow`), read from its games.
    const games: SportEventRoundMatch[] = cutoff.kind !== ContestCutoffKind.GAME_START && !picksSlotBySlot(contest)
      ? []
      : await deps.matches.findBySportEvents(contestEvents.map((sportEvent) => sportEvent.id));
    const windows = scopes.map((scope) => ({
      ...scope,
      window: cutoffTiming(scope.cutoff, scope.sportEvent, games.filter((game) => game.sportEventId === scope.sportEvent.id), now),
    }));
    const entriesOpen = areContestEntriesOpen(contest, windows.map(({ window }) => window), now);
    // A window with no start yet (its slot not scheduled, #2013) has no reminder until it has one.
    const open = windows.flatMap(({ window, ...scope }) => (
      hasSportEventStarted(window, now) || window.startDate === null ? [] : [{ ...scope, closesAt: window.startDate }]
    ));
    const countdowns = open.flatMap(({ sportEvent, entrySlotId, contestSeasonSlotId, coverage, closesAt }) => {
      const hours = dueReminderHours(closesAt, reminderHours, now);
      return hours === null ? [] : [{ contest, rules, coverage, sportEvent, entrySlotId, contestSeasonSlotId, closesAt, hours, openedSlotName: null, entriesOpen, now }];
    });
    // The opened notice comes before the countdown: once a slot's first reminder is due, the
    // reminders tell of it instead.
    const firstReminderMs = Math.max(...reminderHours) * HOUR_MS;
    const openedSlot = openedWindow(contest, cutoff, eventsById, games, now);
    const opened = (openedSlot === null || openedSlot.closesAt.getTime() - now.getTime() <= firstReminderMs ? [] : [openedSlot])
      .flatMap(({ slot, closesAt }) => open
        .filter((scope) => scope.contestSeasonSlotId === slot.contestSeasonSlotId)
        .map(({ sportEvent, entrySlotId, contestSeasonSlotId, coverage }) => ({
          contest, rules, coverage, sportEvent, entrySlotId, contestSeasonSlotId, closesAt,
          // Whole hours left, for the email only: not one of the reminder offsets.
          hours: Math.floor((closesAt.getTime() - now.getTime()) / HOUR_MS),
          openedSlotName: slotLabel(slot),
          entriesOpen,
          now,
        })));
    const due = [...opened, ...countdowns];
    // A contest picked slot by slot is looked at again as each slot's picks close, when the next
    // slot's opened notice can fall due.
    const ahead = open.flatMap(({ closesAt }) => [...reminderHours.map((hours) => closesAt.getTime() - hours * HOUR_MS), ...(picksSlotBySlot(contest) ? [closesAt.getTime()] : [])]
      .filter((at) => at > now.getTime()));
    return { due, next: ahead.length === 0 ? null : new Date(Math.min(...ahead)) };
  }

  private async queueReminder(deps: EntryReminderDeps, due: DueReminder, now: Date): Promise<void> {
    const { contest, sportEvent } = due;
    const [league, summary, entries] = await Promise.all([
      this.deps.leagues.findById(contest.leagueId),
      summarizeContest(deps, contest, now),
      this.deps.entries.findByContest(contest.id),
    ]);
    if (!league) return;
    if (!summary) {
      this.deps.logger?.warn({
        action: 'email.entryReminders.skipped',
        data: { contestId: contest.id, leagueId: league.id, sportEventId: sportEvent.id },
      }, 'Skipped an entry reminder because the contest\'s rules or events are gone');
      return;
    }
    const recipients = await this.recipients(deps, due, league, entries);
    const contestUrl = buildContestUrl(this.deps.appBaseUrl, league.leagueCode, contest.id);
    const event = buildEmailEventHeader(this.deps.appBaseUrl, sportEvent, summary.sportLeagueName);
    const format = buildEmailContestFormat(this.deps.appBaseUrl, contest.contestType);
    const entryCount = entries.filter((entry) => contestEntrySlotStatus(entry, due.entrySlotId) === ContestEntryStatus.SUBMITTED).length;
    for (const { user, standing } of recipients) {
      await this.deps.email.send('CONTEST_ENTRY_REMINDER', {
        to: emailRecipientOf(user),
        // The opened notice goes once per slot and person; each countdown once per offset.
        about: reminderAbout(due),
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
          openedSlotName: due.openedSlotName,
          standing,
          contestUrl,
        },
      });
    }
    // Debug: a check repeated after a failure gets here again; each email newly queued is logged
    // once, at info, as email.send.queued.
    this.deps.logger?.debug({
      action: 'email.entryReminders.due',
      data: { contestId: contest.id, leagueId: league.id, sportEventId: sportEvent.id, hours: due.hours, recipients: recipients.length },
    }, 'Entry reminder due; recorded for each recipient');
  }

  /** The active members to remind, each once, with why they are told. */
  private async recipients(deps: EntryReminderDeps, due: DueReminder, league: League, entries: ContestEntry[]): Promise<Recipient[]> {
    const members = await activeLeagueMembers(this.deps, league.id);
    const owners = await this.deps.squadMemberships.findBySquads([...new Set(entries.map((entry) => entry.squadId))]);
    const ownersBySquad = new Map<string, string[]>();
    for (const owner of owners) {
      ownersBySquad.set(owner.squadId, [...(ownersBySquad.get(owner.squadId) ?? []), owner.userId]);
    }
    const ownersOf = (entry: ContestEntry): string[] => ownersBySquad.get(entry.squadId) ?? [];

    switch (due.contest.contestType) {
      case ContestType.RANDOM_DRAW: {
        if (!due.entriesOpen) return [];
        const joined = new Set(entries.flatMap(ownersOf));
        return members
          .filter((user) => !joined.has(user.id))
          .map((user) => ({ user, standing: { kind: EntryReminderKind.NOT_JOINED } }));
      }
      case ContestType.SQUARES: {
        if (!due.entriesOpen) return [];
        const boxes = await this.deps.squares.findSquares(due.contest.id);
        // A full grid has nothing left to claim.
        if (boxes.length >= SQUARES_GRID_SIZE * SQUARES_GRID_SIZE) return [];
        const boxEntryIds = new Set(boxes.map((box) => box.contestEntryId));
        const holding = new Set(entries.filter((entry) => boxEntryIds.has(entry.id)).flatMap(ownersOf));
        return members
          .filter((user) => !holding.has(user.id))
          .map((user) => ({ user, standing: { kind: EntryReminderKind.NO_BOX } }));
      }
      case ContestType.TIERED:
      case ContestType.BUDGET_PICK:
      case ContestType.PICK_EM:
      case ContestType.BRACKET:
      case ContestType.SURVIVOR:
      case ContestType.CLUTCH_CARD:
        return this.pickingRecipients(deps, due, members, entries, ownersOf);
    }
  }

  /**
   * In a format whose members pick: everyone while entries are open, else the owners of entries
   * still in play, less anyone with a submitted entry for the event.
   */
  private async pickingRecipients(
    deps: EntryReminderDeps,
    due: DueReminder,
    members: User[],
    entries: ContestEntry[],
    ownersOf: (entry: ContestEntry) => string[],
  ): Promise<Recipient[]> {
    const out = due.contest.contestType === ContestType.SURVIVOR
      ? await this.survivorEntriesOut(deps, due, entries)
      : new Set<string>();
    const submitted = new Set<string>();
    const drafts = new Map<string, ContestEntry[]>();
    for (const entry of entries.filter((candidate) => !out.has(candidate.id))) {
      const isSubmitted = contestEntrySlotStatus(entry, due.entrySlotId) === ContestEntryStatus.SUBMITTED;
      for (const userId of ownersOf(entry)) {
        if (isSubmitted) submitted.add(userId);
        else drafts.set(userId, [...(drafts.get(userId) ?? []), entry]);
      }
    }

    const told = members
      .filter((user) => !submitted.has(user.id))
      .filter((user) => due.entriesOpen || drafts.has(user.id));
    const progress = await this.draftProgress(deps, due, told.flatMap((user) => {
      const own = drafts.get(user.id) ?? [];
      return own.length === 1 ? own : [];
    }));
    return told.map((user): Recipient => {
      const own = drafts.get(user.id) ?? [];
      if (own.length === 0) return { user, standing: { kind: EntryReminderKind.NOT_ENTERED } };
      // `own` holds at least one draft here.
      const [onlyDraft] = own;
      const only = own.length === 1 ? progress.get(onlyDraft.id) : undefined;
      return {
        user,
        standing: { kind: EntryReminderKind.DRAFT, drafts: own.length, ...(only !== undefined && { progress: only }) },
      };
    });
  }

  /**
   * The survivor entries already out: their last life lost (#1754) to a loss, a tie, a week started
   * with no pick, or no team left. An entry that lost a life it stays in with is still reminded.
   */
  private async survivorEntriesOut(deps: EntryReminderDeps, due: DueReminder, entries: ContestEntry[]): Promise<Set<string>> {
    const weeks = await loadSurvivorWeeks(deps, due.contest, due.now);
    const predictions = await this.deps.predictions.findByEntriesAndEvents(entries.map((entry) => entry.id), due.contest.sportEventIds);
    const picksByEntry = survivorPicksByEntry(predictions, weeks);
    const lives = survivorLivesOf(due.rules);
    return new Set(entries
      .filter((entry) => survivorRun(survivorWeeksOf(entry, weeks, picksByEntry.get(entry.id) ?? new Map<string, SurvivorSeasonPick>()), lives).eliminatedAt !== null)
      .map((entry) => entry.id));
  }

  /**
   * How far along each draft is for the event, by entry, where the format counts picks: a
   * roster's picks of its size, or a pick'em week's or a bracket's picks of its games. A survivor
   * week is one pick, so it has none.
   */
  private async draftProgress(deps: EntryReminderDeps, due: DueReminder, drafts: ContestEntry[]): Promise<Map<string, DraftProgress>> {
    const { rules, sportEvent } = due;
    if (drafts.length === 0 || rules === undefined) return new Map();
    const ids = drafts.map((entry) => entry.id);
    let made: Map<string, number>;
    let of: number;
    switch (rules.contestType) {
      case ContestType.TIERED:
      case ContestType.CLUTCH_CARD:
      case ContestType.BUDGET_PICK: {
        const picks = await this.deps.picks.findByEntriesWithParticipant(ids, { sportEventId: sportEvent.id });
        made = countBy(picks.map((pick) => pick.entryId));
        // A tiered roster is a pick per tier of the set it picks from (#2044, #2030).
        of = rules.contestType === ContestType.BUDGET_PICK
          ? rules.rosterSize
          : getTieredRosterSize((await deps.tiers.getEffectiveTiersForSportEvent(sportEvent.id, contestSetChoice(rules.contestType, due.coverage.slotDefinitionIds))).length, rules.picksPerTier);
        break;
      }
      case ContestType.PICK_EM:
      case ContestType.BRACKET: {
        const allGames = await deps.matches.findBySportEvent(sportEvent.id);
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
 * to pick, and the end of the quiet hours for one opened less than 6 hours ago.
 */
function checkAgainAt(contest: Contest, now: Date): Date | null | undefined {
  if (contest.status !== ContestStatus.OPEN && contest.status !== ContestStatus.ACTIVE) return null;
  if (contest.drawnAt !== undefined) return null;
  if (contest.openedAt === undefined) return undefined;
  const quietUntil = contest.openedAt.getTime() + AFTER_OPENED_QUIET_MS;
  return now.getTime() < quietUntil ? new Date(quietUntil) : undefined;
}

/**
 * The covered slot of a contest picked slot by slot whose opened notice is due (18.C): the open
 * window that closes soonest (`slotPickWindow`: its matchups known, its picks not yet closed), once
 * some covered slot's picks have closed. Before then the "New contest open" email has told everyone
 * of the first slot. Only the soonest is told, so a season whose games are all known from the start
 * (a regular season) sends each week's notice as the week before it closes, not every week at once.
 */
function openedWindow(
  contest: Contest,
  cutoff: ContestCutoff,
  eventsById: ReadonlyMap<string, SportEvent>,
  games: readonly SportEventRoundMatch[],
  now: Date,
): { slot: ContestCoveredSlot; closesAt: Date } | null {
  if (!picksSlotBySlot(contest)) return null;
  const windows = contest.coveredSlots.map((slot) => {
    const sportEvent = slot.sportEventId === null ? undefined : eventsById.get(slot.sportEventId);
    const ofEvent = sportEvent === undefined ? [] : games.filter((game) => game.sportEventId === sportEvent.id);
    return { slot, window: slotPickWindow(contest, cutoff, slot, sportEvent, ofEvent, now, PickWindowScope.SLOT) };
  });
  if (!windows.some(({ window }) => window.hasClosed)) return null;
  const open = windows.flatMap(({ slot, window }) => (window.isOpen && window.closesAt !== null ? [{ slot, closesAt: window.closesAt }] : []));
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
