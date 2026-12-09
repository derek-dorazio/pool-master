/**
 * The port for a root admin's Re-settle of a Season slot (18.B, domain-model-concepts §4 *Not in the model*): the contests it reaches,
 * when each was last re-settled, and a contest's re-settle marked done. A Re-settle keeps no record
 * of its own: its jobs' rows are its record, and `Contest.resettledAt` is when each contest was
 * last settled again.
 */
import type { BackgroundJobRequest, ContestStatus, ContestType } from '../domain';

/** A contest covering the slot, as Re-settle lists it: every one but a DRAFT, which never settled. */
export interface ResettleCandidate {
  contestId: string;
  contestName: string;
  contestType: ContestType;
  leagueId: string;
  leagueName: string;
  championshipYear: number;
  /** Its league closed the contest's championship year (#2021): its results stand, and Re-settle skips it. */
  yearClosed: boolean;
  /** When a Re-settle last settled it again; null for one never re-settled. */
  resettledAt: Date | null;
}

/** The one type and status a Re-settle's candidates are narrowed to. */
export interface ResettleCandidateFilter {
  contestType: ContestType;
  status: ContestStatus;
}

export interface ContestResettleRepository {
  /**
   * The contests covering the slot that a Re-settle would reach, with whether each one's year
   * closed, optionally only those of one type in one status: a slot still in play reaches only its
   * COMPLETED squares contests, which settled with their Game (#2019).
   * Cases:
   * - every-started: no filter, every contest on the slot past DRAFT
   * - one-type-status: only the contests of the named type in the named status
   */
  findCandidates(seasonSlotId: string, only?: ResettleCandidateFilter): Promise<ResettleCandidate[]>;
  /** When a Re-settle last settled the contest again; null for one never re-settled or gone. */
  findResettledAt(contestId: string): Promise<Date | null>;
  /** Records that a Re-settle settled the contest again at `resettledAt`, with the jobs that follow, all or none. */
  markResettled(contestId: string, resettledAt: Date, jobs: readonly BackgroundJobRequest[]): Promise<void>;
}
