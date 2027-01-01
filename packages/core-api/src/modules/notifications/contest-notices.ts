/**
 * The emails a contest's own milestones send (#845): "New contest open" (catalog row D1) when the
 * commissioner opens it, "Contest is live, good luck" (E1) when it goes live at its cutoff, and
 * "Final results" (F1, with F3 for its winners) when it settles. All three go to every active
 * member of the contest's league, and to no other league. A contest that ends with no scores
 * (F2) tells only its commissioners and the members with an entry, and so does an event on it
 * being moved or cancelled (C6, C7).
 *
 * Each email is queued once per person: its outbox idempotency key is the contest (and for E1
 * the event) and the person, so a retried call finds it recorded and skips. E1 and F1 (#1387)
 * and the event changes (#1458) are built by background jobs, so their failures throw for the
 * job to retry; D1 is built in the request, and logs its own.
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { ContestConfigurationRepository, ContestEntryRepository, ContestRepository, EmailTemplateDefinitionReader, EntryOfSquad, LeagueRepository, SquadMembershipRepository, UserRepository, SportEventNotice, SportEventRepository } from '@poolmaster/shared/db';
import type { EventGamesReads } from '../events/event-games-reader';
import {
  EmailSubjectKind,
  emailDay,
  formatPersonName,
  EmailMessageStatus,
  PARTICIPANT_SCORING_DEFINITIONS,
  SportEventStatus,
  type BackgroundJobRequest,
  type ContestRow,
  type ContestWithCoverage,
  type ContestSummarySettings,
  type ContestWithDraw,
  type League,
  type SportEvent,
  type User,
  ContestEventChangeKind,
  ACTIVE_LEAGUE_CONTEST_STATUSES,
  PickWindowScope,
  startingSlotOf,
  type ContestReach,
  type SportEventWithRoundCount,
  ContestResultsKind,
} from '@poolmaster/shared/domain';
import { easternDateOf } from './overnight-day';
import type { EmailSubjectByTemplate } from '../email/email-subjects';
import { eventNameLabel, slotLabel } from '@poolmaster/shared/display-strings';
import { contestPickWindows } from '../contests/entry-window';
import type { ContestLocksMoved, SlotTiebreakerGameChange } from '../domain-events/domain-event';
import type { ContestFinalStandings } from '../contests/final-standings';
import {
  emailRecipientOf,
  buildContestUrl,
  buildEmailContestFormat,
  buildEmailEventHeader,
  buildEntryUrl,
  type ContestEmailEvent,
  type ContestEventChange,
  type ContestResultsOutcome,
  type EmailSendInput,
  type EmailService,
  type StandingsLine,
  type SystemEmailTemplateKey,
} from '../email';
import { contestClosesAt, describeEventFormat, shareSummaryReads, summarizeContest, type ContestSummaryDeps } from './contest-summary';
import { activeLeagueMembers } from './league-members';
import {
  contestEventChangedEmailsJob,
  lockMovedEmailsJob,
  tiebreakerGameChangedEmailsJob,
  type LockMovedWindow,
} from './contest-email-job-requests';
import type { JobRequests } from '../background-jobs/background-job-queue';
import { leaderCount } from './live-standings';
import { errorMessage } from '../../core/error-message';

export interface ContestNoticeDeps extends ContestSummaryDeps {
  /** How many places the results email shows (#4441). */
  emailTemplateDefinitions: Pick<EmailTemplateDefinitionReader, 'definitionOf'>;
  sportEvents: Pick<SportEventRepository, 'findContestEvents' | 'findRowById' | 'findRowsByIds' | 'findNames'>;
  /** How many games an event has, for the email that says how it plays, and the lock of the Game a squares contest closes at. */
  eventGames: Pick<EventGamesReads, 'gameCounts' | 'gameLocks'>;
  /** A contest's rules, and several contests' in one read: a moved lock reads those of every contest on the event (#3440). */
  configurations: Pick<ContestConfigurationRepository, 'findRulesByContests'> & ContestSummaryDeps['configurations'];
  contests: Pick<ContestRepository, 'findWithDrawById' | 'findBySportEvent' | 'findCoveringEvent'>;
  leagues: Pick<LeagueRepository, 'findById'>;
  entries: Pick<ContestEntryRepository, 'findEntrants' | 'findEntrantsOfSlot' | 'findWithTiebreakerGuessOnSlot'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findBySquads'>;
  /** The league's people an email goes to: all of them, its commissioners and entrants, or some of its members. */
  users: Pick<UserRepository, 'findActiveByLeague' | 'findActiveCommissioners' | 'findActiveCommissionersAnd' | 'findActiveMembersAmong'>;
  email: Pick<EmailService, 'sendMany'>;
  /** Where an event change queues each contest's email job (#1458); `sportEventChangedJobs` throws without it. */
  jobs?: JobRequests;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
  /** The clock that says whether an event's picks are still open; the real one by default. */
  now: Clock;
}

