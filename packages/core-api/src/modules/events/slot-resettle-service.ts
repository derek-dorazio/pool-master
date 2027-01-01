/**
 * Re-settle (18.B, plan §9c, domain-model-concepts §4 *Not in the model*): a Season slot whose results changed after it completed
 * is settled again. The feed's new value is always stored and settled results stay frozen until
 * then. A correction re-settles the slot by itself (#3060): its finding's raise queues the slot's
 * job half an hour out (`resettleCorrectedSlotHandler`), and the root admins are emailed how it
 * ended. A root admin may also re-settle the slot here from its findings (`isResettleFindingKind`).
 *
 * Every contest covering the slot is settled again through the one settlement path
 * (`ContestSettlementService.resettleContest`), completed ones included. A slot in a championship
 * year that takes no change any more is refused whole, for every league, whether its own close has
 * run or not (#4017): the request answers 409, and a job queued before the year began to close
 * leaves every contest as it settled and tells the root admins of a correction's. A slot
 * still in play has settled nothing but its COMPLETED squares contests, which settle with their
 * Game (#2019): a Re-settle of it reaches those alone, never a pick'em still being played.
 *
 * The request queues one job, RESETTLE_SLOT_CONTESTS, as the root admin who asked (or joins the
 * correction's, waiting under the same key). A correction's job first waits while the slot's games
 * no longer complete it, and gives up after a day. That job queues
 * one RESETTLE_CONTEST per contest and one CLOSE_RESETTLED_SLOT_FINDINGS. Each contest job settles
 * its contest again and records `Contest.resettledAt` with CONTEST_RESULTS_CORRECTED's jobs (the
 * commissioners' "Results corrected" email, sent at most once per contest,
 * slot and US Eastern day, #3060),
 * those only when the settlement froze or rewrote something for the contest. The
 * close job looks at the regular check until every contest has been re-settled since the request, then
 * resolves the slot's findings last seen before it; past a day it gives up and leaves them open,
 * so a Re-settle whose contest job failed for good is seen and can be asked for again; for a
 * correction's Re-settle it then emails the root admins how it ended. The jobs'
 * rows are the Re-settle's record: no table of its own.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { BackgroundJobRepository, ContestResettleRepository, LeagueRepository, ResettleCandidate, ResettleCandidateFilter, SlotPlayReader, SlotStatusRepository, EventSlotState, SportEventRepository, ContestTypeDefinitionReader } from '@poolmaster/shared/db';
import { CodedError, ContestStatus, isSlotChangedAfterCompleted, SeasonSlotStatus, type BackgroundJobOutcome, type AutomaticResettle, type BackgroundJobRequest, type QueuedResettle, type SlotResettleConsequence, type SlotResettleRefusal, RESETTLE_GIVE_UP_AFTER_MS, type ContestTypeDefinition } from '@poolmaster/shared/domain';
import type { JobRequests, OwnRequestJobs } from '../background-jobs/background-job-queue';
import { QueuesJobs, RunAgainLater, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { BackgroundJobContext } from '../background-jobs/background-job-runner';
import { yearClosedRefusal, type ChampionshipYearFrozenRead } from '../championship/year-open';
import type { ContestSettlementService } from '../contests/contest-settlement-service';
import { DomainEventType, type DomainEvents } from '../domain-events';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { SlotResettleNotices } from '../notifications/slot-resettle-notices';
import type { SlotResettleContestLine } from '../email/system-email-templates';
import {
  ResettleOf,
  closeResettledSlotFindingsJob,
  resettleContestJob,
  resettleSlotContestsJob,
  queuedResettlesOf,
  type CloseResettledSlotFindingsJobPayload,
  type ResettleContestJobPayload,
  type ResettleSlotContestsJobPayload,
} from './slot-resettle-job-requests';

export interface SlotResettleServiceDeps {
  slots: Pick<SlotStatusRepository, 'findSlots'>;
  /** What a completed slot's event has played in it: whether it is being played again (#3060). */
  slotPlays: Pick<SlotPlayReader, 'findOfSlot'>;
  /** The event's scoring family: whether a slot's games still complete it (#3060). */
  sportEvents: Pick<SportEventRepository, 'findScoringFamily'>;
  resettles: ContestResettleRepository;
  /** What each contest type is: which types settle on one Game, so can be settled again while its slot plays on. */
  contestTypeDefinitions: Pick<ContestTypeDefinitionReader, 'allDefinitions'>;
  /** What the leagues of a correction's contests are called, for the root admins' email. */
  leagues: Pick<LeagueRepository, 'findNames'>;
  /** Whether the slot's championship year takes no change any more (#4017): the one answer the request, its preview and its jobs ask. */
  years: ChampionshipYearFrozenRead;
  /** The slot's waiting Re-settle job: when an automatic Re-settle is due (#3346). */
  queued: Pick<BackgroundJobRepository, 'queuedRunAtOf'>;
  /** The root admins told how a correction's Re-settle ended (#3060). */
  notices: Pick<SlotResettleNotices, 'tellRootAdmins'>;
  settlement: Pick<ContestSettlementService, 'resettleContest'>;
  findings: Pick<ProviderSyncFindingService, 'resolveResettledSlot'>;
  domainEvents: Pick<DomainEvents, 'collect'>;
  /** Builds the Re-settle's job, which the root admin's route starts (#3152); the job's own fan-out is its answer. */
  jobs: JobRequests;
  /** The door for work a person asked for by name (#4529): a failed one is theirs to press again. */
  ownRequestJobs: OwnRequestJobs;
  now: Clock;
  /** How long its jobs wait between looks at a slot or its contests: they settle in minutes. */
  recheckMs: number;
  logger?: FastifyBaseLogger;
}

