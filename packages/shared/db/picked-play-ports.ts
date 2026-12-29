/**
 * What a contest pick's ids name in the events owner's tables (#3995): the match a game pick is on,
 * and the field row picked. A pick keeps the ids; the contests owner's services ask here by them.
 */

/** The event a match is in, the Season slot it is played in (the week a pick on it is of), and the field rows on its sides. */
export interface PickedMatchWeek {
  sportEventRoundMatchId: string;
  sportEventId: string;
  seasonSlotId: string;
  /** The rows on its sides now, a side not filled yet left out: nearly every row a pick on it names. */
  fieldRows: PickedFieldRowFacts[];
}

/** A match's place in its event, and the sides a pick on it can name. */
export interface PickedMatchSides {
  sportEventRoundMatchId: string;
  roundNumber: number;
  matchNumber: number;
  sides: { id: string; sideNumber: number }[];
}

/** A picked field row: the event it is in and who it stands for. */
export interface PickedFieldRowFacts {
  id: string;
  sportEventId: string;
  participantId: string;
}

export interface PickedPlayReader {
  /**
   * The event and Season slot of each match, with who is on its sides, in no particular order. One read however many; none
   * for no ids. Called by: `GamePicks`, for picks read across several weeks.
   * Don't use for: a match's kickoff, status or side places (`EventGamesReader.matchSchedules`).
   */
  findMatchWeeks(sportEventRoundMatchIds: readonly string[]): Promise<PickedMatchWeek[]>;
  /**
   * Each match's round, number and sides, in no particular order. One read however many; none for no
   * ids. Called by: `GamePicks.save`, which stores the side a pick names and keeps the week in game order.
   * Don't use for: who plays on each side, or a score (the games and results readers).
   */
  findMatchSides(sportEventRoundMatchIds: readonly string[]): Promise<PickedMatchSides[]>;
  /**
   * The field rows with these ids, in no particular order. One read however many; none for no ids.
   * Called by: `GamePicks` and `RosterPicks`, for the rows picks name.
   * Don't use for: a row's standing, seed or valuation (`SportEventParticipantRepository`).
   */
  findFieldRows(sportEventParticipantIds: readonly string[]): Promise<PickedFieldRowFacts[]>;
  /**
   * The participants' field rows in these events, in no particular order; an event whose field does
   * not hold one answers no row for them. One read however many. Called by: `RosterPicks`, for a
   * pick of a Season team, which in each event is its team's row there.
   * Don't use for: a whole field (`SportEventParticipantRepository.findBySportEvent`).
   */
  findFieldRowsOf(participantIds: readonly string[], sportEventIds: readonly string[]): Promise<PickedFieldRowFacts[]>;
}
