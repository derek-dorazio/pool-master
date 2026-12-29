/**
 * An in-memory ChampionshipRepository (#863): the league championship's finishes, each league's
 * cup name, the unfinished contest count, the completed contests and the ones its trophies and
 * records are worked out from (#874), held in plain fields so a service test can settle contests and read a year back.
 * Its reads pass the same contract cases as the Prisma adapter (contracts/championship.contract.integration):
 * a contest row a test adds is COMPLETED unless it says otherwise, and only completed ones are read.
 */
import type { ChampionshipRepository, FinalContest, FinishedContest, HistoryContest, SquadTrophyRun, TrophyRun } from '@poolmaster/shared/db';
import { ContestStatus, ContestType, type ContestSquadFinish, type SettledContestSquadFinish } from '@poolmaster/shared/domain';

export class InMemoryChampionship implements ChampionshipRepository {
  readonly finishes: SettledContestSquadFinish[] = [];
  /**
   * When each contest settled, as `Contest.settledAt` holds it: a finish reads its contest's. A
   * contest a test has not dated settles a minute after the last one written, in write order.
   */
  readonly contestSettledAt = new Map<string, Date>();
  private lastSettledAt = new Date('2026-01-01T00:00:00.000Z');
  /** Open and live counted contests, by championship year. */
  readonly unfinishedContests = new Map<number, number>();
  /** The contests that count in a sports league cup (#2035), for a championship on Cup contests. */
  readonly cupContestIds = new Set<string>();
  /** The league's contests the history reads: COMPLETED unless `status` says otherwise. */
  readonly finalContests: Array<{ leagueId: string; contest: FinalContest; status?: ContestStatus }> = [];
  /** The league's contests its trophies and records are worked out from, squares aside: COMPLETED unless `status` says otherwise. */
  readonly historyContests: Array<{ leagueId: string; contest: HistoryContest; status?: ContestStatus }> = [];
  /** Every entry in the final contests, by its squad: who entered each one. */
  readonly entrySquads: Array<{ contestId: string; squadId: string }> = [];

  /** A contest's finishes replace any it has; it keeps when it first settled. */
  async replaceContestFinishes(contestId: string, finishes: readonly ContestSquadFinish[]): Promise<number> {
    const kept = this.finishes.filter((finish) => finish.contestId !== contestId);
    this.finishes.splice(0, this.finishes.length, ...kept, ...finishes.map((finish) => ({ ...finish, settledAt: this.settledAtOf(contestId) })));
    return finishes.length;
  }

  async findByLeagueYear(leagueId: string, championshipYear: number): Promise<SettledContestSquadFinish[]> {
    return inSettledOrder(this.finishes.filter((finish) => finish.leagueId === leagueId && finish.championshipYear === championshipYear));
  }

  async findWinnersAndSquadFinishes(contestIds: readonly string[], squadId: string | null): Promise<SettledContestSquadFinish[]> {
    return this.finishes.filter((finish) => contestIds.includes(finish.contestId) && (finish.place === 1 || finish.squadId === squadId));
  }

  private settledAtOf(contestId: string): Date {
    const known = this.contestSettledAt.get(contestId);
    if (known !== undefined) return known;
    this.lastSettledAt = new Date(this.lastSettledAt.getTime() + 60_000);
    this.contestSettledAt.set(contestId, this.lastSettledAt);
    return this.lastSettledAt;
  }

  async findOfOpenYears(leagueId: string, closedYears: readonly number[]): Promise<SettledContestSquadFinish[]> {
    return inSettledOrder(this.finishes.filter((finish) => finish.leagueId === leagueId && !closedYears.includes(finish.championshipYear)));
  }

  /** Every cup contest the test names, whatever year is asked: which contests a cup counts is the database's question. */
  async findCupContestIds(): Promise<Set<string>> {
    return new Set(this.cupContestIds);
  }

  async countUnfinishedContestsByYear(): Promise<ReadonlyMap<number, number>> {
    return this.unfinishedContests;
  }

  async findFinalContestsOfYear(leagueId: string, championshipYear: number): Promise<FinalContest[]> {
    return this.completedOf(leagueId).filter((contest) => contest.championshipYear === championshipYear);
  }

  async findFinishedContestsOfYear(leagueId: string, championshipYear: number): Promise<FinishedContest[]> {
    const entryCounts = await this.countContestEntries(this.finalContests.map((row) => row.contest.id));
    return (await this.findFinalContestsOfYear(leagueId, championshipYear)).map(({ id, name, contestType, sportLeagueName, completedAt }) => ({
      id,
      contestId: id,
      name,
      contestType,
      sportLeagueName,
      completedAt: completedAt ?? this.settledAtOf(id),
      entryCount: entryCounts.get(id) ?? 0,
      rankedEntryCount: this.finishes.find((finish) => finish.contestId === id)?.rankedEntryCount ?? 0,
    }));
  }

  async findFinalContestsPlacedIn(leagueId: string, championshipYear: number, squadId: string, place: number | null): Promise<FinalContest[]> {
    return this.completedOf(leagueId).filter((contest) => contest.championshipYear === championshipYear
      && this.finishes.some((finish) => finish.contestId === contest.id && finish.squadId === squadId && (place === null || finish.place === place)));
  }

  async findFinalContestsEntered(leagueId: string, championshipYear: number, squadId: string): Promise<FinalContest[]> {
    return this.completedOf(leagueId).filter((contest) => contest.championshipYear === championshipYear
      && this.entrySquads.some((entry) => entry.contestId === contest.id && entry.squadId === squadId));
  }

