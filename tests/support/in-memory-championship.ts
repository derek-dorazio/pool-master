/**
 * An in-memory ContestFinishRepository (#863): the squads' finishes in settled contests, held in
 * plain fields so a service test can settle contests and read a year back. With it, what the
 * championship and the history ask of other owners (#3998), over the same fields: the final contests
 * (`contests`), the Seasons that name them (`seasons`), the contests still to go (`contestYears`),
 * the cup contests (`cupContests`) and the contests with their trophies (`trophies`, #874).
 * Its reads pass the same contract cases as the Prisma adapters (contracts/championship.contract.integration):
 * a contest row a test adds is COMPLETED unless it says otherwise, and only completed ones are read.
 */
import type { ChampionshipSeasonReader, ContestFinishRepository, ContestYearReader, FinalContest, FinalContestReader, HistoryContest, SquadTrophyRun, TrophyRun } from '@poolmaster/shared/db';
import { ContestStatus, ContestType, type ContestSquadFinish, type SettledContestSquadFinish } from '@poolmaster/shared/domain';
import type { CupContests } from '../../packages/core-api/src/modules/cups/cup-contests';
import type { TrophyContests } from '../../packages/core-api/src/modules/championship/trophy-contests';

/** A final contest as a test adds it: in its sports league's Season of its championship year, named by both. */
export interface InMemoryFinalContest extends Omit<FinalContest, 'sportLeagueSeasonId'> {
  sportLeagueName: string;
}

export class InMemoryChampionship implements ContestFinishRepository {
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
  readonly finalContests: Array<{ leagueId: string; contest: InMemoryFinalContest; status?: ContestStatus }> = [];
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

  async findByLeagueYear(leagueId: string, championshipYear: number): Promise<ContestSquadFinish[]> {
    return this.finishes.filter((finish) => finish.leagueId === leagueId && finish.championshipYear === championshipYear).map(withoutTime);
  }

  async findWinnersAndSquadFinishes(contestIds: readonly string[], squadId: string | null): Promise<ContestSquadFinish[]> {
    return (await this.findOfContests(contestIds)).filter((finish) => finish.place === 1 || finish.squadId === squadId).sort((left, right) => compareIds(left.squadId, right.squadId));
  }

  async findOfContests(contestIds: readonly string[]): Promise<ContestSquadFinish[]> {
    return this.finishes
      .filter((finish) => contestIds.includes(finish.contestId))
      .sort((left, right) => left.place - right.place || compareIds(left.squadId, right.squadId))
      .map(withoutTime);
  }

  async findRankedEntryCounts(contestIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    return new Map((await this.findOfContests(contestIds)).map((finish) => [finish.contestId, finish.rankedEntryCount]));
  }

  private settledAtOf(contestId: string): Date {
    const known = this.contestSettledAt.get(contestId);
    if (known !== undefined) return known;
    this.lastSettledAt = new Date(this.lastSettledAt.getTime() + 60_000);
    this.contestSettledAt.set(contestId, this.lastSettledAt);
    return this.lastSettledAt;
  }

  async findOfOpenYears(leagueId: string, closedYears: readonly number[]): Promise<ContestSquadFinish[]> {
    return this.finishes.filter((finish) => finish.leagueId === leagueId && !closedYears.includes(finish.championshipYear)).map(withoutTime);
  }

  /** Every cup contest the test names, whatever year is asked: which contests a cup counts is the cups' question. */
  readonly cupContests: Pick<CupContests, 'findIdsCountedInCups'> = {
    findIdsCountedInCups: async () => new Set(this.cupContestIds),
  };

  readonly contestYears: Pick<ContestYearReader, 'countToGo'> = {
    countToGo: async (_leagueId, championshipYears) => new Map([...this.unfinishedContests].filter(([year]) => championshipYears.includes(year))),
  };

  /** The Season each final contest is in, by the id its row was given. */
  readonly seasons: Pick<ChampionshipSeasonReader, 'findIdentities'> = {
    findIdentities: async (sportLeagueSeasonIds) => new Map(this.finalContests
      .map(({ contest }) => [seasonIdOf(contest), { id: seasonIdOf(contest), name: String(contest.championshipYear), championshipYear: contest.championshipYear, sportLeagueId: contest.sportLeagueName, sportLeagueName: contest.sportLeagueName }] as const)
      .filter(([id]) => sportLeagueSeasonIds.includes(id))),
  };