/** The contest-opened seam ContestManagementService calls. */
export interface ContestOpenedNotice {
  contestOpened(contestId: string, opening: OpeningFacts): Promise<void>;
}

/** What the opening has read of its contest to judge it (#3993), so its email reads neither again. */
export interface OpeningFacts {
  settings: ContestSummarySettings;
  /** How many of the field each tier holds, by event, in the set a contest that picks by tier picks from; empty for another type. */
  tierSizes: ReadonlyMap<string, readonly number[]>;
}

function toEmailEvent(sportEvent: SportEvent): ContestEmailEvent {
  return { name: eventNameLabel(sportEvent), startsAt: sportEvent.startDate };
}

/** What happened to an event, as EventLifecycleService and SportEventService report it. */
export type SportEventChange =
  | { kind: typeof ContestEventChangeKind.RESCHEDULED }
  | { kind: typeof ContestEventChangeKind.CANCELLED };

/**
 * An event change as its job tells it, read when the job runs (#3039): a move by the job that
 * tells it, which keys its email, and a replaced tiebreaker game with that game's start, null
 * while it has none.
 */
export type ToldSportEventChange =
  | { kind: typeof ContestEventChangeKind.RESCHEDULED; jobId: string }
  | { kind: typeof ContestEventChangeKind.CANCELLED }
  | { kind: typeof ContestEventChangeKind.TIEBREAKER_GAME_CHANGED; seasonSlotId: string; tiebreakerGameId: string; gameStartsAt: Date | null }
  | ToldLockMove;

/**
 * A moved lock as its job tells it (#3440): the lock the window closes at when the job ran, the
 * window (a slot's named as the contest names it), and whether the contest still takes entries,
 * which decides who hears it.
 */
export interface ToldLockMove {
  kind: typeof ContestEventChangeKind.LOCK_MOVED;
  jobId: string;
  entriesCloseAt: Date;
  window: { scope: typeof PickWindowScope.CONTEST } | { scope: typeof PickWindowScope.SLOT; contestSeasonSlotId: string; slotName: string };
  entriesOpen: boolean;
}

/** The event-changed seam EventLifecycleService calls. */
export interface SportEventChangedNotice {
  /**
   * C6's job for each contest the change tells, for the caller to write with the change itself
   * (#1464): a postponement or a moved start that fails, or loses a race, queues nothing, and
   * one that lands always has its jobs.
   */
  sportEventChangedJobs(sportEventId: string, change: SportEventChange): Promise<BackgroundJobRequest[]>;
  /**
   * The change email's job for each open or live contest on the event covering a slot whose
   * tiebreaker game was replaced (#2016), one per contest and slot, for the caller to write with
   * the replacement.
   */
  tiebreakerGamesChangedJobs(sportEventId: string, slots: readonly SlotTiebreakerGameChange[]): Promise<BackgroundJobRequest[]>;
  /**
   * The lock-moved email's job for each pick window of an open or live contest on the event whose
   * closing time the moved locks changed (#3440), for the lock writer to write with the locks.
   */
  lockMovedJobs(moved: ContestLocksMoved): Promise<BackgroundJobRequest[]>;
  /**
   * The contests the lock-moved email would tell of the moved locks, and their leagues (#3080): the
   * contests `lockMovedJobs` queues a job for, counted, so a root admin's lock move answers its
   * reach before it is taken from the very rule its notice follows.
   */
  lockMovedReach(moved: ContestLocksMoved): Promise<ContestReach>;
}

