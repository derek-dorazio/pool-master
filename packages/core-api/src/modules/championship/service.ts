/**
 * The league championship (#863): every counted contest of every sport, in its championship year
 * (#2021). Each squad's finish is written once, at settlement; its points are worked out on read
 * (#2035) from the profiles in force: the league's points and championship profiles while the year
 * is open, the ones frozen at its close once it is over. Every contest counts x1 (#2023).
 */
import type { FastifyBaseLogger } from 'fastify';
import type {
  ChampionshipProfileRepository,
  ChampionshipRepository,
  ClosedChampionshipYear,
  LeagueChampionshipYearRepository,
  LeagueRepository,
  PointsProfileRepository,
  SquadRepository,
} from '@poolmaster/shared/db';
import {
  type ChampionshipProfile,
  type ChampionshipTile,
  type ChampionshipYearProfiles,
  ContestStatus,
  ContestType,
  championshipTiles,
  countedChampionshipFinishes,
  countsInChampionship,
  type League,
  type Medals,
  type PointsProfile,
  rankChampionshipTallies,
  squadContestFinishes,
  tallyChampionship,
  type Contest,
  type SettledContestSquadFinish,
  type RankedContestEntry,
  isActiveSquad,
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

export interface ChampionshipServiceDeps {
  finishes: ChampionshipRepository;
  /** The league's profiles and championship name come from its row, read once per request (#1176). */
  leagues: Pick<LeagueRepository, 'findById'>;
  squads: SquadRepository;
  /** The league's closed years (#2021), which decide whether a year is over and freeze its profiles. */
  closedYears: Pick<LeagueChampionshipYearRepository, 'findClosedYears'>;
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

/** How a league's years are scored (#2035): each year's profiles, and the contests that count in cups. */
export interface ChampionshipScoring {
  /** The profiles a year scores under: frozen at its close, else the league's. */
  profilesOf(year: number): ChampionshipYearProfiles;
  /** The year closed, or null while it is open. */
  closedYearOf(year: number): ClosedChampionshipYear | null;
  /** The contests that count in a sports league cup, for a championship on Cup contests. */
  cupContestIds: ReadonlySet<string>;
}

/** A finish as a championship year counts it: with its points, or left out when its profile does not count it. */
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

  /** One year of the league championship: its standings, medal tiles and progress. */
  async getYear(leagueId: string, year: number): Promise<ChampionshipYearView> {
    const league = await this.requireLeague(leagueId, year);
    const [finishes, leagueSquads, unfinished, scoring] = await Promise.all([
      this.deps.finishes.findByLeagueYear(leagueId, year),
      this.deps.squads.findByLeague(leagueId, true),
      this.deps.finishes.countUnfinishedContestsByYear(leagueId),
      this.scoringOf(league, year),
    ]);
    this.deps.logger?.debug({ action: 'championship.year', data: { leagueId, year, finishCount: finishes.length } }, 'Read a championship year');
    return yearView(
      { leagueId, year, cupName: league.cupName, closed: scoring.closedYearOf(year), unfinished: unfinished.get(year) ?? 0 },
      scoreFinishes(scoring, finishes),
      leagueSquads,
    );
  }

  /**
   * How the league's years are scored (#2035), for one year or, with null, every year: each closed
   * year's frozen profiles, the league's own for an open one, and the contests that count in cups.
   * The one reader of the profiles in force, which the history's contest list shares.
   */
  async scoringOf(league: Pick<League, 'id' | 'platformPointsProfileId' | 'platformChampionshipProfileId'>, year: number | null): Promise<ChampionshipScoring> {
    const [closedYears, cupContestIds] = await Promise.all([
      this.deps.closedYears.findClosedYears(league.id),
      this.deps.finishes.findCupContestIds(league.id, year),
    ]);
    const [points, championships] = await Promise.all([
      this.deps.pointsProfiles.findByIds([league.platformPointsProfileId, ...closedYears.map((row) => row.platformPointsProfileId)]),
      this.deps.championshipProfiles.findByIds([league.platformChampionshipProfileId, ...closedYears.map((row) => row.platformChampionshipProfileId)]),
    ]);
    const pointsById = new Map(points.map((profile) => [profile.id, profile]));
    const championshipById = new Map(championships.map((profile) => [profile.id, profile]));
    const closedByYear = new Map(closedYears.map((row) => [row.championshipYear, row]));
    return {
      profilesOf: (championshipYear) => {
        const closed = closedByYear.get(championshipYear);
        return {
          points: requireProfile(pointsById, closed?.platformPointsProfileId ?? league.platformPointsProfileId, 'Points'),
          championship: requireProfile(championshipById, closed?.platformChampionshipProfileId ?? league.platformChampionshipProfileId, 'Championship'),
        };
      },
      closedYearOf: (championshipYear) => closedByYear.get(championshipYear) ?? null,
      cupContestIds,
    };
  }

  /**
   * Every year the league has a counted finish in, and each of `alsoYears`, newest first, each as
   * `getYear` reads it, from one read of the league's finishes: a squad's whole history reads
   * every year at once.
   */
  async getAllYears(leagueId: string, alsoYears: readonly number[] = []): Promise<ChampionshipYearView[]> {
    const league = await this.requireLeague(leagueId, null);
    const [read, leagueSquads, unfinished, scoring] = await Promise.all([
      this.deps.finishes.findByLeague(leagueId),
      this.deps.squads.findByLeague(leagueId, true),
      this.deps.finishes.countUnfinishedContestsByYear(leagueId),
      this.scoringOf(league, null),
    ]);
    const finishes = scoreFinishes(scoring, read);
    const byYear = new Map<number, ScoredFinish[]>();
    for (const finish of finishes) {
      const rows = byYear.get(finish.championshipYear);
      if (rows === undefined) byYear.set(finish.championshipYear, [finish]);
      else rows.push(finish);
    }
    const years = [...new Set([
      ...finishes.map((finish) => finish.championshipYear),
      ...alsoYears,
    ])].sort((left, right) => right - left);
    this.deps.logger?.debug({ action: 'championship.allYears', data: { leagueId, yearCount: years.length, finishCount: finishes.length } }, 'Read every championship year');
    return years.map((year) => yearView(
      { leagueId, year, cupName: league.cupName, closed: scoring.closedYearOf(year), unfinished: unfinished.get(year) ?? 0 },
      byYear.get(year) ?? [],
      leagueSquads,
    ));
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
      this.deps.finishes.findCupContestIds(leagueId, year),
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

  /** Every year the league has a counted finish in, newest first, with who leads or won it. */
  async listYears(leagueId: string): Promise<ChampionshipYearSummaryView[]> {
    const league = await this.requireLeague(leagueId, null);
    const [read, leagueSquads, scoring] = await Promise.all([
      this.deps.finishes.findByLeague(leagueId),
      this.deps.squads.findByLeague(leagueId, true),
      this.scoringOf(league, null),
    ]);
    const finishes = scoreFinishes(scoring, read);
    const squadById = new Map(leagueSquads.map((squad) => [squad.id, squad]));
    const byYear = new Map<number, ScoredFinish[]>();
    for (const finish of finishes) {
      byYear.set(finish.championshipYear, [...(byYear.get(finish.championshipYear) ?? []), finish]);
    }
    const years = [...byYear].sort(([left], [right]) => right - left).map(([year, rows]) => {
      const closed = scoring.closedYearOf(year);
      const squadIds = [...new Set(rows.map((row) => row.squadId))]
        .sort((left, right) => (squadById.get(left)?.name ?? '').localeCompare(squadById.get(right)?.name ?? ''));
      // A closed year's champions are the ones its close wrote down (#2666), never worked out again.
      const places = closedPlaces(closed) ?? rankChampionshipTallies(tallyChampionship(squadIds, rows));
      const leaders = places
        .filter((row) => row.position === 1 && row.points > 0)
        .flatMap((row) => squadById.get(row.squadId) ?? []);
      return { year, isOver: closed !== null, leaders };
    });
    this.deps.logger?.debug({ action: 'championship.years', data: { leagueId, yearCount: years.length } }, 'Listed championship years');
    return years;
  }
}

/**
 * The finishes each one's year counts, with their points (`countedChampionshipFinishes`), in the
 * order read. The one place the championship scores a finish.
 */
function scoreFinishes(scoring: ChampionshipScoring, finishes: readonly SettledContestSquadFinish[]): ScoredFinish[] {
  return finishes.flatMap((finish) => countedChampionshipFinishes(scoring.profilesOf(finish.championshipYear), [finish], scoring.cupContestIds));
}

/** A profile the league, or its closed year, names: never deleted while named, so a missing one is a broken row. */
function requireProfile<T extends PointsProfile | ChampionshipProfile>(byId: ReadonlyMap<string, T>, id: string, kind: string): T {
  const profile = byId.get(id);
  if (profile === undefined) throw new Error(`${kind} profile ${id} was not found.`);
  return profile;
}

/** A championship year from its counted finishes (in the order they were settled) and the league's squads. */
function yearView(
  year: { leagueId: string; year: number; cupName: string; closed: ClosedChampionshipYear | null; unfinished: number },
  finishes: readonly ScoredFinish[],
  leagueSquads: readonly Squad[],
): ChampionshipYearView {
  const stored = closedPlaces(year.closed);
  const placed = new Set(finishes.map((finish) => finish.squadId));
  // A closed year shows the squads its close placed. An open one shows every active squad, at 0
  // until it places, and an inactive one once it has placed.
  const squads = leagueSquads
    .filter((squad) => (stored === null ? isActiveSquad(squad) || placed.has(squad.id) : stored.some((row) => row.squadId === squad.id)))
    .sort((left, right) => left.name.localeCompare(right.name));
  const squadById = new Map(squads.map((squad) => [squad.id, squad]));
  const tallies = tallyChampionship(squads.map((squad) => squad.id), finishes);
  const ranked = stored === null ? rankChampionshipTallies(tallies) : withClosedPlaces(rankChampionshipTallies(tallies), stored);
  const isOver = year.closed !== null;
  // A year that is over is final, as a crowned cup is: no movement.
  const before = isOver ? null : positionsBeforeLatest(squads.map((squad) => squad.id), finishes);
  return {
    leagueId: year.leagueId,
    year: year.year,
    cupName: year.cupName,
    isOver,
    contestsCounted: new Set(finishes.map((finish) => finish.contestId)).size,
    contestsToGo: isOver ? 0 : year.unfinished,
    standings: ranked.flatMap((row) => {
      const squad = squadById.get(row.squadId);
      return squad === undefined ? [] : [{
        squad,
        position: row.position,
        tied: row.tied,
        displayPosition: row.displayPosition,
        points: row.points,
        finishes: row.finishes,
        podiums: row.podiums,
        medals: row.medals,
        played: row.played,
        movement: before === null ? null : (before.get(row.squadId) ?? row.position) - row.position,
      }];
    }),
    // Tiles name leaders in standings order.
    tiles: championshipTiles(ranked).map((tile) => ({
      tile: tile.tile,
      count: tile.count,
      squads: tile.squadIds.flatMap((squadId) => squadById.get(squadId) ?? []),
    })),
  };
}

/** A squad's place as a closed year's close wrote it (#2666). */
interface ClosedPlace {
  squadId: string;
  position: number;
  tied: boolean;
  displayPosition: string;
  points: number;
}

/**
 * A closed year's places as its close wrote them, in place order, or null for an open year and for
 * a closed one with no stored places (closed before #2666 stored them, or with no squad): those are
 * worked out from the finishes under the year's frozen profiles (#2035).
 */
function closedPlaces(closed: ClosedChampionshipYear | null): ClosedPlace[] | null {
  if (closed === null || closed.standings.length === 0) return null;
  return closed.standings.map((row) => ({
    ...row,
    tied: closed.standings.some((other) => other.squadId !== row.squadId && other.position === row.position),
  }));
}

/**
 * The year's tallies (finishes, medals, games played) ranked as its close placed them: place,
 * shared place and points come from the stored rows, so a later re-settle never moves a closed year.
 */
function withClosedPlaces<T extends { squadId: string; position: number; tied: boolean; displayPosition: string; points: number }>(ranked: readonly T[], stored: readonly ClosedPlace[]): T[] {
  const byId = new Map(ranked.map((row) => [row.squadId, row]));
  return stored.flatMap((place) => {
    const row = byId.get(place.squadId);
    return row === undefined ? [] : [{ ...row, position: place.position, tied: place.tied, displayPosition: place.displayPosition, points: place.points }];
  });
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