/** What a Re-settle of a slot will do, for the root admin's confirm (#3300). */
export interface SlotResettlePreview {
  /**
   * Whether the slot can be re-settled, decided by the one function the request refuses by: false
   * for a slot not COMPLETED that no COMPLETED squares contest covers (409 SEASON_SLOT_NOT_COMPLETED),
   * and for one whose championship year takes no change any more (409 CHAMPIONSHIP_YEAR_CLOSED). A
   * COMPLETED slot no contest covers can.
   */
  canResettle: boolean;
  consequence: SlotResettleConsequence;
}

/**
 * The one place a Re-settle's refusals are decided, from the slot's status, whether its championship
 * year takes no change any more, and how many contests it would reach: the preview's `canResettle`
 * and the request's 409 both read it, so the confirm never offers a Re-settle the request refuses.
 */
function resettleRefusalOf(slot: { status: SeasonSlotStatus }, yearFrozen: boolean, consequence: SlotResettleConsequence): SlotResettleRefusal | null {
  if (yearFrozen) return 'CHAMPIONSHIP_YEAR_CLOSED';
  return slot.status !== SeasonSlotStatus.COMPLETED && consequence.resettles.contests === 0 ? 'SEASON_SLOT_NOT_COMPLETED' : null;
}

/** Whether a contest has been settled again since the Re-settle was asked for. */
function resettledSince(resettledAt: Date | null, requestedAt: Date): boolean {
  return resettledAt !== null && resettledAt.getTime() >= requestedAt.getTime();
}

/**
 * Which contests covering the slot a Re-settle reaches: every one of a COMPLETED slot, and of a slot
 * still in play only the COMPLETED contests played on one Game (`playedOnOneGame`, #2019), which
 * settle on it while the slot plays on.
 */
function candidateFilterOf(slot: { status: SeasonSlotStatus }, definitions: readonly Pick<ContestTypeDefinition, 'code' | 'playedOnOneGame'>[]): ResettleCandidateFilter | undefined {
  return slot.status === SeasonSlotStatus.COMPLETED
    ? undefined
    : { contestTypes: definitions.filter((definition) => definition.playedOnOneGame).map((definition) => definition.code), status: ContestStatus.COMPLETED };
}

export class SlotResettleService {
  constructor(private readonly deps: SlotResettleServiceDeps) {}

  private now(): Date {
    return this.deps.now();
  }

