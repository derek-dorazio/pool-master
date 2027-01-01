/**
 * An in-memory CrownedCupReader (#3971): the crowned cups' saved records, which `InMemoryCups.crown`
 * writes as the crowning does. Its reads pass the same contract cases as the Prisma adapter
 * (contracts/closed-history.contract.integration).
 */
import type {
  CrownedCup,
  CrownedCupChampions,
  CrownedCupContestRecord,
  CrownedCupReader,
  CrownedCupRecord,
  CrownedCupResults,
  CrownedCupSquadPoints,
  CrownedCupSquadRow,
  CrownedCupStandings,
} from '@poolmaster/shared/db';
import { CupTrophy, markSharedPlaces } from '@poolmaster/shared/domain';

type CrownedCupStanding = CrownedCupStandings['standings'][number];

/** A crowned cup as its crowning saved it. A saved contest's own contest id is null once the contest is gone. */
interface InMemoryCrownedCup {
  leagueId: string;
  cup: CrownedCup;
  crownedAt: Date;
  pointsProfileId: string;
  standings: CrownedCupStanding[];
  contests: Array<Omit<CrownedCupContestRecord, 'contestId'> & { id: string; contestId: string | null }>;
}

export class InMemoryCrownedCups implements CrownedCupReader {
  readonly records: InMemoryCrownedCup[] = [];

  async findCupsOfYear(leagueId: string, championshipYear: number): Promise<CrownedCupRecord[]> {
    return this.ofYear(leagueId, championshipYear).map((record) => ({
      cup: record.cup,
      crownedAt: record.crownedAt,
      standings: bestFirst(record.standings),
      contests: [...record.contests]
        .sort((left, right) => left.firstEventStartsAt.getTime() - right.firstEventStartsAt.getTime() || compareIds(left.id, right.id))
        .map(({ rankedEntryCount: _rankedEntryCount, finishes, ...contest }) => ({
          ...contest,
          finishes: [...finishes].sort((left, right) => left.place - right.place).map(({ squadId, place, points }) => ({ squadId, place, points })),
        })),
    }));
  }

  async findStandingsOfYear(leagueId: string, championshipYear: number): Promise<CrownedCupStandings[]> {
    return this.ofYear(leagueId, championshipYear).map((record) => ({ cup: record.cup, contestsCounted: countedContestsOf(record), standings: bestFirst(record.standings) }));
  }

  async findChampions(leagueId: string): Promise<CrownedCupChampions[]> {
    return this.ofLeague(leagueId).map((record) => ({
      cup: record.cup,
      contestsCounted: countedContestsOf(record),
      championSquadIds: record.standings.filter((standing) => standing.trophy === CupTrophy.CHAMPION).map((standing) => standing.squadId).sort(compareIds),
    }));
  }

  async findSquadCupsOfYear(leagueId: string, squadId: string, championshipYear: number): Promise<CrownedCupSquadRow[]> {
    return this.ofYear(leagueId, championshipYear).map((record) => squadRowOf(record, squadId));
  }

  async findSquadCups(leagueId: string, squadId: string): Promise<CrownedCupSquadRow[]> {
    return this.ofLeague(leagueId).map((record) => squadRowOf(record, squadId));
  }

  async findSquadPoints({ leagueId, cupId }: { leagueId: string; cupId: string }, squadId: string): Promise<CrownedCupSquadPoints | null> {
    const record = this.records.find((candidate) => candidate.leagueId === leagueId && candidate.cup.id === cupId);
    if (record === undefined) return null;
    return {
      cup: record.cup,
      points: record.standings.find((standing) => standing.squadId === squadId)?.points ?? 0,
      contests: record.contests
        .filter((contest) => contest.finishes.length > 0)
        .sort((left, right) => (left.endedAt?.getTime() ?? 0) - (right.endedAt?.getTime() ?? 0) || compareIds(left.id, right.id))
        .map(({ finishes, rankedEntryCount, firstEventStartsAt: _firstEventStartsAt, ...contest }) => {
          const own = finishes.find((finish) => finish.squadId === squadId);
          return { ...contest, finish: own === undefined ? null : { place: own.place, tiedCount: own.tiedCount, points: own.points, rankedEntryCount } };
        }),
    };
  }

  async findYearOf(cupId: string): Promise<number | null> {
    return this.records.find((record) => record.cup.id === cupId)?.cup.championshipYear ?? null;
  }

  async findCrowningResults(cupId: string): Promise<CrownedCupResults | null> {
    const record = this.records.find((candidate) => candidate.cup.id === cupId);
    if (record === undefined) return null;
    return {
      pointsProfileId: record.pointsProfileId,
      contests: record.contests.flatMap(({ contestId, rankedEntryCount, finishes }) => (contestId === null ? [] : [{ contestId, rankedEntryCount, finishes }])),
    };
  }

  /** The league's crowned cups that hold a contest, by id. */
  private ofLeague(leagueId: string): InMemoryCrownedCup[] {
    return this.records.filter((record) => record.leagueId === leagueId && record.contests.length > 0).sort((left, right) => compareIds(left.cup.id, right.cup.id));
  }

  private ofYear(leagueId: string, championshipYear: number): InMemoryCrownedCup[] {
    return this.ofLeague(leagueId).filter((record) => record.cup.championshipYear === championshipYear);
  }
}

function countedContestsOf(record: InMemoryCrownedCup): number {
  return record.contests.filter((contest) => contest.finishes.length > 0).length;
}

function bestFirst(standings: readonly CrownedCupStanding[]): CrownedCupStanding[] {
  return [...standings].sort((left, right) => left.position - right.position || compareIds(left.squadId, right.squadId));
}

function squadRowOf(record: InMemoryCrownedCup, squadId: string): CrownedCupSquadRow {
  const own = markSharedPlaces(record.standings).find((standing) => standing.squadId === squadId);
  const standing: CrownedCupSquadRow['standing'] = own === undefined ? null : {
    position: own.position,
    displayPosition: own.displayPosition,
    points: own.points,
    wins: own.wins,
    podiums: own.podiums,
    contestsCounted: own.contestsCounted,
    trophy: own.trophy,
    tied: own.tied,
  };
  return { cup: record.cup, contestsCounted: countedContestsOf(record), squadCount: record.standings.length, standing };
}

/** Postgres orders uuids bytewise, which for lower-case hex text is plain character order. */
function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