/** Only an open or live contest hears about its events: a finished one is done, and a draft one's commissioners aren't told. */
const TOLD_OF_EVENT_CHANGES = ACTIVE_LEAGUE_CONTEST_STATUSES;

/**
 * What a contest's event-changed email is about (#2418): a move told by its job, at the start the
 * email tells (the event's as the job reads it, which the events sync compares with its start,
 * #1735), a cancellation at its start, or a slot's new tiebreaker game.
 */
function eventChangeSubject(
  contestId: string,
  sportEvent: Pick<SportEvent, 'id' | 'startDate'>,
  change: ToldSportEventChange,
): EmailSubjectByTemplate['CONTEST_EVENT_CHANGED'] {
  switch (change.kind) {
    case ContestEventChangeKind.RESCHEDULED:
      return { kind: EmailSubjectKind.CONTEST_EVENT_RESCHEDULED, contestId, sportEventId: sportEvent.id, backgroundJobId: change.jobId, startsAt: sportEvent.startDate };
    case ContestEventChangeKind.CANCELLED:
      return { kind: EmailSubjectKind.CONTEST_EVENT_START, contestId, sportEventId: sportEvent.id, startsAt: sportEvent.startDate };
    case ContestEventChangeKind.TIEBREAKER_GAME_CHANGED:
      return { kind: EmailSubjectKind.CONTEST_TIEBREAKER_GAME, contestId, seasonSlotId: change.seasonSlotId, sportEventRoundMatchGameId: change.tiebreakerGameId };
    case ContestEventChangeKind.LOCK_MOVED:
      return { kind: EmailSubjectKind.CONTEST_LOCK_MOVED, contestId, sportEventId: sportEvent.id, backgroundJobId: change.jobId, locksAt: change.entriesCloseAt };
  }
}

export class ContestNotices implements ContestOpenedNotice, SportEventChangedNotice {
  constructor(private readonly deps: ContestNoticeDeps) {}

  /** D1: tells every active member the contest is open, with its rules and when picks close. */
  async contestOpened(contestId: string, opening: OpeningFacts): Promise<void> {
    const contest = await this.deps.contests.findWithDrawById(contestId);
    if (!contest) return;
    const [league, summary] = await Promise.all([
      this.deps.leagues.findById(contest.leagueId),
      summarizeContest({
        ...this.deps,
        configurations: { findSummarySettingsByContest: () => Promise.resolve(opening.settings) },
        tiers: {
          countTiersOfSet: (sportEventId) => Promise.resolve(opening.tierSizes.get(sportEventId)?.length ?? 0),
          salaryCaps: (sportEventIds, choice) => this.deps.tiers.salaryCaps(sportEventIds, choice),
        },
      }, contest),
    ]);
    if (!league || !summary) {
      this.skipped('email.contestOpened.skipped', contest, 'Skipped the new contest email because its league, rules or events are gone');
      return;
    }
    const closesAt = await contestClosesAt(this.deps, summary);
    const contestUrl = buildContestUrl(this.deps.appBaseUrl, league.leagueCode, contest.id);
    await this.sendEach('CONTEST_OPENED', contest, league, await activeLeagueMembers(this.deps.users, league.id), (user) => ({
      to: emailRecipientOf(user),
      about: { kind: EmailSubjectKind.CONTEST, contestId: contest.id },
      league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
      data: {
        userName: formatPersonName(user),
        leagueName: league.name,
        contestName: contest.name,
        event: buildEmailEventHeader(this.deps.appBaseUrl, summary.firstEvent, summary.firstEvent.sportLeagueName),
        events: summary.sportEvents.map(toEmailEvent),
        format: buildEmailContestFormat(this.deps.appBaseUrl, contest.contestType),
        rules: summary.rules(user.locale),
        entriesPerMember: summary.entriesPerMember(user.locale),
        closesAt,
        contestUrl,
      },
    }));
  }