  /**
   * What a Re-settle of the slot will do, for the root admin's confirm (#3300), worked out by the
   * one function its request answers with. 404 SEASON_SLOT_NOT_FOUND for a slot the event does
   * not cover.
   */
  async preview(sportEventId: string, seasonSlotId: string): Promise<SlotResettlePreview> {
    const slot = await this.requireSlot(sportEventId, seasonSlotId);
    const [yearFrozen, consequence] = await Promise.all([this.deps.years.isFrozen({ seasonSlotId }), this.consequenceOf(slot)]);
    return { canResettle: resettleRefusalOf(slot, yearFrozen, consequence) === null, consequence };
  }

  /**
   * Re-settles the slot: its job, checked, for the root admin's route to start (#3152), and what it
   * does (#3300), as `preview` offered it. 404 SEASON_SLOT_NOT_FOUND for a slot the event does not
   * cover; 409 SEASON_SLOT_NOT_COMPLETED for one not COMPLETED with no COMPLETED squares contest on
   * its Games, which has nothing settled to correct; 409 CHAMPIONSHIP_YEAR_CLOSED in a
   * championship year that takes no change any more. A slot no contest covers is re-settled too: its
   * findings resolve. The request writes nothing but the job, and its refusals read the counts, so
   * the consequence is worked out once, before the job is queued; the job lists its contests by
   * the same filter when it runs.
   */
  async resettleJob(input: { sportEventId: string; seasonSlotId: string; actorUserId: string }): Promise<{ consequence: SlotResettleConsequence; job: BackgroundJobRequest }> {
    const { sportEventId, seasonSlotId, actorUserId } = input;
    const slot = await this.requireSlot(sportEventId, seasonSlotId);
    const [yearFrozen, consequence] = await Promise.all([this.deps.years.isFrozen({ seasonSlotId }), this.consequenceOf(slot)]);
    const refusal = resettleRefusalOf(slot, yearFrozen, consequence);
    if (refusal === 'SEASON_SLOT_NOT_COMPLETED') {
      throw new CodedError(refusal, `Season slot ${seasonSlotId} is ${slot.status}, not COMPLETED, and no squares contest on it has settled: it has nothing settled to correct.`);
    }
    if (refusal === 'CHAMPIONSHIP_YEAR_CLOSED') {
      throw yearClosedRefusal(`Season slot ${seasonSlotId}`);
    }
    this.deps.logger?.info({
      action: 'events.slotResettle.requested',
      userId: actorUserId,
      data: { sportEventId, seasonSlotId, contests: consequence.resettles.contests },
    }, 'A root admin re-settled a Season slot');
    // The Re-settle is its job; the request writes nothing else (18.B).
    return { consequence, job: resettleSlotContestsJob(this.deps.ownRequestJobs, { of: ResettleOf.ROOT_ADMIN, seasonSlotId, sportEventId, requestedAt: this.now() }) };
  }

  /**
   * The automatic Re-settle a change to a result of the settled slot is followed by (#3060,
   * #3346), for an action that changes one to answer before it is taken: what a Re-settle of the
   * slot reaches, worked out by the one function its preview and request answer with. The action
   * itself is refused in a championship year that takes no change any more, before it asks this.
   */
  async automaticResettleOf(slot: EventSlotState): Promise<AutomaticResettle> {
    const { resettles } = await this.consequenceOf(slot);
    return { seasonSlotId: slot.seasonSlotId, resettles };
  }

  /**
   * The slot's Re-settle waiting to run and when it is due (#3346): the one job under the slot's
   * key, a correction's or a root admin's; null when none waits. One read.
   */
  async queuedResettleOf(seasonSlotId: string): Promise<QueuedResettle | null> {
    const dueAt = (await queuedResettlesOf(this.deps.queued, [seasonSlotId])).get(seasonSlotId);
    return dueAt === undefined ? null : { seasonSlotId, dueAt };
  }

