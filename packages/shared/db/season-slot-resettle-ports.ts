/**
 * The port for a root admin's Re-settle of a Season slot (18.B, ADR 0013): the contests it reaches,
 * its record, and each contest's re-settle marked done.
 */
import type { BackgroundJobRequest, ContestType } from '../domain';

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
}

/** One contest of a Re-settle, as its job reads it. */
export interface ResettleContestRow {
  id: string;
  seasonSlotResettleId: string;
  contestId: string;
  seasonSlotId: string;
  resettledAt: Date;
  /** Null until its job settles the contest again. */
  settledAt: Date | null;
}

export interface SeasonSlotResettleRepository {
  /** The contests covering the slot that a Re-settle would reach, with whether each one's year closed. */
  findCandidates(seasonSlotId: string): Promise<ResettleCandidate[]>;
  /** Records a Re-settle, under the id its jobs name, and the contests it settles again, with those jobs, all or none. */
  create(input: { id: string; seasonSlotId: string; resettledByUserId: string; resettledAt: Date; contestIds: readonly string[] }, jobs: readonly BackgroundJobRequest[]): Promise<void>;
  /** A Re-settle's contest rows; empty for one that is gone. */
  findContests(seasonSlotResettleId: string): Promise<ResettleContestRow[]>;
  /** One contest row of a Re-settle, or null once it is gone. */
  findContest(seasonSlotResettleContestId: string): Promise<ResettleContestRow | null>;
  /**
   * Marks one contest of a Re-settle settled again, with the jobs that follow, all or none, while
   * it is not yet: `marked` is false for one already marked (a retry), which writes nothing.
   * `remaining` is how many of its Re-settle's contests are still to settle either way.
   */
  markSettled(seasonSlotResettleContestId: string, settledAt: Date, jobs: readonly BackgroundJobRequest[]): Promise<{ marked: boolean; remaining: number }>;
}
