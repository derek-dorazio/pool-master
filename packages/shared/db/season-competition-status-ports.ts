import type { BackgroundJobRequest, FinalSlot, SeasonCompetitionStatus, SeasonSlotStatus } from '../domain';

/**
 * What a Season competition's status and champion are computed from (#2158), read in one go: where
 * it stands and the real Season slots it holds. Test slots are left out here, so no rule reads one.
 */
export interface SeasonCompetitionStatusState {
  seasonCompetitionId: string;
  sportLeagueId: string;
  /** Its Season phase, whose status follows its competitions'. */
  seasonPhaseId: string;
  status: SeasonCompetitionStatus;
  championParticipantId: string | null;
  /** The status of each of its real Season slots. */
  realSlotStatuses: SeasonSlotStatus[];
  /**
   * Its real FINAL Season slots (by slot kind), each with the Matches played in it, their sides'
   * outcomes and participants, and the event it is played in (null before one is placed), which a
   * finding names.
   */
  finalSlots: Array<FinalSlot & { sportEventId: string | null }>;
}

/** What a Season phase's status is computed from: where it stands, and the statuses of its competitions that have a real Season slot. */
export interface SeasonPhaseStatusState {
  seasonPhaseId: string;
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  status: SeasonCompetitionStatus;
  playedCompetitionStatuses: SeasonCompetitionStatus[];
}

/** A guarded move of a Season competition: written only while it still has the status and champion it was read with. */
export interface SeasonCompetitionMove {
  from: { status: SeasonCompetitionStatus; championParticipantId: string | null };
  to: { status: SeasonCompetitionStatus; championParticipantId: string | null };
}

/** Season competition and phase status (#2158): what the refresh reads, and its guarded writes. */
export interface SeasonCompetitionStatusRepository {
  findCompetition(seasonCompetitionId: string): Promise<SeasonCompetitionStatusState | null>;
  /** The Season competitions whose real FINAL Season slot the event plays. */
  findCompetitionIdsOfEventFinals(sportEventId: string): Promise<string[]>;
  /** Every Season competition of the Season. */
  findCompetitionIdsOfSeason(sportLeagueSeasonId: string): Promise<string[]>;
  /** Writes the move with the follow-up jobs, in one transaction; false when the row had moved on. */
  moveCompetition(seasonCompetitionId: string, move: SeasonCompetitionMove, jobs: readonly BackgroundJobRequest[]): Promise<boolean>;
  findPhase(seasonPhaseId: string): Promise<SeasonPhaseStatusState | null>;
  /** Writes the move with the follow-up jobs, in one transaction; false when the row had moved on. */
  movePhase(seasonPhaseId: string, move: { from: SeasonCompetitionStatus; to: SeasonCompetitionStatus }, jobs: readonly BackgroundJobRequest[]): Promise<boolean>;
}
