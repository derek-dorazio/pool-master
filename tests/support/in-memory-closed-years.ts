/**
 * An in-memory ClosedYearReader (#3971): the closed championship years a test holds, each the record
 * its close wrote, and `closeInMemoryYear`, which closes a year from an in-memory championship's
 * finishes with the close's own computation. Its reads pass the same contract cases as the Prisma
 * adapter (contracts/closed-history.contract.integration).
 */
import type { ClosedYearChampions, ClosedYearChampionship, ClosedYearReader, ClosedYearSquadRow, LeagueChampionshipYearKey, LeagueChampionshipYearRecord, YearCloseContest } from '@poolmaster/shared/db';
import { ClosedYearFinishOutcome, ContestResultCount, ContestType, markSharedPlaces, type ChampionshipYearProfiles, type Squad } from '@poolmaster/shared/domain';
import { yearCloseRecordOf } from '../../packages/core-api/src/modules/championship/year-close-record';
import type { InMemoryChampionship } from './in-memory-championship';
import { ALL_CONTESTS_PROFILE, STANDARD_PROFILE } from './points-profiles';

/** One closed year: whose, the championship's name at its close, and what the close wrote. */
interface InMemoryClosedYear extends LeagueChampionshipYearKey {
  cupName: string;
  record: LeagueChampionshipYearRecord;
}

export class InMemoryClosedYears implements ClosedYearReader {
  readonly years: InMemoryClosedYear[] = [];

  async findYearNumbers(leagueId: string): Promise<number[]> {
    return this.ofLeague(leagueId).map((year) => year.championshipYear);
  }

  async findChampionship(key: LeagueChampionshipYearKey): Promise<ClosedYearChampionship | null> {
    const year = this.yearOf(key);
    return year === null ? null : {
      championshipYear: year.championshipYear,
      cupName: year.cupName,
      contestsCounted: countedContestsOf(year),
      standings: bestFirst(year.record.standings),
    };
  }

  async findChampions(leagueId: string): Promise<ClosedYearChampions[]> {
    return this.ofLeague(leagueId).map((year) => ({
      championshipYear: year.championshipYear,
      wasPlayed: year.record.standings.some((standing) => standing.played > 0),
      championSquadIds: bestFirst(year.record.standings).filter((standing) => standing.position === 1 && standing.points > 0).map((standing) => standing.squadId),
    }));
  }

  async findSquadYear(key: LeagueChampionshipYearKey, squadId: string): Promise<ClosedYearSquadRow | null> {
    const year = this.yearOf(key);
    return year === null ? null : squadRowOf(year, squadId);
  }

  async findSquadYears(leagueId: string, squadId: string): Promise<ClosedYearSquadRow[]> {
    return this.ofLeague(leagueId).map((year) => squadRowOf(year, squadId));
  }

  async findSquadPlaces(leagueId: string, squadId: string, championshipYears: readonly number[]): Promise<number[]> {
    return this.ofLeague(leagueId)
      .filter((year) => championshipYears.includes(year.championshipYear))
      .flatMap((year) => year.record.contests.flatMap((contest) => contest.finishes))
      .flatMap((finish) => (finish.squadId === squadId && finish.outcome === ClosedYearFinishOutcome.PLACED ? [finish.place] : []));
  }

  async findFrozenProfiles(key: LeagueChampionshipYearKey): Promise<{ platformPointsProfileId: string; platformChampionshipProfileId: string } | null> {
    const year = this.yearOf(key);
    if (year === null) return null;
    const { platformPointsProfileId, platformChampionshipProfileId } = year.record;
    return { platformPointsProfileId, platformChampionshipProfileId };
  }

  private yearOf(key: LeagueChampionshipYearKey): InMemoryClosedYear | null {
    return this.years.find((year) => year.leagueId === key.leagueId && year.championshipYear === key.championshipYear) ?? null;
  }

  /** The league's closed years, newest first. */
  private ofLeague(leagueId: string): InMemoryClosedYear[] {
    return this.years.filter((year) => year.leagueId === leagueId).sort((left, right) => right.championshipYear - left.championshipYear);
  }
}

function countedContestsOf(year: InMemoryClosedYear): number {
  return year.record.contests.filter((contest) => contest.championshipCount === ContestResultCount.COUNTED).length;
}

/** Best place first, squads sharing one by id, as the adapter orders them. */
function bestFirst<T extends { position: number; squadId: string }>(standings: readonly T[]): T[] {
  return [...standings].sort((left, right) => left.position - right.position || (left.squadId < right.squadId ? -1 : 1));
}

function squadRowOf(year: InMemoryClosedYear, squadId: string): ClosedYearSquadRow {
  const own = markSharedPlaces(year.record.standings).find((standing) => standing.squadId === squadId);
  return {
    championshipYear: year.championshipYear,
    cupName: year.cupName,
    contestsCounted: countedContestsOf(year),
    squadCount: year.record.standings.length,
    leaderPoints: Math.max(0, ...year.record.standings.map((standing) => standing.points)),
    standing: own === undefined ? null : {
      position: own.position,
      displayPosition: own.displayPosition,
      points: own.points,
      placeCounts: own.placeCounts,
      played: own.played,
      tied: own.tied,
    },
  };
}

/** How a test closes a year: the league's squads and name as they stand, and its profiles unless the defaults. */
interface InMemoryYearClose {
  squads: ReadonlyArray<Pick<Squad, 'id' | 'name' | 'status'>>;
  cupName?: string;
  profiles?: ChampionshipYearProfiles;
}

/** Closes the league's year as the year-end job does: its record built by `yearCloseRecordOf` from the championship's finishes of that year. */
export function closeInMemoryYear(closedYears: InMemoryClosedYears, championship: InMemoryChampionship, key: LeagueChampionshipYearKey, close: InMemoryYearClose): void {
  const finishes = championship.finishes.filter((finish) => finish.leagueId === key.leagueId && finish.championshipYear === key.championshipYear);
  const contests = [...new Set(finishes.map((finish) => finish.contestId))].map((id): YearCloseContest => {
    const ofContest = finishes.filter((finish) => finish.contestId === id);
    return {
      id,
      name: id,
      contestType: ContestType.TIERED,
      template: null,
      slotDefinitions: [],
      event: null,
      sportLeagueId: 'pga',
      sportLeagueName: 'PGA Tour',
      season: { id: `season-${String(key.championshipYear)}`, name: String(key.championshipYear) },
      previousSeasonId: null,
      endedAt: ofContest[0].settledAt,
      settledAt: ofContest[0].settledAt,
      entryCount: ofContest[0].rankedEntryCount,
      enteredSquadIds: ofContest.map((finish) => finish.squadId),
      finishes: ofContest,
    };
  });
  closedYears.years.push({
    ...key,
    cupName: close.cupName ?? 'Pool Cup',
    record: yearCloseRecordOf({
      profiles: close.profiles ?? { points: STANDARD_PROFILE, championship: ALL_CONTESTS_PROFILE },
      cupContestIds: championship.cupContestIds,
      squads: close.squads.map(({ id, name, status }) => ({ id, name, status })),
      contests,
    }),
  });
}