  /**
   * E1: wishes every active member good luck as the contest goes live for `sportEvent`, with the
   * event, the rules and how many entries are in. No entry list: the leaderboard has it. A
   * failure to queue throws, for its job to retry. Answers how many it queued (#1861).
   */
  async contestStarted(contest: ContestWithDraw, sportEvent: SportEventWithRoundCount): Promise<number> {
    const shared = shareSummaryReads(this.deps, [sportEvent]);
    // A contest goes live as its first covered slot starts (#2016): its entries are those that
    // submitted that slot, the one entry slot of a contest picked once.
    const entrySlotId = startingSlotOf(contest)?.contestSeasonSlotId;
    const [league, summary, submitted] = await Promise.all([
      this.deps.leagues.findById(contest.leagueId),
      summarizeContest(shared, contest),
      entrySlotId === undefined ? [] : this.deps.entries.findEntrantsOfSlot(entrySlotId),
    ]);
    if (!league || !summary) {
      this.skipped('email.contestStarted.skipped', contest, 'Skipped the contest is live email because its league, rules or events are gone');
      return 0;
    }
    const entrants = await this.ownersOf(submitted);
    const eventFormat = await describeEventFormat(this.deps, sportEvent);
    const leaderboardUrl = buildContestUrl(this.deps.appBaseUrl, league.leagueCode, contest.id);
    return this.queueEach('CONTEST_STARTED_SUMMARY', await activeLeagueMembers(this.deps.users, league.id), (user) => ({
      to: emailRecipientOf(user),
      about: { kind: EmailSubjectKind.CONTEST_EVENT, contestId: contest.id, sportEventId: sportEvent.id },
      league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
      refs: { contestId: contest.id },
      data: {
        userName: formatPersonName(user),
        leagueName: league.name,
        contestName: contest.name,
        // A season contest's events are all in one sport league, the first event's.
        event: buildEmailEventHeader(this.deps.appBaseUrl, sportEvent, sportEvent.sportLeagueName),
        format: buildEmailContestFormat(this.deps.appBaseUrl, contest.contestType),
        ...(eventFormat !== null && { eventFormat: eventFormat(user.locale) }),
        rules: summary.rules(user.locale),
        entryCount: submitted.length,
        hasEntry: entrants.has(user.id),
        leaderboardUrl,
      },
    }));
  }

