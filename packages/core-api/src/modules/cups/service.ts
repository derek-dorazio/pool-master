/**
 * Sports league cups (#841, #2036): a sport league Season's cups in a league, one per cup definition
 * ("2026 PGA TOUR Season Cup", "Majors Cup"). A cup is made with the league's first contest its
 * definition counts (`contestCountsInCup`). While it is open its standings are worked out on read
 * from its contests' settled finishes, the same rows the league championship reads, so a cup never
 * holds a number that could disagree with a leaderboard. The crowning job freezes them, with the
 * points profile they were scored on, once every slot the cup covers is finished, an all-slots
 * cup's Season has its schedule stated complete (#2644), and every contest it counts is final.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type {
  CrownedCupContestRecord,
  CupContest,
  CupContestFinish,
  CupCrowningRecord,
  CupRepository,
  CupSeason,
  CupSeasonSlot,
  LeagueCupContest,
  LeagueRepository,
  PointsProfileRepository,
  SportLeagueRepository,
  SquadRepository,
} from '@poolmaster/shared/db';
import {
  type EventNameFields,
  ContestStatus,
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


/** One squad's place in a cup. */
export interface CupStandingView {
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
  /** Places gained (positive) or lost since before the latest counted contest; null until two have counted. */
  movement: number | null;
  /** Tenths of a point after each counted contest, in the order they went final: the race chart's line. */
  pointsAfter: number[];
  /** Its trophy from a crowned cup; null while the cup is open, and below the podium. */
  trophy: CupTrophy | null;
}

/** One contest the cup counts, and where it stands in it. */
export interface CupContestView {
  contest: CupContest;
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
  cup: Cup;
  definition: CupDefinition;
  sportLeagueName: string;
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

/** One season's cups. */
export interface CupSeasonView {
  championshipYear: number;
  cups: CupView[];
}

/** One counted contest in a squad's cup breakdown. */
export interface CupSquadContestView {
  contest: CupContest;
  /** The squad's best entry's finish, or null when it had no ranked entry. */
  finish: SquadContestFinish | null;
  /** Tenths of a point. */
  points: number;
}

export interface CupSquadPointsView {
  cup: Cup;
  definition: CupDefinition;
  sportLeagueName: string;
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
  contests: CupContest[];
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
  /** The league's points profile comes from its row, read once per request (#1176). */
  leagues: Pick<LeagueRepository, 'findById'>;
  /** The points profiles a cup scores on (#2035): the league's while open, the frozen one once crowned. */
  pointsProfiles: Pick<PointsProfileRepository, 'findByIds'>;
  liveContests: CupLivePositions;
  squads: SquadRepository;
  sportLeagues: SportLeagueRepository;
  logger?: CupLogger;
  now: Clock;
}

/** A final contest of a cup with each squad's finish in it. */
interface SettledContest {
  contest: CupContest;
  finishes: SquadContestFinish[];
  /** When its finishes were written; null when nobody placed. */
  recordedAt: Date | null;
}

/** What a cup's standings are worked out from: its points profile, every contest it counts, and the settled ones that count. */
interface CupStandingsSeason {
  profile: PointsProfile;
  contests: CupContest[];
  settled: Map<string, SettledContest>;
  /** In the order they went final. */
  counted: SettledContest[];
}

/** A cup with its definition and the contests its definition counts, as the views read it. */
interface ListedCup {
  cup: Cup;
  definition: CupDefinition;
  contests: CupContest[];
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

  /** The league's cups of one season that count a listed contest, each with its standings and contests, in `compareCupViews` order. */
  async listSeasonCups(leagueId: string, championshipYear: number): Promise<CupView[]> {
    const [cups, squads, contests] = await Promise.all([
      this.deps.cups.findByLeagueSeason(leagueId, championshipYear),
      this.deps.squads.findByLeague(leagueId, true),
      this.deps.cups.findLeagueContests(leagueId, championshipYear),
    ]);
    const views = (await this.buildCupViews(await this.listCups(cups, contests), squads)).sort(compareCupViews);
    this.deps.logger?.debug({ action: 'cup.list', data: { leagueId, championshipYear, cupCount: views.length } }, 'Listed a season\'s cups');
    return views;
  }

