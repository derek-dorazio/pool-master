/**
 * Re-settle (18.B, plan §9c, domain-model-concepts §4 *Not in the model*): a Season slot whose
 * results changed after it completed is settled again. The feed's new value is always stored and
 * settled results stay frozen until then. Settling again is a run of the slot's one settle job,
 * SETTLE_SLOT_CONTESTS (#4553): the slot's results revision says which contests are due, and
 * the job is the same whatever queued it. A correction raises the revision in the write that
 * stored the corrected value and queues the job half an hour out
 * (`settleCorrectedSlotContestsHandler`, #3060). A root admin may also re-settle the slot here
 * from its findings (`isResettleFindingKind`): the request raises the revision and queues the job
 * as theirs (or joins the one waiting under the slot's key).
 *
 * Each contest the slot is due on is an item of that job and settles through the one settlement
 * path (`ContestSettlementService.settleContest`), completed ones included. A slot in a
 * championship year that takes no change any more is refused whole, for every league, whether its
 * own close has run or not (#4017): the request answers 409, and a job queued before the year
 * began to close leaves every contest as it settled. A slot still in play has settled nothing but
 * its COMPLETED squares contests, which settle with their Game (#2019): a Re-settle of it reaches
 * those alone, never a pick'em still being played. A completed slot whose games no longer
 * complete it is not written: the write that completes it again raises the revision and queues
 * the job once more.
 *
 * This service holds the job's close (`closeSlotSettle`): once no contest is due on the slot at
 * its revision, the slot's correction findings resolve; while some are, they stay open, so a
 * Re-settle whose item failed is seen and can be asked for again. When the job was not a
 * person's own request and the slot's results were ever corrected, the root admins are emailed
 * how it ended, once per slot and revision. The job's row and its items are the Re-settle's
 * record: no table of its own.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { BackgroundJobRepository, ContestResettleRepository, LeagueRepository, ResettleCandidate, ResettleCandidateFilter, SlotPlayReader, SlotStatusRepository, EventSlotState, SportEventRepository, ContestTypeDefinitionReader } from '@poolmaster/shared/db';
import { CodedError, ContestStatus, isSlotChangedAfterCompleted, isSlotStatusSettled, JobStartedAs, SeasonSlotStatus, type AutomaticResettle, type BackgroundJobRequest, type QueuedResettle, type SlotResettleConsequence, type SlotResettleRefusal, type ContestTypeDefinition } from '@poolmaster/shared/domain';
import type { OwnRequestJobs } from '../background-jobs/background-job-queue';
import type { JobCloseContext } from '../background-jobs/job-with-items';
import { yearClosedRefusal, type ChampionshipYearFrozenRead } from '../championship/year-open';
import type { ContestSettlementService } from '../contests/contest-settlement-service';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { SlotResettleNotices } from '../notifications/slot-resettle-notices';
import type { SlotResettleContestLine, SlotResettleOutcome } from '../email/system-email-templates';
import { queuedSlotSettlesOf, settleSlotContestsJob, type SettleSlotContestsJobPayload } from '../contests/settle-slot-job-requests';

export interface SlotResettleServiceDeps {
  /** The slot as the event plays it, its status and results revision as its settle job reads them, and the one raise of that revision (#4553). */
  slots: Pick<SlotStatusRepository, 'findSlots' | 'findSettleState' | 'raiseResultsRevision'>;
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
  /** The slot's waiting settle job: when an automatic Re-settle is due (#3346). */
  queued: Pick<BackgroundJobRepository, 'queuedRunAtOf'>;
  /** The root admins told how a corrected slot's settle ended (#3060). */
  notices: Pick<SlotResettleNotices, 'tellRootAdmins'>;
  /** The contests the slot is still due on, asked at the job's close. */
  settlement: Pick<ContestSettlementService, 'contestsDueOnSlot' | 'countDueOnSlot'>;
  findings: Pick<ProviderSyncFindingService, 'resolveResettledSlot'>;
  /** The door for work a person asked for by name (#4529): builds the Re-settle's job, which the root admin's route starts (#3152). */
  ownRequestJobs: OwnRequestJobs;
  now: Clock;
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
   * findings resolve. The request raises the slot's results revision, the one fact that makes its
   * contests due again (#4553), in the unit of work that queues the job; its refusals read the
   * counts, so the consequence is worked out once, before the job is queued.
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
    // The Re-settle is the slot's revision raised and its settle job (18.B, #4553); the request writes nothing else.
    const now = this.now();
    await this.deps.slots.raiseResultsRevision([seasonSlotId], now);
    return { consequence, job: settleSlotContestsJob(this.deps.ownRequestJobs, { seasonSlotId, sportEventId, settleAt: now }) };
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
   * The slot's settle job waiting to run and when it is due (#3346): the one job under the slot's
   * key, whatever queued it; null when none waits. One read.
   */
  async queuedResettleOf(seasonSlotId: string): Promise<QueuedResettle | null> {
    const dueAt = (await queuedSlotSettlesOf(this.deps.queued, [seasonSlotId])).get(seasonSlotId);
    return dueAt === undefined ? null : { seasonSlotId, dueAt };
  }

  /**
   * The SETTLE_SLOT_CONTESTS job's close (#4553), in the unit of work that writes the job's end,
   * for every run of it. A slot whose results were never corrected (revision 0) has no correction
   * finding and nobody to tell: nothing. Otherwise, when no contest is due on the slot at its
   * revision any more, the slot's correction findings resolve; while some are, they stay open.
   * Then, unless a person asked for this job by name, the root admins are emailed how it ended:
   * settled again, or not, because the championship year takes no change any more (#4017), the
   * slot's games no longer complete it, or a contest's item failed or still waits. The email is
   * sent once per slot and revision, so a close that runs again (a retried try, or Retry failed
   * items) sends no second one, and neither does a later run that settles what this one left.
   */
  async closeSlotSettle(payload: SettleSlotContestsJobPayload, context: Pick<JobCloseContext, 'startedAs'>): Promise<void> {
    const { seasonSlotId } = payload;
    const state = await this.deps.slots.findSettleState(seasonSlotId);
    if (state === null || state.resultsRevision === 0) return;
    const due = { seasonSlotId, resultsRevision: state.resultsRevision, finished: isSlotStatusSettled(state.status) };
    const stillDue = await this.deps.settlement.countDueOnSlot(due);
    if (stillDue === 0) {
      const resolved = await this.deps.findings.resolveResettledSlot(seasonSlotId, this.now());
      this.deps.logger?.info(
        { action: 'events.slotResettle.finished', data: { seasonSlotId, resultsRevision: state.resultsRevision, findingsResolved: resolved } },
        'Finished settling a corrected slot again: no contest is due on it, and its findings resolved',
      );
    } else {
      this.deps.logger?.warn(
        { action: 'events.slotResettle.stillDue', data: { seasonSlotId, resultsRevision: state.resultsRevision, contests: stillDue } },
        'A corrected slot still has contests due after its settle job; its findings stay open',
      );
    }
    // A person's own Re-settle tells no one: they see its job. A slot no event plays has no correction to tell of.
    if (context.startedAs === JobStartedAs.OWN_REQUEST || !('sportEventId' in payload)) return;
    const { sportEventId } = payload;
    const slot = await this.requireSlot(sportEventId, seasonSlotId);
    const [outcome, candidates, waiting] = await Promise.all([
      stillDue === 0 ? 'RESETTLED' as const : this.notResettledOutcomeOf(slot),
      this.candidatesOf(slot),
      stillDue === 0 ? [] : this.deps.settlement.contestsDueOnSlot(due),
    ]);
    const waitingIds = new Set(waiting.map((contest) => contest.id));
    // Only the contests that settled on the slot, or are due on it: one that never took it in has nothing to settle again.
    const reached = candidates.filter((contest) => contest.settledResultsRevision !== null || waitingIds.has(contest.contestId));
    await this.deps.notices.tellRootAdmins({
      seasonSlotId,
      sportEventId,
      outcome,
      contests: await this.contestLinesOf(reached, waitingIds),
      resultsRevision: state.resultsRevision,
    });
  }

  /** Why a corrected slot still has contests due after its settle job: the first of the three reasons that holds. */
  private async notResettledOutcomeOf(slot: EventSlotState): Promise<Exclude<SlotResettleOutcome, 'RESETTLED'>> {
    if (await this.deps.years.isFrozen({ seasonSlotId: slot.seasonSlotId })) return 'YEAR_CLOSED';
    return await this.slotPlayedAgain(slot) ? 'SLOT_NOT_COMPLETE' : 'CONTESTS_NOT_RESETTLED';
  }

  /**
   * The contests a Re-settle of the slot reaches: every one covering a COMPLETED slot, and only the
   * COMPLETED squares contests of a slot still in play (#2019).
   */
  private candidatesOf(slot: EventSlotState) {
    return this.deps.resettles.findCandidates(slot, candidateFilterOf(slot, this.deps.contestTypeDefinitions.allDefinitions()));
  }

  /** Each contest's line in the root admins' email, with its league's name: settled again, or still `waiting`. */
  private async contestLinesOf(contests: readonly ResettleCandidate[], waiting: ReadonlySet<string>): Promise<SlotResettleContestLine[]> {
    const leagueNames = new Map((await this.deps.leagues.findNames(contests.map((contest) => contest.leagueId))).map((league) => [league.id, league.name]));
    return contests.flatMap(({ contestId, contestName, leagueId }) => {
      const leagueName = leagueNames.get(leagueId);
      // A league deleted between the two reads took its contests with it.
      if (leagueName === undefined) return [];
      return [{ contestName, leagueName, state: waiting.has(contestId) ? 'NOT_RESETTLED' as const : 'RESETTLED' as const }];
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
   * the slot is being played again, so its settle left its saved standings as they were.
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
