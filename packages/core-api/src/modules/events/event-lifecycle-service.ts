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

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type {
  BackgroundJobRepository,
  ContestConfigurationRepository,
  ContestRepository,
  SlotStatusRepository,
  SportEventRepository,
  SportEventRow,
} from '@poolmaster/shared/db';
import type { EventGamesReads } from './event-games-reader';
import type { AutoReleaseCheck, BackgroundJobOutcome, BackgroundJobRequest, ContestWithDraw, ContestRow, SportEvent } from '@poolmaster/shared/domain';
import {
  BackgroundJobType,
  CONTEST_GOES_LIVE_FROM,
  CONTEST_STATUS_MOVES,
  ContestStatus,
  isDeclaredStatusMove,
  eventPlaysMatches,
  isRosterContestType,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  SeasonSlotStatus,
  ContestType,
  SportEventStatus,
  declaredStatusMove,
  SPORT_EVENT_STATUS_MOVES,
  hasSportEventStarted,
} from '@poolmaster/shared/domain';
import { ContestCutoffKind, contestCutoff, cutoffTiming, isSlotFieldDecided, slotWaitsForFeedingGames, type EventTiming } from '../contests/entry-window';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { ContestLifecycle } from '../contests/contest-lifecycle';
import { settleContestJob, type SettleSlotContestsJobPayload } from '../contests/settle-slot-job-requests';
import type { JobRequests } from '../background-jobs/background-job-queue';
import { PermanentBackgroundJobError } from '../background-jobs/background-job-runner';
import { settleGameContestJob, type SettleGameContestJobPayload, type SettleGameContestsJobPayload } from '../contests/settle-game-job-requests';
import type { JobsForWrite } from '../background-jobs';
import type { ApiErrorCode } from '@poolmaster/contract';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { activateEventContestsJob, CONTEST_STATUSES_AT_CUTOFF, type EventContestsJobPayload } from './event-contests-job-requests';
import { DISCARD_BACKGROUND_JOB, QueuesJobs, RunAgainLater, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';

export interface FinishedSportEventSettlement {
  /** The contests a finished slot settles (18.A): every one covering it still to complete, squares aside. */
  contestIdsToSettleOnSlot(seasonSlotId: string): Promise<string[]>;
  /**
   * The squares contests a decided Game settles (#711, #2019, #2691), by id, none once it is no
   * longer decided; and whether the Game was cancelled (#2927).
   */
  squaresContestsToSettleOnGame(sportEventRoundMatchGameId: string): Promise<{ contestIds: string[]; gameCancelled: boolean }>;
  /** Settles one squares contest on its decided Game (#2691); answers whether it completed. */
  settleGameContest(input: { contestId: string; sportEventRoundMatchGameId: string; completedAt: Date }): Promise<boolean>;
}

/**
 * What a finished event's settle jobs need (#1946): both required, so a lifecycle built without
 * them fails to compile instead of settling nothing or telling nobody of a cancellation.
 */
export interface EventSettlementDeps {
  contestSettlement: FinishedSportEventSettlement;
  /** Builds the settle job a finished slot's job answers per contest covering it (18.A). */
  jobs: JobRequests;
  /** Reads whether the event's go-live job is still to run (#2927): a read of the job table, never the queue (#3152). */
  activeJobs: Pick<BackgroundJobRepository, 'hasActiveJob'>;
  /** Where a finished slot's job reads whether the slot completed or was cancelled, as it runs (#3014). */
  slots: Pick<SlotStatusRepository, 'findSlots' | 'findSeasonSlot'>;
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
  /**
   * The event as the caller read it in this unit of work, when it holds one: the change starts
   * from it and reads it no second time. The write is guarded by its from-status all the same, so
   * an event moved since is found as it now stands.
   */
  held?: Pick<SportEventRow, 'id' | 'status' | 'sportLeagueId' | 'startDate'> & { endDate?: Date | null };
}

export interface SportEventStatusTransitionResult {
  sportEvent: Pick<SportEventRow, 'id' | 'status'>;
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
 * `ContestLifecycle`, whose handlers write its "Contest is live" email with the move
 * (#1387, #1949).
 */
export interface EventLifecycleContestDeps {
  contests: ContestRepository;
  /** A squares contest's rules and games: it goes live at its game's kickoff, not the event's start (#711). */
  configurations: Pick<ContestConfigurationRepository, 'findByContests'>;
  /** The event's games: a squares contest goes live at its Game's lock, and a slot's teams are known from its matches. */
  eventGames: Pick<EventGamesReads, 'gameLocks' | 'slotShapes'>;
  /** Where a draft field contest that can never open is raised (#2015). */
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfEvent'>;
  /** Builds the go-live job's own next run, at the next contest's cutoff (#2927). */
  goLiveJobs: JobRequests;
}

/** The contests read at a cutoff (`CONTEST_STATUSES_AT_CUTOFF`): the lifecycle sweep finds events by the same list. */
const AT_CUTOFF: readonly ContestStatus[] = CONTEST_STATUSES_AT_CUTOFF;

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
    private readonly now: Clock,
    private readonly logger?: FastifyBaseLogger,
  ) {
    this.contestLifecycle = new ContestLifecycle(contestDeps.contests, domainEvents);
  }

  /**
   * Moves one event to a new status and queues what follows the move, for a release and for the
   * slots that start, complete or cancel it. Answers the event as it stands, unchanged when another
   * caller moved it first.
   */
  async applySportEventStatusTransition(
    input: SportEventStatusTransitionInput,
  ): Promise<SportEventStatusTransitionResult> {
    const before = input.held?.id === input.sportEventId ? input.held : await this.sportEvents.findRowById(input.sportEventId);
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
    // A status moving to itself is no move: nothing is written and nothing follows.
    if (fromStatus === input.toStatus) return { sportEvent: before, fromStatus, toStatus: input.toStatus };
    // Lifecycle invariants, not refusals: every caller moves only along a declared move (the slot
    // follower checks first and skips drafts) and only the release moves a draft, so breaking
    // either is a fault in the caller (a 500).
    const move = declaredStatusMove(SPORT_EVENT_STATUS_MOVES, fromStatus, input.toStatus);
    if (move === null) {
      throw new Error(`Sport event ${input.sportEventId} cannot transition from ${fromStatus} to ${input.toStatus}`);
    }
    const isRelease = fromStatus === SportEventStatus.DRAFT && input.toStatus === SportEventStatus.SCHEDULED;
    if (isRelease && !input.release) {
      throw new Error(`Sport event ${input.sportEventId} is a draft: only the release moves it to SCHEDULED.`);
    }

    const now = this.now();
    const endDate = input.toStatus === SportEventStatus.COMPLETED && !before.endDate ? now : undefined;
    // What follows the change (the contests going live, the cancellation notices) is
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
    const moved = (await this.sportEvents.moveStatus([input.sportEventId], {
      ...move,
      ...(endDate && { endDate }),
      ...(isRelease && input.release && { release: { releasedAt: now, autoReleaseCheck: input.release.autoReleaseCheck } }),
      ...(jobs.length > 0 && { jobs }),
    })).at(0);
    if (moved === undefined) {
      const current = await this.sportEvents.findRowById(input.sportEventId);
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
      sportEvent: { id: moved, status: input.toStatus },
      fromStatus,
      toStatus: input.toStatus,
    };
  }

  /**
   * The follow-ups of an admin's edit that moves a released event's start to
   * `sportEvent.startDate` (#1464), for the edit to write with the new start, and the wake to
   * call once it has committed. A live contest never reopens: its lock passed and is frozen (#3078).
   * `membersToldRecently` holds back only the change email (#1735).
   */
  async sportEventRescheduledJobs(
    sportEvent: Pick<SportEvent, 'id' | 'startDate' | 'status'>,
    options: { membersToldRecently: boolean },
  ): Promise<JobsForWrite> {
    return this.domainEvents.collect({
      type: DomainEventType.SPORT_EVENT_RESCHEDULED,
      sportEvent: { id: sportEvent.id, startDate: sportEvent.startDate, status: sportEvent.status },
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
  async settleFinishedGameContests(payload: SettleGameContestsJobPayload): Promise<BackgroundJobAnswer> {
    const now = this.now();
    const toSettle = await this.settlement.contestSettlement.squaresContestsToSettleOnGame(payload.sportEventRoundMatchGameId);
    // A Game cancelled before its kickoff never takes its contests live: they settle as they stand,
    // Final with no winners (#743), as a cancelled slot's do.
    const { notLive, goLivePending } = toSettle.gameCancelled
      ? { notLive: new Set<string>(), goLivePending: false }
      : await this.contestsNotLive(payload.sportEventId, now, async () => (await this.contestDeps.contests.findSquaresOnGames([payload.sportEventRoundMatchGameId], [ContestStatus.OPEN])).map((contest) => contest.id));
    const contestIds = toSettle.contestIds.filter((contestId) => !notLive.has(contestId));
    const settleJobs = contestIds.map((contestId) => settleGameContestJob(this.settlement.jobs, { ...payload, contestId }));
    const wait = await this.waitForGoLive(payload.sportEventId, { notLive, goLivePending }, new Date(payload.completedAt), now);
    // One settle job per squares contest on the decided Game (#2691), and the go-live job a wait asks for.
    return new QueuesJobs([...settleJobs, ...(wait?.jobs ?? [])], (queued) => {
      this.logger?.info(
        { action: 'events.settleGameContests.queued', data: { sportEventId: payload.sportEventId, sportEventRoundMatchGameId: payload.sportEventRoundMatchGameId, contests: contestIds.length, queued, notLive: notLive.size } },
        'Queued a settle job for each squares contest on a decided Game',
      );
      return wait?.again ?? { changedCount: queued };
    });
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
   * while it waits, and a contest settled since settles nothing more. A slot no event plays, finished
   * by a root admin (#2644), has no event whose go-live job could take a contest live, and nothing
   * played on it to score: like a cancelled slot it counts for nothing and holds no contest open
   * (domain-model-concepts *Not in the model*), so every contest covering it settles, OPEN or live,
   * and one whose covered slots have all finished ends COMPLETED (#3625).
   */
  async settleSlotContests(payload: SettleSlotContestsJobPayload): Promise<BackgroundJobAnswer> {
    if (!('sportEventId' in payload)) return this.settleUnplayedSlotContests(payload.seasonSlotId, new Date(payload.settleAt));
    const now = this.now();
    const settleAt = new Date(payload.settleAt);
    const [slot] = await this.settlement.slots.findSlots([{ sportEventId: payload.sportEventId, seasonSlotId: payload.seasonSlotId }]);
    // A slot is settled once it is COMPLETED or CANCELLED, and stays so: only a completed slot's
    // contests wait for their go-live (a cancelled one voids them, live or not).
    if (slot?.status !== SeasonSlotStatus.COMPLETED && slot?.status !== SeasonSlotStatus.CANCELLED) {
      throw new PermanentBackgroundJobError(
        `Slot ${payload.seasonSlotId} of event ${payload.sportEventId} cannot settle its contests: ${slot ? `it is ${slot.status}, not settled` : 'it was not found'}`,
      );
    }
    const { notLive, goLivePending } = slot.status === SeasonSlotStatus.COMPLETED
      ? await this.contestsNotLive(payload.sportEventId, now, () => this.contestDeps.contests.findIdsCoveringSeasonSlot(payload.seasonSlotId, [ContestStatus.OPEN]))
      : { notLive: new Set<string>(), goLivePending: false };
    const contestIds = (await this.settlement.contestSettlement.contestIdsToSettleOnSlot(payload.seasonSlotId)).filter((contestId) => !notLive.has(contestId));
    const settleJobs = contestIds.map((contestId) => settleContestJob(this.settlement.jobs, contestId, settleAt));
    const wait = await this.waitForGoLive(payload.sportEventId, { notLive, goLivePending }, settleAt, now);
    // One settle job per contest covering the finished slot (18.A), and the go-live job a wait asks for.
    return new QueuesJobs([...settleJobs, ...(wait?.jobs ?? [])], (queued) => {
      this.logger?.info(
        { action: 'events.settleSlotContests.queued', data: { seasonSlotId: payload.seasonSlotId, sportEventId: payload.sportEventId, contests: contestIds.length, queued, notLive: notLive.size } },
        'Queued a settle job for each contest covering a finished slot',
      );
      return wait?.again ?? { changedCount: queued };
    });
  }

  /**
   * The contests a settle job settles that are still OPEN (#2927), and whether the event's go-live
   * job runs or is due. Only when some are OPEN is the job table read; when no go-live job is
   * left, the contests are read again, since one that finished since its first read may have
   * taken them live (a go-live job's row leaves RUNNING only after its write).
   */
  /** `settleSlotContests` for a slot no event plays (#2644): no go-live job to wait for, so none waits (#3625). */
  private async settleUnplayedSlotContests(seasonSlotId: string, settleAt: Date): Promise<BackgroundJobAnswer> {
    const slot = await this.settlement.slots.findSeasonSlot(seasonSlotId);
    if (slot?.status !== SeasonSlotStatus.COMPLETED && slot?.status !== SeasonSlotStatus.CANCELLED) {
      throw new PermanentBackgroundJobError(`Slot ${seasonSlotId} cannot settle its contests: ${slot ? `it is ${slot.status}, not settled` : 'it was not found'}`);
    }
    const contestIds = await this.settlement.contestSettlement.contestIdsToSettleOnSlot(seasonSlotId);
    const settleJobs = contestIds.map((contestId) => settleContestJob(this.settlement.jobs, contestId, settleAt));
    return new QueuesJobs(settleJobs, (queued) => {
      this.logger?.info(
        { action: 'events.settleSlotContests.queued', data: { seasonSlotId, sportEventId: null, contests: contestIds.length, queued } },
        'Queued a settle job for each contest covering a finished slot',
      );
      return { changedCount: queued };
    });
  }

  private async contestsNotLive(sportEventId: string, now: Date, readOpen: () => Promise<string[]>): Promise<{ notLive: ReadonlySet<string>; goLivePending: boolean }> {
    const open = await readOpen();
    if (open.length === 0) return { notLive: new Set(), goLivePending: false };
    const goLivePending = await this.settlement.activeJobs.hasActiveJob({ type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS, sportEventId, now });
    return { notLive: new Set(goLivePending ? open : await readOpen()), goLivePending };
  }

  /**
   * A settle job that found contests it settles still OPEN (#2927): their go-live job has not run
   * yet (a slot that went from scheduled to completed in one write queues both at once), or it ran
   * and could not take them live, or it was lost. Settling never takes a contest live, so the job
   * runs again for them: at once while the event's go-live job runs or is due (jobs run in order
   * of their run time, so it runs after that job); otherwise it raises CONTEST_NOT_LIVE_AT_SETTLE,
   * asks for a go-live job and looks again in `GO_LIVE_RECHECK_MS`, so a go-live job that cannot move the contest is not run again
   * and again. Past `GO_LIVE_WAIT_MS` from the finish it gives up and logs an error, since the
   * contests never went live. Answers undefined when nothing waits, else when the settle job runs
   * again and the go-live job it answers with that.
   */
  private async waitForGoLive(
    sportEventId: string,
    { notLive, goLivePending }: { notLive: ReadonlySet<string>; goLivePending: boolean },
    finishedAt: Date,
    now: Date,
  ): Promise<{ again: RunAgainLater; jobs: BackgroundJobRequest[] } | undefined> {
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
    }
    return {
      again: new RunAgainLater(new Date(now.getTime() + (goLivePending ? 0 : GO_LIVE_RECHECK_MS)), `${notLive.size} contest(s) not live yet`),
      jobs: goLivePending ? [] : [activateEventContestsJob(this.settlement.jobs, sportEventId)],
    };
  }

  /**
   * One CONTEST_NOT_LIVE_AT_SETTLE error for the event (#2927): a settle job found contests it
   * settles still OPEN with no go-live job left to take them live.
   */
  private async raiseContestNotLiveAtSettle(sportEventId: string): Promise<void> {
    const sportEvent = await this.sportEvents.findRowById(sportEventId);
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
   * It then answers its own next run, at the earliest cutoff still ahead of an OPEN contest on the event
   * (#2927), so each contest goes live at its cutoff rather than at the sweep's next pass. Anything
   * that sets or moves a cutoff queues it to run now, which works out that time again.
   */
  async activateEventContests(payload: EventContestsJobPayload): Promise<BackgroundJobAnswer> {
    const now = this.now();
    const sportEvent = await this.sportEvents.findRowById(payload.sportEventId);
    if (!sportEvent || !ACTIVATABLE_EVENT_STATUSES.includes(sportEvent.status)) {
      this.logger?.info(
        { action: 'events.activateContests.skipped', data: { sportEventId: payload.sportEventId, status: sportEvent?.status ?? null } },
        'Skipped taking an event\'s contests live because the event is gone or no longer under way',
      );
      return DISCARD_BACKGROUND_JOB;
    }
    const { activated, nextCutoff } = await this.goLive(sportEvent, now);
    // A sweep's pass over an event with nothing past its cutoff yet leaves no job row (#1865).
    const end = activated === 0 ? DISCARD_BACKGROUND_JOB : { changedCount: activated };
    if (nextCutoff === undefined) return end;
    // The go-live job continues as one more, at the next contest's cutoff (#2927).
    return new QueuesJobs([activateEventContestsJob(this.contestDeps.goLiveJobs, sportEvent.id, nextCutoff)], () => end);
  }

  /**
   * The event's OPEN contests go live at their cutoff (#721): every contest when the event starts,
   * and a squares contest at its game's kickoff (#711), which comes while the event is under way, so
   * the lifecycle sweep queues the go-live job again for an event in progress (#2913). Answers how
   * many went live, and the earliest cutoff still ahead of an OPEN contest on the event (#2927):
   * when the go-live job runs next. A contest whose window has no
   * start yet (its slot not dated) has no time: its slot's start queues the job (#2013).
   */
  private async goLive(sportEvent: SportEventRow, now: Date): Promise<{ activated: number; nextCutoff?: Date }> {
    let nextCutoff: number | undefined;
    const atCutoff = await this.contestDeps.contests.findBySportEvent(sportEvent.id, AT_CUTOFF);
    const candidates = atCutoff.filter((contest) => isDeclaredStatusMove(CONTEST_STATUS_MOVES, contest.status, ContestStatus.ACTIVE));
    // A squares contest's cutoff is in its configuration: all of them read at once (#1183).
    const cutoffConfigured = candidates.filter((contest) => contest.contestType === ContestType.SQUARES);
    const rulesByContest = new Map(
      (cutoffConfigured.length === 0 ? [] : await this.contestDeps.configurations.findByContests(cutoffConfigured.map((contest) => contest.id)))
        .map((configuration) => [configuration.contestId, configuration.rules]),
    );

    // Each contest past its cutoff, by the moment it went live: one guarded write per moment
    // (#1199), since an NFL Sunday can start hundreds of contests on one event.
    const dueByStart = new Map<number, Array<{ contest: ContestRow; cutoff: ContestCutoffKind }>>();
    const cutoffs = candidates.map((contest) => ({ contest, cutoff: contestCutoff(contest.contestType === ContestType.SQUARES ? rulesByContest.get(contest.id) : undefined, contest) }));
    // The lock of each Game a contest closes at, asked once by the Games the contests name.
    const lockGameIds = cutoffs.flatMap(({ cutoff }) => (cutoff.kind === ContestCutoffKind.GAME_START ? [cutoff.sportEventRoundMatchGameId] : []));
    const locks = lockGameIds.length === 0 ? [] : await this.contestDeps.eventGames.gameLocks(lockGameIds);
    for (const { contest, cutoff } of cutoffs) {
      const window: EventTiming = cutoffTiming(cutoff, sportEvent, [{ games: locks }]);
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
    for (const due of dueByStart.values()) {
      // One guarded write per cutoff moment (the event's start, a squares game's kickoff), not per contest.
      const activated = new Set(await this.contestLifecycle.transitionAll(due.map(({ contest }) => contest.id), {
        from: CONTEST_GOES_LIVE_FROM,
        to: ContestStatus.ACTIVE,
        // Its handler tells the league E1, "Contest is live".
        sportEventId: sportEvent.id,
      }));
      for (const { contest, cutoff } of due) {
        const logged = {
          contestId: contest.id,
          sportEventId: sportEvent.id,
        };
        if (!activated.has(contest.id)) {
          this.logger?.debug(logged, 'Skipped contest started email because contest was already active');
          continue;
        }
        this.logger?.info({ ...logged, cutoff }, 'Activated contest from in-progress sport event');
        activatedCount++;
      }
    }
    await this.checkFieldContestsThatCannotOpen(sportEvent, atCutoff.filter((contest) => contest.status === ContestStatus.DRAFT), now);
    return { activated: activatedCount, ...(nextCutoff !== undefined && { nextCutoff: new Date(nextCutoff) }) };
  }

  /**
   * A draft field contest opens only once every team of its first slot is known (#2015). One whose
   * first slot, on this event, is fed by earlier slots' games (`slotWaitsForFeedingGames`) and has
   * started with a team still undecided can never open: the league's rounds overlap. One
   * FIELD_CONTEST_CANNOT_OPEN warning per event tells a root admin. The event's slots and games are
   * read only when such a draft is past its cutoff, and once every such draft's teams are known the
   * event's warning resolves, since those drafts can open now.
   */
  private async checkFieldContestsThatCannotOpen(
    sportEvent: SportEventRow,
    drafts: readonly ContestWithDraw[],
    now: Date,
  ): Promise<void> {
    const started = drafts.flatMap((contest) => {
      // Only a contest whose first event is this one: covered slots are in play order (#2287), so its first is where it starts.
      const first = contest.coveredSlots.at(0);
      if (!isRosterContestType(contest.contestType) || first?.sportEventId !== sportEvent.id) return [];
      return hasSportEventStarted(cutoffTiming(contestCutoff(undefined, contest), sportEvent, []), now) ? [first] : [];
    });
    if (started.length === 0) return;
    const definitions = await this.sportEvents.findSlotsInPlayOrder(sportEvent.id);
    const played = { playsMatches: eventPlaysMatches({ slotDefinitions: definitions }), slotDefinitionIds: definitions.map((definition) => definition.id) };
    const slots = [...new Set(started.filter((slot) => slotWaitsForFeedingGames(played, slot.slotDefinitionId)).map((slot) => slot.seasonSlotId))];
    if (slots.length === 0) return;
    const games = await this.contestDeps.eventGames.slotShapes([sportEvent.id], slots);
    const undecided = slots.filter((seasonSlotId) => !isSlotFieldDecided(games, seasonSlotId));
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
