/**
 * The league championship (#863): every counted contest of every sport, in its championship year
 * (#2021). Each squad's finish is written once, at settlement. While a year is open its points are
 * worked out on read (#2035) from the league's points and championship profiles, every contest x1
 * (#2023). A closed year is read from the rows its close saved and nothing else (#3971,
 * `ClosedYearReader`): no finish, contest or profile is read for it.
 */
import type { FastifyBaseLogger } from 'fastify';
import type {
  ChampionshipProfileRepository,
  ChampionshipRepository,
  ClosedYearChampionship,
  ClosedYearReader,
  ClosedYearSquadRow,
  LeagueRepository,
  PointsProfileRepository,
  SquadRepository,
} from '@poolmaster/shared/db';
import {
  type ChampionshipProfile,
  type ChampionshipTally,
  type ChampionshipTile,
  type ChampionshipYearProfiles,
  ContestStatus,
  ContestType,
  championshipTallyOf,
  championshipTiles,
  countedChampionshipFinishes,
  countsInChampionship,
  type League,
  markSharedPlaces,
  type Medals,
  type PointsProfile,
  rankChampionshipTallies,
  rankChampionshipYear,
  squadContestFinishes,
  tallyChampionship,
  type Contest,
  type SettledContestSquadFinish,
  type Ranked,
  type RankedContestEntry,
  type Squad,
} from '@poolmaster/shared/domain';

type ChampionshipLogger = Pick<FastifyBaseLogger, 'debug' | 'info' | 'warn'>;

export class ChampionshipLeagueNotFoundError extends Error {
  readonly code = 'LEAGUE_NOT_FOUND';

  constructor(message: string) {
    super(message);
    this.name = 'ChampionshipLeagueNotFoundError';
  }
}

/** One squad's place in a championship year. */
export interface ChampionshipStandingView {
  squad: Squad;
  position: number;
  /** Whether another squad shares this place. */
  tied: boolean;
  displayPosition: string;
  /** Tenths of a point. */
  points: number;
  /** Finishes in 1st to 10th: `finishes[0]` counts 1sts. */
  finishes: number[];
  podiums: number;
  /** Its medals over the year's counted finishes (`medalsOf`). */
  medals: Medals;
  played: number;
  /** Places gained (positive) or lost since before the year's latest counted contest; null until two have counted, and once the year is over. */
  movement: number | null;
}

export interface ChampionshipTileView {
  tile: ChampionshipTile;
  count: number;
  squads: Squad[];
}

export interface ChampionshipYearView {
  leagueId: string;
  year: number;
  cupName: string;
  /**
   * True once the league's year is closed (#2021): every contest in it final and every Season slot
   * of it finished, whatever the calendar says. The championship is then decided.
   */
  isOver: boolean;
  /** Counted contests of the year that went final. */
  contestsCounted: number;
  /** The year's open and live counted contests; 0 once it is over. */
  contestsToGo: number;
  standings: ChampionshipStandingView[];
  tiles: ChampionshipTileView[];
}

export interface ChampionshipYearSummaryView {
  year: number;
  isOver: boolean;
  /** The squads in 1st, several on a tie: the champions once the year is over, the leaders before. */
  leaders: Squad[];
}

/** One squad's row of a championship year, with what the squad page needs around it. */
export interface SquadChampionshipView {
  cupName: string;
  isOver: boolean;
  standing: ChampionshipStandingView;
  squadCount: number;
  /** Tenths of a point behind 1st. */
  pointsBehindLeader: number;
  contestsCounted: number;
  contestsToGo: number;
}

/** A championship year as one squad's page lists it. */
export interface SquadChampionshipYearView {
  year: number;
  /** True once the league's year is closed (#2021), whether or not the squad has a row in it. */
  isOver: boolean;
  /** Null for a squad with no row in the year's standings. */
  championship: SquadChampionshipView | null;
}

