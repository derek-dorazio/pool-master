/**
 * Sports league cups (#841, #2036): a sport league Season's cups in a league, one per cup definition
 * ("2026 PGA TOUR Season Cup", "Majors Cup"). A cup is made with the league's first contest its
 * definition counts (`contestCountsInCup`). While it is open its standings are worked out on read
 * from its contests' settled finishes, the same rows the league championship reads, so a cup never
 * holds a number that could disagree with a leaderboard. The crowning job freezes them, with the
 * points profile they were scored on, once every slot the cup covers is finished, an all-slots
 * cup's Season has its schedule stated complete (#2644), and every contest it counts is final. A
 * crowned cup is read from the rows its crowning saved and nothing else (#3971,
 * `CrownedCupReader`): no contest, finish, definition or points profile is read for it.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type {
  CrownedCup,
  CrownedCupContestRecord,
  CrownedCupReader,
  CrownedCupRecord,
  CrownedCupSquadRow,
  CrownedCupStandings,
  CupContestFinish,
  CupCrowningRecord,
  CupRepository,
  CupSeason,
  CupSeasonSlot,
  OpenCupContest,
  LeagueRepository,
  PointsProfileRepository,
  SportLeagueRepository,
  SquadRepository,
} from '@poolmaster/shared/db';
import {
  type EventNameFields,
  ContestStatus,
  type ContestType,
  contestCountsInCup,
  CupContestCount,
  CupCoverage,
  CupNameOrder,
  CupStatus,
  compareByEnumOrder,
  isCupRecentlyCrowned,
  isSlotStatusSettled,
  isSeasonScheduleComplete,
  type CupDefinition,
  type CupTrophy,
  markSharedPlaces,
  pointsOf,
  rankCupTallies,
  type Cup,
  type League,
  type PointsProfile,
  type CupStanding,
  type RankedContestEntry,
  isActiveSquad,
  type Squad,
  type SquadContestFinish,
  squadContestFinishes,
  trophyForPlace,
} from '@poolmaster/shared/domain';

type CupLogger = Pick<FastifyBaseLogger, 'debug' | 'info' | 'warn'>;

export class CupNotFoundError extends Error {
  readonly code = 'CUP_NOT_FOUND';

  constructor(message: string) {
    super(message);
    this.name = 'CupNotFoundError';
  }
}

export class CupCrownedError extends Error {
  readonly code = 'CUP_CROWNED';

  constructor(message: string) {
    super(message);
    this.name = 'CupCrownedError';
  }
}

export class CupSquadNotFoundError extends Error {
  readonly code = 'SQUAD_NOT_FOUND';

  constructor(message: string) {
    super(message);
    this.name = 'CupSquadNotFoundError';
  }
}

/** What names, links and states a cup, open or crowned: a crowned one's name is the one its crowning copied. */
export interface CupIdentityView extends CrownedCup {
  status: CupStatus;
}

/** One squad's place in a cup. */
export interface CupPlaceView {
  squad: Squad;
  position: number;
  /** Whether another squad shares this place. */
  tied: boolean;
  displayPosition: string;
  /** Tenths of a point. */
  points: number;
  wins: number;
  podiums: number;
  /** Counted contests the squad placed in. */
  contestsCounted: number;
  /** Places gained (positive) or lost since before the latest counted contest; null until two have counted, and once the cup is crowned. */
  movement: number | null;
  /** Its trophy from a crowned cup; null while the cup is open, and below the podium. */
  trophy: CupTrophy | null;
}

/** One squad's place in a cup with the line its race chart draws: the Cups page's row. */
export interface CupStandingView extends CupPlaceView {
  /** Tenths of a point after each counted contest, in the order they went final. */
  pointsAfter: number[];
}

/** One contest the cup counts, and where it stands in it. */
export interface CupContestView {
  /** The row's own id: the contest's for an open cup, the cup's saved record of it for a crowned one. */
  id: string;
  /** The contest, for the link to its page; null once a crowned cup's contest is gone. */
  contestId: string | null;
  name: string;
  status: ContestStatus;
  contestType: ContestType;
  firstEventStartsAt: Date;
  /** When it went final; null before, and for one completed before the time was kept. */
  completedAt: Date | null;
  count: CupContestCount;
  /** The squads that won it, several on a tie; empty unless it counted. */
  winners: Squad[];
}

/** When an open cup is expected to crown: the end of the last slot it covers. */
export interface CupExpectedCrowning {
  at: Date;
  /** The name of the event that plays that slot ("Tour Championship"), a week event's by its parts (#2314); null before one is made. */
  event: EventNameFields | null;
}

export interface CupView {
  leagueId: string;
  cup: CupIdentityView;
  /** When it was crowned; null while open. */
  crownedAt: Date | null;
  standings: CupStandingView[];
  contests: CupContestView[];
  /** Whether screens show it: once a contest has counted in it (#2036). */
  isShown: boolean;
  /** Whether its season is behind it: crowned, or every slot it covers finished and every contest it counts final. */
  isOver: boolean;
  /** When it is expected to crown; null once crowned, and while a covered slot's end is unknown. */
  expectedCrowning: CupExpectedCrowning | null;
  /** Crowned within the last few days (`isCupRecentlyCrowned`): screens say who won it. */
  isRecentlyCrowned: boolean;
}

