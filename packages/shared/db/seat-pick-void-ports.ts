/** The contests owner's write of the picks a play-in link's correction voids (10h.2f.2). */
export interface SeatPickVoidWriter {
  /**
   * Voids every pick still standing that was made for one of these Season seats' teams
   * (PLAY_IN_LINK_CHANGED), as a postponed game's are (#2016): the seats a correction re-points now
   * wait on other teams. Answers how many it voided. One statement. Called by: `BracketSeatService`,
   * in the unit of work that replaced the links.
   * Don't use for: a game that will not be played (`ContestEntryRoundMatchPredictionRepository`).
   */
  voidPicksOfSeats(seasonSeatIds: readonly string[], at: Date): Promise<number>;
}
