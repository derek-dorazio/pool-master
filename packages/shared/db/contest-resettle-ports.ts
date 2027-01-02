/**
 * The port for a Re-settle of a Season slot (18.B, #4553): the contests settling the slot again
 * reaches, for a root admin's confirm and for the root admins' email on how it ended. A Re-settle
 * is a run of the slot's settle job and keeps no record of its own; each contest's covered slot
 * holds the revision it last took the slot in at.
 */
import type { ContestStatus, ContestType, SlotResettleConsequence } from '../domain';
import type { SeasonSlotOfSeason } from './ports';

/** A contest covering the slot, as Re-settle lists it: every one but a DRAFT, which never settled. */
export interface ResettleCandidate {
  contestId: string;
  contestName: string;
  leagueId: string;
  /** The slot's results revision the contest last took the slot in at; null for one that never has. */
  settledResultsRevision: number | null;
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
   * with their Game (#2019). The slot is named with its Season, which the caller read it with;
   * what a contest's league is called is the leagues' (`LeagueRepository.findNames`).
   * Called by: `SlotResettleService.contestLinesOf`, for the root admins' email at the settle job's close.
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
}
