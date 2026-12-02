/**
 * Re-settle (18.B, plan §9c, ADR 0013): a root admin corrects a Season slot whose results changed
 * after it completed. The feed's new value is always stored and settled results stay frozen until
 * then; a finding (`RESETTLE_FINDING_KINDS`) tells a root admin, who re-settles the slot here.
 *
 * Every contest covering the slot is settled again through the one settlement path
 * (`ContestSettlementService.resettleContest`), completed ones included, but a contest whose
 * league has closed its championship year: its results stand, and it is listed as skipped. The
 * request records the Re-settle (`SeasonSlotResettle`, the audit record: who, which slot, when and
 * the contests it changes) with its one job; that job queues one job per contest, and each writes
 * CONTEST_RESULTS_CORRECTED with its contest marked done (the boards' rebuild and the
 * commissioners' "Results corrected" email). The last contest done resolves the slot's findings,
 * so a re-settle that fails part way leaves them open.
 */

import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { ResettleCandidate, SeasonSlotResettleRepository, SlotStatusRepository } from '@poolmaster/shared/db';
import { SeasonSlotStatus, type BackgroundJobOutcome } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import type { ContestSettlementService } from '../contests/contest-settlement-service';
import { DomainEventType, type DomainEvents } from '../domain-events';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { SportEventError } from './errors';
import { resettleContestJob, type ResettleContestJobPayload, type ResettleSlotContestsJobPayload } from './slot-resettle-job-requests';

export interface SlotResettleServiceDeps {
  slots: Pick<SlotStatusRepository, 'findBySportEvent'>;
  resettles: SeasonSlotResettleRepository;
  settlement: Pick<ContestSettlementService, 'resettleContest'>;
  findings: Pick<ProviderSyncFindingService, 'resolveResettledSlot'>;
  domainEvents: Pick<DomainEvents, 'collect'>;
  /** The fan-out job writes one job per contest (`poolmaster-allow-direct-job`). */
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  newId?: () => string;
  now?: () => Date;
  logger?: FastifyBaseLogger;
}

/** What a Re-settle reaches: the contests covering the slot, each closed year's listed as skipped. */
export interface SlotResettlePlan {
  seasonSlotId: string;
  contests: ResettleCandidate[];
}

export class SlotResettleService {
  constructor(private readonly deps: SlotResettleServiceDeps) {}

  /**
   * The contests a Re-settle of the slot would reach, for the root admin's confirm. 404
   * SEASON_SLOT_NOT_FOUND for a slot the event does not cover.
   */
  async preview(sportEventId: string, seasonSlotId: string): Promise<SlotResettlePlan> {
    await this.requireSlot(sportEventId, seasonSlotId);
    return { seasonSlotId, contests: await this.deps.resettles.findCandidates(seasonSlotId) };
  }

  /**
   * Re-settles the slot: records the Re-settle and its contests with its job, and answers the plan
   * it carries out. 404 SEASON_SLOT_NOT_FOUND for a slot the event does not cover; 409
   * SEASON_SLOT_NOT_COMPLETED for one not COMPLETED, which has nothing settled to correct; 409
   * CHAMPIONSHIP_YEAR_CLOSED when every contest covering it is in a closed year. A slot no contest
   * covers is re-settled too: its findings resolve.
   */
  async resettle(input: { sportEventId: string; seasonSlotId: string; actorUserId: string }): Promise<SlotResettlePlan> {
    const { sportEventId, seasonSlotId, actorUserId } = input;
    const slot = await this.requireSlot(sportEventId, seasonSlotId);
    if (slot.status !== SeasonSlotStatus.COMPLETED) {
      throw new SportEventError(`Season slot ${seasonSlotId} is ${slot.status}, not COMPLETED: it has nothing settled to correct.`, 'SEASON_SLOT_NOT_COMPLETED', 409);
    }
    const contests = await this.deps.resettles.findCandidates(seasonSlotId);
    const open = contests.filter((contest) => !contest.yearClosed);
    if (contests.length > 0 && open.length === 0) {
      throw new SportEventError(`Every contest covering Season slot ${seasonSlotId} is in a championship year its league has closed.`, 'CHAMPIONSHIP_YEAR_CLOSED', 409);
    }
    const seasonSlotResettleId = this.deps.newId?.() ?? randomUUID();
    const resettledAt = this.deps.now?.() ?? new Date();
    const followUps = await this.deps.domainEvents.collect({ type: DomainEventType.SEASON_SLOT_RESETTLE_REQUESTED, seasonSlotResettleId, seasonSlotId, sportEventId });
    await this.deps.resettles.create({ id: seasonSlotResettleId, seasonSlotId, resettledByUserId: actorUserId, resettledAt, contestIds: open.map((contest) => contest.contestId) }, followUps.jobs);
    followUps.queued();
    this.deps.logger?.info({
      action: 'events.slotResettle.requested',
      userId: actorUserId,
      data: { sportEventId, seasonSlotId, seasonSlotResettleId, contests: open.length, skippedClosedYear: contests.length - open.length },
    }, 'A root admin re-settled a Season slot');
    return { seasonSlotId, contests };
  }

