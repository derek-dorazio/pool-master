/**
 * Cup crowning (#2036, plan §9c *Cup crowning*): the jobs `cup-crowning-job-requests.ts` queues.
 * A cup crowns on its own once it is due (`CupService.crowningOf`): every slot it covers has
 * finished, an all-slots cup's Season has its schedule stated complete (#2644), and every contest
 * it counts is final. The crowning freezes its standings and the
 * points profile they were scored on, guarded on OPEN so it happens once. A root admin's correction to a contest a crowned
 * cup counts moves nothing and raises CUP_CHANGED_AFTER_CROWNING for them. A cup whose slots have
 * all finished but whose contest never goes final would hold its year open unseen, so the cup's
 * job waits out a grace period and then raises CUP_WAITING_ON_CONTEST. A slot's job crowns no cup
 * itself: cups are office leagues', so it queues one job per cup it covers (#2915).
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { CupCrownResult, CupRepository } from '@poolmaster/shared/db';
import type { JobRequests } from '../background-jobs/background-job-queue';
import { CupStatus, ProviderSyncFindingKind, ProviderSyncFindingSeverity, type Cup } from '@poolmaster/shared/domain';
import { DISCARD_BACKGROUND_JOB, QueuesJobs, RunAgainLater, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { CUP_CROWNING_GRACE_MS, CrownDueCupsOf, crownCupJob, type CrownDueCupsJobPayload, type FlagCrownedCupCorrectionJobPayload } from './cup-crowning-job-requests';
import type { CupService } from './service';


export interface CupCrowningServiceDeps {
  cups: Pick<CupRepository, 'crown' | 'findById'>;
  standings: Pick<CupService, 'ensureCups' | 'crowningOf' | 'crowningHoldOf' | 'cupsCountingContest' | 'openCupsCoveringSlot' | 'openAllSlotsCupsOfSeason'>;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfCup'>;
  /** The queue a slot's run puts its cups' runs on (#2915). */
  jobs: JobRequests;
  now: Clock;
  logger?: Pick<FastifyBaseLogger, 'debug' | 'info' | 'warn'>;
}

/** A held cup's CUP_WAITING_ON_CONTEST finding is raised: its run stops. */
const RAISED = 'RAISED';

/** How many cups a run crowned or flagged, as a job answers. */
export interface CupCrowningResult {
  changedCount: number;
}

export class CupCrowningService {
  private readonly now: Clock;

  constructor(private readonly deps: CupCrowningServiceDeps) {
    this.now = deps.now;
  }

