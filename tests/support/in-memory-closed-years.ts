/**
 * An in-memory ClosedYearReader (#3971): the closed championship years a test holds, each the record
 * its close wrote, and `closeInMemoryYear`, which closes a year from an in-memory championship's
 * finishes with the close's own computation. Its reads pass the same contract cases as the Prisma
 * adapter (contracts/closed-history.contract.integration).
 */
import type { ClosedYearChampions, ClosedYearChampionship, ClosedYearContest, ClosedYearContestRecord, ClosedYearReader, ClosedYearSquadContest, ClosedYearSquadRow, FinishedContest, HistoryContest, LeagueChampionshipYearKey, LeagueChampionshipYearRecord, SquadTrophyRun, TrophyRun, YearCloseContest } from '@poolmaster/shared/db';
import { ClosedYearFinishOutcome, ContestResultCount, ContestType, markSharedPlaces, type ChampionshipYearProfiles, type Squad } from '@poolmaster/shared/domain';
import { yearCloseRecordOf } from '../../packages/core-api/src/modules/championship/year-close-record';
import { squadTrophyRunOf, trophyRunOf, type InMemoryChampionship } from './in-memory-championship';
import { ALL_CONTESTS_PROFILE, STANDARD_PROFILE } from './points-profiles';
import { typeDefinitionOf, withTypeDefinition } from './contest-type-definitions';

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

  async findContests(key: LeagueChampionshipYearKey): Promise<ClosedYearContest[] | null> {
    return this.yearOf(key)?.record.contests.map(contestOf) ?? null;
  }

  async findFinishedContests(key: LeagueChampionshipYearKey): Promise<FinishedContest[] | null> {
    return this.yearOf(key)?.record.contests.map(finishedContestOf) ?? null;
  }

  async findSquadCountedContests(key: LeagueChampionshipYearKey, squadId: string, place: number | null): Promise<ClosedYearSquadContest[] | null> {
    return this.yearOf(key)?.record.contests
      .filter((contest) => contest.championshipCount === ContestResultCount.COUNTED)
      .map((contest) => squadContestOf(contest, squadId))
      .filter((contest) => contest.squadFinish !== null && (place === null || contest.squadFinish.place === place)) ?? null;
  }

  async findSquadEnteredContests(key: LeagueChampionshipYearKey, squadId: string): Promise<ClosedYearSquadContest[] | null> {
    return this.yearOf(key)?.record.contests
      .filter((contest) => contest.finishes.some((finish) => finish.squadId === squadId))
      .map((contest) => squadContestOf(contest, squadId)) ?? null;
  }

  async findSquadLatestContests(key: LeagueChampionshipYearKey, squadId: string, limit: number): Promise<ClosedYearSquadContest[] | null> {
    return this.yearOf(key)?.record.contests
      .filter((contest) => contest.finishes.some((finish) => finish.squadId === squadId))
      .sort((left, right) => right.settledAt.getTime() - left.settledAt.getTime() || left.contestName.localeCompare(right.contestName))
      .slice(0, limit)
      .map((contest) => squadContestOf(contest, squadId)) ?? null;
  }

  async findContestsFinalSince(leagueId: string, championshipYears: readonly number[], since: Date, squadId: string | null): Promise<ClosedYearSquadContest[]> {
    return this.ofLeague(leagueId)
      .filter((year) => championshipYears.includes(year.championshipYear))
      .flatMap((year) => year.record.contests)
      .map((contest) => squadContestOf(contest, squadId))
      .filter((contest) => contest.completedAt >= since);
  }

  async findYearsWithContests(leagueId: string): Promise<number[]> {
    return this.ofLeague(leagueId).filter((year) => year.record.contests.length > 0).map((year) => year.championshipYear);
  }

  async findHistoryContests(leagueId: string, championshipYears: readonly number[]): Promise<HistoryContest[]> {
    return this.ofLeague(leagueId)
      .filter((year) => championshipYears.includes(year.championshipYear))
      .flatMap((year) => year.record.contests.filter((contest) => contest.contestType !== ContestType.SQUARES).map((contest) => historyContestOf(contest, year.championshipYear)))
      .sort((left, right) => left.settledAt.getTime() - right.settledAt.getTime() || (left.id < right.id ? -1 : 1));
  }

  async findTrophyRuns(leagueId: string, championshipYears: readonly number[]): Promise<TrophyRun[]> {
    return (await this.findHistoryContests(leagueId, championshipYears)).flatMap(trophyRunOf);
  }

  async findSquadTrophyRuns(leagueId: string, squadId: string, championshipYears: readonly number[]): Promise<SquadTrophyRun[]> {
    return (await this.findHistoryContests(leagueId, championshipYears)).flatMap((contest) => squadTrophyRunOf(contest, squadId));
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

/**
 * The saved row's id: a contest is in one closed year at most, so its own id tells its row apart.
 * Written backwards, so rows do not sort as their contests do: the database gives each a random id.
 */
const rowIdOf = (contest: ClosedYearContestRecord): string => Array.from(contest.contestId).reverse().join('');

/** The squads that placed, by id, as the adapter orders them. */
function placedIn(contest: ClosedYearContestRecord) {
  return contest.finishes
    .flatMap((finish) => (finish.outcome === ClosedYearFinishOutcome.PLACED ? [finish] : []))
    .sort((left, right) => (left.squadId < right.squadId ? -1 : 1));
}

function finishedContestOf(contest: ClosedYearContestRecord): FinishedContest {
  return {
    id: rowIdOf(contest),
    contestId: contest.contestId,
    name: contest.contestName,
    contestType: contest.contestType,
    typeDefinition: typeDefinitionOf(contest.contestType),
    sportLeagueName: contest.sportLeagueName,
    completedAt: contest.endedAt ?? contest.settledAt,
    entryCount: contest.entryCount,
    rankedEntryCount: contest.rankedEntryCount,
  };
}

function contestOf(contest: ClosedYearContestRecord): ClosedYearContest {
  return {
    ...finishedContestOf(contest),
    championshipCount: contest.championshipCount,
    winnerSquadIds: placedIn(contest).filter((finish) => finish.place === 1).map((finish) => finish.squadId),
  };
}

function squadContestOf(contest: ClosedYearContestRecord, squadId: string | null): ClosedYearSquadContest {
  const own = placedIn(contest).find((finish) => finish.squadId === squadId);
  return { ...contestOf(contest), squadFinish: own === undefined ? null : { place: own.place, tied: own.tiedCount > 1, points: own.points } };
}

function historyContestOf(contest: ClosedYearContestRecord, championshipYear: number): HistoryContest {
  const weekName = contest.eventWeekNumber === null ? null : { league: contest.sportLeagueName, weekNumber: contest.eventWeekNumber };
  return {
    id: rowIdOf(contest),
    contestId: contest.contestId,
    name: contest.contestName,
    contestType: contest.contestType,
    sportLeagueId: contest.sportLeagueId,
    sportLeagueName: contest.sportLeagueName,
    season: { id: contest.sportLeagueSeasonId, name: contest.seasonName, championshipYear },
    previousSeasonId: contest.previousSeasonId,
    completedAt: contest.endedAt,
    settledAt: contest.settledAt,
    rankedEntryCount: contest.rankedEntryCount,
    trophy: contest.trophyTemplateId === null || contest.setupName === null ? null : {
      key: { templateId: contest.trophyTemplateId, slotDefinitionIds: contest.trophySlotDefinitionIds },
      setupName: contest.setupName,
      soleSlotName: contest.soleSlotName,
      event: contest.eventName === null && weekName === null ? null : { name: contest.eventName, weekName },
    },
    finishes: placedIn(contest).map(({ squadId, place, tiedCount }) => ({ squadId, place, tiedCount })).sort((left, right) => left.place - right.place),
  };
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
  /** What a contest holds beyond its finishes, by id: its name, type, trophy setup, end or entered squads. */
  contests?: Readonly<Record<string, Partial<YearCloseContest>>>;
}

/** Closes the league's year as the year-end job does: its record built by `yearCloseRecordOf` from the championship's finishes of that year. */
export function closeInMemoryYear(closedYears: InMemoryClosedYears, championship: InMemoryChampionship, key: LeagueChampionshipYearKey, close: InMemoryYearClose): void {
  const finishes = championship.finishes.filter((finish) => finish.leagueId === key.leagueId && finish.championshipYear === key.championshipYear);
  const contests = [...new Set(finishes.map((finish) => finish.contestId))].map((id): YearCloseContest => {
    const ofContest = finishes.filter((finish) => finish.contestId === id);
    return withTypeDefinition({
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
      ...close.contests?.[id],
    });
  });
  closedYears.years.push({
    ...key,
    cupName: close.cupName ?? 'Pool Cup',
    record: yearCloseRecordOf({
      profiles: close.profiles ?? { points: STANDARD_PROFILE, championship: ALL_CONTESTS_PROFILE },
      cupName: close.cupName ?? 'Pool Cup',
      cupContestIds: championship.cupContestIds,
      squads: close.squads.map(({ id, name, status }) => ({ id, name, status })),
      contests,
    }),
  });
}