export interface ChampionshipServiceDeps {
  finishes: ChampionshipRepository;
  /** The league's profiles and championship name come from its row, read once per request (#1176). */
  leagues: Pick<LeagueRepository, 'findById'>;
  squads: SquadRepository;
  /** The league's closed years (#2021): what each close saved, and so whether a year is over. */
  closedYears: Pick<ClosedYearReader, 'findChampionship' | 'findChampions' | 'findSquadYear' | 'findSquadYears' | 'findFrozenProfiles'>;
  pointsProfiles: Pick<PointsProfileRepository, 'findByIds' | 'findForLeague'>;
  championshipProfiles: Pick<ChampionshipProfileRepository, 'findByIds' | 'findAll'>;
  logger?: ChampionshipLogger;
}

/** A championship profile, with how many of a year's final contests it counts. */
interface ChampionshipProfileChoiceView {
  profile: ChampionshipProfile;
  countedContestCount: number;
}

/** What a league's championship settings pick from (#2035), counted for one year. */
export interface ChampionshipProfilesView {
  pointsProfiles: PointsProfile[];
  championshipProfiles: ChampionshipProfileChoiceView[];
  /** The year's final contests that can count (squares never do). */
  finalContestCount: number;
}

/** What finishes are scored on (#2035): the profiles in force, and the contests that count in cups. */
export interface ChampionshipScoring {
  profiles: ChampionshipYearProfiles;
  /** The contests that count in a sports league cup, for a championship on Cup contests. */
  cupContestIds: ReadonlySet<string>;
}

/** The league row's part of scoring an open year. */
type LeagueProfiles = Pick<League, 'id' | 'platformPointsProfileId' | 'platformChampionshipProfileId'>;

/** A finish an open championship year counts, with its points. */
type ScoredFinish = SettledContestSquadFinish & { points: number };

/** Owns the league championship: the one writer of each squad's stored finish, at settlement. */
export class ChampionshipService {
  constructor(private readonly deps: ChampionshipServiceDeps) {}

  /**
   * The one writer of a contest's squad finishes (#2022): each squad once, from its best entry's
   * frozen place; its points are worked out on read (#2035). Settlement calls
   * it after freezing the places, with the entries it placed, and before completing the contest,
   * so a failure leaves the contest to be settled again. Every write replaces the contest's
   * finishes as its places now stand: a retry after the move to COMPLETED failed, whose places a
   * correction between the tries may have changed, and a Re-settle (18.B) of a COMPLETED contest.
   * A squares contest has no finishing order and writes none. Answers how many it wrote.
   */
  async recordContestFinishes(contest: Pick<Contest, 'id' | 'leagueId' | 'championshipYear' | 'status' | 'contestType'>, ranked: readonly RankedContestEntry[]): Promise<number> {
    if (contest.contestType === ContestType.SQUARES) return 0;
    const resettle = contest.status === ContestStatus.COMPLETED;
    const league = await this.deps.leagues.findById(contest.leagueId);
    if (league === null) {
      this.deps.logger?.warn({ action: 'championship.record.leagueMissing', data: { contestId: contest.id, leagueId: contest.leagueId } }, 'Contest squad finishes not written: the contest\'s league is gone');
      return 0;
    }
    // The contest's own championship year (#2021), never the year it happened to settle in.
    const finishes = squadContestFinishes(ranked).map((finish) => ({
      leagueId: contest.leagueId,
      championshipYear: contest.championshipYear,
      squadId: finish.squadId,
      contestId: contest.id,
      place: finish.place,
      tiedCount: finish.tiedCount,
      rankedEntryCount: finish.rankedEntryCount,
    }));
    const written = await this.deps.finishes.replaceContestFinishes(contest.id, finishes);
    this.deps.logger?.info(
      { action: 'championship.record', data: { contestId: contest.id, leagueId: contest.leagueId, championshipYear: contest.championshipYear, resettle, written } },
      resettle ? 'Rewrote a re-settled contest\'s squad finishes' : 'Wrote a settled contest\'s squad finishes',
    );
    return written;
  }

  /**
   * One year of the league championship: its standings, medal tiles and progress. A closed year's
   * are the ones its close saved; an open one's are worked out from its settled finishes.
   */
  async getYear(leagueId: string, year: number): Promise<ChampionshipYearView> {
    const [closed, leagueSquads] = await Promise.all([
      this.deps.closedYears.findChampionship({ leagueId, championshipYear: year }),
      this.deps.squads.findAllOfLeague(leagueId),
    ]);
    this.deps.logger?.debug({ action: 'championship.year', data: { leagueId, year, isClosed: closed !== null } }, 'Read a championship year');
    return closed === null ? this.readOpenYear(leagueId, year, leagueSquads) : closedYearView(leagueId, closed, leagueSquads);
  }

