/** A contest that picks players and is not finished (#3557), with the Season it is on. */
export interface UnfinishedPlayerPickContestRow {
  id: string;
  name: string;
  sportLeagueSeasonId: string;
}

/** The first of them by name, and how many there are in all. */
export interface UnfinishedPlayerPickContestRows {
  contests: UnfinishedPlayerPickContestRow[];
  total: number;
}

/**
 * The contests owner's contests that pick players (`PLAYER_PICK_CONTEST_TYPES`): the unfinished
 * ones (`UNFINISHED_CONTEST_STATUSES`) a change taking a sport league's Clutch Card away would
 * strand (#3520), and which slots a settled one covers (#2026).
 */
export interface PlayerPickContestReader {
  /**
   * Those on these sport leagues' Seasons: the first `STRANDED_CLUTCH_CARDS_NAMED` by name, with how
   * many there are. Two reads; none for no league. Don't use for: how many each league has
   * (`countUnfinishedBySeason`).
   */
  findUnfinished(sportLeagueIds: readonly string[]): Promise<UnfinishedPlayerPickContestRows>;
  /**
   * How many there are on each of these sport leagues' Seasons, by Season id, counted by the
   * database; a Season with none is not in the answer. One read. Don't use for: which they are
   * (`findUnfinished`).
   */
  countUnfinishedBySeason(sportLeagueIds: readonly string[]): Promise<ReadonlyMap<string, number>>;
  /**
   * Which of these Season slots a settled (COMPLETED) contest picking players covers: a change to
   * the box scores of a Game in one is told to a root admin. One read; none for no slot.
   * Returns: Season slot ids.
   * Called by: `GamePlayerStatWriter`, for the slots of the Games whose stats it changed.
   * Don't use for: which contests they are, or an unfinished one (`findUnfinished`).
   */
  findSettledSlotIds(seasonSlotIds: readonly string[]): Promise<ReadonlySet<string>>;
}