/** A cup with its champions, or an open one with its leaders. */
export interface CupChampionsView {
  cup: CupIdentityView;
  /** As `CupView.isShown`. */
  isShown: boolean;
  contestsCounted: number;
  /** Several on a tie, in name order; none while nobody has points. */
  winners: Squad[];
}

/** One squad's row of a cup. */
export interface SquadCupView {
  cup: CupIdentityView;
  /** As `CupView.isShown`. */
  isShown: boolean;
  contestsCounted: number;
  /** How many squads the cup places. */
  squadCount: number;
  /** Null for a squad with no row in the cup. */
  standing: CupPlaceView | null;
}

/** A crowned cup's final places. */
export interface CrownedCupStandingsView {
  cup: CupIdentityView;
  /** As `CupView.isShown`. */
  isShown: boolean;
  contestsCounted: number;
  standings: CupPlaceView[];
}

/** One counted contest in a squad's cup breakdown. */
export interface CupSquadContestView extends Pick<CupContestView, 'id' | 'contestId' | 'name' | 'completedAt'> {
  /** The squad's best entry's finish, or null when it had no ranked entry. */
  finish: Omit<SquadContestFinish, 'squadId'> | null;
  /** Tenths of a point. */
  points: number;
}

export interface CupSquadPointsView {
  cup: CupIdentityView;
  squad: Squad;
  /** Tenths of a point. */
  points: number;
  contests: CupSquadContestView[];
}

/** One squad's place in a cup if its live contests ended now. */
export interface CupProjectedStandingView {
  squad: Squad;
  position: number;
  /** Whether another squad shares this place. */
  tied: boolean;
  displayPosition: string;
  /** Tenths of a point, the live contests' included. */
  points: number;
  /** Places gained (positive) or lost against the standings as they are. */
  movement: number;
}

/** A cup's standings if every live contest it counts ended now. */
export interface CupProjectionView {
  cup: Cup;
  /** The live contests the projection counts. */
  contests: OpenCupContest[];
  standings: CupProjectedStandingView[];
}

/**
 * What crowning a due cup writes: its frozen standings, the points profile they were scored on,
 * and its own record of each final contest it counts with each squad's points in it (#3971).
 */
export type CupCrowning = Omit<CupCrowningRecord, 'crownedAt'>;

/**
 * What holds a cup from crowning once every slot it covers has finished (#2036): the counted
 * contests not final yet, and the end of the last covered slot (null when an end is unknown).
 */
export interface CupCrowningHold {
  contestIds: string[];
  lastSlotEndsAt: Date | null;
}

/** Live contests' places as they stand, by entry and by contest id: each contest's own leaderboard, read together (#1315). */
export interface CupLivePositions {
  livePositionsOfMany(contestIds: readonly string[]): Promise<Map<string, RankedContestEntry[]>>;
}

export interface CupServiceDeps {
  cups: CupRepository;
  /** The crowned cups' saved records (#3971): every read of a crowned cup. */
  crownedCups: CrownedCupReader;
  /** The league's points profile comes from its row, read once per request (#1176). */
  leagues: Pick<LeagueRepository, 'findById'>;
  /** The points profile an open cup scores on (#2035): the league's. */
  pointsProfiles: Pick<PointsProfileRepository, 'findByIds'>;
  liveContests: CupLivePositions;
  squads: SquadRepository;
  sportLeagues: SportLeagueRepository;
  logger?: CupLogger;
  now: Clock;
}

/** A final contest of a cup with each squad's finish in it. */
interface SettledContest {
  contest: OpenCupContest;
  finishes: SquadContestFinish[];
}

/** What an open cup's standings are worked out from: its points profile, every contest it counts, and the settled ones that count. */
interface CupStandingsSeason {
  profile: PointsProfile;
  contests: OpenCupContest[];
  settled: Map<string, SettledContest>;
  /** In the order they went final. */
  counted: SettledContest[];
}

/** An open cup with its definition and the contests its definition counts, as the views read it. */
interface ListedCup {
  cup: Cup;
  definition: CupDefinition;
  contests: OpenCupContest[];
}

/** Owns cups: makes them, works out their standings on read (`cup-points`), and says when one is due to crown. */
export class CupService {
  private readonly now: Clock;

  constructor(private readonly deps: CupServiceDeps) {
    this.now = deps.now;
  }

  /**
   * Makes each cup of the contest's Season that its definition counts the contest in, when the
   * league has none yet (#2036): contest creation calls it. A contest no cup counts makes none.
   */
  async ensureCups(contestId: string): Promise<void> {
    const row = await this.deps.cups.findLeagueContest(contestId);
    if (row === null) return;
    const definitions = (await this.deps.cups.findDefinitions([row.sportLeagueId]))
      .filter((definition) => contestCountsInCup(row.contest, definition));
    for (const definition of definitions) {
      // poolmaster-allow-query-in-loop: a contest counts in at most a few of its Season's cups
      const cup = await this.deps.cups.ensure({ leagueId: row.leagueId, championshipYear: row.championshipYear, sportLeagueId: row.sportLeagueId, cupDefinitionId: definition.id });
      this.deps.logger?.debug({ action: 'cup.ensure', data: { contestId, cupId: cup.id, cupDefinitionId: definition.id } }, 'Ensured a cup the contest counts in');
    }
  }