  /**
   * F1, with F3 folded in: tells every active member who won, the final top 10 and where their
   * own entries finished, and congratulates the owners of the winning entries. F2 instead, to the
   * commissioners and the members with an entry, when the contest ended with no scores. A
   * failure to queue throws, for its job to retry. Answers how many it queued (#1861).
   */
  async contestSettled(contest: ContestWithCoverage, final: ContestFinalStandings): Promise<number> {
    const league = await this.deps.leagues.findById(contest.leagueId);
    if (!league) {
      this.skipped('email.contestSettled.skipped', contest, 'Skipped the final results email because its league is gone');
      return 0;
    }
    const leaderboardUrl = buildContestUrl(this.deps.appBaseUrl, league.leagueCode, contest.id);
    const resultsFor = (user: User, outcome: ContestResultsOutcome): EmailSendInput<'CONTEST_RESULTS'> => ({
      to: emailRecipientOf(user),
      about: { kind: EmailSubjectKind.CONTEST, contestId: contest.id },
      league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
      data: { userName: formatPersonName(user), leagueName: league.name, contestName: contest.name, outcome, leaderboardUrl },
    });

    if (final.entries.length === 0) {
      const [sportEvents, recipients] = await Promise.all([
        this.deps.sportEvents.findRowsByIds(contest.sportEventIds),
        this.commissionersAndEntrants(contest),
      ]);
      const allCancelled = sportEvents.length > 0 && sportEvents.every((sportEvent) => sportEvent.status === SportEventStatus.CANCELLED);
      // Only an email that says its events were cancelled names them.
      const cancelled = allCancelled ? await this.deps.sportEvents.findNames(contest.sportEventIds) : [];
      const outcome: ContestResultsOutcome = {
        kind: ContestResultsKind.NO_SCORES,
        cancelledEvents: cancelled.map((sportEvent) => eventNameLabel(sportEvent)),
      };
      return this.queueEach('CONTEST_RESULTS', recipients, (user) => resultsFor(user, outcome));
    }

    const format = final.scoringDefinitionId === null ? String : PARTICIPANT_SCORING_DEFINITIONS[final.scoringDefinitionId].format;
    const squadsByOwner = new Map<string, Set<string>>();
    const [members, owners] = await Promise.all([
      activeLeagueMembers(this.deps.users, league.id),
      this.deps.squadMemberships.findBySquads([...new Set(final.entries.map((entry) => entry.squadId))]),
    ]);
    for (const owner of owners) {
      squadsByOwner.set(owner.userId, (squadsByOwner.get(owner.userId) ?? new Set<string>()).add(owner.squadId));
    }
    const leaders = leaderCount(final.entries, this.deps.emailTemplateDefinitions.definitionOf('CONTEST_RESULTS'));
    const entryUrlOf = (entryId: string): string => buildEntryUrl(this.deps.appBaseUrl, league.leagueCode, contest.id, entryId);
    const winners = final.entries.filter((entry) => entry.position === 1);
    return this.queueEach('CONTEST_RESULTS', members, (user) => {
      const squadIds = squadsByOwner.get(user.id) ?? new Set<string>();
      const lines = final.entries.map((entry): StandingsLine => ({
        place: entry.displayPosition,
        entryName: entry.entryName,
        score: entry.score === null ? null : format(entry.score),
        movement: null,
        isYours: squadIds.has(entry.squadId),
        ...(squadIds.has(entry.squadId) && { entryUrl: entryUrlOf(entry.entryId) }),
      }));
      return resultsFor(user, {
        kind: ContestResultsKind.SCORED,
        winners: winners.map((entry) => ({ entryName: entry.entryName, squadName: entry.squadName })),
        top: lines.slice(0, leaders),
        yours: lines.slice(leaders).filter((line) => line.isYours),
        entryCount: lines.length,
        yourWins: winners
          .filter((entry) => squadIds.has(entry.squadId))
          .map((entry) => ({ entryName: entry.entryName, squadName: entry.squadName, entryUrl: entryUrlOf(entry.entryId) })),
      });
    });
  }

  /**
   * C6 and C7: which contests hear that their event was moved or cancelled, each told
   * by a job of its own (#1458), all written in one insert. An event can be on hundreds of
   * contests across as many leagues, so no email is built here: the request that changed the
   * event pays for one read of its contests and one write, however many there are.
   *
   * Each open or live contest on the event is told; a draft contest's commissioners are not. A
   * cancellation that leaves a contest no event to play (its only one, or the last not already
   * cancelled) ends it, and its no-scores result (F2) says so instead, so it gets no job. That is
   * decided here, before settlement finishes those contests. A failure throws for the caller.
   */
  async sportEventChangedJobs(sportEventId: string, change: SportEventChange): Promise<BackgroundJobRequest[]> {
    const jobs = this.requireJobs();
    const onEvent = await this.deps.contests.findCoveringEvent(sportEventId, TOLD_OF_EVENT_CHANGES);
    const contests = change.kind === ContestEventChangeKind.CANCELLED
      ? await this.stillToPlay(onEvent, sportEventId)
      : onEvent;
    return contests.map((contest) => contestEventChangedEmailsJob(jobs, contest.id, sportEventId, change));
  }

  /**
   * The emails to queue when a slot's tiebreaker game changes: one job for each open or live
   * contest on the event that covers the slot.
   */
  async tiebreakerGamesChangedJobs(sportEventId: string, slots: readonly SlotTiebreakerGameChange[]): Promise<BackgroundJobRequest[]> {
    const jobs = this.requireJobs();
    const contests = await this.deps.contests.findCoveringEvent(sportEventId, TOLD_OF_EVENT_CHANGES);
    return contests.flatMap((contest) => slots
      .filter((slot) => contest.coveredSlots.some((covered) => covered.seasonSlotId === slot.seasonSlotId))
      .map((slot) => tiebreakerGameChangedEmailsJob(jobs, contest.id, sportEventId, slot)));
  }

