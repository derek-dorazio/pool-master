/**
 * Re-settle (18.B, plan §9c, domain-model-concepts §4 *Not in the model*): a root admin corrects a Season slot whose results changed
 * after it completed. The feed's new value is always stored and settled results stay frozen until
 * then; a finding (`RESETTLE_FINDING_KINDS`) tells a root admin, who re-settles the slot here.
 *
 * Every contest covering the slot is settled again through the one settlement path
 * (`ContestSettlementService.resettleContest`), completed ones included, but a contest whose
 * league has closed its championship year: its results stand, and it is listed as skipped. A slot
 * still in play has settled nothing but its COMPLETED squares contests, which settle with their
 * Game (#2019): a Re-settle of it reaches those alone, never a pick'em still being played.
 *
 * The request queues one job, RESETTLE_SLOT_CONTESTS, as the root admin who asked. That job queues
 * one RESETTLE_CONTEST per contest and one CLOSE_RESETTLED_SLOT_FINDINGS. Each contest job settles
 * its contest again and records `Contest.resettledAt` with CONTEST_RESULTS_CORRECTED's jobs (the
 * boards' rebuild and the commissioners' "Results corrected" email, sent once per contest job),
 * those only when the settlement froze or rewrote something for the contest. The
 * close job looks every 10 minutes until every contest has been re-settled since the request, then
 * resolves the slot's findings last seen before it; past a day it gives up and leaves them open,
 * so a Re-settle whose contest job failed for good is seen and can be asked for again. The jobs'
 * rows are the Re-settle's record: no table of its own.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { ContestResettleRepository, ResettleCandidate, SlotStatusRepository } from '@poolmaster/shared/db';
import { ContestStatus, ContestType, SeasonSlotStatus, type BackgroundJobOutcome } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import { RunAgainLater, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { BackgroundJobContext } from '../background-jobs/background-job-runner';
import type { ContestSettlementService } from '../contests/contest-settlement-service';
import { DomainEventType, type DomainEvents } from '../domain-events';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { SportEventError } from './errors';
import {
  RESETTLE_CHECK_EVERY_MS,
  closeResettledSlotFindingsJob,
  resettleContestJob,
  resettleSlotContestsJob,
  type CloseResettledSlotFindingsJobPayload,
  type ResettleContestJobPayload,
  type ResettleSlotContestsJobPayload,
} from './slot-resettle-job-requests';

export interface SlotResettleServiceDeps {
  slots: Pick<SlotStatusRepository, 'findBySportEvent'>;
  resettles: ContestResettleRepository;
  settlement: Pick<ContestSettlementService, 'resettleContest'>;
  findings: Pick<ProviderSyncFindingService, 'resolveResettledSlot'>;
  domainEvents: Pick<DomainEvents, 'collect'>;
  /** The request queues the Re-settle's job, and that job fans out (`poolmaster-allow-direct-job`). */
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** What a Re-settle reaches: the contests covering the slot, each closed year's listed as skipped. */
export interface SlotResettlePlan {
  seasonSlotId: string;
  contests: ResettleCandidate[];
  /** How many of them are settled again: those in a year still open. */
  contestsReached: number;
  /**
   * Whether the slot can be re-settled: false when contests cover it and every one is in a closed
   * year, which the request refuses with 409 CHAMPIONSHIP_YEAR_CLOSED. A slot no contest covers can.
   */
  canResettle: boolean;
}

/** The plan for the contests covering a slot: the one place the reach and the closed-year refusal are decided. */
function planOf(seasonSlotId: string, contests: ResettleCandidate[]): SlotResettlePlan {
  const contestsReached = contests.filter((contest) => !contest.yearClosed).length;
  return { seasonSlotId, contests, contestsReached, canResettle: contests.length === 0 || contestsReached > 0 };
}

/** Whether a contest has been settled again since the Re-settle was asked for. */
function resettledSince(resettledAt: Date | null, requestedAt: Date): boolean {
  return resettledAt !== null && resettledAt.getTime() >= requestedAt.getTime();
}

export class SlotResettleService {
  constructor(private readonly deps: SlotResettleServiceDeps) {}

  private now(): Date {
    return this.deps.now();
  }

  /**
   * The contests a Re-settle of the slot would reach, for the root admin's confirm. 404
   * SEASON_SLOT_NOT_FOUND for a slot the event does not cover.
   */
  async preview(sportEventId: string, seasonSlotId: string): Promise<SlotResettlePlan> {
    const slot = await this.requireSlot(sportEventId, seasonSlotId);
    return planOf(seasonSlotId, await this.candidatesOf(slot));
  }