  /**
   * The league's cups of one season that count a listed contest, each with its standings and
   * contests, in `compareCupViews` order. A crowned cup's come from what its crowning saved; an
   * open one's are worked out now.
   */
  async listSeasonCups(leagueId: string, championshipYear: number): Promise<CupView[]> {
    // The open cups first: one crowned between the two reads is in both, and its crowned record stands.
    const open = await this.deps.cups.findOpenByLeagueYear(leagueId, championshipYear);
    const [crowned, squads] = await Promise.all([
      this.deps.crownedCups.findCupsOfYear(leagueId, championshipYear),
      this.deps.squads.findAllOfLeague(leagueId),
    ]);
    const views = [
      ...await this.openCupViews(leagueId, stillOpen(open, crowned), squads),
      ...crownedCupViews(leagueId, crowned, squads, this.now()),
    ].sort(compareCupViews);
    this.deps.logger?.debug({ action: 'cup.list', data: { leagueId, championshipYear, cupCount: views.length, crownedCount: crowned.length } }, 'Listed a season\'s cups');
    return views;
  }

  /** Every cup of the league with its champions, an open one with its leaders, in `compareCupViews` order: the All years summary. */
  async listCupChampions(leagueId: string): Promise<CupChampionsView[]> {
    // The open cups first, as `listSeasonCups` reads them.
    const open = await this.deps.cups.findOpenByLeague(leagueId);
    const [crowned, squads] = await Promise.all([
      this.deps.crownedCups.findChampions(leagueId),
      this.deps.squads.findAllOfLeague(leagueId),
    ]);
    const views = [
      ...(await this.openCupViews(leagueId, stillOpen(open, crowned), squads)).map((view): CupChampionsView => ({
        cup: view.cup,
        isShown: view.isShown,
        contestsCounted: countedContestsOf(view),
        winners: byName(view.standings.filter((row) => row.position === 1 && row.points > 0).map((row) => row.squad)),
      })),
      ...crowned.map((row): CupChampionsView => ({
        cup: crownedIdentity(row.cup),
        isShown: row.contestsCounted > 0,
        contestsCounted: row.contestsCounted,
        winners: byName(squads.filter((squad) => row.championSquadIds.includes(squad.id))),
      })),
    ].sort(compareCupViews);
    this.deps.logger?.debug({ action: 'cup.champions', data: { leagueId, cupCount: views.length, crownedCount: crowned.length } }, 'Listed every cup\'s champions');
    return views;
  }

  /** One squad's row of each of the league's cups of one season, in `compareCupViews` order: a year on its squad page. */
  async listSquadCupsOfYear(leagueId: string, squad: Squad, championshipYear: number): Promise<SquadCupView[]> {
    // The open cups first, as `listSeasonCups` reads them.
    const open = await this.deps.cups.findOpenByLeagueYear(leagueId, championshipYear);
    return this.squadCupViews(leagueId, squad, open, await this.deps.crownedCups.findSquadCupsOfYear(leagueId, squad.id, championshipYear));
  }

  /** One squad's row of every cup of the league, of every season, in `compareCupViews` order: its whole history. */
  async listSquadCups(leagueId: string, squad: Squad): Promise<SquadCupView[]> {
    // The open cups first, as `listSeasonCups` reads them.
    const open = await this.deps.cups.findOpenByLeague(leagueId);
    return this.squadCupViews(leagueId, squad, open, await this.deps.crownedCups.findSquadCups(leagueId, squad.id));
  }

  /**
   * The final places of the league's crowned cups of one season, in `compareCupViews` order: the
   * year in review, which goes out once the year has closed, when every cup of it is crowned.
   */
  async listCrownedStandings(leagueId: string, championshipYear: number): Promise<CrownedCupStandingsView[]> {
    const [crowned, squads] = await Promise.all([
      this.deps.crownedCups.findStandingsOfYear(leagueId, championshipYear),
      this.deps.squads.findAllOfLeague(leagueId),
    ]);
    this.deps.logger?.debug({ action: 'cup.crownedStandings', data: { leagueId, championshipYear, cupCount: crowned.length } }, 'Read a season\'s crowned cups');
    return crowned.map((row): CrownedCupStandingsView => ({
      cup: crownedIdentity(row.cup),
      isShown: row.contestsCounted > 0,
      contestsCounted: row.contestsCounted,
      standings: crownedPlaces(row.standings, squads),
    })).sort(compareCupViews);
  }

  /** One squad's rows of the open cups given, worked out now, and of its crowned ones, as saved. */
  private async squadCupViews(leagueId: string, squad: Squad, open: readonly Cup[], crowned: readonly CrownedCupSquadRow[]): Promise<SquadCupView[]> {
    const openCups = stillOpen(open, crowned);
    // Every squad ranks in an open cup, so its standings need them all; a crowned cup needs this one's row alone.
    const openViews = openCups.length === 0 ? [] : await this.openCupViews(leagueId, openCups, await this.deps.squads.findAllOfLeague(leagueId));
    const views = [
      ...openViews.map((view): SquadCupView => ({
        cup: view.cup,
        isShown: view.isShown,
        contestsCounted: countedContestsOf(view),
        squadCount: view.standings.length,
        standing: view.standings.find((row) => row.squad.id === squad.id) ?? null,
      })),
      ...crowned.map(({ cup, standing, contestsCounted, squadCount }): SquadCupView => ({
        cup: crownedIdentity(cup),
        isShown: contestsCounted > 0,
        contestsCounted,
        squadCount,
        standing: standing === null ? null : { ...standing, squad, movement: null },
      })),
    ].sort(compareCupViews);
    this.deps.logger?.debug({ action: 'cup.squadCups', data: { leagueId, squadId: squad.id, openCount: openViews.length, crownedCount: crowned.length } }, 'Read a squad\'s cups');
    return views;
  }