  /**
   * The lock-moved email's jobs (#3440): one read of the event's open and live contests, and one of
   * their rules, however many. Each contest's pick windows on the event are worked out
   * twice from the same rows, once at the locks the write replaced and once at the locks it wrote, so
   * the answer is the same whether the contest read sees the write or not. A window is told when it
   * had a closing time, it moved, and the new one is still ahead. A lock set for the first time, a
   * later slot's move that leaves a contest's earliest lock alone, and a Game's move that is no
   * squares grid's Game tell no one.
   * Don't use for: showing how many a move would tell. Use `lockMovedReach`.
   */
  async lockMovedJobs(moved: ContestLocksMoved): Promise<BackgroundJobRequest[]> {
    const jobs = this.requireJobs();
    return (await this.lockMovedWindows(moved)).map(({ contest, window }) => lockMovedEmailsJob(jobs, contest.id, moved.sportEventId, window));
  }

  /**
   * How many contests and leagues a moved lock's email would reach, for the root admin to see
   * before confirming the move. Queues nothing.
   * Don't use for: sending the email. Use `lockMovedJobs`.
   */
  async lockMovedReach(moved: ContestLocksMoved): Promise<ContestReach> {
    const told = (await this.lockMovedWindows(moved)).map(({ contest }) => contest);
    return { contests: new Set(told.map((contest) => contest.id)).size, leagues: new Set(told.map((contest) => contest.leagueId)).size };
  }

  /** The one rule of who the lock-moved email tells: each pick window, of each open or live contest on the event, whose close the moved locks change. */
  private async lockMovedWindows(moved: ContestLocksMoved): Promise<Array<{ contest: ContestRow; window: LockMovedWindow }>> {
    const [contests, sportEvent] = await Promise.all([
      this.deps.contests.findBySportEvent(moved.sportEventId, TOLD_OF_EVENT_CHANGES),
      this.deps.sportEvents.findRowById(moved.sportEventId),
    ]);
    if (contests.length === 0 || sportEvent === null) return [];
    // Every contest's rules, in one read: `contestCutoff` decides from them where each window closes.
    const rulesOf = await this.deps.configurations.findRulesByContests(contests.map((contest) => contest.id));
    const now = this.deps.now();
    const slotLocks = new Map(moved.slotLocks.map((lock) => [lock.seasonSlotId, lock]));
    const atLocks = (contest: ContestWithDraw, which: 'previousLocksAt' | 'locksAt') => contestPickWindows(
      {
        ...contest,
        coveredSlots: contest.coveredSlots.map((slot) => {
          const lock = slotLocks.get(slot.seasonSlotId);
          return lock === undefined ? slot : { ...slot, locksAt: lock[which] };
        }),
      },
      rulesOf.get(contest.id),
      [sportEvent],
      moved.gameLocks.map((lock) => ({ id: lock.gameId, sportEventId: moved.sportEventId, locksAt: lock[which] })),
    );
    return contests.flatMap((contest) => {
      const before = atLocks(contest, 'previousLocksAt');
      return atLocks(contest, 'locksAt').flatMap((after, index) => {
        const was = before[index]?.window.startDate ?? null;
        const is = after.window.startDate;
        if (was === null || is === null || was.getTime() === is.getTime() || is <= now) return [];
        const window: LockMovedWindow = after.contestSeasonSlotId === null
          ? { scope: PickWindowScope.CONTEST }
          : { scope: PickWindowScope.SLOT, contestSeasonSlotId: after.contestSeasonSlotId };
        return [{ contest, window }];
      });
    });
  }

  private requireJobs(): JobRequests {
    const { jobs } = this.deps;
    if (!jobs) throw new Error('A background job queue is required to tell contests their event changed');
    return jobs;
  }