  /**
   * Re-settles the slot: queues its job, as the root admin who asked, and answers the plan it
   * carries out. 404 SEASON_SLOT_NOT_FOUND for a slot the event does not cover; 409
   * SEASON_SLOT_NOT_COMPLETED for one not COMPLETED with no COMPLETED squares contest on its Games,
   * which has nothing settled to correct; 409
   * CHAMPIONSHIP_YEAR_CLOSED when every contest covering it is in a closed year. A slot no contest
   * covers is re-settled too: its findings resolve.
   */
  async resettle(input: { sportEventId: string; seasonSlotId: string; actorUserId: string }): Promise<SlotResettlePlan> {
    const { sportEventId, seasonSlotId, actorUserId } = input;
    const slot = await this.requireSlot(sportEventId, seasonSlotId);
    const candidates = await this.candidatesOf(slot);
    if (slot.status !== SeasonSlotStatus.COMPLETED && candidates.length === 0) {
      throw new SportEventError(`Season slot ${seasonSlotId} is ${slot.status}, not COMPLETED, and no squares contest on it has settled: it has nothing settled to correct.`, 'SEASON_SLOT_NOT_COMPLETED', 409);
    }
    const plan = planOf(seasonSlotId, candidates);
    if (!plan.canResettle) {
      throw new SportEventError(`Every contest covering Season slot ${seasonSlotId} is in a championship year its league has closed.`, 'CHAMPIONSHIP_YEAR_CLOSED', 409);
    }
    // poolmaster-allow-direct-job: the Re-settle is its job; the request writes nothing else (18.B)
    await this.deps.jobs.enqueueAll([resettleSlotContestsJob(this.deps.jobs, { seasonSlotId, sportEventId, requestedAt: this.now() })]);
    this.deps.logger?.info({
      action: 'events.slotResettle.requested',
      userId: actorUserId,
      data: { sportEventId, seasonSlotId, contests: plan.contestsReached, skippedClosedYear: plan.contests.length - plan.contestsReached },
    }, 'A root admin re-settled a Season slot');
    return plan;
  }

  /**
   * The RESETTLE_SLOT_CONTESTS job: one RESETTLE_CONTEST per contest covering the slot in a year
   * still open (one read here, however many), and the job that closes the slot's findings. A
   * retry queues them again; each contest job skips a contest already re-settled since the request.
   */
  async resettleSlotContests(payload: ResettleSlotContestsJobPayload): Promise<BackgroundJobOutcome> {
    const { seasonSlotId, sportEventId, requestedAt } = payload;
    const contests = (await this.candidatesOf(await this.requireSlot(sportEventId, seasonSlotId))).filter((contest) => !contest.yearClosed);
    // poolmaster-allow-direct-job: a Re-settle's job fans out one job per contest it settles again (18.B)
    const queued = await this.deps.jobs.enqueueAll([
      ...contests.map((contest) => resettleContestJob(this.deps.jobs, { contestId: contest.contestId, seasonSlotId, requestedAt })),
      closeResettledSlotFindingsJob(this.deps.jobs, { seasonSlotId, sportEventId, requestedAt }, this.now()),
    ]);
    this.deps.logger?.info(
      { action: 'events.slotResettle.queued', data: { seasonSlotId, sportEventId, contests: contests.length } },
      'Queued a re-settle job for each contest of a Re-settle, and the job that closes its findings',
    );
    return { changedCount: queued };
  }

  /**
   * The RESETTLE_CONTEST job: settles one contest again on the slot, then records it re-settled
   * with CONTEST_RESULTS_CORRECTED's jobs, whose email is sent once for this job. A contest already
   * re-settled since the request (a second job for it, queued by a retry of the slot's job) is skipped.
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
   * The CLOSE_RESETTLED_SLOT_FINDINGS job: once every contest covering the slot in an open year
   * has been settled again since the request, resolves the slot's findings last seen before it.
   * Until then it runs again in 10 minutes, which is no error; past `giveUpAt` it stops and leaves
   * them open, since a contest's job failed for good.
   */
  async closeResettledSlotFindings(payload: CloseResettledSlotFindingsJobPayload): Promise<BackgroundJobAnswer> {
    const requestedAt = new Date(payload.requestedAt);
    const waiting = (await this.candidatesOf(await this.requireSlot(payload.sportEventId, payload.seasonSlotId)))
      .filter((contest) => !contest.yearClosed && !resettledSince(contest.resettledAt, requestedAt));
    const now = this.now();
    if (waiting.length > 0) {
      if (now.getTime() >= new Date(payload.giveUpAt).getTime()) {
        this.deps.logger?.warn(
          { action: 'events.slotResettle.gaveUp', data: { seasonSlotId: payload.seasonSlotId, contestIds: waiting.map((contest) => contest.contestId) } },
          'Gave up closing a re-settled slot\'s findings: some of its contests were never settled again; they stay open',
        );
        return { changedCount: 0, result: { contestsNotResettled: waiting.length } };
      }
      return new RunAgainLater(new Date(now.getTime() + RESETTLE_CHECK_EVERY_MS), `${waiting.length} contest(s) not settled again yet`);
    }
    const resolved = await this.deps.findings.resolveResettledSlot(payload.seasonSlotId, requestedAt);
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
  private candidatesOf(slot: { seasonSlotId: string; status: SeasonSlotStatus }) {
    return slot.status === SeasonSlotStatus.COMPLETED
      ? this.deps.resettles.findCandidates(slot.seasonSlotId)
      : this.deps.resettles.findCandidates(slot.seasonSlotId, { contestType: ContestType.SQUARES, status: ContestStatus.COMPLETED });
  }

  private async requireSlot(sportEventId: string, seasonSlotId: string) {
    const slot = (await this.deps.slots.findBySportEvent(sportEventId)).find((each) => each.seasonSlotId === seasonSlotId);
    if (slot === undefined) {
      throw new SportEventError(`Sport event ${sportEventId} covers no Season slot ${seasonSlotId}.`, 'SEASON_SLOT_NOT_FOUND', 404);
    }
    return slot;
  }
}
