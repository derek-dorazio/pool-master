/**
 * The port for a root admin's Re-settle of a Season slot (18.B, domain-model-concepts §4 *Not in the model*): the contests it reaches,
 * when each was last re-settled, and a contest's re-settle marked done. A Re-settle keeps no record
 * of its own: its jobs' rows are its record, and `Contest.resettledAt` is when each contest was
 * last settled again.
 */
import type { BackgroundJobRequest, ContestStatus, ContestType, SlotResettleConsequence } from '../domain';
import type { SeasonSlotOfSeason } from './ports';

/** A contest covering the slot, as Re-settle lists it: every one but a DRAFT, which never settled. */
export interface ResettleCandidate {
  contestId: string;
  contestName: string;
  leagueId: string;
  /** When a Re-settle last settled it again; null for one never re-settled. */
  resettledAt: Date | null;
}

/** The types and the one status a Re-settle's candidates are narrowed to. */
export interface ResettleCandidateFilter {
  contestTypes: readonly ContestType[];
  status: ContestStatus;
}

export interface ContestResettleRepository {
  /**
   * The contests covering the slot that a Re-settle would reach, optionally only those of one type
   * in one status: a slot still in play reaches only its COMPLETED squares contests, which settled
   * with their Game (#2019). Read by the Re-settle's jobs, which first ask whether the slot's
   * championship year still takes a change (`ChampionshipYearRepository.isFrozen`, #4017). The slot is named with its
   * Season, which the caller read it with; what a contest's league is called is the leagues'
   * (`LeagueRepository.findNames`).
   * Called by: `SlotResettleService`'s slot job and close job.
   * Don't use for: how many there are (`countCandidates`).
   * Cases:
   * - every-started: no filter, every contest on the slot past DRAFT
   * - one-type-status: only the contests of the named type in the named status
   */
  findCandidates(slot: SeasonSlotOfSeason, only?: ResettleCandidateFilter): Promise<ResettleCandidate[]>;
  /**
   * How many contests `findCandidates` lists for the slot and filter, and the leagues they are in:
   * what a root admin is told before a Re-settle (#3300). The slot is named with its Season, which
   * the caller read it with. Counts only, one read however many cover it.
   * Called by: `SlotResettleService`'s preview, request and automatic Re-settle.
   * Don't use for: whether the slot's championship year still takes a Re-settle
   * (`ChampionshipYearRepository.isFrozen`).
   * Cases:
   * - every-started: no filter, every contest on the slot past DRAFT
   * - one-type-status: only the contests of the named type in the named status
   */
  countCandidates(slot: SeasonSlotOfSeason, only?: ResettleCandidateFilter): Promise<SlotResettleConsequence['resettles']>;
  /** When a Re-settle last settled the contest again; null for one never re-settled or gone. */
  findResettledAt(contestId: string): Promise<Date | null>;
  /** Records that a Re-settle settled the contest again at `resettledAt`, with the jobs that follow, all or none. */
  markResettled(contestId: string, resettledAt: Date, jobs: readonly BackgroundJobRequest[]): Promise<void>;
}
