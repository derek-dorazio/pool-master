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
 * The contests owner's unfinished contests that pick players (`PLAYER_PICK_CONTEST_TYPES`,
 * `UNFINISHED_CONTEST_STATUSES`), which a change taking a sport league's Clutch Card away would
 * strand (#3520). Asked by `ClutchCardOfferingReader` (sport catalog module) alone.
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
}