  /** One squad's row of one championship year: a year on its squad page, read as `getYear` reads the whole. */
  async getSquadYear(leagueId: string, squad: Squad, year: number): Promise<SquadChampionshipYearView> {
    const closed = await this.deps.closedYears.findSquadYear({ leagueId, championshipYear: year }, squad.id);
    this.deps.logger?.debug({ action: 'championship.squadYear', data: { leagueId, squadId: squad.id, year, isClosed: closed !== null } }, 'Read a squad\'s championship year');
    return closed === null
      ? squadChampionshipYearOf(await this.readOpenYear(leagueId, year, await this.deps.squads.findAllOfLeague(leagueId)), squad.id)
      : closedSquadYear(closed, squad);
  }

  /**
   * One squad's row of every year with a counted contest, and of each of `alsoYears`, newest first:
   * a squad's whole history. Its closed years come from the squad's own saved rows; only the open
   * years' finishes are read.
   */
  async getSquadYears(leagueId: string, squad: Squad, alsoYears: readonly number[]): Promise<SquadChampionshipYearView[]> {
    const league = await this.requireLeague(leagueId, null);
    // The closed years first: the open part reads every other year, so a year closing in between is
    // in one of the two.
    const closed = await this.deps.closedYears.findSquadYears(leagueId, squad.id);
    const closedYears = closed.map((row) => row.championshipYear);
    const [open, leagueSquads, unfinished] = await Promise.all([
      this.readOpenYears(league, closedYears),
      this.deps.squads.findAllOfLeague(leagueId),
      this.deps.finishes.countUnfinishedContestsByYear(leagueId),
    ]);
    const openYears = new Set([...open.keys(), ...alsoYears.filter((year) => !closedYears.includes(year))]);
    const years = [
      ...closed.filter((row) => row.contestsCounted > 0 || alsoYears.includes(row.championshipYear)).map((row) => closedSquadYear(row, squad)),
      ...[...openYears].map((year) => squadChampionshipYearOf(
        openYearView({ leagueId, year, cupName: league.cupName, unfinished: unfinished.get(year) ?? 0 }, open.get(year) ?? [], leagueSquads),
        squad.id,
      )),
    ].sort((left, right) => right.year - left.year);
    this.deps.logger?.debug({ action: 'championship.squadYears', data: { leagueId, squadId: squad.id, closedYearCount: closed.length, openYearCount: openYears.size } }, 'Read a squad\'s championship years');
    return years;
  }

  /**
   * How one year's finishes are scored (#2035), for a year's contest list
   * (`HistoryService.listYearContests`): the profiles its close froze, or the league's while it is
   * open, and the year's contests that count in cups.
   */
  async scoringOf(league: LeagueProfiles, year: number): Promise<ChampionshipScoring> {
    const frozen = await this.deps.closedYears.findFrozenProfiles({ leagueId: league.id, championshipYear: year });
    return this.scoringOn(league.id, frozen ?? league, [year]);
  }

  /** Finishes scored on the two profiles named, over the contests of the years named that count in cups. */
  private async scoringOn(
    leagueId: string,
    { platformPointsProfileId, platformChampionshipProfileId }: Omit<LeagueProfiles, 'id'>,
    years: readonly number[],
  ): Promise<ChampionshipScoring> {
    const [points, championships, cupContestIds] = await Promise.all([
      this.deps.pointsProfiles.findByIds([platformPointsProfileId]),
      this.deps.championshipProfiles.findByIds([platformChampionshipProfileId]),
      this.deps.finishes.findCupContestIds(leagueId, years),
    ]);
    return {
      profiles: {
        points: requireProfile(points, platformPointsProfileId, 'Points'),
        championship: requireProfile(championships, platformChampionshipProfileId, 'Championship'),
      },
      cupContestIds,
    };
  }

