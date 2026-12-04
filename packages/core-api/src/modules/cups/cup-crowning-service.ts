/**
 * Cup crowning (#2036, plan §9c *Cup crowning*): the jobs `cup-crowning-job-requests.ts` queues.
 * A cup crowns on its own once it is due (`CupService.crowningOf`): every slot it covers has
 * finished and every contest it counts is final. The crowning freezes its standings and the
 * points profile they were scored on, guarded on OPEN so it happens once, and collects the
 * follow-ups of CUP_CROWNED in the same write. A root admin's correction to a contest a crowned
 * cup counts moves nothing and raises CUP_CHANGED_AFTER_CROWNING for them.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { CupRepository } from '@poolmaster/shared/db';
import { CupStatus, ProviderSyncFindingKind, ProviderSyncFindingSeverity, type Cup } from '@poolmaster/shared/domain';
import { DomainEventType } from '../domain-events/domain-event';
import type { DomainEvents } from '../domain-events/domain-events';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { CrownDueCupsOf, type CrownDueCupsJobPayload, type FlagCrownedCupCorrectionJobPayload } from './cup-crowning-job-requests';
import type { CupService } from './service';

export interface CupCrowningServiceDeps {
  cups: Pick<CupRepository, 'crown'>;
  standings: Pick<CupService, 'crowningOf' | 'cupsCountingContest' | 'openCupsCoveringSlot'>;
  domainEvents: Pick<DomainEvents, 'collect'>;
  findings: Pick<ProviderSyncFindingService, 'raise'>;
  now?: () => Date;
  logger?: Pick<FastifyBaseLogger, 'debug' | 'info'>;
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

  /** The CROWN_DUE_CUPS job: crowns each open cup the contest or the slot touches that is due. */
  async crownDueCups(payload: CrownDueCupsJobPayload): Promise<CupCrowningResult> {
    const cups = payload.of === CrownDueCupsOf.CONTEST
      ? (await this.deps.standings.cupsCountingContest(payload.contestId)).filter((cup) => cup.status === CupStatus.OPEN)
      : await this.deps.standings.openCupsCoveringSlot(payload.seasonSlotId);
    let changedCount = 0;
    for (const cup of cups) {
      if (await this.crownIfDue(cup)) changedCount += 1;
    }
    return { changedCount };
  }

  /**
   * The FLAG_CROWNED_CUP_CORRECTION job: a Re-settled contest that a crowned cup counts raises one
   * CUP_CHANGED_AFTER_CROWNING finding on the re-settled slot. The crowned standings do not move.
   */
  async flagCrownedCupCorrection(payload: FlagCrownedCupCorrectionJobPayload): Promise<CupCrowningResult> {
    const crowned = (await this.deps.standings.cupsCountingContest(payload.contestId)).filter((cup) => cup.status === CupStatus.CROWNED);
    const first = crowned.at(0);
    if (first === undefined) return { changedCount: 0 };
    await this.deps.findings.raise([{
      kind: ProviderSyncFindingKind.CUP_CHANGED_AFTER_CROWNING,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: first.sportLeagueId,
      sportEventId: null,
      providerId: null,
      providerValue: null,
      providerValueName: null,
      seasonSlotId: payload.seasonSlotId,
    }]);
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
    const followUps = await this.deps.domainEvents.collect({ type: DomainEventType.CUP_CROWNED, cupId: cup.id, leagueId: cup.leagueId, championshipYear: cup.seasonYear });
    const crowned = await this.deps.cups.crown(cup.id, { crownedAt: this.now(), ...crowning }, followUps.jobs);
    if (crowned === null) return false;
    followUps.queued();
    this.deps.logger?.info({ action: 'cup.crown', data: { leagueId: cup.leagueId, cupId: cup.id, squadCount: crowning.standings.length } }, 'Crowned a cup');
    return true;
  }
}
