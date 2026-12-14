/**
 * An in-memory ChampionshipRepository (#863): the league championship's finishes, each league's
 * cup name, the unfinished contest count, the completed
 * contests and the one-event ones with their series (#874), held in plain fields so a service test can settle contests and read a year back.
 * Its reads pass the same contract cases as the Prisma adapter (contracts/championship.contract.integration):
 * a contest row a test adds is COMPLETED unless it says otherwise, and only completed ones are read.
 */
import type { ChampionshipRepository, ClosedChampionshipYear, FinalContest, FinalContestFilter, LeagueChampionshipYearRepository, TrophyContest } from '@poolmaster/shared/db';
import { ContestStatus, ContestType, TemplateCoverageMode, type ContestSquadFinish, type SettledContestSquadFinish } from '@poolmaster/shared/domain';
import { ALL_CONTESTS_PROFILE, STANDARD_PROFILE } from './points-profiles';

export class InMemoryChampionship implements ChampionshipRepository, Pick<LeagueChampionshipYearRepository, 'findClosedYears'> {
  readonly finishes: SettledContestSquadFinish[] = [];
  /**
   * When each contest settled, as `Contest.settledAt` holds it: a finish reads its contest's. A
   * contest a test has not dated settles a minute after the last one written, in write order.
   */
  readonly contestSettledAt = new Map<string, Date>();
  private lastSettledAt = new Date('2026-01-01T00:00:00.000Z');
  /** Open and live counted contests, by championship year. */
  readonly unfinishedContests = new Map<number, number>();
  /** The league whose closed years the fake holds: the service tests' one league unless a test names another. */
  closedYearsLeagueId = 'league-1';
  /** That league's closed championship years (#2021), each closed at the start of the next calendar year. */
  readonly closedYears = new Set<number>();
  /** The profiles a closed year froze (#2035), by year; a year not listed froze Standard and All contests. */
  readonly closedYearProfiles = new Map<number, { platformPointsProfileId: string; platformChampionshipProfileId: string }>();
  /** Each closed year's places as its close wrote them (#2666); none for a year closed placing no squad. */
  readonly closedYearStandings = new Map<number, ClosedChampionshipYear['standings']>();
  /** The contests that count in a sports league cup (#2035), for a championship on Cup contests. */
  readonly cupContestIds = new Set<string>();
  /** The league's contests the history reads: COMPLETED unless `status` says otherwise. */
  readonly finalContests: Array<{ leagueId: string; contest: FinalContest; status?: ContestStatus }> = [];
  /** The league's contests made from a template (with a configuration): COMPLETED unless `status` says otherwise. */
  readonly trophyContests: Array<{ leagueId: string; contest: TrophyContest; status?: ContestStatus }> = [];
  /** Every entry in the final contests, by its squad: who entered each one. */
  readonly entrySquads: Array<{ contestId: string; squadId: string }> = [];

  /** A contest's finishes replace any it has; it keeps when it first settled. */
  async replaceContestFinishes(contestId: string, finishes: readonly ContestSquadFinish[]): Promise<number> {
    const kept = this.finishes.filter((finish) => finish.contestId !== contestId);
    this.finishes.splice(0, this.finishes.length, ...kept, ...finishes.map((finish) => ({ ...finish, settledAt: this.settledAtOf(contestId) })));
    return finishes.length;
  }

  async findByLeague(leagueId: string): Promise<SettledContestSquadFinish[]> {
    return inSettledOrder(this.finishes.filter((finish) => finish.leagueId === leagueId));
  }

  async findByLeagueYear(leagueId: string, championshipYear: number, settledSince?: Date): Promise<SettledContestSquadFinish[]> {
    return inSettledOrder(this.finishes.filter((finish) => finish.leagueId === leagueId && finish.championshipYear === championshipYear
      && (settledSince === undefined || finish.settledAt >= settledSince)));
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

  /** The league's closed years, latest first, as the closed-years port answers; none for another league. */
  async findClosedYears(leagueId: string): Promise<ClosedChampionshipYear[]> {
    if (leagueId !== this.closedYearsLeagueId) return [];
    return [...this.closedYears].sort((left, right) => right - left)
      .map((championshipYear) => ({
        championshipYear,
        closedAt: new Date(Date.UTC(championshipYear + 1, 0, 1)),
        ...(this.closedYearProfiles.get(championshipYear) ?? { platformPointsProfileId: STANDARD_PROFILE.id, platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id }),
        standings: [...(this.closedYearStandings.get(championshipYear) ?? [])]
          .sort((left, right) => left.position - right.position || left.squadId.localeCompare(right.squadId)),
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
      .filter((row) => row.leagueId === leagueId && (row.status ?? ContestStatus.COMPLETED) === ContestStatus.COMPLETED && ('contestIds' in filter
        ? filter.contestIds.includes(row.contest.id)
        : row.contest.championshipYear === filter.championshipYear
          && wentFinalSince(row.contest, this.contestSettledAt.get(row.contest.id), filter.finishedSince)))
      .map((row) => row.contest);
  }

  async findFinalContestsSince(leagueId: string, since: Date): Promise<FinalContest[]> {
    return this.finalContests
      .filter((row) => row.leagueId === leagueId && (row.status ?? ContestStatus.COMPLETED) === ContestStatus.COMPLETED
        && wentFinalSince(row.contest, this.contestSettledAt.get(row.contest.id), since))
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
    return this.trophyContests
      .filter((row) => row.leagueId === leagueId && (row.status ?? ContestStatus.COMPLETED) === ContestStatus.COMPLETED)
      .map((row) => row.contest);
  }
}

/** Went final at or after `since`: its end, or for a contest with no end the time it settled, as the adapter dates it. */
function wentFinalSince(contest: FinalContest, settledAt: Date | undefined, since: Date | undefined): boolean {
  if (since === undefined) return true;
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
