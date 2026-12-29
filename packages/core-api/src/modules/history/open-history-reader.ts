/**
 * A league's championship years still running, contest by contest, from their contests and the
 * finishes settlement wrote.
 * Don't use for: a closed year, which is read from what its close saved (`ClosedHistoryReader`). A
 * read that spans years takes the closed ones to leave out.
 */
import type { ChampionshipSeasonReader, ContestFinishRepository, FinalContest, FinalContestReader, HistoryContest, LeagueRepository, SeasonIdentity, SquadTrophyRun, TrophyRun } from '@poolmaster/shared/db';
import { ContestResultCount, contestResultCountOf, ContestType, countsInChampionship, pointsOf, type ContestSquadFinish, type Squad } from '@poolmaster/shared/domain';
import { ChampionshipLeagueNotFoundError } from '../championship/championship-views';
import type { OpenChampionshipReader } from '../championship/open-championship-reader';
import type { TrophyContests } from '../championship/trophy-contests';
import { type ContestResultView, finishedContestView, type FinishedContestView, namedSquads } from './history-views';

export interface OpenHistoryReaderDeps {
  contests: Pick<FinalContestReader, 'findOfYear' | 'findWithEntryCountsOfYear' | 'findPlacedIn' | 'findEntered' | 'findLatestEntered' | 'findFinalSince' | 'findFinalYears' | 'countEntries'>;
  finishes: Pick<ContestFinishRepository, 'findWinnersAndSquadFinishes' | 'findRankedEntryCounts'>;
  /** The name of each contest's sports league, through its Season. */
  seasons: Pick<ChampionshipSeasonReader, 'findIdentities'>;
  /** The contests with their perpetual trophies. */
  trophies: Pick<TrophyContests, 'readHistoryContests' | 'readSquadTrophyRuns' | 'readTrophyRuns'>;
  /** The profiles the finishes score on are named by the league's row (#1176: read once per request). */
  leagues: Pick<LeagueRepository, 'findById'>;
  /** How the finishes are scored and which contests count, the championship's own answer. */
  championship: Pick<OpenChampionshipReader, 'readScoring'>;
}

type SquadsById = ReadonlyMap<string, Squad>;

export class OpenHistoryReader {
  constructor(private readonly deps: OpenHistoryReaderDeps) {}

  /** The open years that hold a final contest: the open part of the years a contest list offers. */
  async readYearsWithContests(leagueId: string, closedYears: readonly number[]): Promise<number[]> {
    return this.deps.contests.findFinalYears(leagueId, closedYears);
  }

  /** Who won each run of the trophies in the open years: the trophies page and a team's plates. */
  async readTrophyRuns(leagueId: string, closedYears: readonly number[]): Promise<TrophyRun[]> {
    return this.deps.trophies.readTrophyRuns(leagueId, closedYears);
  }

  /** A squad's place in each run of the trophies in the open years: its recurring contests. */
  async readSquadTrophyRuns(leagueId: string, squadId: string, closedYears: readonly number[]): Promise<SquadTrophyRun[]> {
    return this.deps.trophies.readSquadTrophyRuns(leagueId, squadId, closedYears);
  }

  /**
   * Every finish the records are worked out from, of the open years.
   * Don't use for: who won each trophy (`readTrophyRuns`), or one squad's places (`readSquadTrophyRuns`).
   */
  async readHistoryContests(leagueId: string, closedYears: readonly number[]): Promise<HistoryContest[]> {
    return this.deps.trophies.readHistoryContests(leagueId, closedYears);
  }

  /** An open year's final contests with their winners: the Championship page's list. */
  async readContests(leagueId: string, year: number, squadById: SquadsById): Promise<ContestResultView[]> {
    return this.resultViews(leagueId, await this.deps.contests.findOfYear(leagueId, year), null, squadById);
  }

  /** An open year's final contests without who won them: Manage contests' History. No winner or profile is read for it. */
  async readFinishedContests(leagueId: string, year: number): Promise<FinishedContestView[]> {
    const contests = await this.deps.contests.findWithEntryCountsOfYear(leagueId, year);
    const [seasons, rankedEntryCounts] = await Promise.all([this.readSeasons(contests), this.deps.finishes.findRankedEntryCounts(contests.map((contest) => contest.id))]);
    return contests.map((contest) => finishedContestView({
      id: contest.id,
      contestId: contest.id,
      name: contest.name,
      contestType: contest.contestType,
      sportLeagueName: sportLeagueNameOf(contest, seasons),
      completedAt: contest.completedAt,
      entryCount: contest.entryCount,
      rankedEntryCount: rankedEntryCounts.get(contest.id) ?? 0,
    }));
  }