  async findLatestFinalContestsEntered(leagueId: string, championshipYear: number, squadId: string, limit: number): Promise<FinalContest[]> {
    // As the adapter: by when each settled, one with no settled time last.
    const settledAt = (contest: FinalContest) => this.contestSettledAt.get(contest.id)?.getTime() ?? -Infinity;
    return (await this.findFinalContestsEntered(leagueId, championshipYear, squadId))
      .sort((left, right) => (settledAt(left) === settledAt(right) ? 0 : settledAt(right) - settledAt(left)) || left.name.localeCompare(right.name))
      .slice(0, limit);
  }

  async findFinalContestsSince(leagueId: string, since: Date, closedYears: readonly number[]): Promise<FinalContest[]> {
    return this.completedOf(leagueId).filter((contest) => !closedYears.includes(contest.championshipYear)
      && wentFinalSince(contest, this.contestSettledAt.get(contest.id), since));
  }

  async findOpenFinalYears(leagueId: string, closedYears: readonly number[]): Promise<number[]> {
    return [...new Set(this.completedOf(leagueId).map((contest) => contest.championshipYear))]
      .filter((year) => !closedYears.includes(year))
      .sort((left, right) => right - left);
  }

  /** The league's completed contests. */
  private completedOf(leagueId: string): FinalContest[] {
    return this.finalContests
      .filter((row) => row.leagueId === leagueId && (row.status ?? ContestStatus.COMPLETED) === ContestStatus.COMPLETED)
      .map((row) => row.contest);
  }

  async countContestEntries(contestIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    const counts = new Map<string, number>();
    for (const entry of this.entrySquads.filter((row) => contestIds.includes(row.contestId))) {
      counts.set(entry.contestId, (counts.get(entry.contestId) ?? 0) + 1);
    }
    return counts;
  }

  async findOpenHistoryContests(leagueId: string, closedYears: readonly number[]): Promise<HistoryContest[]> {
    return this.historyContests
      .filter((row) => row.leagueId === leagueId && (row.status ?? ContestStatus.COMPLETED) === ContestStatus.COMPLETED && !closedYears.includes(row.contest.season.championshipYear))
      .map((row) => row.contest)
      .sort((left, right) => left.settledAt.getTime() - right.settledAt.getTime() || compareIds(left.id, right.id));
  }

  async findOpenTrophyRuns(leagueId: string, closedYears: readonly number[]): Promise<TrophyRun[]> {
    return (await this.findOpenHistoryContests(leagueId, closedYears)).flatMap(trophyRunOf);
  }

  async findOpenSquadTrophyRuns(leagueId: string, squadId: string, closedYears: readonly number[]): Promise<SquadTrophyRun[]> {
    return (await this.findOpenHistoryContests(leagueId, closedYears)).flatMap((contest) => squadTrophyRunOf(contest, squadId));
  }
}

/** A history contest as a run of its trophy, with who won it; none when it earns no trophy. */
export function trophyRunOf({ contestId: _contestId, previousSeasonId: _previousSeasonId, rankedEntryCount: _rankedEntryCount, finishes, trophy, ...run }: HistoryContest): TrophyRun[] {
  return trophy === null ? [] : [{ ...run, trophy, winnerSquadIds: finishes.filter((finish) => finish.place === 1).map((finish) => finish.squadId).sort(compareIds) }];
}

/** A history contest as a run of its trophy, with who won it and the squad's finish in it; none when it earns no trophy. */
export function squadTrophyRunOf(contest: HistoryContest, squadId: string): SquadTrophyRun[] {
  const { contestId, rankedEntryCount } = contest;
  const own = contest.finishes.find((finish) => finish.squadId === squadId);
  return trophyRunOf(contest).map((run) => ({ ...run, contestId, rankedEntryCount, squadFinish: own === undefined ? null : { place: own.place, tiedCount: own.tiedCount } }));
}

/** Went final at or after `since`: its end, or for a contest with no end the time it settled, as the adapter dates it. */
function wentFinalSince(contest: FinalContest, settledAt: Date | undefined, since: Date): boolean {
  if (contest.completedAt !== null) return contest.completedAt >= since;
  return settledAt !== undefined && settledAt >= since;
}

/** In the order their contests settled, then by contest id, as the adapter reads finishes. */
function inSettledOrder(finishes: SettledContestSquadFinish[]): SettledContestSquadFinish[] {
  return [...finishes].sort((left, right) => left.settledAt.getTime() - right.settledAt.getTime() || compareIds(left.contestId, right.contestId));
}

/** Ids compared as Postgres compares uuids: by their characters. */
function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * A tiered Masters contest of the given Season as History works from it, a run of the Masters
 * trophy ("Masters Tiered"), with each squad's place in it and none tied; each Season's previous
 * one is the year before.
 */
export function buildHistoryContest(id: string, championshipYear: number, places: ReadonlyArray<readonly [squadId: string, place: number]> = [], overrides: Partial<HistoryContest> = {}): HistoryContest {
  const completedAt = new Date(`${String(championshipYear)}-04-14T00:00:00.000Z`);
  return {
    id,
    contestId: id,
    name: id,
    contestType: ContestType.TIERED,
    sportLeagueId: 'pga',
    sportLeagueName: 'PGA Tour',
    season: { id: `season-${String(championshipYear)}`, name: String(championshipYear), championshipYear },
    previousSeasonId: `season-${String(championshipYear - 1)}`,
    completedAt,
    settledAt: completedAt,
    rankedEntryCount: places.length,
    trophy: {
      key: { templateId: 'masters-tiered', slotDefinitionIds: ['masters'] },
      setupName: 'Tiered',
      soleSlotName: 'Masters',
      event: { name: `Masters Tournament ${String(championshipYear)}`, weekName: null },
    },
    finishes: places.map(([squadId, place]) => ({ squadId, place, tiedCount: places.filter((row) => row[1] === place).length })),
    ...overrides,
  };
}