  /**
   * The CROWN_DUE_CUPS job. A contest's run crowns each open cup it counts in that is due (a
   * contest counts in a few cups of its own league), first making any it counts in that is missing,
   * since the cup is made after the contest's create and a miss there would otherwise last. A slot's
   * run reaches the open cups of every office league covering the slot, so it crowns none itself:
   * it queues one CUP run per cup, in one insert (#2915). A cup's run crowns it when due; when its
   * slots have all finished but a contest it counts has not, it waits until the grace period after
   * the last slot ends, then raises CUP_WAITING_ON_CONTEST for it.
   */
  async crownDueCups(payload: CrownDueCupsJobPayload): Promise<BackgroundJobAnswer> {
    switch (payload.of) {
      case CrownDueCupsOf.CONTEST: {
        await this.deps.standings.ensureCups(payload.contestId);
        const cups = (await this.deps.standings.cupsCountingContest(payload.contestId)).filter((cup) => cup.status === CupStatus.OPEN);
        let changedCount = 0;
        for (const cup of cups) {
          if (await this.crownIfDue(cup)) changedCount += 1;
        }
        return { changedCount };
      }
      case CrownDueCupsOf.SEASON_SLOT: {
        const cups = await this.deps.standings.openCupsCoveringSlot(payload.seasonSlotId);
        // One crowning job per open cup covering the finished slot (#2915).
        return new QueuesJobs(cups.map((cup) => crownCupJob(this.deps.jobs, cup)), (queued) => {
          this.deps.logger?.info({ action: 'cup.crown.slotQueued', data: { seasonSlotId: payload.seasonSlotId, cups: cups.length, queued } }, 'Queued a crowning job for each open cup covering a finished slot');
          return queued === 0 ? DISCARD_BACKGROUND_JOB : { changedCount: queued };
        });
      }
      case CrownDueCupsOf.SEASON: {
        const cups = await this.deps.standings.openAllSlotsCupsOfSeason(payload.sportLeagueSeasonId);
        // One crowning job per open all-slots cup of the Season stated complete (#2644), as a slot's run does.
        return new QueuesJobs(cups.map((cup) => crownCupJob(this.deps.jobs, cup)), (queued) => {
          this.deps.logger?.info({ action: 'cup.crown.seasonQueued', data: { sportLeagueSeasonId: payload.sportLeagueSeasonId, cups: cups.length, queued } }, 'Queued a crowning job for each open all-slots cup of a Season stated complete');
          return queued === 0 ? DISCARD_BACKGROUND_JOB : { changedCount: queued };
        });
      }
      case CrownDueCupsOf.CUP: {
        // A run that changes nothing leaves no row (#1865): a cup gone, crowned, or not due with nothing holding it.
        const cup = await this.deps.cups.findById(payload.cupId);
        if (cup === null || cup.status !== CupStatus.OPEN) return DISCARD_BACKGROUND_JOB;
        if (await this.crownIfDue(cup)) return { changedCount: 1 };
        const held = await this.raiseAtIfHeld(cup);
        if (held === null) return DISCARD_BACKGROUND_JOB;
        return held === RAISED ? { changedCount: 0 } : new RunAgainLater(held, 'the cup waits on a contest that is not final yet');
      }
    }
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

  /**
   * Crowns the cup when it is due; false while it is not, or when another run crowned it first.
   * Standings that name a team a delete took meanwhile (#3592) are worked out once more without it;
   * if a second delete beats that pass too, nothing is crowned and the cup's next run crowns it.
   */
  private async crownIfDue(cup: Cup): Promise<boolean> {
    const first = await this.crownOnce(cup);
    return first === 'standingsOutOfDate' ? (await this.crownOnce(cup)) === 'crowned' : first === 'crowned';
  }

  /** One pass: the cup's standings worked out, then crowned on them. */
  private async crownOnce(cup: Cup): Promise<'crowned' | 'notDue' | CupCrownResult['status']> {
    const crowning = await this.deps.standings.crowningOf(cup);
    if (crowning === null) {
      this.deps.logger?.debug({ action: 'cup.crown.notDue', data: { cupId: cup.id } }, 'Cup not due to crown');
      return 'notDue';
    }
    const result = await this.deps.cups.crown(cup.id, { crownedAt: this.now(), ...crowning });
    if (result.status === 'standingsOutOfDate') {
      this.deps.logger?.info({ action: 'cup.crown.standingsOutOfDate', data: { cupId: cup.id } }, 'A team the cup\'s standings name was deleted');
    }
    if (result.status !== 'crowned') return result.status;
    await this.deps.findings.resolveOfCup({ kind: ProviderSyncFindingKind.CUP_WAITING_ON_CONTEST, cupId: cup.id });
    this.deps.logger?.info({ action: 'cup.crown', data: { leagueId: cup.leagueId, cupId: cup.id, squadCount: crowning.standings.length } }, 'Crowned a cup');
    return 'crowned';
  }

  /**
   * For a cup that is not due: when every slot it covers is known and finished and a counted contest is not
   * final, raises CUP_WAITING_ON_CONTEST once the grace period after its last slot has passed (at
   * once when that end is unknown) and answers RAISED, else answers when to look again. Null when
   * nothing holds it.
   */
  private async raiseAtIfHeld(cup: Cup): Promise<Date | typeof RAISED | null> {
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
    return RAISED;
  }
}
