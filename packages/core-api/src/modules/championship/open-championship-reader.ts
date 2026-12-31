/**
 * The championship years still running, worked out from their settled finishes on the league's points
 * and championship profiles (#2035), every contest x1 (#2023).
 * Don't use for: a closed year, which is read from what its close saved (`ClosedChampionshipReader`).
 */
import type { ChampionshipProfileRepository, ContestFinishRepository, ContestYearReader, FinalContestReader, PointsProfileRepository } from '@poolmaster/shared/db';
import {
  ChampionshipCounting,
  type ChampionshipProfile,
  type ChampionshipYearProfiles,
  type ContestSquadFinish,
  countedChampionshipFinishes,
  type League,
  type PointsProfile,
  PodiumPlace,
  rankChampionshipTallies,
  rankChampionshipYear,
  type SettledContestSquadFinish,
  type Squad,
  tallyChampionship,
  tallyPodiumPlace,
  withPodium,
} from '@poolmaster/shared/domain';
import type { CupContests } from '../cups/cup-contests';
import { type ChampionshipYearSummaryView, type ChampionshipYearView, squadsNamed, standingView, tileViews } from './championship-views';

/** What finishes are scored on (#2035): the profiles in force, and the contests that count in cups. */
export interface ChampionshipScoring {
  profiles: ChampionshipYearProfiles;
  /** The contests that count in a sports league cup, for a championship on Cup contests. */
  cupContestIds: ReadonlySet<string>;
}

/** The league row's part of scoring an open year. */
type LeagueProfiles = Pick<League, 'id' | 'platformPointsProfileId' | 'platformChampionshipProfileId'>;

/** The league row's part of an open year: its scoring, and what it calls its championship. */
type OpenYearLeague = LeagueProfiles & Pick<League, 'cupName'>;

/**
 * What a league's open years are worked out from, read once for a page and handed to everything on
 * it (#3983): the championship's places and the open cups' both come from the same finishes.
 */
export interface OpenYears extends ChampionshipScoring {
  leagueId: string;
  /** What the league calls its championship. */
  cupName: string;
  /** Every squad of the league, inactive ones too. */
  leagueSquads: readonly Squad[];
  /** The years' settled finishes, counted in the championship or not, in the order they settled. */
  finishes: readonly SettledContestSquadFinish[];
}

/** A finish an open championship year counts, with its points. */
type ScoredFinish = SettledContestSquadFinish & { points: number };

export interface OpenChampionshipReaderDeps {
  finishes: Pick<ContestFinishRepository, 'findByLeagueYear' | 'findOfOpenYears'>;
  /** When each finish's contest settled, which orders them. */
  finalContests: Pick<FinalContestReader, 'findSettledTimes'>;
  /** How many contests each year has still to count. */
  contestYears: Pick<ContestYearReader, 'countToGo'>;
  /** The contests that count in cups. */
  cupContests: Pick<CupContests, 'findIdsCountedInCups'>;
  pointsProfiles: Pick<PointsProfileRepository, 'findByIds'>;
  championshipProfiles: Pick<ChampionshipProfileRepository, 'findByIds'>;
}

export class OpenChampionshipReader {
  constructor(private readonly deps: OpenChampionshipReaderDeps) {}

  /**
   * What every open year of the league is worked out from: a page over all its years. `closedYears`
   * are the ones left out.
   * Don't use for: one year (`loadYear`).
   */
  async loadYears(league: OpenYearLeague, closedYears: readonly number[], leagueSquads: readonly Squad[]): Promise<OpenYears> {
    return this.openYearsOf(league, leagueSquads, await this.deps.finishes.findOfOpenYears(league.id, closedYears));
  }

  /**
   * What one open year is worked out from: the Championship page, and a year on a squad's page.
   * Don't use for: every open year (`loadYears`).
   */
  async loadYear(league: OpenYearLeague, year: number, leagueSquads: readonly Squad[]): Promise<OpenYears> {
    return this.openYearsOf(league, leagueSquads, await this.deps.finishes.findByLeagueYear(league.id, year));
  }

  /** One open year's standings, tiles and progress, from what `loadYear` read of it. */
  async readYear(openYear: OpenYears, year: number): Promise<ChampionshipYearView> {
    const unfinished = await this.deps.contestYears.countToGo(openYear.leagueId, [year]);
    return { ...openYearView(openYear, year, countedFinishesByYear(openYear).get(year) ?? []), contestsToGo: unfinished.get(year) ?? 0 };
  }

  /**
   * How the finishes of open years are scored (#2035), for the open contests on a contest list
   * (the history module): the league's profiles, and the contests of the years named that count in
   * cups.
   * Don't use for: a closed year. Its rows hold the points its close scored.
   */
  async readScoring(league: LeagueProfiles, openYears: readonly number[]): Promise<ChampionshipScoring> {
    const { platformPointsProfileId, platformChampionshipProfileId } = league;
    const [points, championships] = await Promise.all([
      this.deps.pointsProfiles.findByIds([platformPointsProfileId]),
      this.deps.championshipProfiles.findByIds([platformChampionshipProfileId]),
    ]);
    const championship = requireProfile(championships, platformChampionshipProfileId, 'Championship');
    return {
      profiles: { points: requireProfile(points, platformPointsProfileId, 'Points'), championship },
      // Only a championship on Cup contests asks which contests those are.
      cupContestIds: championship.counting === ChampionshipCounting.CUP_CONTESTS ? await this.deps.cupContests.findIdsCountedInCups(league.id, openYears) : new Set(),
    };
  }

