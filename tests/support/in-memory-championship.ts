/**
 * An in-memory ChampionshipRepository (#863): the league championship's finishes, each league's
 * cup name, the unfinished contest count, the completed
 * contests and the one-event ones with their series (#874), held in plain fields so a service test can settle contests and read a year back.
 */
import type { ChampionshipRepository, ClosedChampionshipYear, FinalContest, FinalContestFilter, TrophyContest } from '@poolmaster/shared/db';
import { ContestType, TemplateCoverageMode, type ContestSquadFinish, type SettledContestSquadFinish } from '@poolmaster/shared/domain';
import { ALL_CONTESTS_PROFILE, STANDARD_PROFILE } from './points-profiles';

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
  /** The league's closed championship years (#2021), each closed at the start of the next calendar year. */
  readonly closedYears = new Set<number>();
  /** The profiles a closed year froze (#2035), by year; a year not listed froze Standard and All contests. */
  readonly closedYearProfiles = new Map<number, { platformPointsProfileId: string; platformChampionshipProfileId: string }>();
  /** The contests that count in a sports league cup (#2035), for a championship on Cup contests. */
  readonly cupContestIds = new Set<string>();
  readonly finalContests: Array<{ leagueId: string; contest: FinalContest }> = [];
  readonly trophyContests: Array<{ leagueId: string; contest: TrophyContest }> = [];
  /** Every entry in the final contests, by its squad: who entered each one. */
  readonly entrySquads: Array<{ contestId: string; squadId: string }> = [];

  async insertContestFinishes(finishes: readonly ContestSquadFinish[]): Promise<number> {
    const fresh = finishes.filter((finish) => !this.finishes.some((kept) =>
      kept.contestId === finish.contestId && kept.squadId === finish.squadId));
    this.finishes.push(...fresh.map((finish) => ({ ...finish, settledAt: this.settledAtOf(finish.contestId) })));
    return fresh.length;
  }

  /** A re-settled contest's finishes replace its old ones; it keeps when it first settled. */
  async replaceContestFinishes(contestId: string, finishes: readonly ContestSquadFinish[]): Promise<number> {
    const kept = this.finishes.filter((finish) => finish.contestId !== contestId);
    this.finishes.splice(0, this.finishes.length, ...kept, ...finishes.map((finish) => ({ ...finish, settledAt: this.settledAtOf(contestId) })));
    return finishes.length;
  }

  async findByLeague(leagueId: string): Promise<SettledContestSquadFinish[]> {
    return this.finishes.filter((finish) => finish.leagueId === leagueId);
  }

  async findByLeagueYear(leagueId: string, championshipYear: number, settledSince?: Date): Promise<SettledContestSquadFinish[]> {
    return this.finishes.filter((finish) => finish.leagueId === leagueId && finish.championshipYear === championshipYear
      && (settledSince === undefined || finish.settledAt >= settledSince));
  }

  private settledAtOf(contestId: string): Date {
    const known = this.contestSettledAt.get(contestId);
    if (known !== undefined) return known;
    this.lastSettledAt = new Date(this.lastSettledAt.getTime() + 60_000);
    this.contestSettledAt.set(contestId, this.lastSettledAt);
    return this.lastSettledAt;
  }

  async findSquadPlaces(leagueId: string, squadId: string): Promise<number[]> {
    return this.finishes.filter((finish) => finish.leagueId === leagueId && finish.squadId === squadId).map((finish) => finish.place);
  }

  async hasCountedFinish(leagueId: string, year: number): Promise<boolean> {
    return this.finishes.some((finish) => finish.leagueId === leagueId && finish.championshipYear === year);
  }

  /** The closed years, as the closed-years port answers: a test's fake holds one league's. */
  async findClosedYears(): Promise<ClosedChampionshipYear[]> {
    return [...this.closedYears].sort((left, right) => right - left)
      .map((championshipYear) => ({
        championshipYear,
        closedAt: new Date(Date.UTC(championshipYear + 1, 0, 1)),
        ...(this.closedYearProfiles.get(championshipYear) ?? { platformPointsProfileId: STANDARD_PROFILE.id, platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id }),
      }));
  }

  async findCupContestIds(): Promise<Set<string>> {
    return new Set(this.cupContestIds);
  }

  async countUnfinishedContestsByYear(): Promise<ReadonlyMap<number, number>> {
    return this.unfinishedContests;
  }

  async findFinalContests(leagueId: string, filter: FinalContestFilter): Promise<FinalContest[]> {
    return this.finalContests
      .filter((row) => row.leagueId === leagueId && ('championshipYear' in filter
        ? row.contest.championshipYear === filter.championshipYear && wentFinalSince(row.contest, filter.finishedSince)
        : filter.contestIds.includes(row.contest.id)))
      .map((row) => row.contest);
  }

  async countContestEntries(contestIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    const counts = new Map<string, number>();
    for (const entry of this.entrySquads.filter((row) => contestIds.includes(row.contestId))) {
      counts.set(entry.contestId, (counts.get(entry.contestId) ?? 0) + 1);
    }
    return counts;
  }

  async findEnteredContestIds(squadId: string, contestIds: readonly string[]): Promise<string[]> {
    return [...new Set(this.entrySquads.filter((row) => row.squadId === squadId && contestIds.includes(row.contestId)).map((row) => row.contestId))];
  }

  async findTrophyContests(leagueId: string): Promise<TrophyContest[]> {
    return this.trophyContests.filter((row) => row.leagueId === leagueId).map((row) => row.contest);
  }
}

/** Ended at or after `since`; a contest with no end is kept, for the service to date by its settlement. */
function wentFinalSince(contest: FinalContest, since: Date | undefined): boolean {
  return since === undefined || contest.completedAt === null || contest.completedAt >= since;
}

/**
 * A completed tiered Masters contest of the given Season, made from the "masters-tiered" template on
 * the Masters slot, which awards a trophy; each Season's previous one is the year before.
 */
export function buildTrophyContest(id: string, championshipYear: number, overrides: Partial<TrophyContest> = {}): TrophyContest {
  return {
    id,
    templateId: 'masters-tiered',
    templateName: 'Tiered',
    coverageMode: TemplateCoverageMode.ONE_SLOT,
    contestType: ContestType.TIERED,
    slotDefinitions: [{ id: 'masters', name: 'Masters', awardsTrophy: true }],
    event: { name: `Masters Tournament ${String(championshipYear)}`, weekName: null },
    sportLeagueId: 'pga',
    sportLeagueName: 'PGA Tour',
    season: { id: `season-${String(championshipYear)}`, name: String(championshipYear), championshipYear },
    previousSeasonId: `season-${String(championshipYear - 1)}`,
    completedAt: new Date(`${String(championshipYear)}-04-14T00:00:00.000Z`),
    ...overrides,
  };
}