  /**
   * One squad's points in one of the league's cups, counted contest by counted contest: as saved
   * at the crowning for a crowned cup, scored now for an open one.
   */
  async getSquadPoints(leagueId: string, cupId: string, squadId: string): Promise<CupSquadPointsView> {
    const [crowned, squad] = await Promise.all([
      this.deps.crownedCups.findSquadPoints({ leagueId, cupId }, squadId),
      this.deps.squads.findById(squadId),
    ]);
    const openCup = crowned === null ? await this.requireLeagueCup(leagueId, cupId) : null;
    if (squad === null || squad.leagueId !== leagueId) {
      this.deps.logger?.warn({ action: 'cup.squadPoints.squadNotFound', data: { leagueId, cupId, squadId } }, 'Cup squad points asked for a squad outside the league');
      throw new CupSquadNotFoundError(`Squad ${squadId} is not in this league.`);
    }
    if (openCup !== null) return this.openSquadPoints(openCup, squad);
    if (crowned === null) throw new CupNotFoundError(`Cup ${cupId} was not found in this league.`);
    return {
      cup: crownedIdentity(crowned.cup),
      squad,
      points: crowned.points,
      contests: crowned.contests.map((contest) => ({
        id: contest.id,
        contestId: contest.contestId,
        name: contest.contestName,
        completedAt: contest.endedAt,
        finish: contest.finish,
        points: contest.finish?.points ?? 0,
      })),
    };
  }

  /** One squad's points in an open cup, each counted contest scored on the league's profile now. */
  private async openSquadPoints(cup: Cup, squad: Squad): Promise<CupSquadPointsView> {
    const [listed, sportLeague] = await Promise.all([this.listedCup(cup), this.deps.sportLeagues.findById(cup.sportLeagueId)]);
    if (sportLeague === null) {
      throw new CupNotFoundError(`Cup ${cup.id}'s sports league no longer exists.`);
    }
    const { profile, counted } = await this.loadSeason(listed);
    const contests = counted.map(({ contest, finishes }): CupSquadContestView => {
      const finish = finishes.find((candidate) => candidate.squadId === squad.id) ?? null;
      return { id: contest.id, contestId: contest.id, name: contest.name, completedAt: contest.completedAt, finish, points: finish === null ? 0 : pointsOf(profile, finish) };
    });
    return { cup: openIdentity(listed, sportLeague.name), squad, points: contests.reduce((sum, row) => sum + row.points, 0), contests };
  }

  /**
   * An open cup's standings if every live contest it counts ended now: each live contest scores
   * from its leaderboard's places as they stand, on top of the contests already counted. Nothing
   * is stored; the page greys it as "if it ended now". A crowned cup's standings are frozen, so it
   * has no projection.
   */
  async getProjection(leagueId: string, cupId: string): Promise<CupProjectionView> {
    const cup = await this.requireLeagueCup(leagueId, cupId);
    if (cup.status === CupStatus.CROWNED) {
      this.deps.logger?.warn({ action: 'cup.projection.crowned', data: { leagueId, cupId } }, 'Cup projection refused: the cup is crowned');
      throw new CupCrownedError(`Cup ${cup.id} is crowned, so its standings are final.`);
    }
    const [leagueSquads, season] = await Promise.all([this.deps.squads.findAllOfLeague(leagueId), this.listedCup(cup).then((listed) => this.loadSeason(listed))]);
    const live = season.contests.filter((contest) => contest.status === ContestStatus.ACTIVE);
    const positions = await this.deps.liveContests.livePositionsOfMany(live.map((contest) => contest.id));
    const projected = live.map((contest): SettledContest => ({
      contest,
      finishes: squadContestFinishes(positions.get(contest.id) ?? []),
    }));
    const all = [...season.counted, ...projected];
    const squads = cupSquads(leagueSquads, all);
    const standingNow = new Map(rankCupTallies(tallyCup(season.profile, squads, season.counted)).map((row) => [row.squadId, row]));
    const standings = rankCupTallies(tallyCup(season.profile, squads, all)).map((row) => {
      const current = standingNow.get(row.squadId);
      return {
        squad: row.squad,
        position: row.position,
        tied: row.tied,
        displayPosition: row.displayPosition,
        points: row.points,
        movement: (current?.position ?? row.position) - row.position,
      };
    });
    this.deps.logger?.debug({ action: 'cup.projection', data: { leagueId, cupId, liveContestCount: live.length } }, 'Projected a cup from its live contests');
    return { cup, contests: live, standings };
  }

  /** The open all-slots cups of every league on a Season: the ones its schedule stated complete can crown (#2644). */
  async openAllSlotsCupsOfSeason(sportLeagueSeasonId: string): Promise<Cup[]> {
    return this.deps.cups.findOpenAllSlotsCupsOfSeason(sportLeagueSeasonId);
  }

  /** The open cups of every league that cover a Season slot: the ones its finishing can crown. */
  async openCupsCoveringSlot(seasonSlotId: string): Promise<Cup[]> {
    return this.deps.cups.findOpenCupsCoveringSlot(seasonSlotId);
  }