  /** The league's final contests, as the contests' owner answers them. */
  readonly contests: Omit<FinalContestReader, 'findSetupsOfOpenYears' | 'findSetupsWithEntriesOfYear'> = {
    findOfYear: async (leagueId, championshipYear) => this.completedOf(leagueId, championshipYear),
    findWithEntryCountsOfYear: async (leagueId, championshipYear) => this.completedOf(leagueId, championshipYear).map((contest) => ({
      ...contest,
      completedAt: contest.completedAt ?? this.settledAtOf(contest.id),
      entryCount: this.entrySquads.filter((entry) => entry.contestId === contest.id).length,
    })),
    findPlacedIn: async (leagueId, championshipYear, squadId, place) => this.completedOf(leagueId, championshipYear)
      .filter((contest) => this.finishes.some((finish) => finish.contestId === contest.id && finish.squadId === squadId && (place === null || finish.place === place))),
    findEntered: async (leagueId, championshipYear, squadId) => this.enteredBy(leagueId, championshipYear, squadId),
    findLatestEntered: async (leagueId, championshipYear, squadId, limit) => {
      // As the adapter: by when each settled, one with no settled time last.
      const settledAt = (contest: FinalContest) => this.contestSettledAt.get(contest.id)?.getTime() ?? -Infinity;
      return this.enteredBy(leagueId, championshipYear, squadId)
        .sort((left, right) => (settledAt(left) === settledAt(right) ? 0 : settledAt(right) - settledAt(left)) || left.name.localeCompare(right.name))
        .slice(0, limit);
    },
    findFinalSince: async (leagueId, since, closedYears) => this.completedOf(leagueId)
      .filter((contest) => !closedYears.includes(contest.championshipYear) && contest.completedAt !== null && contest.completedAt >= since),
    findFinalYears: async (leagueId, closedYears) => [...new Set(this.completedOf(leagueId).map((contest) => contest.championshipYear))]
      .filter((year) => !closedYears.includes(year))
      .sort((left, right) => right - left),
    countEntries: async (contestIds) => {
      const counts = new Map<string, number>();
      for (const entry of this.entrySquads.filter((row) => contestIds.includes(row.contestId))) counts.set(entry.contestId, (counts.get(entry.contestId) ?? 0) + 1);
      return counts;
    },
    findSettledTimes: async (contestIds) => {
      const broken = this.finalContests.find((row) => contestIds.includes(row.contest.id) && !this.contestSettledAt.has(row.contest.id));
      if (broken !== undefined) throw new Error(`Contest ${broken.contest.id} has squad finishes but no settled time.`);
      return new Map([...this.contestSettledAt].filter(([contestId]) => contestIds.includes(contestId)));
    },
  };

  /** The league's completed contests, of one year when it is named, each dated by its end or else when it settled. */
  private completedOf(leagueId: string, championshipYear?: number): FinalContest[] {
    return this.finalContests
      .filter((row) => row.leagueId === leagueId && (row.status ?? ContestStatus.COMPLETED) === ContestStatus.COMPLETED && (championshipYear === undefined || row.contest.championshipYear === championshipYear))
      .map(({ contest: { sportLeagueName, ...contest } }) => ({ ...contest, sportLeagueSeasonId: seasonIdOf({ ...contest, sportLeagueName }), completedAt: contest.completedAt ?? this.contestSettledAt.get(contest.id) ?? null }));
  }

  private enteredBy(leagueId: string, championshipYear: number, squadId: string): FinalContest[] {
    return this.completedOf(leagueId, championshipYear).filter((contest) => this.entrySquads.some((entry) => entry.contestId === contest.id && entry.squadId === squadId));
  }

  /** The league's completed contests with their trophies and finishes, as `TrophyContests` joins them. */
  readonly trophies: Pick<TrophyContests, 'readHistoryContests' | 'readSquadTrophyRuns' | 'readTrophyRuns'> = {
    readHistoryContests: async (leagueId, closedYears) => this.historyOf(leagueId, closedYears),
    readTrophyRuns: async (leagueId, closedYears) => this.historyOf(leagueId, closedYears).flatMap(trophyRunOf),
    readSquadTrophyRuns: async (leagueId, squadId, closedYears) => this.historyOf(leagueId, closedYears).flatMap((contest) => squadTrophyRunOf(contest, squadId)),
  };

  private historyOf(leagueId: string, closedYears: readonly number[]): HistoryContest[] {
    return this.historyContests
      .filter((row) => row.leagueId === leagueId && (row.status ?? ContestStatus.COMPLETED) === ContestStatus.COMPLETED && !closedYears.includes(row.contest.season.championshipYear))
      .map((row) => row.contest)
      .sort((left, right) => left.settledAt.getTime() - right.settledAt.getTime() || compareIds(left.id, right.id));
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

/** The Season of a final contest a test added: its sports league's, of its championship year. */
function seasonIdOf({ sportLeagueName, championshipYear }: Pick<InMemoryFinalContest, 'sportLeagueName' | 'championshipYear'>): string {
  return `${sportLeagueName}-${String(championshipYear)}`;
}

/** A finish as the table holds it: when it settled is its contest's. */
function withoutTime({ settledAt: _settledAt, ...finish }: SettledContestSquadFinish): ContestSquadFinish {
  return finish;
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
