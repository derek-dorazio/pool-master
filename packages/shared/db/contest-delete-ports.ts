/**
 * What a league's or a squad's delete does to the contests (#3997): the contests owner's part of
 * each, which the delete's own service (`LeagueDelete`, `SquadService.deleteInactiveSquad`) calls in
 * its unit of work, behind the league's or the squad's row lock. A lock comes before any row is
 * deleted, in id order, the order a random draw takes contests in (#646).
 */
export interface ContestDeletes {
  /** Takes the row lock of every contest of a league under delete, after its squads' locks. */
  lockAllOfLeague(leagueId: string): Promise<void>;
  /**
   * Deletes every contest of a league under delete, with their entries, picks and configurations.
   * The caller holds them (`lockAllOfLeague`).
   * Don't use for: one contest (`ContestRepository.delete`).
   */
  deleteAllOfLeague(leagueId: string): Promise<void>;
  /** Takes the row lock of every contest the squad has an entry in, drafts included, after the squad's own lock. */
  lockEnteredBySquad(squadId: string): Promise<void>;
  /**
   * Deletes every entry of a squad under delete, with their picks; the contests stay. The caller
   * holds the contests (`lockEnteredBySquad`) and has refused a squad with a place in a finished one.
   */
  deleteEntriesOfSquad(squadId: string): Promise<void>;
}