  /** The league's cups, open or crowned, whose definition counts the contest. */
  async cupsCountingContest(contestId: string): Promise<Cup[]> {
    const row = await this.deps.cups.findLeagueContest(contestId);
    if (row === null) return [];
    const [cups, definitions] = await Promise.all([
      this.deps.cups.findByLeagueSeason(row.leagueId, row.championshipYear),
      this.deps.cups.findDefinitions([row.sportLeagueId]),
    ]);
    const counting = new Set(definitions.filter((definition) => contestCountsInCup(row.contest, definition)).map((definition) => definition.id));
    return cups.filter((cup) => cup.sportLeagueId === row.sportLeagueId && counting.has(cup.cupDefinitionId));
  }

  /**
   * What crowning the cup would write, when it is due: it is open, every slot it covers has
   * finished (a cancelled slot counts as finished) and every contest it counts is final. Its
   * standings score on the league's points profile as it stands, which the crowning freezes; 1st,
   * 2nd and 3rd with points take the trophies (ties share). With them, the cup's own record of
   * each contest it counts and each squad's points in it (#3971), which a crowned cup's pages read
   * in place of the contests. Null while it is not due.
   */
  async crowningOf(cup: Cup): Promise<CupCrowning | null> {
    if (cup.status !== CupStatus.OPEN) return null;
    const listed = await this.listedCup(cup);
    const [season, seasons, leagueSquads] = await Promise.all([
      this.loadSeason(listed),
      this.deps.cups.findSeasons([cup]),
      this.deps.squads.findAllOfLeague(cup.leagueId),
    ]);
    if (!isCupSeasonFinished(coveredSlots(listed, seasons), season.contests)) {
      return null;
    }
    const standings = rankCupTallies(tallyCup(season.profile, cupSquads(leagueSquads, season.counted), season.counted))
      .map((row): CupStanding => ({
        cupId: cup.id,
        squadId: row.squadId,
        position: row.position,
        displayPosition: row.displayPosition,
        points: row.points,
        wins: row.wins,
        podiums: row.podiums,
        contestsCounted: row.contestsCounted,
        trophy: trophyForPlace(row.position, row.points),
      }));
    // Every contest the cup counts is final here, so each is in the record, in the order they went
    // final; one nobody placed in has no finishes.
    const contests = [...season.settled.values()]
      .sort((left, right) => (left.contest.completedAt?.getTime() ?? 0) - (right.contest.completedAt?.getTime() ?? 0) || left.contest.id.localeCompare(right.contest.id))
      .map(({ contest, finishes }): CrownedCupContestRecord => ({
        contestId: contest.id,
        contestName: contest.name,
        contestType: contest.contestType,
        firstEventStartsAt: contest.firstEventStartsAt,
        endedAt: contest.completedAt,
        rankedEntryCount: finishes.at(0)?.rankedEntryCount ?? 0,
        finishes: finishes.map((finish) => ({ squadId: finish.squadId, place: finish.place, tiedCount: finish.tiedCount, points: pointsOf(season.profile, finish) })),
      }));
    return { pointsProfileId: season.profile.id, standings, contests };
  }

  /**
   * The counted contests an open cup still waits on once every slot it covers has finished
   * (#2036); null while a covered slot is still to finish, while which slots it covers is not
   * known (#2644), or when nothing holds it.
   */
  async crowningHoldOf(cup: Cup): Promise<CupCrowningHold | null> {
    if (cup.status !== CupStatus.OPEN) return null;
    const [listed, seasons] = await Promise.all([this.listedCup(cup), this.deps.cups.findSeasons([cup])]);
    const covered = coveredSlots(listed, seasons);
    if (!areCoveredSlotsFinished(covered)) return null;
    const contestIds = listed.contests.filter((contest) => contest.status !== ContestStatus.COMPLETED).map((contest) => contest.id);
    return contestIds.length === 0 ? null : { contestIds, lastSlotEndsAt: expectedCrowningOf(covered)?.at ?? null };
  }

  private async requireLeagueCup(leagueId: string, cupId: string): Promise<Cup> {
    const cup = await this.deps.cups.findById(cupId);
    if (cup === null || cup.leagueId !== leagueId) {
      this.deps.logger?.warn({ action: 'cup.notFound', data: { leagueId, cupId } }, 'Cup not found in the league');
      throw new CupNotFoundError(`Cup ${cupId} was not found in this league.`);
    }
    return cup;
  }

  /** One open cup with its definition and the contests its definition counts. */
  private async listedCup(cup: Cup): Promise<ListedCup> {
    const [definitions, contests] = await Promise.all([this.deps.cups.findDefinitions([cup.sportLeagueId]), this.deps.cups.findContestsOfSeasons(cup.leagueId, [cup])]);
    const definition = definitions.find((candidate) => candidate.id === cup.cupDefinitionId);
    if (definition === undefined) {
      throw new CupNotFoundError(`Cup ${cup.id}'s definition no longer exists.`);
    }
    return { cup, definition, contests: contests.map((row) => row.contest).filter((contest) => contestCountsInCup(contest, definition)) };
  }

