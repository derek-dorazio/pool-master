/**
 * Cup crowning (#2036, plan §9c *Cup crowning*): the jobs `cup-crowning-job-requests.ts` queues.
 * A cup crowns on its own once it is due (`CupService.crowningOf`): every slot it covers has
 * finished, an all-slots cup's Season has its schedule stated complete (#2644), and every contest
 * it counts is final. The crowning freezes its standings and the
 * points profile they were scored on, guarded on OPEN so it happens once. A correction after that
 * moves nothing in the cup; when crowning it now would save a different record, its job raises
 * CUP_CHANGED_AFTER_CROWNING for the root admins. A cup whose slots have all finished but whose
 * contest never goes final would hold its year open unseen, so the cup's job waits out a grace
 * period and then raises CUP_WAITING_ON_CONTEST. Every cup is crowned or flagged by a job of its
 * own (#2915, #4542), which reads what to do from the cup as it stands.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { CupCrownResult, CupRepository } from '@poolmaster/shared/db';
import type { JobRequests } from '../background-jobs/background-job-queue';
import { CUP_CROWNING_GRACE_MS, CupStatus, ProviderSyncFindingKind, ProviderSyncFindingSeverity, type Cup } from '@poolmaster/shared/domain';
import { DISCARD_BACKGROUND_JOB, QueuesJobs, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { CrownDueCupsOf, crownCupJob, heldCupLookJob, type CrownDueCupsJobPayload } from './cup-crowning-job-requests';
import type { CupService } from './service';


export interface CupCrowningServiceDeps {
  cups: Pick<CupRepository, 'crown' | 'findById'>;
  standings: Pick<CupService, 'ensureCups' | 'crowningOf' | 'crowningHoldOf' | 'contestsCrowningDifferently' | 'cupsCountingContest' | 'openCupsCoveringSlot' | 'openAllSlotsCupsOfSeason'>;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfCup'>;
  /** Builds the cups' own runs (#2915). */
  jobs: JobRequests;
  now: Clock;
  logger?: Pick<FastifyBaseLogger, 'debug' | 'info' | 'warn'>;
}

/** A held cup's CUP_WAITING_ON_CONTEST finding is raised: its run stops. */
const RAISED = 'RAISED';

/** How one pass at crowning a cup went. */
type CrowningPass = 'notDue' | CupCrownResult['status'];

export class CupCrowningService {
  private readonly now: Clock;

  constructor(private readonly deps: CupCrowningServiceDeps) {
    this.now = deps.now;
  }

  /**
   * The CROWN_DUE_CUPS job. Only a cup's own run touches a cup, so one cup that fails undoes no
   * other (#2915, #4542). A contest's, a slot's and a Season's run each queue one per cup they
   * reach, in one insert, and leave no row when they queued none. A contest's first makes any cup
   * it counts in that is missing, since the cup is made after the contest's create and a miss there
   * would otherwise last.
   */
  async crownDueCups(payload: CrownDueCupsJobPayload): Promise<BackgroundJobAnswer> {
    switch (payload.of) {
      case CrownDueCupsOf.CONTEST:
        await this.deps.standings.ensureCups(payload.contestId);
        return this.queueCupRuns(payload, await this.deps.standings.cupsCountingContest(payload.contestId));
      case CrownDueCupsOf.SEASON_SLOT:
        return this.queueCupRuns(payload, await this.deps.standings.openCupsCoveringSlot(payload.seasonSlotId));
      case CrownDueCupsOf.SEASON:
        return this.queueCupRuns(payload, await this.deps.standings.openAllSlotsCupsOfSeason(payload.sportLeagueSeasonId));
      case CrownDueCupsOf.CUP: {
        const cup = await this.deps.cups.findById(payload.cupId);
        return cup === null ? DISCARD_BACKGROUND_JOB : this.runCup(cup);
      }
    }
  }

  /** One cup's run for each cup a run reaches. */
  private queueCupRuns(payload: CrownDueCupsJobPayload, cups: readonly Cup[]): QueuesJobs {
    return new QueuesJobs(cups.map((cup) => crownCupJob(this.deps.jobs, cup)), (queued) => {
      this.deps.logger?.info({ action: 'cup.crown.queued', data: { ...payload, cups: cups.length, queued } }, 'Queued a job of its own for each cup a change reaches');
      return queued === 0 ? DISCARD_BACKGROUND_JOB : { changedCount: queued };
    });
  }

  /**
   * The one thing a cup's state calls for (#4542). Crowned: its finding raised or resolved
   * (`checkCrownedCup`). Open and due: crowned. Open with its slots finished but a contest it
   * counts not final: one look at the end of the grace period after the last slot waits, which raises
   * CUP_WAITING_ON_CONTEST. A run that changes nothing leaves no row (#1865).
   */
  private async runCup(cup: Cup): Promise<BackgroundJobAnswer> {
    if (cup.status === CupStatus.CROWNED) {
      return this.crownedCupAnswer(cup);
    }
    const crowning = await this.crownIfDue(cup);
    if (crowning === 'crowned') return { changedCount: 1 };
    // Another run crowned it first, maybe on results read just before a correction.
    if (crowning === 'notCrowned') return this.crownedCupAnswer(cup);
    const held = await this.raiseAtIfHeld(cup);
    if (held === null) return DISCARD_BACKGROUND_JOB;
    if (held === RAISED) return { changedCount: 0 };
    return new QueuesJobs([heldCupLookJob(this.deps.jobs, cup, held)], () => DISCARD_BACKGROUND_JOB);
  }

  /** A crowned cup's run: its finding checked, and no row when that changed nothing. */
  private async crownedCupAnswer(cup: Cup): Promise<BackgroundJobAnswer> {
    const changedCount = await this.checkCrownedCup(cup);
    return changedCount === 0 ? DISCARD_BACKGROUND_JOB : { changedCount };
  }

  /**
   * A crowned cup's finding, held to what crowning it now would save: CUP_CHANGED_AFTER_CROWNING is
   * raised while that differs from the record its crowning saved, one finding per cup, and resolved
   * once a later correction puts it back. Answers how many findings changed. The crowned standings
   * do not move.
   */
  private async checkCrownedCup(cup: Cup): Promise<number> {
    const contestIds = await this.deps.standings.contestsCrowningDifferently(cup);
    if (contestIds.length === 0) {
      return this.deps.findings.resolveOfCup({ kind: ProviderSyncFindingKind.CUP_CHANGED_AFTER_CROWNING, cupId: cup.id });
    }
    await this.deps.findings.raise([{
      kind: ProviderSyncFindingKind.CUP_CHANGED_AFTER_CROWNING,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: cup.sportLeagueId,
      sportEventId: null,
      providerId: null,
      providerValue: null,
      providerValueName: null,
      cupId: cup.id,
    }]);
    this.deps.logger?.info({ action: 'cup.crowned.corrected', data: { leagueId: cup.leagueId, cupId: cup.id, contestIds } }, 'Contests a crowned cup counts were corrected; its standings stay as crowned');
    return 1;
  }

  /**
   * Crowns the cup when it is due, and answers how that went: `notCrowned` when another run crowned it first.
   * Standings that name a team a delete took meanwhile (#3592) are worked out once more without it;
   * if a second delete beats that pass too, nothing is crowned and the cup's next run crowns it.
   */
  private async crownIfDue(cup: Cup): Promise<CrowningPass> {
    const first = await this.crownOnce(cup);
    return first === 'standingsOutOfDate' ? this.crownOnce(cup) : first;
  }

  /** One pass: the cup's standings worked out, then crowned on them. */
  private async crownOnce(cup: Cup): Promise<CrowningPass> {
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