  /** The counted contests of an open year a squad placed in, all or in one place: a row or a cell of its finish matrix. */
  async readSquadCountedContests(leagueId: string, squadId: string, year: number, place: number | null, squadById: SquadsById): Promise<ContestResultView[]> {
    return (await this.resultViews(leagueId, await this.deps.contests.findPlacedIn(leagueId, year, squadId, place), squadId, squadById))
      .filter((view) => view.count === ContestResultCount.COUNTED);
  }

  /** The contests of an open year a squad entered, placed or not: a team's Past contests, a year at a time. */
  async readSquadEnteredContests(leagueId: string, squadId: string, year: number, squadById: SquadsById): Promise<ContestResultView[]> {
    return this.resultViews(leagueId, await this.deps.contests.findEntered(leagueId, year, squadId), squadId, squadById);
  }

  /**
   * The newest `limit` contests of an open year a squad entered: My team's Past contests.
   * Don't use for: the year's whole list (`readSquadEnteredContests`).
   */
  async readSquadLatestContests(leagueId: string, squadId: string, year: number, limit: number, squadById: SquadsById): Promise<ContestResultView[]> {
    return this.resultViews(leagueId, await this.deps.contests.findLatestEntered(leagueId, year, squadId, limit), squadId, squadById);
  }

  /** The open years' contests that went final since a moment: League Home's More contests. */
  async readContestsFinalSince(leagueId: string, closedYears: readonly number[], since: Date, squadId: string | null, squadById: SquadsById): Promise<ContestResultView[]> {
    return this.resultViews(leagueId, await this.deps.contests.findFinalSince(leagueId, since, closedYears), squadId, squadById);
  }

  /** Open years' contests as a list shows them, scored on the league's profiles, each with the squad's finish when the list is for one. */
  private async resultViews(leagueId: string, contests: readonly FinalContest[], squadId: string | null, squadById: SquadsById): Promise<ContestResultView[]> {
    if (contests.length === 0) return [];
    const contestIds = contests.map((contest) => contest.id);
    // A squares contest writes no finishes, so it lists with its entry count; its own page shows the winning boxes.
    const squaresIds = contests.filter((contest) => contest.contestType === ContestType.SQUARES).map((contest) => contest.id);
    const [seasons, finishes, league, entryCounts] = await Promise.all([
      this.readSeasons(contests),
      this.deps.finishes.findWinnersAndSquadFinishes(contestIds, squadId),
      this.deps.leagues.findById(leagueId),
      squaresIds.length === 0 ? new Map<string, number>() : this.deps.contests.countEntries(squaresIds),
    ]);
    // The route has checked membership, so the league is there; the championship's own error if it is gone.
    if (league === null) throw new ChampionshipLeagueNotFoundError(`League ${leagueId} was not found.`);
    const { profiles, cupContestIds } = await this.deps.championship.readScoring(league, [...new Set(contests.map((contest) => contest.championshipYear))]);
    const byContest = new Map<string, ContestSquadFinish[]>();
    for (const finish of finishes) byContest.set(finish.contestId, [...(byContest.get(finish.contestId) ?? []), finish]);
    return contests.flatMap((contest): ContestResultView[] => {
      const { completedAt } = contest;
      if (completedAt === null) return [];
      const rows = byContest.get(contest.id) ?? [];
      const own = rows.find((row) => row.squadId === squadId);
      return [{
        id: contest.id,
        contestId: contest.id,
        name: contest.name,
        sportLeagueName: sportLeagueNameOf(contest, seasons),
        contestType: contest.contestType,
        completedAt,
        rankedEntryCount: entryCounts.get(contest.id) ?? rows.at(0)?.rankedEntryCount ?? 0,
        count: contestResultCountOf({
          contestType: contest.contestType,
          // The winners' rows answer whether anybody placed.
          finishCount: rows.length,
          counted: countsInChampionship(profiles.championship, contest.id, cupContestIds),
        }),
        winners: namedSquads(rows.filter((row) => row.place === 1).map((row) => row.squadId), squadById),
        squadFinish: own === undefined ? null : { place: own.place, tied: own.tiedCount > 1, points: pointsOf(profiles.points, own) },
      }];
    });
  }

  private async readSeasons(contests: readonly FinalContest[]): Promise<ReadonlyMap<string, SeasonIdentity>> {
    return this.deps.seasons.findIdentities([...new Set(contests.map((contest) => contest.sportLeagueSeasonId))]);
  }
}

function sportLeagueNameOf(contest: FinalContest, seasons: ReadonlyMap<string, SeasonIdentity>): string {
  const season = seasons.get(contest.sportLeagueSeasonId);
  // A Season with a contest is never deleted, so a miss is a broken row.
  if (season === undefined) throw new Error(`Season ${contest.sportLeagueSeasonId} of contest ${contest.id} was not found.`);
  return season.sportLeagueName;
}