  /**
   * The open cups that count a listed contest, each with its definition and the contests its
   * definition counts, from the league's contests of their Seasons read once. A cup none of whose
   * contests is listed (its only contest still a draft, or moved to another Season) is left out.
   */
  private async listedCups(leagueId: string, cups: readonly Cup[]): Promise<ListedCup[]> {
    const [rows, contests] = await Promise.all([
      this.deps.cups.findDefinitions(cups.map((cup) => cup.sportLeagueId)),
      this.deps.cups.findContestsOfSeasons(leagueId, cups),
    ]);
    const definitions = new Map(rows.map((definition) => [definition.id, definition]));
    return cups.flatMap((cup) => {
      const definition = definitions.get(cup.cupDefinitionId);
      if (definition === undefined) return [];
      const counted = contests
        .filter((row) => row.championshipYear === cup.championshipYear && row.sportLeagueId === cup.sportLeagueId && contestCountsInCup(row.contest, definition))
        .map((row) => row.contest);
      return counted.length === 0 ? [] : [{ cup, definition, contests: counted }];
    });
  }

  /**
   * An open cup's contests and the final ones that count, each scored from its settled finishes,
   * x1 (#2023), on the league's points profile as it stands.
   */
  private async loadSeason({ cup, contests }: ListedCup): Promise<CupStandingsSeason> {
    const league = await this.deps.leagues.findById(cup.leagueId);
    if (league === null) {
      throw new CupNotFoundError(`Cup ${cup.id}'s league no longer exists.`);
    }
    const [finishes, profiles] = await Promise.all([
      this.deps.cups.findFinishes(finalContestIds(contests)),
      this.deps.pointsProfiles.findByIds([league.platformPointsProfileId]),
    ]);
    return seasonOf(profileOf(profiles, league), contests, groupByContest(finishes));
  }

  /**
   * The open cups' views with their standings and contests, each cup that counts a listed contest.
   * However many cups, it reads the league, its points profile, the cups' definitions, sports
   * leagues, contests, Seasons' slots and their final contests' finishes once each.
   */
  private async openCupViews(leagueId: string, cups: readonly Cup[], leagueSquads: readonly Squad[]): Promise<CupView[]> {
    const listed = cups.length === 0 ? [] : await this.listedCups(leagueId, cups);
    if (listed.length === 0) return [];
    const league = await this.deps.leagues.findById(leagueId);
    if (league === null) {
      throw new CupNotFoundError(`League ${leagueId} no longer exists.`);
    }
    const [sportLeagues, finishes, seasons, profiles] = await Promise.all([
      this.deps.sportLeagues.findByIds([...new Set(listed.map(({ cup }) => cup.sportLeagueId))]),
      this.deps.cups.findFinishes(listed.flatMap((row) => finalContestIds(row.contests))),
      this.deps.cups.findSeasons(listed.map(({ cup }) => cup)),
      this.deps.pointsProfiles.findByIds([league.platformPointsProfileId]),
    ]);
    const profile = profileOf(profiles, league);
    const byContest = groupByContest(finishes);
    const sportLeagueNames = new Map(sportLeagues.map((sportLeague) => [sportLeague.id, sportLeague.name]));
    const squadById = new Map(leagueSquads.map((squad) => [squad.id, squad]));

    return listed.map((row): CupView => {
      const sportLeagueName = sportLeagueNames.get(row.cup.sportLeagueId);
      if (sportLeagueName === undefined) {
        throw new CupNotFoundError(`Cup ${row.cup.id}'s sports league no longer exists.`);
      }
      const { contests, settled, counted } = seasonOf(profile, row.contests, byContest);
      const squads = cupSquads(leagueSquads, counted);
      const covered = coveredSlots(row, seasons);
      return {
        leagueId,
        cup: openIdentity(row, sportLeagueName),
        crownedAt: null,
        standings: openStandings(profile, squads, counted, runningPoints(profile, squads, counted)),
        contests: contests.map((contest): CupContestView => {
          const settledRow = settled.get(contest.id);
          return {
            id: contest.id,
            contestId: contest.id,
            name: contest.name,
            status: contest.status,
            contestType: contest.contestType,
            firstEventStartsAt: contest.firstEventStartsAt,
            completedAt: contest.completedAt,
            count: contestCount(settledRow),
            winners: (settledRow?.finishes ?? []).filter((finish) => finish.place === 1).flatMap((finish) => squadById.get(finish.squadId) ?? []),
          };
        }),
        isShown: counted.length > 0,
        isOver: isCupSeasonFinished(covered, contests),
        expectedCrowning: expectedCrowningOf(covered),
        isRecentlyCrowned: false,
      };
    });
  }
}

/** The open cups read that no crowning has taken since: one in both reads is crowned. */
function stillOpen(open: readonly Cup[], crowned: ReadonlyArray<{ cup: CrownedCup }>): Cup[] {
  return open.filter((cup) => !crowned.some((row) => row.cup.id === cup.id));
}

function openIdentity({ cup, definition }: Pick<ListedCup, 'cup' | 'definition'>, sportLeagueName: string): CupIdentityView {
  return {
    id: cup.id,
    sportLeagueId: cup.sportLeagueId,
    championshipYear: cup.championshipYear,
    sportLeagueName,
    nameKind: definition.nameKind,
    properName: definition.properName,
    status: cup.status,
  };
}

function crownedIdentity(cup: CrownedCup): CupIdentityView {
  return { ...cup, status: CupStatus.CROWNED };
}

/** How many of a cup's contests counted in it. */
function countedContestsOf(view: Pick<CupView, 'contests'>): number {
  return view.contests.filter((contest) => contest.count === CupContestCount.COUNTED).length;
}

function byName(squads: readonly Squad[]): Squad[] {
  return [...squads].sort((left, right) => left.name.localeCompare(right.name));
}