  /**
   * The RESETTLE_SLOT_CONTESTS job: one RESETTLE_CONTEST per contest covering the slot (one
   * read here, however many), and the job that closes the slot's findings; nothing but the root
   * admins' word (`endUnchanged`) when its championship year began to close while it waited (#4017). A
   * retry queues them again; each contest job skips a contest already re-settled since the request.
   * A correction's Re-settle (#3060) of a COMPLETED slot whose games no longer complete it waits:
   * settling from a slot half played again would write wrong results. It answers its own next look
   * a check interval out, under the slot's key, and a day after it was first due (`askedAt`) tells
   * the root admins and leaves the findings open.
   */
  async resettleSlotContests(payload: ResettleSlotContestsJobPayload): Promise<BackgroundJobAnswer> {
    const { of, seasonSlotId, sportEventId, requestedAt, askedAt } = payload;
    const slot = await this.requireSlot(sportEventId, seasonSlotId);
    if (await this.deps.years.isFrozen({ seasonSlotId })) return this.endUnchanged(payload, [], []);
    if (of === ResettleOf.CORRECTION && await this.slotPlayedAgain(slot)) {
      const now = this.now();
      if (now.getTime() < new Date(askedAt).getTime() + RESETTLE_GIVE_UP_AFTER_MS) {
        // Its next look is the slot's own job again, under the slot's key, so every correction
        // while it waits joins it, and the findings they raise are resolved by it (#3060). A
        // claimed job holds no key, so waiting in place would let each correction queue another.
        const nextLook = new Date(now.getTime() + this.deps.recheckMs);
        return new QueuesJobs(
          [resettleSlotContestsJob(this.deps.jobs, { of, seasonSlotId, sportEventId, requestedAt: nextLook, askedAt: new Date(askedAt) }, nextLook)],
          () => ({ changedCount: 0, result: { waitingForSlotUntil: nextLook.toISOString() } }),
        );
      }
      this.deps.logger?.error(
        { action: 'events.slotResettle.slotNotComplete', data: { seasonSlotId, sportEventId } },
        'Gave up an automatic Re-settle: the slot\'s games have not completed it again for a day; its findings stay open',
      );
      await this.deps.notices.tellRootAdmins({ seasonSlotId, sportEventId, outcome: 'SLOT_NOT_COMPLETE', contests: [], requestedAt: new Date(askedAt) });
      return { changedCount: 0 };
    }
    const contests = await this.candidatesOf(slot);
    // One job per contest it settles again, and the job that closes the slot's findings (18.B).
    return new QueuesJobs([
      ...contests.map((contest) => resettleContestJob(this.deps.jobs, { contestId: contest.contestId, seasonSlotId, requestedAt })),
      closeResettledSlotFindingsJob(this.deps.jobs, { of, seasonSlotId, sportEventId, requestedAt, askedAt }, new Date(this.now().getTime() + this.deps.recheckMs)),
    ], (queued) => {
      this.deps.logger?.info(
        { action: 'events.slotResettle.queued', data: { seasonSlotId, sportEventId, contests: contests.length } },
        'Queued a re-settle job for each contest of a Re-settle, and the job that closes its findings',
      );
      return { changedCount: queued };
    });
  }

  /**
   * Ends a Re-settle its championship year refused after it was queued (#4017): the contests keep
   * the results they settled on, the slot's findings stay open, and a correction's tells the root
   * admins the year closed, so an accepted correction never passes unseen. `contests` are those
   * it reached, when some were already settled again, and `waiting` those that were not.
   */
  private async endUnchanged(payload: Pick<ResettleSlotContestsJobPayload, 'of' | 'seasonSlotId' | 'sportEventId' | 'askedAt'>, contests: readonly ResettleCandidate[], waiting: readonly ResettleCandidate[]): Promise<BackgroundJobOutcome> {
    const { of, seasonSlotId, sportEventId, askedAt } = payload;
    this.deps.logger?.info(
      { action: 'events.slotResettle.yearClosed', data: { seasonSlotId, sportEventId } },
      'Ended a Re-settle unchanged: the slot\'s championship year takes no change any more',
    );
    if (of === ResettleOf.CORRECTION) await this.deps.notices.tellRootAdmins({ seasonSlotId, sportEventId, outcome: 'YEAR_CLOSED', contests: await this.contestLinesOf(contests, waiting), requestedAt: new Date(askedAt) });
    return { changedCount: 0, result: { yearClosed: true } };
  }