  private async openYearsOf(league: OpenYearLeague, leagueSquads: readonly Squad[], finishes: readonly ContestSquadFinish[]): Promise<OpenYears> {
    const [scoring, settled] = await Promise.all([
      this.readScoring(league, [...new Set(finishes.map((finish) => finish.championshipYear))]),
      this.inSettledOrder(finishes),
    ]);
    return { ...scoring, leagueId: league.id, cupName: league.cupName, leagueSquads, finishes: settled };
  }

  /** The finishes with when each one's contest settled, in that order, then by contest. */
  private async inSettledOrder(finishes: readonly ContestSquadFinish[]): Promise<SettledContestSquadFinish[]> {
    const settledTimes = await this.deps.finalContests.findSettledTimes([...new Set(finishes.map((finish) => finish.contestId))]);
    return finishes
      .flatMap((finish) => {
        const settledAt = settledTimes.get(finish.contestId);
        // A contest with no settled time throws in the read, so one missing here was deleted, its
        // finishes with it, between the two reads.
        return settledAt === undefined ? [] : [{ ...finish, settledAt }];
      })
      .sort((left, right) => left.settledAt.getTime() - right.settledAt.getTime() || left.contestId.localeCompare(right.contestId));
  }
}

/** The open years with a counted finish. */
export function playedYearsOf(openYears: OpenYears): number[] {
  return [...countedFinishesByYear(openYears).keys()];
}

/** An open year's standings and tiles, without how many of its contests are still to go, which takes a read. */
type OpenYearStandings = Omit<ChampionshipYearView, 'contestsToGo'>;

/**
 * The standings and tiles of each open year named, from what `loadYears` read of them: a squad's
 * places over its years. It reads nothing more.
 * Don't use for: one year's page (`OpenChampionshipReader.readYear`), which also shows the contests
 * still to go, or who leads each year (`openYearLeaders`).
 */
export function openYearsStandings(openYears: OpenYears, years: readonly number[]): OpenYearStandings[] {
  const finishes = countedFinishesByYear(openYears);
  return years.map((year) => openYearView(openYears, year, finishes.get(year) ?? []));
}

/**
 * Every open year with a counted finish and who leads it: the open part of the All years list.
 * Don't use for: a year's standings (`openYearsStandings`).
 */
export function openYearLeaders(openYears: OpenYears): ChampionshipYearSummaryView[] {
  const { leagueSquads } = openYears;
  return [...countedFinishesByYear(openYears)].map(([year, finishes]) => ({
    year,
    isOver: false,
    leaders: squadsNamed(rankChampionshipYear(leagueSquads, finishes).filter((row) => tallyPodiumPlace(row) === PodiumPlace.FIRST).map((row) => row.squadId), leagueSquads),
  }));
}

/** Each year's counted finishes with their points, in the order settled; a year with none is left out. */
function countedFinishesByYear({ profiles, finishes, cupContestIds }: OpenYears): ReadonlyMap<number, ScoredFinish[]> {
  const byYear = new Map<number, ScoredFinish[]>();
  for (const finish of countedChampionshipFinishes(profiles, finishes, cupContestIds)) {
    const rows = byYear.get(finish.championshipYear);
    if (rows === undefined) byYear.set(finish.championshipYear, [finish]);
    else rows.push(finish);
  }
  return byYear;
}

/** The profile a league names: never deleted while named, so a missing one is a broken row. */
function requireProfile<T extends PointsProfile | ChampionshipProfile>(profiles: readonly T[], id: string, kind: string): T {
  const profile = profiles.find((each) => each.id === id);
  if (profile === undefined) throw new Error(`${kind} profile ${id} was not found.`);
  return profile;
}

/**
 * An open year from its counted finishes (in the order they were settled) and the league's squads,
 * ranked by `rankChampionshipYear` as its close will save it.
 */
function openYearView({ leagueId, cupName, leagueSquads }: OpenYears, year: number, finishes: readonly ScoredFinish[]): OpenYearStandings {
  const squadById = new Map(leagueSquads.map((squad) => [squad.id, squad]));
  const ranked = rankChampionshipYear(leagueSquads, finishes);
  const before = positionsBeforeLatest(ranked.map((row) => row.squadId), finishes);
  return {
    leagueId,
    year,
    cupName,
    isOver: false,
    contestsCounted: new Set(finishes.map((finish) => finish.contestId)).size,
    standings: withPodium(ranked.flatMap((row) => {
      const squad = squadById.get(row.squadId);
      return squad === undefined ? [] : [standingView(squad, row, before === null ? null : (before.get(row.squadId) ?? row.position) - row.position)];
    })),
    tiles: tileViews(ranked, squadById),
  };
}

/** Each squad's place before the year's latest counted contest went final; null until two have counted. */
function positionsBeforeLatest(squadIds: readonly string[], counted: readonly ScoredFinish[]): Map<string, number> | null {
  const latest = counted.reduce<ScoredFinish | null>((best, finish) => (
    best === null || finish.settledAt.getTime() > best.settledAt.getTime()
      || (finish.settledAt.getTime() === best.settledAt.getTime() && finish.contestId > best.contestId)
      ? finish
      : best
  ), null);
  if (latest === null || new Set(counted.map((finish) => finish.contestId)).size < 2) {
    return null;
  }
  const earlier = counted.filter((finish) => finish.contestId !== latest.contestId);
  return new Map(rankChampionshipTallies(tallyChampionship(squadIds, earlier)).map((row) => [row.squadId, row.position]));
}