/** A crowned cup's places as saved, best first and squads sharing one in name order; every squad's, so a shared place reads as shared. */
function crownedPlaces(standings: CrownedCupStandings['standings'], leagueSquads: readonly Squad[]): CupPlaceView[] {
  const squadById = new Map(leagueSquads.map((squad) => [squad.id, squad]));
  return markSharedPlaces(standings)
    .flatMap(({ squadId, ...row }): CupPlaceView[] => {
      const squad = squadById.get(squadId);
      return squad === undefined ? [] : [{ ...row, squad, movement: null }];
    })
    .sort((left, right) => left.position - right.position || left.squad.name.localeCompare(right.squad.name));
}

/** The crowned cups' views, from what each crowning saved: only the squads' names are read as they are now. */
function crownedCupViews(leagueId: string, records: readonly CrownedCupRecord[], leagueSquads: readonly Squad[], now: Date): CupView[] {
  const squadById = new Map(leagueSquads.map((squad) => [squad.id, squad]));
  return records.map((record): CupView => {
    // The race runs in the order the contests ended, one with no end time first, as the crowning ranked them.
    const counted = record.contests
      .filter((contest) => contest.finishes.length > 0)
      .sort((left, right) => (left.endedAt?.getTime() ?? 0) - (right.endedAt?.getTime() ?? 0) || left.id.localeCompare(right.id));
    return {
      leagueId,
      cup: crownedIdentity(record.cup),
      crownedAt: record.crownedAt,
      standings: crownedPlaces(record.standings, leagueSquads).map((row): CupStandingView => {
        let total = 0;
        return {
          ...row,
          pointsAfter: counted.map((contest) => {
            total += contest.finishes.find((finish) => finish.squadId === row.squad.id)?.points ?? 0;
            return total;
          }),
        };
      }),
      contests: record.contests.map((contest): CupContestView => ({
        id: contest.id,
        contestId: contest.contestId,
        name: contest.contestName,
        status: ContestStatus.COMPLETED,
        contestType: contest.contestType,
        firstEventStartsAt: contest.firstEventStartsAt,
        completedAt: contest.endedAt,
        count: contest.finishes.length > 0 ? CupContestCount.COUNTED : CupContestCount.NO_RESULT,
        winners: contest.finishes.filter((finish) => finish.place === 1).flatMap((finish) => squadById.get(finish.squadId) ?? []),
      })),
      isShown: counted.length > 0,
      isOver: true,
      expectedCrowning: null,
      isRecentlyCrowned: isCupRecentlyCrowned(record.crownedAt, now),
    };
  });
}

const BY_NAME_KIND = compareByEnumOrder(CupNameOrder);

/** The order a season's cups are listed in: by sports league, then by the cup's name kind (Season Cup first). */
function compareCupViews(left: Pick<CupView, 'cup'>, right: Pick<CupView, 'cup'>): number {
  return left.cup.sportLeagueName.localeCompare(right.cup.sportLeagueName) || BY_NAME_KIND(left.cup.nameKind, right.cup.nameKind);
}

/**
 * The real slots of a cup's Season its definition covers, and whether that coverage is known
 * (#2644): every slot for ALL_SLOTS, known only once the Season's schedule is stated COMPLETE,
 * since its slots may be made as its feed names them; the listed ones otherwise, known once each
 * listed slot definition has its Season slot. The one rule `areCoveredSlotsFinished`,
 * `expectedCrowningOf` and the views read.
 */
interface CoveredSlots {
  slots: readonly CupSeasonSlot[];
  isKnown: boolean;
}

function coveredSlots({ cup, definition }: Pick<ListedCup, 'cup' | 'definition'>, seasons: readonly CupSeason[]): CoveredSlots {
  const season = seasons.find((each) => each.sportLeagueId === cup.sportLeagueId && each.championshipYear === cup.championshipYear);
  if (season === undefined) return { slots: [], isKnown: false };
  if (definition.coverage === CupCoverage.ALL_SLOTS) return { slots: season.slots, isKnown: isSeasonScheduleComplete(season.scheduleState) };
  const listed = new Set(definition.slotDefinitionIds);
  const slots = season.slots.filter((slot) => listed.has(slot.slotDefinitionId));
  return { slots, isKnown: definition.slotDefinitionIds.every((slotDefinitionId) => slots.some((slot) => slot.slotDefinitionId === slotDefinitionId)) };
}

/**
 * Whether every slot a cup covers has finished, a cancelled one too (`isSlotStatusSettled`), and
 * its coverage is known (`coveredSlots`): an all-slots cup waits on its Season's schedule stated
 * complete, a listed-slots cup on each listed slot made. A cup with no covered Season slot is not over.
 */
function areCoveredSlotsFinished(covered: CoveredSlots): boolean {
  return covered.isKnown && covered.slots.length > 0 && covered.slots.every((slot) => isSlotStatusSettled(slot.status));
}

/**
 * Whether a cup's season is over: every slot it covers has finished (`areCoveredSlotsFinished`)
 * and every contest it counts is final. The calendar never decides it.
 */
function isCupSeasonFinished(covered: CoveredSlots, contests: readonly OpenCupContest[]): boolean {
  return areCoveredSlotsFinished(covered) && contests.every((contest) => contest.status === ContestStatus.COMPLETED);
}

/**
 * The end of the last slot a cup covers, with the event that plays it; null while its coverage is
 * not known (#2644: the last slot made is a guess while more may come) or any covered slot's end is unknown.
 */