  /** One open year, from its settled finishes scored on the league's profiles. */
  private async readOpenYear(leagueId: string, year: number, leagueSquads: readonly Squad[]): Promise<ChampionshipYearView> {
    const league = await this.requireLeague(leagueId, year);
    const [finishes, unfinished, { profiles, cupContestIds }] = await Promise.all([
      this.deps.finishes.findByLeagueYear(leagueId, year),
      this.deps.finishes.countUnfinishedContestsByYear(leagueId),
      this.scoringOn(leagueId, league, [year]),
    ]);
    return openYearView(
      { leagueId, year, cupName: league.cupName, unfinished: unfinished.get(year) ?? 0 },
      countedChampionshipFinishes(profiles, finishes, cupContestIds),
      leagueSquads,
    );
  }

  /** Each open year's counted finishes, in the order settled, by year; a year with none is left out. */
  private async readOpenYears(league: LeagueProfiles, closedYears: readonly number[]): Promise<ReadonlyMap<number, ScoredFinish[]>> {
    const finishes = await this.deps.finishes.findOfOpenYears(league.id, closedYears);
    const { profiles, cupContestIds } = await this.scoringOn(league.id, league, [...new Set(finishes.map((finish) => finish.championshipYear))]);
    const byYear = new Map<number, ScoredFinish[]>();
    for (const finish of countedChampionshipFinishes(profiles, finishes, cupContestIds)) {
      const rows = byYear.get(finish.championshipYear);
      if (rows === undefined) byYear.set(finish.championshipYear, [finish]);
      else rows.push(finish);
    }
    return byYear;
  }

  private async requireLeague(leagueId: string, year: number | null): Promise<League> {
    const league = await this.deps.leagues.findById(leagueId);
    if (league === null) {
      this.deps.logger?.warn({ action: 'championship.year.leagueNotFound', data: { leagueId, year } }, 'Championship asked for a league that does not exist');
      throw new ChampionshipLeagueNotFoundError(`League ${leagueId} was not found.`);
    }
    return league;
  }

  /**
   * What the league's championship settings pick from (#2035): every points profile it can pick,
   * and every championship profile with how many of `year`'s final contests it would count, so
   * the settings page can warn when "Cup contests" counts none.
   */
  async listProfiles(leagueId: string, year: number): Promise<ChampionshipProfilesView> {
    await this.requireLeague(leagueId, year);
    const [pointsProfiles, championshipProfiles, finalContests, cupContestIds] = await Promise.all([
      this.deps.pointsProfiles.findForLeague(leagueId),
      this.deps.championshipProfiles.findAll(),
      this.deps.finishes.findFinalContests(leagueId, { championshipYear: year }),
      this.deps.finishes.findCupContestIds(leagueId, [year]),
    ]);
    // A squares contest writes no finishes, so it never counts (#2022).
    const countable = finalContests.filter((contest) => contest.contestType !== ContestType.SQUARES);
    this.deps.logger?.debug({
      action: 'championship.profiles',
      data: { leagueId, year, pointsProfileCount: pointsProfiles.length, finalContestCount: countable.length },
    }, 'Listed the championship profiles');
    return {
      pointsProfiles,
      championshipProfiles: championshipProfiles.map((profile) => ({
        profile,
        countedContestCount: countable.filter((contest) => countsInChampionship(profile, contest.id, cupContestIds)).length,
      })),
      finalContestCount: countable.length,
    };
  }

  /**
   * Every year the league has a counted finish in, newest first, with who leads or won it: a closed
   * year's champions are the ones its close saved.
   */
  async listYears(leagueId: string): Promise<ChampionshipYearSummaryView[]> {
    const league = await this.requireLeague(leagueId, null);
    // The closed years first, as `getSquadYears` reads them.
    const closed = await this.deps.closedYears.findChampions(leagueId);
    const [open, leagueSquads] = await Promise.all([
      this.readOpenYears(league, closed.map((row) => row.championshipYear)),
      this.deps.squads.findAllOfLeague(leagueId),
    ]);
    const leadersOf = (squadIds: readonly string[]): Squad[] => leagueSquads
      .filter((squad) => squadIds.includes(squad.id))
      .sort((left, right) => left.name.localeCompare(right.name));
    const years = [
      ...closed.filter((row) => row.wasPlayed).map((row) => ({ year: row.championshipYear, isOver: true, leaders: leadersOf(row.championSquadIds) })),
      ...[...open].map(([year, finishes]) => ({
        year,
        isOver: false,
        leaders: leadersOf(rankChampionshipYear(leagueSquads, finishes).filter((row) => row.position === 1 && row.points > 0).map((row) => row.squadId)),
      })),
    ].sort((left, right) => right.year - left.year);
    this.deps.logger?.debug({ action: 'championship.years', data: { leagueId, closedYearCount: closed.length, openYearCount: open.size } }, 'Listed championship years');
    return years;
  }
}

