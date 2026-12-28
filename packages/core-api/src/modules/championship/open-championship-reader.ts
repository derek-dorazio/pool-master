/**
 * The championship years still running, worked out from their settled finishes on the league's points
 * and championship profiles (#2035), every contest x1 (#2023).
 * Don't use for: a closed year, which is read from what its close saved (`ClosedChampionshipReader`).
 */
import type { ChampionshipProfileRepository, ChampionshipRepository, PointsProfileRepository } from '@poolmaster/shared/db';
import {
  type ChampionshipProfile,
  type ChampionshipYearProfiles,
  countedChampionshipFinishes,
  type League,
  type PointsProfile,
  rankChampionshipTallies,
  rankChampionshipYear,
  type SettledContestSquadFinish,
  type Squad,
  tallyChampionship,
} from '@poolmaster/shared/domain';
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

/** A finish an open championship year counts, with its points. */
type ScoredFinish = SettledContestSquadFinish & { points: number };

export interface OpenChampionshipReaderDeps {
  finishes: Pick<ChampionshipRepository, 'findByLeagueYear' | 'findOfOpenYears' | 'countUnfinishedContestsByYear' | 'findCupContestIds'>;
  pointsProfiles: Pick<PointsProfileRepository, 'findByIds'>;
  championshipProfiles: Pick<ChampionshipProfileRepository, 'findByIds'>;
}

export class OpenChampionshipReader {
  constructor(private readonly deps: OpenChampionshipReaderDeps) {}

  /** One open year's standings, tiles and progress, naming and ranking `leagueSquads`: the Championship page, and a squad's row of it. */
  async readYear(league: OpenYearLeague, year: number, leagueSquads: readonly Squad[]): Promise<ChampionshipYearView> {
    const [finishes, unfinished, { profiles, cupContestIds }] = await Promise.all([
      this.deps.finishes.findByLeagueYear(league.id, year),
      this.deps.finishes.countUnfinishedContestsByYear(league.id),
      this.readScoring(league, [year]),
    ]);
    return openYearView(
      { leagueId: league.id, year, cupName: league.cupName, unfinished: unfinished.get(year) ?? 0 },
      countedChampionshipFinishes(profiles, finishes, cupContestIds),
      leagueSquads,
    );
  }

  /**
   * Every open year with a counted finish, and each of `alsoYears` that is open: a squad's whole
   * history, which takes its row of each. `closedYears` are the ones left out.
   * Don't use for: who leads each year (`readLeaders`).
   */
  async readYears(league: OpenYearLeague, closedYears: readonly number[], alsoYears: readonly number[], leagueSquads: readonly Squad[]): Promise<ChampionshipYearView[]> {
    const [finishes, unfinished] = await Promise.all([
      this.readFinishes(league, closedYears),
      this.deps.finishes.countUnfinishedContestsByYear(league.id),
    ]);
    const years = new Set([...finishes.keys(), ...alsoYears.filter((year) => !closedYears.includes(year))]);
    return [...years].map((year) => openYearView(
      { leagueId: league.id, year, cupName: league.cupName, unfinished: unfinished.get(year) ?? 0 },
      finishes.get(year) ?? [],
      leagueSquads,
    ));
  }

  /**
   * Every open year with a counted finish and who leads it: the open part of the All years list.
   * `closedYears` are the ones left out.
   * Don't use for: a year's standings (`readYear`, `readYears`).
   */
  async readLeaders(league: LeagueProfiles, closedYears: readonly number[], leagueSquads: readonly Squad[]): Promise<ChampionshipYearSummaryView[]> {
    return [...await this.readFinishes(league, closedYears)].map(([year, finishes]) => ({
      year,
      isOver: false,
      leaders: squadsNamed(rankChampionshipYear(leagueSquads, finishes).filter((row) => row.position === 1 && row.points > 0).map((row) => row.squadId), leagueSquads),
    }));
  }

  /**
   * How the finishes of open years are scored (#2035), for the open contests on a contest list
   * (the history module): the league's profiles, and the contests of the years named that count in
   * cups.
   * Don't use for: a closed year. Its rows hold the points its close scored.
   */
  async readScoring(league: LeagueProfiles, openYears: readonly number[]): Promise<ChampionshipScoring> {
    const { platformPointsProfileId, platformChampionshipProfileId } = league;
    const [points, championships, cupContestIds] = await Promise.all([
      this.deps.pointsProfiles.findByIds([platformPointsProfileId]),
      this.deps.championshipProfiles.findByIds([platformChampionshipProfileId]),
      this.deps.finishes.findCupContestIds(league.id, openYears),
    ]);
    return {
      profiles: {
        points: requireProfile(points, platformPointsProfileId, 'Points'),
        championship: requireProfile(championships, platformChampionshipProfileId, 'Championship'),
      },
      cupContestIds,
    };
  }

  /** Each open year's counted finishes, in the order settled, by year; a year with none is left out. */
  private async readFinishes(league: LeagueProfiles, closedYears: readonly number[]): Promise<ReadonlyMap<number, ScoredFinish[]>> {
    const finishes = await this.deps.finishes.findOfOpenYears(league.id, closedYears);
    const { profiles, cupContestIds } = await this.readScoring(league, [...new Set(finishes.map((finish) => finish.championshipYear))]);
    const byYear = new Map<number, ScoredFinish[]>();
    for (const finish of countedChampionshipFinishes(profiles, finishes, cupContestIds)) {
      const rows = byYear.get(finish.championshipYear);
      if (rows === undefined) byYear.set(finish.championshipYear, [finish]);
      else rows.push(finish);
    }
    return byYear;
  }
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
function openYearView(
  { leagueId, year, cupName, unfinished }: { leagueId: string; year: number; cupName: string; unfinished: number },
  finishes: readonly ScoredFinish[],
  leagueSquads: readonly Squad[],
): ChampionshipYearView {
  const squadById = new Map(leagueSquads.map((squad) => [squad.id, squad]));
  const ranked = rankChampionshipYear(leagueSquads, finishes);
  const before = positionsBeforeLatest(ranked.map((row) => row.squadId), finishes);
  return {
    leagueId,
    year,
    cupName,
    isOver: false,
    contestsCounted: new Set(finishes.map((finish) => finish.contestId)).size,
    contestsToGo: unfinished,
    standings: ranked.flatMap((row) => {
      const squad = squadById.get(row.squadId);
      return squad === undefined ? [] : [standingView(squad, row, before === null ? null : (before.get(row.squadId) ?? row.position) - row.position)];
    }),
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
