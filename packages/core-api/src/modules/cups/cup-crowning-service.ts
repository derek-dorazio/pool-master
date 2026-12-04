/**
 * Cup crowning (#2036, plan §9c *Cup crowning*): the jobs `cup-crowning-job-requests.ts` queues.
 * A cup crowns on its own once it is due (`CupService.crowningOf`): every slot it covers has
 * finished and every contest it counts is final. The crowning freezes its standings and the
 * points profile they were scored on, guarded on OPEN so it happens once, and collects the
 * follow-ups of CUP_CROWNED in the same write. A root admin's correction to a contest a crowned
 * cup counts moves nothing and raises CUP_CHANGED_AFTER_CROWNING for them. A cup whose slots have
 * all finished but whose contest never goes final would hold its year open unseen, so the slot's
 * job waits out a grace period and then raises CUP_WAITING_ON_CONTEST.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { CupRepository } from '@poolmaster/shared/db';
import { CupStatus, ProviderSyncFindingKind, ProviderSyncFindingSeverity, type Cup } from '@poolmaster/shared/domain';
import { RunAgainLater, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { DomainEventType } from '../domain-events/domain-event';
import type { DomainEvents } from '../domain-events/domain-events';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { CUP_CROWNING_GRACE_MS, CrownDueCupsOf, type CrownDueCupsJobPayload, type FlagCrownedCupCorrectionJobPayload } from './cup-crowning-job-requests';
import type { CupService } from './service';


export interface CupCrowningServiceDeps {
  cups: Pick<CupRepository, 'crown'>;
  standings: Pick<CupService, 'ensureCups' | 'crowningOf' | 'crowningHoldOf' | 'cupsCountingContest' | 'openCupsCoveringSlot'>;
  domainEvents: Pick<DomainEvents, 'collect'>;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfCup'>;
  now?: () => Date;
  logger?: Pick<FastifyBaseLogger, 'debug' | 'info' | 'warn'>;
}

/** How many cups a run crowned or flagged, as a job answers. */
export interface CupCrowningResult {
  changedCount: number;
}

export class CupCrowningService {
  private readonly now: () => Date;

  constructor(private readonly deps: CupCrowningServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * The CROWN_DUE_CUPS job: crowns each open cup the contest or the slot touches that is due. A
   * contest's run first makes any cup it counts in that is missing, since the cup is made after the
   * contest's create and a miss there would otherwise last. A slot's run looks again at a cup whose
   * slots have all finished but whose contests have not: it waits until the grace period after the
   * last slot ends, then raises CUP_WAITING_ON_CONTEST for it.
   */
  async crownDueCups(payload: CrownDueCupsJobPayload): Promise<BackgroundJobAnswer> {
    if (payload.of === CrownDueCupsOf.CONTEST) {
      await this.deps.standings.ensureCups(payload.contestId);
      const cups = (await this.deps.standings.cupsCountingContest(payload.contestId)).filter((cup) => cup.status === CupStatus.OPEN);
      let changedCount = 0;
      for (const cup of cups) {
        if (await this.crownIfDue(cup)) changedCount += 1;
      }
      return { changedCount };
    }
    let changedCount = 0;
    let wakeAt: Date | null = null;
    for (const cup of await this.deps.standings.openCupsCoveringSlot(payload.seasonSlotId)) {
      if (await this.crownIfDue(cup)) {
        changedCount += 1;
        continue;
      }
      const raiseAt = await this.raiseAtIfHeld(cup);
      if (raiseAt !== null && (wakeAt === null || raiseAt.getTime() < wakeAt.getTime())) wakeAt = raiseAt;
    }
    if (wakeAt !== null) return new RunAgainLater(wakeAt, 'a cup waits on a contest that is not final yet');
    return { changedCount };
  }

  /**
   * The FLAG_CROWNED_CUP_CORRECTION job: a Re-settled contest that a crowned cup counts raises one
   * CUP_CHANGED_AFTER_CROWNING finding on the re-settled slot. The crowned standings do not move.
   */
  async flagCrownedCupCorrection(payload: FlagCrownedCupCorrectionJobPayload): Promise<CupCrowningResult> {
    const crowned = (await this.deps.standings.cupsCountingContest(payload.contestId)).filter((cup) => cup.status === CupStatus.CROWNED);
    if (crowned.length === 0) return { changedCount: 0 };
    await this.deps.findings.raise(crowned.map((cup) => ({
      kind: ProviderSyncFindingKind.CUP_CHANGED_AFTER_CROWNING,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: cup.sportLeagueId,
      sportEventId: null,
      providerId: null,
      providerValue: null,
      providerValueName: null,
      seasonSlotId: payload.seasonSlotId,
      cupId: cup.id,
    })));
    this.deps.logger?.info({ action: 'cup.crowned.corrected', data: { ...payload, cupIds: crowned.map((cup) => cup.id) } }, 'A Re-settle corrected a contest that crowned cups count; their standings stay as crowned');
    return { changedCount: crowned.length };
  }

  /** Crowns the cup when it is due; false while it is not, or when another run crowned it first. */
  private async crownIfDue(cup: Cup): Promise<boolean> {
    const crowning = await this.deps.standings.crowningOf(cup);
    if (crowning === null) {
      this.deps.logger?.debug({ action: 'cup.crown.notDue', data: { cupId: cup.id } }, 'Cup not due to crown');
      return false;
    }
    const followUps = await this.deps.domainEvents.collect({ type: DomainEventType.CUP_CROWNED, cupId: cup.id, leagueId: cup.leagueId, championshipYear: cup.championshipYear });
    const crowned = await this.deps.cups.crown(cup.id, { crownedAt: this.now(), ...crowning }, followUps.jobs);
    if (crowned === null) return false;
    followUps.queued();
    await this.deps.findings.resolveOfCup({ kind: ProviderSyncFindingKind.CUP_WAITING_ON_CONTEST, cupId: cup.id });
    this.deps.logger?.info({ action: 'cup.crown', data: { leagueId: cup.leagueId, cupId: cup.id, squadCount: crowning.standings.length } }, 'Crowned a cup');
    return true;
  }

  /**
   * For a cup that is not due: when every slot it covers has finished and a counted contest is not
   * final, raises CUP_WAITING_ON_CONTEST once the grace period after its last slot has passed (at
   * once when that end is unknown), else answers when to look again. Null when nothing holds it,
   * or the finding is raised.
   */
  private async raiseAtIfHeld(cup: Cup): Promise<Date | null> {
    const hold = await this.deps.standings.crowningHoldOf(cup);
    if (hold === null) return null;
    const raiseAt = hold.lastSlotEndsAt === null ? null : new Date(hold.lastSlotEndsAt.getTime() + CUP_CROWNING_GRACE_MS);
    if (raiseAt !== null && this.now().getTime() < raiseAt.getTime()) return raiseAt;
    await this.deps.findings.raise([{
      kind: ProviderSyncFindingKind.CUP_WAITING_ON_CONTEST,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: cup.sportLeagueId,
      sportEventId: null,
      providerId: null,
      providerValue: null,
      providerValueName: null,
      cupId: cup.id,
    }]);
    this.deps.logger?.warn({ action: 'cup.crown.heldByContest', data: { leagueId: cup.leagueId, cupId: cup.id, contestIds: hold.contestIds } }, 'A cup\'s slots have all finished and a contest it counts is still not final');
    return null;
  }
}
