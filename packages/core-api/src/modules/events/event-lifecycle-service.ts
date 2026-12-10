/**
 * EventLifecycleService — the one place a SportEvent's status changes and its
 * downstream side effects (contest activation, contest settlement) fire.
 * Extracted from IngestionPersistence per plans/124 §3.3 so an
 * admin-triggered transition (a later slice) and a provider-triggered one
 * produce byte-identical downstream behavior — there is exactly one code
 * path for "what happens when a sport event's status changes."
 *
 * Every transition is driven by an admin or the lifecycle scheduler; a provider moves a
 * synced event's dates, never its status (domain-model-concepts §1 *The sync owns events*). An
 * undeclared jump in SPORT_EVENT_STATUS_TRANSITIONS is a fault in its caller (a 500), as every
 * caller checks the table first. DRAFT → SCHEDULED is the release (#431): only
 * `SportEventService.releaseEvent`, after its readiness checks, may take it, and any other caller
 * doing so is a fault too.
 */

import type { FastifyBaseLogger } from 'fastify';
import type {
  ContestConfigurationRepository,
  ContestRepository,
  SlotStatusRepository,
  SportEventRoundMatchRepository,
  SportEventRepository,
} from '@poolmaster/shared/db';
import type { AutoReleaseCheck, BackgroundJobOutcome, Contest, SportEvent, SportEventRoundMatch } from '@poolmaster/shared/domain';
import {
  BackgroundJobType,
  ContestStatus,
  eventFeedRef,
  eventPlaysMatches,
  isRosterContestType,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  SeasonSlotStatus,
  ContestType,
  SportEventStatus,
  isDeclaredSportEventTransition,
  hasSportEventStarted,
  isSportEventStatusFinished,
} from '@poolmaster/shared/domain';
import { ContestCutoffKind, contestCutoff, cutoffTiming, hasGameMovedOn, isSlotFieldDecided, slotWaitsForFeedingGames, type EventTiming } from '../contests/entry-window';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { ContestLifecycle } from '../contests/contest-lifecycle';
import { settleContestJob, type SettleSlotContestsJobPayload } from '../contests/settle-slot-job-requests';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import { PermanentBackgroundJobError } from '../background-jobs/background-job-runner';
import { settleGameContestJob, type SettleGameContestJobPayload, type SettleGameContestsJobPayload } from '../contests/settle-game-job-requests';
import type { JobsForWrite } from '../background-jobs';
import type { ApiErrorCode } from '@poolmaster/shared/dto';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { activateEventContestsJob, CONTEST_STATUSES_AT_CUTOFF, CONTEST_STATUSES_STARTABLE, type EventContestsJobPayload } from './event-contests-job-requests';
import { DISCARD_BACKGROUND_JOB, RunAgainLater, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';

export interface FinishedSportEventSettlement {
  /** The contests a finished slot settles (18.A): every one covering it still to complete, squares aside. */
  contestIdsToSettleOnSlot(seasonSlotId: string): Promise<string[]>;
  /**
   * The squares contests a decided Game settles (#711, #2019, #2691), by id, none once it is no
   * longer decided; and whether the Game was cancelled (#2927).
   */
  squaresContestsToSettleOnGame(sportEventRoundMatchGameId: string): Promise<{ contestIds: string[]; gameCancelled: boolean }>;
  /** Settles one squares contest on its decided Game (#2691); answers whether it completed. */
  settleGameContest(input: { contestId: string; sportEventId: string; sportEventRoundMatchGameId: string; completedAt: Date }): Promise<boolean>;
}

/**
 * What a finished event's settle jobs need (#1946): both required, so a lifecycle built without
 * them fails to compile instead of settling nothing or telling nobody of a cancellation.
 */
export interface EventSettlementDeps {
  contestSettlement: FinishedSportEventSettlement;
  /** Where a finished slot's job queues one settle job per contest covering it (18.A). */
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll' | 'hasActiveJob'>;
  /** Where a finished slot's job reads whether the slot completed or was cancelled, as it runs (#3014). */
  slots: Pick<SlotStatusRepository, 'findBySportEvent'>;
}

/** Who drove the transition: an admin by hand, or the lifecycle scheduler. */
export type SportEventStatusTransitionActor =
  | { type: 'ROOT_ADMIN' }
  | { type: 'SYSTEM' };

export interface SportEventStatusTransitionInput {
  sportEventId: string;
  toStatus: SportEventStatus;
  actor: SportEventStatusTransitionActor;
  /**
   * Set only by the release action, which has checked the event is ready (#431), with the
   * automatic release check the release leaves as the event's latest: null for a root admin's
   * release by hand, written with the status (#2426).
   */
  release?: { autoReleaseCheck: AutoReleaseCheck | null };
  /**
   * The status the caller saw the event in. Set, the change applies only from it: the lifecycle
   * scheduler that saw an event in progress does not complete it a second time after an admin or
   * another server task already has (#1159).
   */
  fromStatus?: SportEventStatus;
}

export interface SportEventStatusTransitionResult {
  sportEvent: SportEvent;
  fromStatus: SportEventStatus;
  toStatus: SportEventStatus;
}

export class EventLifecycleError extends Error {
  constructor(
    message: string,
    readonly code: ApiErrorCode,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'EventLifecycleError';
  }
}

/**
 * The contest side of an event transition (#247): which contests start. Before #247 this was a
 * raw PrismaClient; contests are slice 3's cluster and now have ports. Each contest moves through
 * `ContestLifecycle`, whose handlers write its "Contest is live" or reopen email with the move
 * (#1387, #1949).
 */
export interface EventLifecycleContestDeps {
  contests: ContestRepository;
  /** A squares contest's rules and games: it goes live at its game's kickoff, not the event's start (#711). */
  configurations: Pick<ContestConfigurationRepository, 'findByContests'>;
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent'>;
  /** Where a draft field contest that can never open is raised (#2015). */
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfEvent'>;
  /** Where the go-live job queues itself again at the next contest's cutoff (#2927). */
  goLiveJobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
}

/** A contest starts from OPEN; any other status is left where it is. */
const STARTABLE: readonly ContestStatus[] = CONTEST_STATUSES_STARTABLE;
/** The contests read at a cutoff (`CONTEST_STATUSES_AT_CUTOFF`): the lifecycle sweep finds events by the same list. */
const AT_CUTOFF: readonly ContestStatus[] = CONTEST_STATUSES_AT_CUTOFF;
/** A live contest is the only kind a later cutoff takes back to OPEN (#1792, #2015). */
const REOPENABLE: readonly ContestStatus[] = [ContestStatus.ACTIVE];

/** The live contests a later cutoff takes back to OPEN, by the start (epoch ms) each reopens to. */
type ReopenPlan = ReadonlyMap<number, readonly string[]>;

/** How soon a settle job that found a contest not live, and no go-live job for it, looks again (#2927). */
const GO_LIVE_RECHECK_MS = 60 * 1000;
/** How long after its slot or Game finished a settle job waits for its contests to go live before it gives up (#2927). */
const GO_LIVE_WAIT_MS = 24 * 60 * 60 * 1000;

/** The statuses an event's contests may go live in: under way, done, or scheduled with a slot under way (#2013). */
const ACTIVATABLE_EVENT_STATUSES: readonly SportEventStatus[] = [SportEventStatus.SCHEDULED, SportEventStatus.IN_PROGRESS, SportEventStatus.COMPLETED];


/**
 * The one writer of `SportEvent.status`; every caller passes its actor, never its own copy of a
 * transition.
 */
export class EventLifecycleService {
  /** The one writer of a contest's status (#1949), over this service's contests and handler map. */
  private readonly contestLifecycle: ContestLifecycle;

  constructor(
    private readonly contestDeps: EventLifecycleContestDeps,
    private readonly sportEvents: SportEventRepository,
    /** What follows a status change or a moved start: the jobs each writes with its change (#1946). */
    private readonly domainEvents: Pick<DomainEvents, 'collect' | 'collectEach'>,
    private readonly settlement: EventSettlementDeps,
    private readonly logger?: FastifyBaseLogger,
  ) {
    this.contestLifecycle = new ContestLifecycle(contestDeps.contests, domainEvents);
  }

  async applySportEventStatusTransition(
    input: SportEventStatusTransitionInput,
  ): Promise<SportEventStatusTransitionResult> {
    const before = await this.sportEvents.findById(input.sportEventId);
    if (!before) {
      throw new EventLifecycleError(`Sport event ${input.sportEventId} not found`, 'SPORT_EVENT_NOT_FOUND', 404);
    }
    const fromStatus = before.status;
    if (input.fromStatus !== undefined && input.fromStatus !== fromStatus) {
      this.logger?.info(
        { sportEventId: input.sportEventId, expectedStatus: input.fromStatus, status: fromStatus, toStatus: input.toStatus },
        'Skipped a sport event status change because the event had already moved on',
      );
      return { sportEvent: before, fromStatus, toStatus: input.toStatus };
    }
    // Lifecycle invariants, not refusals: every caller moves only along a declared transition
    // (the slot follower checks first and skips drafts) and only the release moves a draft, so
    // breaking either is a fault in the caller (a 500).
    if (fromStatus !== input.toStatus && !isDeclaredSportEventTransition(fromStatus, input.toStatus)) {
      throw new Error(`Sport event ${input.sportEventId} cannot transition from ${fromStatus} to ${input.toStatus}`);
    }
    const isRelease = fromStatus === SportEventStatus.DRAFT && input.toStatus === SportEventStatus.SCHEDULED;
    if (isRelease && !input.release) {
      throw new Error(`Sport event ${input.sportEventId} is a draft: only the release moves it to SCHEDULED.`);
    }

    const now = new Date();
    const endDate = input.toStatus === SportEventStatus.COMPLETED && !before.endDate ? now : undefined;
    // What follows the change (the contests going live, the cancellation notices, the boards' rebuild) is
    // written with the status (#1946), so a change that fails or loses a race queues nothing and
    // one that lands always has its jobs.
    const followUps = await this.domainEvents.collect({
      type: DomainEventType.SPORT_EVENT_STATUS_CHANGED,
      sportEvent: { id: before.id, sportLeagueId: before.sportLeagueId, startDate: before.startDate },
      from: fromStatus,
      to: input.toStatus,
    });
    const { jobs } = followUps;

    // Written only while the event is still where it was read (#1159): of two callers making the
    // change at once, one writes it and runs the side effects below, and the other stops here.
    const updated = await this.sportEvents.transitionStatus(input.sportEventId, {
      from: fromStatus,
      to: input.toStatus,
      ...(endDate && { endDate }),
      ...(isRelease && input.release && { release: { releasedAt: now, autoReleaseCheck: input.release.autoReleaseCheck } }),
      ...(jobs.length > 0 && { jobs }),
    });
    if (!updated) {
      const current = await this.sportEvents.findById(input.sportEventId);
      if (!current) {
        // Deleted between this change's read and its write, as a root admin may delete a draft.
        this.logger?.info({ sportEventId: input.sportEventId, fromStatus, toStatus: input.toStatus }, 'Skipped a sport event status change because the event was deleted');
        throw new EventLifecycleError(`Sport event ${input.sportEventId} not found`, 'SPORT_EVENT_NOT_FOUND', 404);
      }
      this.logger?.info(
        { sportEventId: input.sportEventId, fromStatus, status: current.status, toStatus: input.toStatus, actor: input.actor.type },
        'Skipped a sport event status change because another caller changed the status first',
      );
      // A caller that named the status it saw expects to lose such a race. The one caller that
      // names none is the release, and a draft moves only to SCHEDULED, so it never loses to
      // another status: if it did, that is a fault (a 500), not a refusal.
      if (input.fromStatus === undefined && current.status !== input.toStatus) {
        throw new Error(`Sport event ${input.sportEventId} moved from ${fromStatus} to ${current.status} while this change to ${input.toStatus} was made`);
      }
      return { sportEvent: current, fromStatus, toStatus: input.toStatus };
    }

    // The contests going live at the start are a job written with the status (#1952), as are a
    // cancellation's emails (C7).
    followUps.queued();

    return {
      sportEvent: updated,
      fromStatus,
      toStatus: input.toStatus,
    };
  }

  /**
   * The follow-ups of an admin's edit that moves a released event's start from `previousStart`
   * to `sportEvent.startDate` (#1464), for the edit to write with the new start, and the wake to
   * call once it has committed. A later start reopens each live contest whose cutoff it moves back
   * past now (#2015): they are named in `reopeningContestIds`, and the REOPEN_EVENT_CONTESTS job the
   * event queues reopens them. `membersToldRecently` holds back only the change email (#1735).
   */
  async sportEventRescheduledJobs(
    sportEvent: Pick<SportEvent, 'id' | 'startDate' | 'status'>,
    previousStart: Date,
    options: { membersToldRecently: boolean },
    now: Date = new Date(),
  ): Promise<JobsForWrite> {
    // Only a later start can move a cutoff back past now.
    const reopening = sportEvent.startDate > previousStart ? [...(await this.contestsToReopen(sportEvent, now)).values()].flat() : [];
    return this.domainEvents.collect({
      type: DomainEventType.SPORT_EVENT_RESCHEDULED,
      sportEvent: { id: sportEvent.id, startDate: sportEvent.startDate, status: sportEvent.status },
      previousStart,
      reopeningContestIds: new Set(reopening),
      membersToldRecently: options.membersToldRecently,
    });
  }

  /**
   * The SETTLE_GAME_CONTESTS job: settles the squares contests on one Game as the Game stands
   * when the job runs. A contest already COMPLETED is not settled again, so a retry after a
   * failure part way settles only the rest. Settling never takes a contest live (#2927): the
   * contests on the Game already live settle now, and one still OPEN waits for the go-live job
   * (`waitForGoLive`), so it is told it went live (E1) before it is told it finished.
   */
  async settleFinishedGameContests(payload: SettleGameContestsJobPayload, now: Date = new Date()): Promise<BackgroundJobAnswer> {
    const toSettle = await this.settlement.contestSettlement.squaresContestsToSettleOnGame(payload.sportEventRoundMatchGameId);
    // A Game cancelled before its kickoff never takes its contests live: they settle as they stand,
    // Final with no winners (#743), as a cancelled slot's do.
    const { notLive, goLivePending } = toSettle.gameCancelled
      ? { notLive: new Set<string>(), goLivePending: false }
      : await this.contestsNotLive(payload.sportEventId, now, async () => (await this.contestDeps.contests.findSquaresOnGames([payload.sportEventRoundMatchGameId], { statuses: [ContestStatus.OPEN] })).map((contest) => contest.id));
    const contestIds = toSettle.contestIds.filter((contestId) => !notLive.has(contestId));
    // poolmaster-allow-direct-job: a decided Game's job fans out one settle job per squares contest on it (#2691)
    const queued = await this.settlement.jobs.enqueueAll(contestIds.map((contestId) => settleGameContestJob(this.settlement.jobs, { ...payload, contestId })));
    this.logger?.info(
      { action: 'events.settleGameContests.queued', data: { sportEventId: payload.sportEventId, sportEventRoundMatchGameId: payload.sportEventRoundMatchGameId, contests: contestIds.length, queued, notLive: notLive.size } },
      'Queued a settle job for each squares contest on a decided Game',
    );
    return (await this.waitForGoLive(payload.sportEventId, { notLive, goLivePending }, new Date(payload.completedAt), now)) ?? { changedCount: queued };
  }

  /** The SETTLE_GAME_CONTEST job (#2691): one squares contest settles on its decided Game. */
  async settleGameContest(payload: SettleGameContestJobPayload): Promise<BackgroundJobOutcome> {
    const completed = await this.settlement.contestSettlement.settleGameContest({ ...payload, completedAt: new Date(payload.completedAt) });
    return { changedCount: completed ? 1 : 0 };
  }

  /**
   * The SETTLE_SLOT_CONTESTS job (18.A): a Season slot completed or was cancelled, so each contest
   * covering it settles, in a SETTLE_CONTEST job of its own (one read here, however many contests).
   * Settling never takes a contest live (#2927): the covering contests already live settle now, and
   * a completed slot's covering contest still OPEN waits for the go-live job (`waitForGoLive`), so
   * it is told it went live (E1) before it is told it finished. A cancelled slot waits for nothing.
   * Whether the slot completed is read from the slot as the job runs (#3014), never carried in
   * the payload. Settlement is idempotent, so a retry queues nothing new: each contest's job is deduplicated
   * while it waits, and a contest settled since settles nothing more.
   */
  async settleSlotContests(payload: SettleSlotContestsJobPayload, now: Date = new Date()): Promise<BackgroundJobAnswer> {
    const settleAt = new Date(payload.settleAt);
    const slot = (await this.settlement.slots.findBySportEvent(payload.sportEventId)).find((row) => row.seasonSlotId === payload.seasonSlotId);
    // A slot is settled once it is COMPLETED or CANCELLED, and stays so: only a completed slot's
    // contests wait for their go-live (a cancelled one voids them, live or not).
    if (slot?.status !== SeasonSlotStatus.COMPLETED && slot?.status !== SeasonSlotStatus.CANCELLED) {
      throw new PermanentBackgroundJobError(
        `Slot ${payload.seasonSlotId} of event ${payload.sportEventId} cannot settle its contests: ${slot ? `it is ${slot.status}, not settled` : 'it was not found'}`,
      );
    }
    const { notLive, goLivePending } = slot.status === SeasonSlotStatus.COMPLETED
      ? await this.contestsNotLive(payload.sportEventId, now, () => this.contestDeps.contests.findIdsCoveringSeasonSlot(payload.seasonSlotId, { statuses: [ContestStatus.OPEN] }))
      : { notLive: new Set<string>(), goLivePending: false };
    const contestIds = (await this.settlement.contestSettlement.contestIdsToSettleOnSlot(payload.seasonSlotId)).filter((contestId) => !notLive.has(contestId));
    // poolmaster-allow-direct-job: a finished slot's job fans out one settle job per contest covering it (18.A)
    const queued = await this.settlement.jobs.enqueueAll(contestIds.map((contestId) => settleContestJob(this.settlement.jobs, contestId, settleAt)));
    this.logger?.info(
      { action: 'events.settleSlotContests.queued', data: { seasonSlotId: payload.seasonSlotId, sportEventId: payload.sportEventId, contests: contestIds.length, queued, notLive: notLive.size } },
      'Queued a settle job for each contest covering a finished slot',
    );
    return (await this.waitForGoLive(payload.sportEventId, { notLive, goLivePending }, settleAt, now)) ?? { changedCount: queued };
  }

  /**
   * The contests a settle job settles that are still OPEN (#2927), and whether the event's go-live
   * job runs or is due. Only when some are OPEN is the job table read; when no go-live job is
   * left, the contests are read again, since one that finished since its first read may have
   * taken them live (a go-live job's row leaves RUNNING only after its write).
   */
  private async contestsNotLive(sportEventId: string, now: Date, readOpen: () => Promise<string[]>): Promise<{ notLive: ReadonlySet<string>; goLivePending: boolean }> {
    const open = await readOpen();
    if (open.length === 0) return { notLive: new Set(), goLivePending: false };
    const goLivePending = await this.settlement.jobs.hasActiveJob(BackgroundJobType.ACTIVATE_EVENT_CONTESTS, sportEventId, now);
    return { notLive: new Set(goLivePending ? open : await readOpen()), goLivePending };
  }

  /**
   * A settle job that found contests it settles still OPEN (#2927): their go-live job has not run
   * yet (a slot that went from scheduled to completed in one write queues both at once), or it ran
   * and could not take them live, or it was lost. Settling never takes a contest live, so the job
   * runs again for them: at once while the event's go-live job runs or is due (jobs run in order
   * of their run time, so it runs after that job); otherwise it raises CONTEST_NOT_LIVE_AT_SETTLE,
   * queues a go-live job and looks again in `GO_LIVE_RECHECK_MS`, so a go-live job that cannot move the contest is not run again
   * and again. Past `GO_LIVE_WAIT_MS` from the finish it gives up and logs an error, since the
   * contests never went live. Answers undefined when nothing waits.
   */
  private async waitForGoLive(
    sportEventId: string,
    { notLive, goLivePending }: { notLive: ReadonlySet<string>; goLivePending: boolean },
    finishedAt: Date,
    now: Date,
  ): Promise<RunAgainLater | undefined> {
    if (notLive.size === 0) return undefined;
    if (now.getTime() - finishedAt.getTime() >= GO_LIVE_WAIT_MS) {
      this.logger?.error(
        { action: 'events.settle.contestNotLive', data: { sportEventId, contestIds: [...notLive] } },
        'Gave up settling contests still OPEN long after their slot or Game finished: they never went live',
      );
      return undefined;
    }
    if (!goLivePending) {
      // No go-live job is left, so it ran and could not take them live, or it was lost: a defect a root admin sees.
      await this.raiseContestNotLiveAtSettle(sportEventId);
      // poolmaster-allow-direct-job: a settle job that finds its contests not live and no go-live job queues one and waits for it (#2927)
      await this.settlement.jobs.enqueueAll([activateEventContestsJob(this.settlement.jobs, sportEventId)]);
    }
    return new RunAgainLater(new Date(now.getTime() + (goLivePending ? 0 : GO_LIVE_RECHECK_MS)), `${notLive.size} contest(s) not live yet`);
  }

  /**
   * One CONTEST_NOT_LIVE_AT_SETTLE error for the event (#2927): a settle job found contests it
   * settles still OPEN with no go-live job left to take them live.
   */
  private async raiseContestNotLiveAtSettle(sportEventId: string): Promise<void> {
    const sportEvent = await this.sportEvents.findById(sportEventId);
    if (!sportEvent) return;
    // The finding service logs the error once, when the finding opens.
    await this.contestDeps.findings.raise([{
      kind: ProviderSyncFindingKind.CONTEST_NOT_LIVE_AT_SETTLE,
      severity: ProviderSyncFindingSeverity.ERROR,
      sportLeagueId: sportEvent.sportLeagueId,
      sportEventId,
      providerId: null,
      providerValue: null,
      providerValueName: null,
    }]);
  }

  /**
   * The ACTIVATE_EVENT_CONTESTS job (#1952): an event, or a slot of it (#2013), that started takes
   * its contests live at their cutoffs. It reads the event again: one gone or cancelled starts
   * nothing here. A scheduled
   * one may have a slot under way before its own status follows, and each contest's window says
   * whether it has started. One already completed did start, so its contests still go live first,
   * as they would have inline. A retry finds the contests already live and moves none. A run that
   * moves nothing, or skips the event, leaves no job row (#1865): the sweep queues one per due event.
   * It then queues itself again at the earliest cutoff still ahead of an OPEN contest on the event
   * (#2927), so each contest goes live at its cutoff rather than at the sweep's next pass. Anything
   * that sets or moves a cutoff queues it to run now, which works out that time again.
   */
  async activateEventContests(payload: EventContestsJobPayload, now: Date = new Date()): Promise<BackgroundJobAnswer> {
    const sportEvent = await this.sportEvents.findById(payload.sportEventId);
    if (!sportEvent || !ACTIVATABLE_EVENT_STATUSES.includes(sportEvent.status)) {
      this.logger?.info(
        { action: 'events.activateContests.skipped', data: { sportEventId: payload.sportEventId, status: sportEvent?.status ?? null } },
        'Skipped taking an event\'s contests live because the event is gone or no longer under way',
      );
      return DISCARD_BACKGROUND_JOB;
    }
    const { activated, nextCutoff } = await this.goLive(sportEvent, now);
    if (nextCutoff !== undefined) {
      // poolmaster-allow-direct-job: the go-live job continues as one more, at the next contest's cutoff (#2927)
      await this.contestDeps.goLiveJobs.enqueueAll([activateEventContestsJob(this.contestDeps.goLiveJobs, sportEvent.id, nextCutoff)]);
    }
    // A sweep's pass over an event with nothing past its cutoff yet leaves no job row (#1865).
    return activated === 0 ? DISCARD_BACKGROUND_JOB : { changedCount: activated };
  }

  /**
   * The REOPEN_EVENT_CONTESTS job (#2015): a slot or the event moved to a later start, so each
   * live contest whose cutoff that moved back past now takes entries and pick changes again, back
   * to OPEN (`contestsToReopen`). It reads the event again: one gone or finished reopens nothing.
   * Once the new start passes, the lifecycle takes the contest live again as at any start; the
   * "Contest is live" email is keyed by contest and event, so nobody is told twice.
   */
  async reopenEventContests(payload: EventContestsJobPayload, now: Date = new Date()): Promise<BackgroundJobOutcome> {
    const sportEvent = await this.sportEvents.findById(payload.sportEventId);
    if (!sportEvent || isSportEventStatusFinished(sportEvent.status)) {
      this.logger?.info(
        { action: 'events.reopenContests.skipped', data: { sportEventId: payload.sportEventId, status: sportEvent?.status ?? null } },
        'Skipped reopening an event\'s contests because the event is gone or finished',
      );
      return { changedCount: 0 };
    }
    return { changedCount: await this.reopenContestsBeforeStart(await this.contestsToReopen(sportEvent, now), sportEvent) };
  }

  /**
   * The live contests on the event whose cutoff moved back past now (#2015, #1792), by the start
   * each reopens to: those whose first event is this one and whose window on it (`cutoffTiming`,
   * the first covered Game, or the event's own timing) has a start again, still ahead. A squares
   * contest closes at its Game, and a contest with a random draw has dealt its picks, so those stay
   * live; so does a contest of a slot with no new date yet, whose picks the postponement voided, and
   * a season contest whose later event has started. A covered Game already under way, or with a
   * period score, means play began, so that contest stays live. One decision for the reopen and for the "Event moved" email that leaves those
   * contests to the reopen's email (#1910). The games are read only when a contest qualifies.
   */
  private async contestsToReopen(sportEvent: Pick<SportEvent, 'id' | 'startDate' | 'status'>, now: Date): Promise<ReopenPlan> {
    const dueByStart = new Map<number, string[]>();
    const ahead = (await this.contestDeps.contests.findBySportEvent(sportEvent.id, { statuses: REOPENABLE }))
      .filter((contest) => contest.drawnAt === undefined && contest.contestType !== ContestType.SQUARES
        && (contest.coveredSlots.at(0)?.sportEventId ?? contest.sportEventIds.at(0)) === sportEvent.id)
      .flatMap((contest) => {
        // No rules are passed: squares, the one contest whose rules move its cutoff to a Game, is
        // filtered out above, so every contest here closes at its first covered Game.
        const window = cutoffTiming(contestCutoff(undefined, contest), sportEvent, [], now);
        return window.startDate !== null && !hasSportEventStarted(window, now) ? [{ contest, startsAt: window.startDate }] : [];
      });
    if (ahead.length === 0) return dueByStart;
    const games = await this.contestDeps.matches.findBySportEvent(sportEvent.id);
    // A contest's later events: one already started keeps it live, and one still ahead may start before this one's new start.
    const otherEventIds = [...new Set(ahead.flatMap(({ contest }) => contest.sportEventIds))].filter((id) => id !== sportEvent.id);
    const others = otherEventIds.length === 0 ? [] : await this.sportEvents.findByIds(otherEventIds);
    const startById = new Map(others.map((other) => [other.id, other.startDate]));
    const started = new Set(others.filter((other) => hasSportEventStarted(other, now)).map((other) => other.id));
    for (const { contest, startsAt } of ahead) {
      if (contest.sportEventIds.some((id) => started.has(id))) continue;
      // A contest on its event's own timing covers every game of it; one covering slots, theirs.
      const covered = new Set(contest.coveredSlots.flatMap((slot) => (slot.sportEventId === sportEvent.id && !slot.isTestData ? [slot.seasonSlotId] : [])));
      if (games.some((game) => (covered.size === 0 || covered.has(game.slot.seasonSlotId)) && hasGameMovedOn(game))) continue;
      // It closes again at the earliest of its events' starts, now ahead.
      const closesAt = Math.min(startsAt.getTime(), ...contest.sportEventIds.flatMap((id) => startById.get(id)?.getTime() ?? []));
      dueByStart.set(closesAt, [...(dueByStart.get(closesAt) ?? []), contest.id]);
    }
    return dueByStart;
  }

  /**
   * Back to OPEN, the live contests whose cutoff moved back past now (#2015), as
   * `contestsToReopen` decided: one guarded write per start they reopen to, as when contests go
   * live. The start rides on the status change, so the reopen's email names when picks close again.
   */
  private async reopenContestsBeforeStart(dueByStart: ReopenPlan, sportEvent: SportEvent): Promise<number> {
    let reopenedCount = 0;
    for (const [startsAt, contestIds] of dueByStart) {
      // One guarded write per start moment of the reopened contests, not per contest.
      const reopened = await this.contestLifecycle.transitionAll(contestIds, {
        from: REOPENABLE,
        to: ContestStatus.OPEN,
        startsAt: new Date(startsAt),
        // Its handler tells the league "Picks are open again" (#1808, #1910).
        sportEventId: sportEvent.id,
      });
      for (const contestId of reopened) {
        this.logger?.info(
          { action: 'events.contestReopened', data: { contestId, sportEventId: sportEvent.id, startsAt: new Date(startsAt).toISOString() } },
          'Reopened a live contest for entries because its cutoff moved back past now',
        );
      }
      reopenedCount += reopened.length;
    }
    return reopenedCount;
  }

  /**
   * The event's OPEN contests go live at their cutoff (#721): every contest when the event starts,
   * and a squares contest at its game's kickoff (#711), which comes while the event is under way, so the lifecycle sweep queues this job again for an event in progress (#2913).
   * `knownGames`, the event's games as a caller just wrote them, saves reading them. Answers how
   * many contests went live.
   */
  async activateContestsPastCutoff(
    sportEvent: SportEvent,
    now: Date = new Date(),
    knownGames?: readonly SportEventRoundMatch[],
  ): Promise<number> {
    return (await this.goLive(sportEvent, now, knownGames)).activated;
  }

  /**
   * `activateContestsPastCutoff`, answering also the earliest cutoff still ahead of an OPEN
   * contest on the event (#2927): when the go-live job runs next. A contest whose window has no
   * start yet (its slot not dated) has no time: its slot's start queues the job (#2013).
   */
  private async goLive(
    sportEvent: SportEvent,
    now: Date,
    knownGames?: readonly SportEventRoundMatch[],
  ): Promise<{ activated: number; nextCutoff?: Date }> {
    let nextCutoff: number | undefined;
    const atCutoff = await this.contestDeps.contests.findBySportEvent(sportEvent.id, { statuses: AT_CUTOFF });
    const candidates = atCutoff.filter((contest) => STARTABLE.includes(contest.status));
    let games: readonly SportEventRoundMatch[] | undefined = knownGames;
    // A squares contest's cutoff is in its configuration: all of them read at once (#1183).
    const cutoffConfigured = candidates.filter((contest) => contest.contestType === ContestType.SQUARES);
    const rulesByContest = new Map(
      (cutoffConfigured.length === 0 ? [] : await this.contestDeps.configurations.findByContests(cutoffConfigured.map((contest) => contest.id)))
        .map((configuration) => [configuration.contestId, configuration.rules]),
    );

    // Each contest past its cutoff, by the moment it went live: one guarded write per moment
    // (#1199), since an NFL Sunday can start hundreds of contests on one event.
    const dueByStart = new Map<number, Array<{ contest: Contest; cutoff: ContestCutoffKind }>>();
    for (const contest of candidates) {
      const cutoff = contestCutoff(contest.contestType === ContestType.SQUARES ? rulesByContest.get(contest.id) : undefined, contest);
      const window: EventTiming = cutoffTiming(
        cutoff,
        sportEvent,
        cutoff.kind === ContestCutoffKind.GAME_START ? games ??= await this.contestDeps.matches.findBySportEvent(sportEvent.id) : [],
        now,
      );
      if (!hasSportEventStarted(window, now)) {
        const startsAt = window.startDate?.getTime();
        if (startsAt !== undefined && startsAt > now.getTime()) nextCutoff = Math.min(nextCutoff ?? startsAt, startsAt);
        continue;
      }
      // A window that started with no start yet (its slot under way before the sync scheduled it) starts now.
      const startsAt = (window.startDate ?? now).getTime();
      dueByStart.set(startsAt, [...(dueByStart.get(startsAt) ?? []), { contest, cutoff: cutoff.kind }]);
    }

    let activatedCount = 0;
    for (const [startsAt, due] of dueByStart) {
      // One guarded write per cutoff moment (the event's start, a squares game's kickoff), not per contest.
      const activated = new Set(await this.contestLifecycle.transitionAll(due.map(({ contest }) => contest.id), {
        from: STARTABLE,
        to: ContestStatus.ACTIVE,
        startsAt: new Date(startsAt),
        // Its handler tells the league E1, "Contest is live".
        sportEventId: sportEvent.id,
      }));
      for (const { contest, cutoff } of due) {
        const logged = {
          contestId: contest.id,
          sportEventId: sportEvent.id,
          eventFeedRef: eventFeedRef(sportEvent) ?? null,
        };
        if (!activated.has(contest.id)) {
          this.logger?.debug(logged, 'Skipped contest started email because contest was already active');
          continue;
        }
        this.logger?.info({ ...logged, cutoff }, 'Activated contest from in-progress sport event');
        activatedCount++;
      }
    }
    await this.checkFieldContestsThatCannotOpen(sportEvent, atCutoff.filter((contest) => contest.status === ContestStatus.DRAFT), now, games);
    return { activated: activatedCount, ...(nextCutoff !== undefined && { nextCutoff: new Date(nextCutoff) }) };
  }

  /**
   * A draft field contest opens only once every team of its first slot is known (#2015). One whose
   * first slot, on this event, is fed by earlier slots' games (`slotWaitsForFeedingGames`) and has
   * started with a team still undecided can never open: the league's rounds overlap. One FIELD_CONTEST_CANNOT_OPEN warning per event tells a root admin. The games
   * are read only when such a draft is past its cutoff, and once every such draft's teams are
   * known the event's warning resolves, since those drafts can open now.
   */
  private async checkFieldContestsThatCannotOpen(
    sportEvent: SportEvent,
    drafts: readonly Contest[],
    now: Date,
    knownGames: readonly SportEventRoundMatch[] | undefined,
  ): Promise<void> {
    const played = { id: sportEvent.id, playsMatches: eventPlaysMatches(sportEvent), slotDefinitionIds: sportEvent.slotDefinitions.map((definition) => definition.id) };
    const pastCutoff = drafts.flatMap((contest) => {
      // Only a contest whose first event is this one: covered slots are in play order (#2287), so its first is where it starts.
      const first = contest.coveredSlots.at(0);
      const firstSlot = first?.sportEventId === sportEvent.id ? first : undefined;
      if (!isRosterContestType(contest.contestType) || firstSlot === undefined
        || !slotWaitsForFeedingGames(played, firstSlot.slotDefinitionId)) return [];
      return hasSportEventStarted(cutoffTiming(contestCutoff(undefined, contest), sportEvent, [], now), now) ? [firstSlot.seasonSlotId] : [];
    });
    if (pastCutoff.length === 0) return;
    const games = knownGames ?? await this.contestDeps.matches.findBySportEvent(sportEvent.id);
    const undecided = [...new Set(pastCutoff)].filter((seasonSlotId) => !isSlotFieldDecided(games, seasonSlotId));
    const subject = { kind: ProviderSyncFindingKind.FIELD_CONTEST_CANNOT_OPEN, sportLeagueId: sportEvent.sportLeagueId, sportEventId: sportEvent.id };
    if (undecided.length === 0) {
      await this.contestDeps.findings.resolveOfEvent(subject);
      return;
    }
    this.logger?.warn(
      { sportEventId: sportEvent.id, seasonSlotIds: undecided },
      'Draft field contests reached their cutoff with their first slot\'s teams undecided, so they can never open',
    );
    await this.contestDeps.findings.raise([{
      ...subject,
      severity: ProviderSyncFindingSeverity.WARNING,
      providerId: null,
      providerValue: null,
      providerValueName: null,
    }]);
  }
}
