/**
 * A league's closed championship years, contest by contest, from the rows each close saved and
 * nothing else (#3971). Its dependencies carry no in-season read, so a contest, event, finish or
 * profile cannot be read for a closed year here (rules/domain-model-concepts.md §1 *A closed year is
 * read from its own record*). Only the squads' names are read as they are now, and the caller hands
 * them in. A read of one year answers null when the league has not closed it.
 */
import type { ClosedYearContest, ClosedYearReader, HistoryContest, SquadTrophyRun, TrophyRun } from '@poolmaster/shared/db';
import type { Squad } from '@poolmaster/shared/domain';
import { type ContestResultSquadFinishView, type ContestResultView, entriesShown, finishedContestView, type FinishedContestView, namedSquads } from './history-views';

export interface ClosedHistoryReaderDeps {
  closedYears: Pick<ClosedYearReader, 'findYearNumbers' | 'findSquadPlaces' | 'findContests' | 'findFinishedContests' | 'findSquadCountedContests' | 'findSquadEnteredContests' | 'findSquadLatestContests' | 'findContestsFinalSince' | 'findYearsWithContests' | 'findHistoryContests' | 'findSquadTrophyRuns' | 'findTrophyRuns'>;
}

type SquadsById = ReadonlyMap<string, Squad>;

export class ClosedHistoryReader {
  constructor(private readonly deps: ClosedHistoryReaderDeps) {}

  /**
   * Which of the league's years are closed: what a read over every year splits its two parts on.
   * Don't use for: the years a contest list offers (`readYearsWithContests`).
   */
  async readYearNumbers(leagueId: string): Promise<number[]> {
    return this.deps.closedYears.findYearNumbers(leagueId);
  }

  /** The closed years that hold a final contest: the closed part of the years a contest list offers. */
  async readYearsWithContests(leagueId: string): Promise<number[]> {
    return this.deps.closedYears.findYearsWithContests(leagueId);
  }

  /** Who won each run of the trophies in the closed years named: the trophies page. */
  async readTrophyRuns(leagueId: string, closedYears: readonly number[]): Promise<TrophyRun[]> {
    return this.deps.closedYears.findTrophyRuns(leagueId, closedYears);
  }

  /** Who won each run of the trophies in the closed years named and the squad's place in it: its plates and recurring contests. */
  async readSquadTrophyRuns(leagueId: string, squadId: string, closedYears: readonly number[]): Promise<SquadTrophyRun[]> {
    return this.deps.closedYears.findSquadTrophyRuns(leagueId, squadId, closedYears);
  }

  /**
   * Every finish the records are worked out from, of the closed years named.
   * Don't use for: who won each trophy (`readTrophyRuns`), or one squad's places (`readSquadTrophyRuns`).
   */
  async readHistoryContests(leagueId: string, closedYears: readonly number[]): Promise<HistoryContest[]> {
    return this.deps.closedYears.findHistoryContests(leagueId, closedYears);
  }

  /** The places a squad finished in over the closed years named: the closed part of its all-time medals. */
  async readSquadPlaces(leagueId: string, squadId: string, closedYears: readonly number[]): Promise<number[]> {
    return this.deps.closedYears.findSquadPlaces(leagueId, squadId, closedYears);
  }

  /** A closed year's final contests with their winners: the Championship page's list. */
  async readContests(leagueId: string, year: number, squadById: SquadsById): Promise<ContestResultView[] | null> {
    const contests = await this.deps.closedYears.findContests({ leagueId, championshipYear: year });
    return contests?.map((contest) => resultView(contest, null, squadById)) ?? null;
  }

  /** A closed year's final contests without who won them: Manage contests' History. */
  async readFinishedContests(leagueId: string, year: number): Promise<FinishedContestView[] | null> {
    return (await this.deps.closedYears.findFinishedContests({ leagueId, championshipYear: year }))?.map(finishedContestView) ?? null;
  }

  /** The counted contests of a closed year a squad placed in, all or in one place: a row or a cell of its finish matrix. */
  async readSquadCountedContests(leagueId: string, squadId: string, year: number, place: number | null, squadById: SquadsById): Promise<ContestResultView[] | null> {
    return squadViews(await this.deps.closedYears.findSquadCountedContests({ leagueId, championshipYear: year }, squadId, place), squadById);
  }

  /** The contests of a closed year a squad entered, placed or not: a team's Past contests, a year at a time. */
  async readSquadEnteredContests(leagueId: string, squadId: string, year: number, squadById: SquadsById): Promise<ContestResultView[] | null> {
    return squadViews(await this.deps.closedYears.findSquadEnteredContests({ leagueId, championshipYear: year }, squadId), squadById);
  }

  /**
   * The newest `limit` contests of a closed year a squad entered: My team's Past contests.
   * Don't use for: the year's whole list (`readSquadEnteredContests`).
   */
  async readSquadLatestContests(leagueId: string, squadId: string, year: number, limit: number, squadById: SquadsById): Promise<ContestResultView[] | null> {
    return squadViews(await this.deps.closedYears.findSquadLatestContests({ leagueId, championshipYear: year }, squadId, limit), squadById);
  }

  /** The contests of the closed years named that went final since a moment: League Home's More contests, just after a close. */
  async readContestsFinalSince(leagueId: string, closedYears: readonly number[], since: Date, squadId: string | null, squadById: SquadsById): Promise<ContestResultView[]> {
    return (await this.deps.closedYears.findContestsFinalSince(leagueId, closedYears, since, squadId)).map((contest) => resultView(contest, contest.squadFinish, squadById));
  }
}

function squadViews(contests: ReadonlyArray<ClosedYearContest & { squadFinish: ContestResultSquadFinishView | null }> | null, squadById: SquadsById): ContestResultView[] | null {
  return contests?.map((contest) => resultView(contest, contest.squadFinish, squadById)) ?? null;
}

/** A closed year's contest as a list shows it, from what the close saved. */
function resultView(contest: ClosedYearContest, squadFinish: ContestResultSquadFinishView | null, squadById: SquadsById): ContestResultView {
  return {
    id: contest.id,
    contestId: contest.contestId,
    name: contest.name,
    sportLeagueName: contest.sportLeagueName,
    contestType: contest.contestType,
    completedAt: contest.completedAt,
    rankedEntryCount: entriesShown(contest.typeDefinition, contest.entryCount, contest.rankedEntryCount),
    count: contest.championshipCount,
    winners: namedSquads(contest.winnerSquadIds, squadById),
    squadFinish,
  };
}