  /**
   * The RESETTLE_CONTEST job: settles one contest again on the slot, then records it re-settled
   * with CONTEST_RESULTS_CORRECTED's jobs, whose email is sent once for this job. A contest already
   * re-settled since the request (a second job for it, queued by a retry of the slot's job) is skipped.
   * One whose championship year began to close before it ran is left as it settled and not recorded
   * re-settled (#4017): the slot's closing job tells it.
   */
  async resettleContest(payload: ResettleContestJobPayload, context: Pick<BackgroundJobContext, 'jobId'>): Promise<BackgroundJobOutcome> {
    const requestedAt = new Date(payload.requestedAt);
    if (resettledSince(await this.deps.resettles.findResettledAt(payload.contestId), requestedAt)) {
      this.deps.logger?.info(
        { action: 'events.slotResettle.contestSkipped', data: { contestId: payload.contestId, seasonSlotId: payload.seasonSlotId } },
        'Skipped re-settling a contest already re-settled since the Re-settle was asked for',
      );
      return { changedCount: 0 };
    }
    const settled = await this.deps.settlement.resettleContest(payload.contestId, { seasonSlotId: payload.seasonSlotId, settleAt: this.now() });
    if (settled.yearClosed) {
      this.deps.logger?.info(
        { action: 'events.slotResettle.contestYearClosed', data: { contestId: payload.contestId, seasonSlotId: payload.seasonSlotId } },
        'Left a contest as it settled: its championship year takes no change any more',
      );
      return { changedCount: 0, result: { yearClosed: true } };
    }
    const changedCount = settled.slotsSettled + settled.standingsUpserted;
    // A contest that froze nothing for the slot (one still waiting on later slots, or a squares
    // board whose Game is no longer decided) has no corrected result: it is still recorded
    // re-settled, so the close job completes, but its commissioners get no "Results corrected".
    if (changedCount === 0) {
      await this.deps.resettles.markResettled(payload.contestId, this.now(), []);
      this.deps.logger?.info(
        { action: 'events.slotResettle.contestUnchanged', data: { contestId: payload.contestId, seasonSlotId: payload.seasonSlotId } },
        'Re-settled a contest that had nothing settled for the slot: no results corrected',
      );
      return { changedCount };
    }
    const followUps = await this.deps.domainEvents.collect({
      type: DomainEventType.CONTEST_RESULTS_CORRECTED,
      contestId: payload.contestId,
      seasonSlotId: payload.seasonSlotId,
      resettleJobId: context.jobId,
    });
    await this.deps.resettles.markResettled(payload.contestId, this.now(), followUps.jobs);
    followUps.queued();
    return { changedCount };
  }

  /**
   * The CLOSE_RESETTLED_SLOT_FINDINGS job: once every contest covering the slot has been
   * settled again since the request, resolves the slot's findings last seen before it. When the
   * championship year began to close before all of them were, it ends there (`endUnchanged`, #4017).
   * Until then it runs again at the regular check, which is no error; past `giveUpAt` it stops and leaves
   * them open, since a contest's job failed for good.
   */
  async closeResettledSlotFindings(payload: CloseResettledSlotFindingsJobPayload): Promise<BackgroundJobAnswer> {
    const requestedAt = new Date(payload.requestedAt);
    const candidates = await this.candidatesOf(await this.requireSlot(payload.sportEventId, payload.seasonSlotId));
    const waiting = candidates.filter((contest) => !resettledSince(contest.resettledAt, requestedAt));
    const now = this.now();
    const tell = async (outcome: 'RESETTLED' | 'CONTESTS_NOT_RESETTLED') => {
      if (payload.of !== ResettleOf.CORRECTION) return;
      await this.deps.notices.tellRootAdmins({
        seasonSlotId: payload.seasonSlotId,
        sportEventId: payload.sportEventId,
        outcome,
        contests: await this.contestLinesOf(candidates, waiting),
        requestedAt: new Date(payload.askedAt),
      });
    };
    if (waiting.length > 0 && await this.deps.years.isFrozen({ seasonSlotId: payload.seasonSlotId })) {
      return this.endUnchanged(payload, candidates, waiting);
    }
    if (waiting.length > 0) {
      if (now.getTime() >= new Date(payload.giveUpAt).getTime()) {
        this.deps.logger?.warn(
          { action: 'events.slotResettle.gaveUp', data: { seasonSlotId: payload.seasonSlotId, contestIds: waiting.map((contest) => contest.contestId) } },
          'Gave up closing a re-settled slot\'s findings: some of its contests were never settled again; they stay open',
        );
        await tell('CONTESTS_NOT_RESETTLED');
        return { changedCount: 0, result: { contestsNotResettled: waiting.length } };
      }
      return new RunAgainLater(new Date(now.getTime() + this.deps.recheckMs), `${waiting.length} contest(s) not settled again yet`);
    }
    const resolved = await this.deps.findings.resolveResettledSlot(payload.seasonSlotId, requestedAt);
    await tell('RESETTLED');
    this.deps.logger?.info(
      { action: 'events.slotResettle.finished', data: { seasonSlotId: payload.seasonSlotId, findingsResolved: resolved } },
      'Finished a Re-settle: every contest settled again, and the slot\'s findings resolved',
    );
    return { changedCount: resolved };
  }

