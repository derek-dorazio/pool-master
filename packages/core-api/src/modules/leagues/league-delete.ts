import type { ContestDeletes, CupRepository, LeagueChampionshipYearRepository, LeagueRepository, SquadRepository } from '@poolmaster/shared/db';

export interface LeagueDeleteDeps {
  leagues: Pick<LeagueRepository, 'holdForDelete' | 'deleteHeld'>;
  squads: Pick<SquadRepository, 'lockAllOfLeagueForDelete' | 'deleteAllOfLeague'>;
  contests: Pick<ContestDeletes, 'lockAllOfLeague' | 'deleteAllOfLeague'>;
  closedYears: Pick<LeagueChampionshipYearRepository, 'deleteAllOfLeague'>;
  cups: Pick<CupRepository, 'deleteAllOfLeague'>;
}

/**
 * Deletes a league with everything it holds (#3004, #3997), each part by its own owner: the order
 * they go in is this class's, and the unit of work is the caller's, so all of it goes or none.
 */
export class LeagueDelete {
  constructor(private readonly deps: LeagueDeleteDeps) {}

  /**
   * Deletes an INACTIVE league: true when it did, and false, deleting nothing, when the league is
   * not INACTIVE behind its row lock (an activation committed first, or another delete did).
   */
  async deleteInactive(leagueId: string): Promise<boolean> {
    const { leagues, squads, contests, closedYears, cups } = this.deps;
    // Every lock before any row goes, in the one order (`architecture-rules.md` §5): the league, its
    // squads (#3556), then its contests, as a random draw takes them (#646).
    if (!await leagues.holdForDelete(leagueId)) return false;
    await squads.lockAllOfLeagueForDelete(leagueId);
    await contests.lockAllOfLeague(leagueId);
    await contests.deleteAllOfLeague(leagueId);
    // The saved history, its closed years and its cups, before the squads: a saved standing or
    // finish keeps its squad (#4017), and only the whole league's delete takes both.
    await closedYears.deleteAllOfLeague(leagueId);
    await cups.deleteAllOfLeague(leagueId);
    await squads.deleteAllOfLeague(leagueId);
    await leagues.deleteHeld(leagueId);
    return true;
  }
}