function expectedCrowningOf(covered: CoveredSlots): CupExpectedCrowning | null {
  if (!covered.isKnown) return null;
  let last: CupSeasonSlot | null = null;
  for (const slot of covered.slots) {
    if (slot.endsAt === null) return null;
    if (last?.endsAt == null || slot.endsAt.getTime() > last.endsAt.getTime()) last = slot;
  }
  return last?.endsAt == null ? null : { at: last.endsAt, event: last.event };
}

function finalContestIds(contests: readonly OpenCupContest[]): string[] {
  return contests.filter((contest) => contest.status === ContestStatus.COMPLETED).map((contest) => contest.id);
}

/** The points profile an open cup scores on, the league's: never deleted while a league names it, so a missing one is a broken row. */
function profileOf(profiles: readonly PointsProfile[], league: Pick<League, 'id' | 'platformPointsProfileId'>): PointsProfile {
  const profile = profiles.find((each) => each.id === league.platformPointsProfileId);
  if (profile === undefined) throw new Error(`Points profile ${league.platformPointsProfileId} of league ${league.id} was not found.`);
  return profile;
}

/** A cup's season from its contests and the settled finishes of the league's contests, scored on `profile`. */
function seasonOf(profile: PointsProfile, contests: readonly OpenCupContest[], finishesByContest: ReadonlyMap<string, CupContestFinish[]>): CupStandingsSeason {
  const settled = new Map(contests
    .filter((contest) => contest.status === ContestStatus.COMPLETED)
    .map((contest): [string, SettledContest] => [contest.id, { contest, finishes: finishesByContest.get(contest.id) ?? [] }]));
  const counted = [...settled.values()]
    .filter((row) => contestCount(row) === CupContestCount.COUNTED)
    .sort((left, right) => (left.contest.completedAt?.getTime() ?? 0) - (right.contest.completedAt?.getTime() ?? 0));
  return { profile, contests: [...contests], settled, counted };
}

/** The squads a cup shows: every active squad, at 0 until it places, and an inactive one once it has placed. */
function cupSquads(leagueSquads: readonly Squad[], counted: readonly SettledContest[]): Squad[] {
  const placed = new Set(counted.flatMap((row) => row.finishes.map((finish) => finish.squadId)));
  return leagueSquads
    .filter((squad) => isActiveSquad(squad) || placed.has(squad.id))
    .sort((left, right) => left.name.localeCompare(right.name));
}

/** An open cup's standings, ranked now, with each squad's movement since before the latest counted contest. */
function openStandings(
  profile: PointsProfile,
  squads: readonly Squad[],
  counted: readonly SettledContest[],
  pointsAfter: ReadonlyMap<string, number[]>,
): CupStandingView[] {
  const before = counted.length >= 2 ? rankCupTallies(tallyCup(profile, squads, counted.slice(0, -1))) : null;
  return rankCupTallies(tallyCup(profile, squads, counted)).map((row) => {
    const previous = before?.find((candidate) => candidate.squadId === row.squadId);
    return {
      squad: row.squad,
      position: row.position,
      tied: row.tied,
      displayPosition: row.displayPosition,
      points: row.points,
      wins: row.wins,
      podiums: row.podiums,
      contestsCounted: row.contestsCounted,
      movement: previous === undefined ? null : previous.position - row.position,
      pointsAfter: pointsAfter.get(row.squadId) ?? [],
      trophy: null,
    };
  });
}

function groupByContest(finishes: readonly CupContestFinish[]): Map<string, CupContestFinish[]> {
  const grouped = new Map<string, CupContestFinish[]>();
  for (const finish of finishes) {
    grouped.set(finish.contestId, [...(grouped.get(finish.contestId) ?? []), finish]);
  }
  return grouped;
}

/** Whether a contest counts toward an open cup: once it is final and somebody placed in it. */
function contestCount(settled: SettledContest | undefined): CupContestCount {
  if (settled === undefined) {
    return CupContestCount.NOT_FINAL;
  }
  return settled.finishes.length > 0 ? CupContestCount.COUNTED : CupContestCount.NO_RESULT;
}

/** Each squad's running total after each counted contest, in the order they went final. */
function runningPoints(profile: PointsProfile, squads: readonly Squad[], counted: readonly SettledContest[]): Map<string, number[]> {
  return new Map(squads.map((squad) => {
    let total = 0;
    return [squad.id, counted.map(({ finishes }) => {
      const finish = finishes.find((candidate) => candidate.squadId === squad.id);
      total += finish === undefined ? 0 : pointsOf(profile, finish);
      return total;
    })];
  }));
}

/** Each squad's points, wins, podiums and counted contests over the contests given. */
function tallyCup(profile: PointsProfile, squads: readonly Squad[], counted: readonly SettledContest[]) {
  return squads.map((squad) => {
    const finishes = counted.flatMap(({ finishes: all }) => {
      const finish = all.find((candidate) => candidate.squadId === squad.id);
      return finish === undefined ? [] : [{ finish, points: pointsOf(profile, finish) }];
    });
    return {
      squadId: squad.id,
      squad,
      points: finishes.reduce((sum, row) => sum + row.points, 0),
      wins: finishes.filter((row) => row.finish.place === 1).length,
      podiums: finishes.filter((row) => row.finish.place <= 3).length,
      contestsCounted: finishes.length,
    };
  });
}