  /**
   * The contests a Re-settle of the slot reaches: every one covering a COMPLETED slot, and only the
   * COMPLETED squares contests of a slot still in play (#2019).
   */
  private candidatesOf(slot: EventSlotState) {
    return this.deps.resettles.findCandidates(slot, candidateFilterOf(slot, this.deps.contestTypeDefinitions.allDefinitions()));
  }

  /** Each contest's line in the root admins' email, with its league's name: settled again, or still `waiting`. */
  private async contestLinesOf(contests: readonly ResettleCandidate[], waiting: readonly ResettleCandidate[]): Promise<SlotResettleContestLine[]> {
    const leagueNames = new Map((await this.deps.leagues.findNames(contests.map((contest) => contest.leagueId))).map((league) => [league.id, league.name]));
    return contests.flatMap(({ contestId, contestName, leagueId }) => {
      const leagueName = leagueNames.get(leagueId);
      // A league deleted between the two reads took its contests with it.
      if (leagueName === undefined) return [];
      return [{ contestName, leagueName, state: waiting.some((other) => other.contestId === contestId) ? 'NOT_RESETTLED' as const : 'RESETTLED' as const }];
    });
  }

  /**
   * What a Re-settle of the slot does (#3300): the contests `candidatesOf` lists, counted by the
   * same filter. The one function behind the preview and the request's answer. A Re-settle settles again what already settled, and that
   * cannot be taken back.
   */
  private async consequenceOf(slot: EventSlotState): Promise<SlotResettleConsequence> {
    return { resettles: await this.deps.resettles.countCandidates(slot, candidateFilterOf(slot, this.deps.contestTypeDefinitions.allDefinitions())), undoable: false };
  }

  /**
   * Whether a COMPLETED slot's games no longer complete it (#3060), by its event's scoring family:
   * the slot is being played again, and a Re-settle now would settle half its results.
   */
  private async slotPlayedAgain({ sportEventId, seasonSlotId, status }: EventSlotState): Promise<boolean> {
    if (status !== SeasonSlotStatus.COMPLETED) return false;
    const play = await this.deps.slotPlays.findOfSlot({ sportEventId, seasonSlotId });
    if (play === null) return false;
    const event = await this.deps.sportEvents.findScoringFamily(sportEventId);
    if (!event) throw new CodedError('SPORT_EVENT_NOT_FOUND', `Sport event ${sportEventId} was not found.`);
    return isSlotChangedAfterCompleted(event.scoringFamily, { current: status, ...play });
  }

  private async requireSlot(sportEventId: string, seasonSlotId: string) {
    const [slot] = await this.deps.slots.findSlots([{ sportEventId, seasonSlotId }]);
    if (slot === undefined) {
      throw new CodedError('SEASON_SLOT_NOT_FOUND', `Sport event ${sportEventId} covers no Season slot ${seasonSlotId}.`);
    }
    return slot;
  }
}