/** The profile a league, or a closed year, names: never deleted while named, so a missing one is a broken row. */
function requireProfile<T extends PointsProfile | ChampionshipProfile>(profiles: readonly T[], id: string, kind: string): T {
  const profile = profiles.find((each) => each.id === id);
  if (profile === undefined) throw new Error(`${kind} profile ${id} was not found.`);
  return profile;
}

/** One squad's row of a championship year, for the views that read the whole year once for many squads. */
export function squadChampionshipYearOf(year: ChampionshipYearView, squadId: string): SquadChampionshipYearView {
  const standing = year.standings.find((row) => row.squad.id === squadId);
  return {
    year: year.year,
    isOver: year.isOver,
    championship: standing === undefined ? null : {
      cupName: year.cupName,
      isOver: year.isOver,
      standing,
      squadCount: year.standings.length,
      pointsBehindLeader: (year.standings.at(0)?.points ?? 0) - standing.points,
      contestsCounted: year.contestsCounted,
      contestsToGo: year.contestsToGo,
    },
  };
}

/** One squad's row of a closed year, from the row its close saved. */
function closedSquadYear(row: ClosedYearSquadRow, squad: Squad): SquadChampionshipYearView {
  return {
    year: row.championshipYear,
    isOver: true,
    championship: row.standing === null ? null : {
      cupName: row.cupName,
      isOver: true,
      standing: standingView(squad, { ...championshipTallyOf({ ...row.standing, squadId: squad.id }), position: row.standing.position, tied: row.standing.tied, displayPosition: row.standing.displayPosition }, null),
      squadCount: row.squadCount,
      pointsBehindLeader: row.leaderPoints - row.standing.points,
      contestsCounted: row.contestsCounted,
      contestsToGo: 0,
    },
  };
}

/** A ranked tally as the standings show it. */
function standingView(squad: Squad, row: Ranked<ChampionshipTally>, movement: number | null): ChampionshipStandingView {
  return {
    squad,
    position: row.position,
    tied: row.tied,
    displayPosition: row.displayPosition,
    points: row.points,
    finishes: row.finishes,
    podiums: row.podiums,
    medals: row.medals,
    played: row.played,
    movement,
  };
}

/** The medal tiles of ranked standings, each naming its leaders in standings order. */
function tileViews(ranked: readonly ChampionshipTally[], squadById: ReadonlyMap<string, Squad>): ChampionshipTileView[] {
  return championshipTiles(ranked).map((tile) => ({
    tile: tile.tile,
    count: tile.count,
    squads: tile.squadIds.flatMap((squadId) => squadById.get(squadId) ?? []),
  }));
}

/**
 * A closed year as its close saved it: its places, points and place counts, squads level on a
 * place by name. Only the squads' names are read as they are now.
 */
function closedYearView(leagueId: string, closed: ClosedYearChampionship, leagueSquads: readonly Squad[]): ChampionshipYearView {
  const squadById = new Map(leagueSquads.map((squad) => [squad.id, squad]));
  const nameOf = (squadId: string): string => squadById.get(squadId)?.name ?? '';
  const ranked = markSharedPlaces(closed.standings)
    .sort((left, right) => left.position - right.position || nameOf(left.squadId).localeCompare(nameOf(right.squadId)))
    .map((row) => ({ ...championshipTallyOf(row), position: row.position, tied: row.tied, displayPosition: row.displayPosition }));
  return {
    leagueId,
    year: closed.championshipYear,
    cupName: closed.cupName,
    isOver: true,
    contestsCounted: closed.contestsCounted,
    contestsToGo: 0,
    standings: ranked.flatMap((row) => {
      const squad = squadById.get(row.squadId);
      return squad === undefined ? [] : [standingView(squad, row, null)];
    }),
    tiles: tileViews(ranked, squadById),
  };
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