  /**
   * C6 or C7 for one contest, from its job (#1458): its commissioners and the members with a
   * submitted entry, each once. `sportEvent` is the event as the job read it; `change` is the
   * job's, as it read it. The contest is told whatever its status now, since a cancellation's job may run after
   * settlement has finished a contest that goes on to other events. A replaced tiebreaker game
   * (#2016) is told only to the owners of the entries that guessed it on that slot. A failure to
   * queue throws, for its job to retry; the outbox key is the contest, the change and the person,
   * so a retry queues only what the failed try did not. Answers how many it queued (#1861).
   */
  async contestEventChanged(contest: ContestWithCoverage, sportEvent: SportEventNotice, change: ToldSportEventChange): Promise<number> {
    const [league, told] = await Promise.all([
      this.deps.leagues.findById(contest.leagueId),
      this.toldOfChange(contest, sportEvent, change),
    ]);
    if (!league || told === null) {
      this.skipped('email.sportEventChanged.skipped', contest, 'Skipped the event changed email because its league or covered slot is gone');
      return 0;
    }
    const event = buildEmailEventHeader(this.deps.appBaseUrl, sportEvent, sportEvent.sportLeagueName);
    const about = eventChangeSubject(contest.id, sportEvent, change);
    const contestUrl = buildContestUrl(this.deps.appBaseUrl, league.leagueCode, contest.id);
    return this.queueEach('CONTEST_EVENT_CHANGED', told.recipients, (user) => ({
      to: emailRecipientOf(user),
      about,
      league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
      data: { userName: formatPersonName(user), leagueName: league.name, contestName: contest.name, event, change: told.change, contestUrl },
    }));
  }

  /**
   * What a contest's change email says and who gets it: the commissioners and entrants for a moved
   * or cancelled event, the owners of the entries that guessed it for a replaced tiebreaker game,
   * and for a moved lock every active member while the contest takes entries, else its
   * commissioners and entrants.
   * Null when the contest no longer covers the slot the change names.
   */
  private async toldOfChange(
    contest: ContestWithCoverage,
    sportEvent: Pick<SportEventNotice, 'startDate'>,
    change: ToldSportEventChange,
  ): Promise<{ change: ContestEventChange; recipients: User[] } | null> {
    switch (change.kind) {
      case ContestEventChangeKind.CANCELLED:
      case ContestEventChangeKind.RESCHEDULED: {
        return {
          // A move tells only the start it moved to (#3039). A contest still taking picks on the
          // event hears its new closing time from the lock-moved email instead (#3440), so this one
          // never says when picks close.
          change: change.kind === ContestEventChangeKind.CANCELLED ? { kind: change.kind } : { kind: change.kind, newStart: sportEvent.startDate },
          recipients: await this.commissionersAndEntrants(contest),
        };
      }
      case ContestEventChangeKind.LOCK_MOVED: {
        // While the contest takes entries every active member may still enter, as the entry
        // reminders count them; later only its commissioners and the owners of its entries can act.
        return {
          change: { kind: change.kind, entriesCloseAt: change.entriesCloseAt, window: change.window },
          recipients: change.entriesOpen ? await activeLeagueMembers(this.deps.users, contest.leagueId) : await this.commissionersAndEntrants(contest),
        };
      }
      case ContestEventChangeKind.TIEBREAKER_GAME_CHANGED: {
        const slot = contest.coveredSlots.find((covered) => covered.seasonSlotId === change.seasonSlotId);
        if (slot === undefined) return null;
        const owners = await this.ownersOf(await this.deps.entries.findWithTiebreakerGuessOnSlot(slot.contestSeasonSlotId));
        return {
          change: { kind: change.kind, slotName: slotLabel(slot), gameStartsAt: change.gameStartsAt },
          recipients: await this.deps.users.findActiveMembersAmong(contest.leagueId, [...owners]),
        };
      }
    }
  }