  /**
   * Every season the league has a cup in, newest first, each with its cups as `listSeasonCups`
   * lists them, from one read of the league's cups, contests and finishes: the All years summary
   * and a squad's history read every season at once.
   */
  async listLeagueSeasons(leagueId: string): Promise<CupSeasonView[]> {
    const [cups, squads, contests] = await Promise.all([
      this.deps.cups.findByLeague(leagueId),
      this.deps.squads.findByLeague(leagueId, true),
      this.deps.cups.findLeagueContests(leagueId),
    ]);
    const views = (await this.buildCupViews(await this.listCups(cups, contests), squads)).sort(compareCupViews);
    const seasons = [...new Set(views.map((view) => view.cup.championshipYear))].sort((left, right) => right - left);
    this.deps.logger?.debug({ action: 'cup.listLeague', data: { leagueId, seasonCount: seasons.length, cupCount: views.length } }, 'Listed every season\'s cups');
    return seasons.map((championshipYear) => ({ championshipYear, cups: views.filter((view) => view.cup.championshipYear === championshipYear) }));
  }

  /** One squad's points in one of the league's cups, counted contest by counted contest. */
  async getSquadPoints(leagueId: string, cupId: string, squadId: string): Promise<CupSquadPointsView> {
    const cup = await this.requireLeagueCup(leagueId, cupId);
    const [listed, squad, sportLeague] = await Promise.all([
      this.listedCup(cup),
      this.deps.squads.findById(squadId),
      this.deps.sportLeagues.findById(cup.sportLeagueId),
    ]);
    if (sportLeague === null) {
      throw new CupNotFoundError(`Cup ${cup.id}'s sports league no longer exists.`);
    }
    if (squad === null || squad.leagueId !== leagueId) {
      this.deps.logger?.warn({ action: 'cup.squadPoints.squadNotFound', data: { leagueId, cupId, squadId } }, 'Cup squad points asked for a squad outside the league');
      throw new CupSquadNotFoundError(`Squad ${squadId} is not in this league.`);
    }
    const { profile, counted } = await this.loadSeason(listed);
    const contests = counted.map(({ contest, finishes }) => {
      const finish = finishes.find((candidate) => candidate.squadId === squadId) ?? null;
      return { contest, finish, points: finish === null ? 0 : pointsOf(profile, finish) };
    });
    return { cup, definition: listed.definition, sportLeagueName: sportLeague.name, squad, points: contests.reduce((sum, row) => sum + row.points, 0), contests };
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
    const [leagueSquads, season] = await Promise.all([this.deps.squads.findByLeague(leagueId, true), this.listedCup(cup).then((listed) => this.loadSeason(listed))]);
    const live = season.contests.filter((contest) => contest.status === ContestStatus.ACTIVE);
    const positions = await this.deps.liveContests.livePositionsOfMany(live.map((contest) => contest.id));
    const projected = live.map((contest): SettledContest => ({
      contest,
      finishes: squadContestFinishes(positions.get(contest.id) ?? []),
      recordedAt: null,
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
      this.deps.squads.findByLeague(cup.leagueId, true),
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

  /** One cup with its definition and the contests its definition counts. */
  private async listedCup(cup: Cup): Promise<ListedCup> {
    const [definitions, contests] = await Promise.all([this.deps.cups.findDefinitions([cup.sportLeagueId]), this.deps.cups.findContests(cup)]);
    const definition = definitions.find((candidate) => candidate.id === cup.cupDefinitionId);
    if (definition === undefined) {
      throw new CupNotFoundError(`Cup ${cup.id}'s definition no longer exists.`);
    }
    return { cup, definition, contests: contests.filter((contest) => contestCountsInCup(contest, definition)) };
  }

  /**
   * The cups that count a listed contest, each with its definition and the contests its definition
   * counts, from the league's contests read once. A cup none of whose contests is listed (its only
   * contest still a draft, or moved to another Season) is left out.
   */
  private async listCups(cups: readonly Cup[], contests: readonly LeagueCupContest[]): Promise<ListedCup[]> {
    const definitions = new Map((await this.deps.cups.findDefinitions(cups.map((cup) => cup.sportLeagueId))).map((definition) => [definition.id, definition]));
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
   * The cup's contests and the final ones that count, each scored from its settled finishes,
   * x1 (#2023). An open cup scores on the league's points profile as it stands; a crowned one on
   * the profile it was crowned on, counting only contests settled before its crowning.
   */
  private async loadSeason({ cup, contests }: ListedCup): Promise<CupStandingsSeason> {
    const league = await this.deps.leagues.findById(cup.leagueId);
    if (league === null) {
      throw new CupNotFoundError(`Cup ${cup.id}'s league no longer exists.`);
    }
    const [finishes, profiles] = await Promise.all([
      this.deps.cups.findFinishes(finalContestIds(contests)),
      this.deps.pointsProfiles.findByIds([cup.crownedPointsProfileId ?? league.platformPointsProfileId]),
    ]);
    return seasonOf(cup, profileOf(new Map(profiles.map((profile) => [profile.id, profile])), cup, league.platformPointsProfileId), contests, groupByContest(finishes));
  }

  /**
   * The cups' views with their standings and contests. However many cups, it reads the league, the
   * points profiles they score on, the cups' sports leagues, their Seasons' slots, their final
   * contests' finishes and the crowned ones' frozen standings once each.
   */
  private async buildCupViews(listed: readonly ListedCup[], leagueSquads: readonly Squad[]): Promise<CupView[]> {
    const first = listed.at(0);
    if (first === undefined) {
      return [];
    }
    const cups = listed.map((row) => row.cup);
    const contestIds = listed.flatMap((row) => finalContestIds(row.contests));
    const crownedIds = cups.filter((cup) => cup.status === CupStatus.CROWNED).map((cup) => cup.id);
    const [league, sportLeagues, finishes, frozen, seasons] = await Promise.all([
      this.deps.leagues.findById(first.cup.leagueId),
      this.deps.sportLeagues.findByIds([...new Set(cups.map((cup) => cup.sportLeagueId))]),
      this.deps.cups.findFinishes(contestIds),
      this.deps.cups.findStandings(crownedIds),
      this.deps.cups.findSeasons(cups),
    ]);
    if (league === null) {
      throw new CupNotFoundError(`Cup ${first.cup.id}'s league no longer exists.`);
    }
    const profiles = new Map((await this.deps.pointsProfiles.findByIds([
      league.platformPointsProfileId,
      ...cups.flatMap((cup) => cup.crownedPointsProfileId ?? []),
    ])).map((profile) => [profile.id, profile]));
    const byContest = groupByContest(finishes);
    const sportLeagueNames = new Map(sportLeagues.map((sportLeague) => [sportLeague.id, sportLeague.name]));
    const frozenByCup = new Map<string, CupStanding[]>();
    for (const row of frozen) {
      const rows = frozenByCup.get(row.cupId);
      if (rows === undefined) frozenByCup.set(row.cupId, [row]);
      else rows.push(row);
    }
    const squadById = new Map(leagueSquads.map((squad) => [squad.id, squad]));
    const now = this.now();

    return listed.map((row): CupView => {
      const { cup, definition } = row;
      const sportLeagueName = sportLeagueNames.get(cup.sportLeagueId);
      if (sportLeagueName === undefined) {
        throw new CupNotFoundError(`Cup ${cup.id}'s sports league no longer exists.`);
      }
      const { profile, contests, settled, counted } = seasonOf(cup, profileOf(profiles, cup, league.platformPointsProfileId), row.contests, byContest);
      const squads = cupSquads(leagueSquads, counted);
      const pointsAfter = runningPoints(profile, squads, counted);
      const countedIds = new Set(counted.map((each) => each.contest.id));
      const covered = coveredSlots(row, seasons);
      const isCrowned = cup.status === CupStatus.CROWNED;
      return {
        cup,
        definition,
        sportLeagueName,
        standings: isCrowned
          // A crowned cup's frozen places, every squad's, so a place two squads hold reads as shared.
          ? markSharedPlaces(frozenByCup.get(cup.id) ?? []).flatMap((standing) => {
            const squad = squadById.get(standing.squadId);
            return squad === undefined ? [] : [{ ...standing, squad, movement: null, pointsAfter: pointsAfter.get(standing.squadId) ?? [] }];
          })
          : openStandings(profile, squads, counted, pointsAfter),
        contests: contests.map((contest) => {
          const settledRow = settled.get(contest.id);
          return {
            contest,
            count: contestCount(cup, settledRow),
            winners: countedIds.has(contest.id)
              ? (settledRow?.finishes ?? []).filter((finish) => finish.place === 1).flatMap((finish) => squadById.get(finish.squadId) ?? [])
              : [],
          };
        }),
        isShown: counted.length > 0,
        isOver: isCrowned || isCupSeasonFinished(covered, contests),
        expectedCrowning: isCrowned ? null : expectedCrowningOf(covered),
        isRecentlyCrowned: isCupRecentlyCrowned(cup.crownedAt, now),
      };
    });
  }
}

const BY_NAME_KIND = compareByEnumOrder(CupNameOrder);

/** The order a season's cups are listed in: by sports league, then by the definition's name kind (Season Cup first). */
export function compareCupViews(left: Pick<CupView, 'sportLeagueName' | 'definition'>, right: Pick<CupView, 'sportLeagueName' | 'definition'>): number {
  return left.sportLeagueName.localeCompare(right.sportLeagueName) || BY_NAME_KIND(left.definition.nameKind, right.definition.nameKind);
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
function isCupSeasonFinished(covered: CoveredSlots, contests: readonly CupContest[]): boolean {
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

function finalContestIds(contests: readonly CupContest[]): string[] {
  return contests.filter((contest) => contest.status === ContestStatus.COMPLETED).map((contest) => contest.id);
}

/**
 * The points profile a cup scores on: the one it was crowned on, else the league's (`leagueProfileId`).
 * A profile is never deleted while a league or a crowned cup names it, so a missing one is a broken row.
 */
function profileOf(profiles: ReadonlyMap<string, PointsProfile>, cup: Cup, leagueProfileId: string): PointsProfile {
  const id = cup.crownedPointsProfileId ?? leagueProfileId;
  const profile = profiles.get(id);
  if (profile === undefined) throw new Error(`Points profile ${id} of cup ${cup.id} was not found.`);
  return profile;
}

/** A cup's season from its contests and the settled finishes of the league's contests, scored on `profile`. */
function seasonOf(cup: Cup, profile: PointsProfile, contests: readonly CupContest[], finishesByContest: ReadonlyMap<string, CupContestFinish[]>): CupStandingsSeason {
  const settled = new Map(contests
    .filter((contest) => contest.status === ContestStatus.COMPLETED)
    .map((contest): [string, SettledContest] => {
      const finishes = finishesByContest.get(contest.id) ?? [];
      const first = finishes.at(0);
      return [contest.id, {
        contest,
        finishes,
        recordedAt: first?.recordedAt ?? null,
      }];
    }));
  const counted = [...settled.values()]
    .filter((row) => contestCount(cup, row) === CupContestCount.COUNTED)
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

/**
 * Whether a contest counts toward the cup. A crowned cup counts only the contests settled before
 * its crowning: any other, final later or still to play, is AFTER_CROWNING.
 */
function contestCount(cup: Cup, settled: SettledContest | undefined): CupContestCount {
  if (cup.crownedAt !== null && !settledBefore(settled, cup.crownedAt)) {
    return CupContestCount.AFTER_CROWNING;
  }
  if (settled === undefined) {
    return CupContestCount.NOT_FINAL;
  }
  return settled.finishes.length > 0 ? CupContestCount.COUNTED : CupContestCount.NO_RESULT;
}

/** Whether a final contest was settled by the moment given; one nobody placed in goes by when it went final. */
function settledBefore(settled: SettledContest | undefined, moment: Date): boolean {
  const at = settled?.recordedAt ?? settled?.contest.completedAt ?? null;
  return at !== null && at.getTime() <= moment.getTime();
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