  /**
   * The RESETTLE_SLOT_CONTESTS job: one RESETTLE_CONTEST per contest of the Re-settle still to
   * settle (one read here, however many). A Re-settle with no contest resolves the slot's findings
   * at once. A retry queues nothing new: each contest's job is deduplicated while it waits.
   */
  async resettleSlotContests(payload: ResettleSlotContestsJobPayload): Promise<BackgroundJobOutcome> {
    const rows = await this.deps.resettles.findContests(payload.seasonSlotResettleId);
    if (rows.length === 0) {
      return { changedCount: await this.deps.findings.resolveResettledSlot(payload.seasonSlotId) };
    }
    const toSettle = rows.filter((row) => row.settledAt === null);
    // poolmaster-allow-direct-job: a Re-settle's job fans out one job per contest it settles again (18.B)
    const queued = await this.deps.jobs.enqueueAll(toSettle.map((row) => resettleContestJob(this.deps.jobs, row.id)));
    this.deps.logger?.info(
      { action: 'events.slotResettle.queued', data: { seasonSlotResettleId: payload.seasonSlotResettleId, seasonSlotId: payload.seasonSlotId, contests: toSettle.length, queued } },
      'Queued a re-settle job for each contest of a Re-settle',
    );
    return { changedCount: queued };
  }

  /**
   * The RESETTLE_CONTEST job: settles one contest again on the slot, then marks it done with
   * CONTEST_RESULTS_CORRECTED's jobs. The last of the Re-settle's contests to finish resolves the
   * slot's findings. A retry after the contest was marked settles nothing again.
   */
  async resettleContest(payload: ResettleContestJobPayload): Promise<BackgroundJobOutcome> {
    const row = await this.deps.resettles.findContest(payload.seasonSlotResettleContestId);
    if (row === null) return { changedCount: 0 };
    let changedCount = 0;
    if (row.settledAt === null) {
      const settled = await this.deps.settlement.resettleContest(row.contestId, { seasonSlotId: row.seasonSlotId, settleAt: row.resettledAt });
      changedCount = settled.slotsSettled + settled.standingsUpserted;
    }
    const followUps = await this.deps.domainEvents.collect({
      type: DomainEventType.CONTEST_RESULTS_CORRECTED,
      contestId: row.contestId,
      seasonSlotId: row.seasonSlotId,
      seasonSlotResettleId: row.seasonSlotResettleId,
    });
    const { marked, remaining } = await this.deps.resettles.markSettled(row.id, this.deps.now?.() ?? new Date(), followUps.jobs);
    if (marked) followUps.queued();
    if (remaining === 0) {
      const resolved = await this.deps.findings.resolveResettledSlot(row.seasonSlotId);
      this.deps.logger?.info(
        { action: 'events.slotResettle.finished', data: { seasonSlotResettleId: row.seasonSlotResettleId, seasonSlotId: row.seasonSlotId, findingsResolved: resolved } },
        'Finished a Re-settle: every contest settled again, and the slot\'s findings resolved',
      );
    }
    return { changedCount };
  }

  private async requireSlot(sportEventId: string, seasonSlotId: string) {
    const slot = (await this.deps.slots.findBySportEvent(sportEventId)).find((each) => each.seasonSlotId === seasonSlotId);
    if (slot === undefined) {
      throw new SportEventError(`Sport event ${sportEventId} covers no Season slot ${seasonSlotId}.`, 'SEASON_SLOT_NOT_FOUND', 404);
    }
    return slot;
  }
}