  /**
   * "Results corrected", from its job (18.B): tells the league's commissioners the slot was
   * re-settled for the contest, each at most once per contest, slot and US Eastern day of `now`
   * (#3060, `about`): a feed correcting a slot again and again re-settles it each time, and tells
   * them once that day. A failure to queue throws, for its job to retry. Answers how many it queued.
   */
  async contestResultsCorrected(contest: ContestRow, slot: { seasonSlotId: string; name: string }, now: Date): Promise<number> {
    const [league, commissioners] = await Promise.all([
      this.deps.leagues.findById(contest.leagueId),
      this.deps.users.findActiveCommissioners(contest.leagueId),
    ]);
    if (!league) {
      this.skipped('email.contestResultsCorrected.skipped', contest, 'Skipped the results corrected email because its league is gone');
      return 0;
    }
    const leaderboardUrl = buildContestUrl(this.deps.appBaseUrl, league.leagueCode, contest.id);
    return this.queueEach('CONTEST_RESULTS_CORRECTED', commissioners, (user) => ({
      to: emailRecipientOf(user),
      about: { kind: EmailSubjectKind.CONTEST_RESETTLE, contestId: contest.id, seasonSlotId: slot.seasonSlotId, day: emailDay(easternDateOf(now)) },
      league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
      data: { userName: formatPersonName(user), leagueName: league.name, contestName: contest.name, slotName: slot.name, leaderboardUrl },
    }));
  }

  /** The contests with an event besides `sportEventId` that isn't cancelled, so they go on. */
  private async stillToPlay(contests: ContestWithCoverage[], sportEventId: string): Promise<ContestRow[]> {
    const others = [...new Set(contests.flatMap((contest) => contest.sportEventIds))].filter((id) => id !== sportEventId);
    const playable = new Set((await this.deps.sportEvents.findRowsByIds(others))
      .filter((other) => other.status !== SportEventStatus.CANCELLED)
      .map((other) => other.id));
    return contests.filter((contest) => contest.sportEventIds.some((id) => playable.has(id)));
  }

  /** The league's commissioners, and the people owning an entry submitted for any of the contest's events, as E1 counts entrants. */
  private async commissionersAndEntrants(contest: ContestRow): Promise<User[]> {
    const entrants = await this.ownersOf(await this.deps.entries.findEntrants(contest.id));
    return this.deps.users.findActiveCommissionersAnd(contest.leagueId, [...entrants]);
  }

  /** The people on the teams these entries belong to. */
  private async ownersOf(entries: readonly EntryOfSquad[]): Promise<Set<string>> {
    const owners = await this.deps.squadMemberships.findBySquads([...new Set(entries.map((entry) => entry.squadId))]);
    return new Set(owners.map((owner) => owner.userId));
  }

  /**
   * Queues the email to every recipient in one batch (#1173), a few queries however large the
   * league. Answers how many it newly queued to send (#1861): not one a retry finds already
   * written, nor one skipped for a suppressed or opted-out address.
   */
  private async queueEach<Key extends SystemEmailTemplateKey>(
    templateKey: Key,
    recipients: User[],
    inputFor: (user: User) => EmailSendInput<Key>,
  ): Promise<number> {
    if (recipients.length === 0) return 0;
    const states = await this.deps.email.sendMany(templateKey, recipients.map(inputFor));
    return states.filter((state) => state.created && state.status === EmailMessageStatus.QUEUED).length;
  }

  /**
   * `queueEach` from a request: a failure is logged and not thrown, since the contest has
   * already moved and the email must not undo it.
   */
  private async sendEach<Key extends SystemEmailTemplateKey>(
    templateKey: Key,
    contest: ContestRow,
    league: League,
    recipients: User[],
    inputFor: (user: User) => EmailSendInput<Key>,
  ): Promise<void> {
    try {
      await this.queueEach(templateKey, recipients, inputFor);
    } catch (error) {
      this.deps.logger?.error({
        action: 'email.contestNotice.failed',
        data: { templateKey, contestId: contest.id, leagueId: league.id, recipients: recipients.length, error: errorMessage(error) },
      }, 'Failed to queue a contest email');
    }
  }

  private skipped(action: string, contest: ContestRow, message: string): void {
    this.deps.logger?.warn({ action, data: { contestId: contest.id, leagueId: contest.leagueId } }, message);
  }
}
