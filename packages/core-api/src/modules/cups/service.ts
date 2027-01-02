/**
 * Sports league cups (#841, #2036): a sport league Season's cups in a league, one per cup definition
 * ("2026 PGA TOUR Season Cup", "Majors Cup"). A cup is made with the league's first contest its
 * definition counts (`contestCountsInCup`). While it is open its standings are worked out on read
 * from its contests' settled finishes, the same rows the league championship reads, so a cup never
 * holds a number that could disagree with a leaderboard. The crowning job freezes them, with the
 * points profile they were scored on, once every slot the cup covers is finished, an all-slots
 * cup's Season has its schedule stated complete (#2644), and every contest it counts is final. A
 * crowned cup is read from the rows its crowning saved and nothing else (#3971).
 *
 * The service makes cups and puts each read together from the two readers: `CrownedCupHistory`,
 * which cannot reach a contest, and `OpenCupReader`, which answers for open cups only.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { CupRepository, SquadRepository } from '@poolmaster/shared/db';
import { CodedError, compareByEnumOrder, contestCountsInCup, contestsCrowningDifferently, type Cup, CupNameOrder, CupStatus, sportLeagueDefaultCupIds, type Squad } from '@poolmaster/shared/domain';
import type { OpenYears } from '../championship/open-championship-reader';
import type { CrownedCupHistory } from './crowned-cup-history';
import { type CrownedCupStandingsView, type CupChampionsView, type CupProjectionView, type CupSquadPointsView, type CupView, type SeasonCupView, type SquadCupView } from './cup-views';
import type { CupContests } from './cup-contests';
import type { CupCrowning, CupCrowningHold, OpenCupReader } from './open-cup-reader';

type CupLogger = Pick<FastifyBaseLogger, 'debug' | 'info' | 'warn'>;

export interface CupServiceDeps {
  /** The cups that are over, from what their crownings saved. */
  crowned: CrownedCupHistory;
  /** The open cups' standings, and what crowning a due one writes. */
  open: OpenCupReader;
  /** Which cups the league has, and making one with its first contest. */
  cups: Pick<CupRepository, 'ensure' | 'findById' | 'findByLeagueSeason' | 'findDefinitionsOfSeason' | 'findOpenAllSlotsCupsOfSeason' | 'findOpenByLeague' | 'findOpenByLeagueYear' | 'findOpenCupsCoveringSlot'>;
  /** One contest as a cup counts it, to make its cups or find them. */
  contests: Pick<CupContests, 'findContest'>;
  squads: Pick<SquadRepository, 'findAllOfLeague' | 'findById'>;
  logger?: CupLogger;
}

/** Owns cups: makes them, reads them open or crowned, and says when one is due to crown. */
export class CupService {
  constructor(private readonly deps: CupServiceDeps) {}

  /**
   * Makes each cup of the contest's Season that its definition counts the contest in, when the
   * league has none yet (#2036): contest creation calls it. A contest no cup counts makes none.
   */
  async ensureCups(contestId: string): Promise<void> {
    const contest = await this.deps.contests.findContest(contestId);
    if (contest === null) return;
    const { leagueId, sportLeagueSeasonId } = contest;
    const definitions = (await this.deps.cups.findDefinitionsOfSeason(sportLeagueSeasonId))
      .filter((definition) => contestCountsInCup(contest, definition));
    for (const definition of definitions) {
      // poolmaster-allow-query-in-loop: a contest counts in at most a few of its Season's cups
      const cup = await this.deps.cups.ensure({ leagueId, sportLeagueSeasonId, sportLeagueId: definition.sportLeagueId, cupDefinitionId: definition.id });
      this.deps.logger?.debug({ action: 'cup.ensure', data: { contestId, cupId: cup.id, cupDefinitionId: definition.id } }, 'Ensured a cup the contest counts in');
    }
  }

  /**
   * The league's cups of one season that count a listed contest, each with its standings and
   * contests, in `compareCupViews` order. A crowned cup's come from what its crowning saved; an
   * open one's are worked out now. One cup of each sports league is marked as the one its name alone opens.
   */
  async listSeasonCups(leagueId: string, championshipYear: number): Promise<SeasonCupView[]> {
    // The open cups first: one crowned between the two reads is in both, and its crowned record stands.
    const [open, squads] = await Promise.all([this.deps.cups.findOpenByLeagueYear(leagueId, championshipYear), this.deps.squads.findAllOfLeague(leagueId)]);
    const crowned = await this.deps.crowned.readCupsOfYear(leagueId, championshipYear, squads);
    const views = [...await this.deps.open.readCups(leagueId, stillOpen(open, crowned), squads), ...crowned].sort(compareCupViews);
    this.deps.logger?.debug({ action: 'cup.list', data: { leagueId, championshipYear, cupCount: views.length, crownedCount: crowned.length } }, 'Listed a season\'s cups');
    const defaults = sportLeagueDefaultCupIds(views.map((view) => view.cup));
    return views.map((view) => ({ ...view, isSportLeagueDefault: defaults.has(view.cup.id) }));
  }

  /**
   * Every cup of the league with its champions, an open one with its leaders on what the page read
   * of the open years, in `compareCupViews` order: the All years summary.
   */
  async listCupChampions(openYears: OpenYears): Promise<CupChampionsView[]> {
    const { leagueId, leagueSquads } = openYears;
    // The open cups first, as `listSeasonCups` reads them.
    const open = await this.deps.cups.findOpenByLeague(leagueId);
    const crowned = await this.deps.crowned.readChampions(leagueId, leagueSquads);
    const views = [...await this.deps.open.readLeaders(stillOpen(open, crowned), openYears), ...crowned].sort(compareCupViews);
    this.deps.logger?.debug({ action: 'cup.champions', data: { leagueId, cupCount: views.length, crownedCount: crowned.length } }, 'Listed every cup\'s champions');
    return views;
  }

  /**
   * One squad's row of each of the league's cups of one open season, some of them crowned, in
   * `compareCupViews` order: a year still running on its squad page.
   * Don't use for: a closed season (`listSquadCupsOfClosedYear`).
   */
  async listSquadCupsOfYear(openYear: OpenYears, squad: Squad, championshipYear: number): Promise<SquadCupView[]> {
    // The open cups first, as `listSeasonCups` reads them.
    const open = await this.deps.cups.findOpenByLeagueYear(openYear.leagueId, championshipYear);
    return this.squadCupViews(openYear, squad, open, await this.deps.crowned.readSquadCupsOfYear(openYear.leagueId, squad, championshipYear));
  }

  /**
   * One squad's row of each of the league's cups of one closed season, in `compareCupViews` order: a
   * year that is over on its squad page. A year closes only once its every cup is crowned.
   * Don't use for: a year still running (`listSquadCupsOfYear`).
   */
  async listSquadCupsOfClosedYear(leagueId: string, squad: Squad, championshipYear: number): Promise<SquadCupView[]> {
    return (await this.deps.crowned.readSquadCupsOfYear(leagueId, squad, championshipYear)).sort(compareCupViews);
  }

  /** One squad's row of every cup of the league, of every season, in `compareCupViews` order: its whole history. */
  async listSquadCups(openYears: OpenYears, squad: Squad): Promise<SquadCupView[]> {
    // The open cups first, as `listSeasonCups` reads them.
    const open = await this.deps.cups.findOpenByLeague(openYears.leagueId);
    return this.squadCupViews(openYears, squad, open, await this.deps.crowned.readSquadCups(openYears.leagueId, squad));
  }

  /**
   * The final places of the league's crowned cups of one season, in `compareCupViews` order: the
   * year in review, which goes out once the year has closed, when every cup of it is crowned.
   */
  async listCrownedStandings(leagueId: string, championshipYear: number, leagueSquads: readonly Squad[]): Promise<CrownedCupStandingsView[]> {
    const crowned = await this.deps.crowned.readStandingsOfYear(leagueId, championshipYear, leagueSquads);
    this.deps.logger?.debug({ action: 'cup.crownedStandings', data: { leagueId, championshipYear, cupCount: crowned.length } }, 'Read a season\'s crowned cups');
    return crowned.sort(compareCupViews);
  }

  /** One squad's rows of the open cups given, less any crowned since, with its crowned ones. */
  private async squadCupViews(openYears: OpenYears, squad: Squad, open: readonly Cup[], crowned: readonly SquadCupView[]): Promise<SquadCupView[]> {
    const { leagueId } = openYears;
    const openViews = await this.deps.open.readSquadCups(squad, stillOpen(open, crowned), openYears);
    const views = [...openViews, ...crowned].sort(compareCupViews);
    this.deps.logger?.debug({ action: 'cup.squadCups', data: { leagueId, squadId: squad.id, openCount: openViews.length, crownedCount: crowned.length } }, 'Read a squad\'s cups');
    return views;
  }

  /**
   * One squad's points in one of the league's cups, counted contest by counted contest: as saved
   * at the crowning for a crowned cup, scored now for an open one.
   */
  async getSquadPoints(leagueId: string, cupId: string, squadId: string): Promise<CupSquadPointsView> {
    const [cup, squad] = await Promise.all([this.requireLeagueCup(leagueId, cupId), this.deps.squads.findById(squadId)]);
    if (squad === null || squad.leagueId !== leagueId) {
      this.deps.logger?.warn({ action: 'cup.squadPoints.squadNotFound', data: { leagueId, cupId, squadId } }, 'Cup squad points asked for a squad outside the league');
      throw new CodedError('SQUAD_NOT_FOUND', `Squad ${squadId} is not in this league.`);
    }
    if (cup.status !== CupStatus.CROWNED) return this.deps.open.readSquadPoints(cup, squad);
    const crowned = await this.deps.crowned.readSquadPoints(leagueId, cupId, squad);
    if (crowned === null) throw new CodedError('CUP_NOT_FOUND', `Cup ${cupId} was not found in this league.`);
    return crowned;
  }

  /**
   * An open cup's standings if every live contest it counts ended now (`OpenCupReader.readProjection`).
   * A crowned cup's standings are frozen, so it has no projection.
   */
  async getProjection(leagueId: string, cupId: string): Promise<CupProjectionView> {
    const cup = await this.requireLeagueCup(leagueId, cupId);
    if (cup.status === CupStatus.CROWNED) {
      this.deps.logger?.warn({ action: 'cup.projection.crowned', data: { leagueId, cupId } }, 'Cup projection refused: the cup is crowned');
      throw new CodedError('CUP_CROWNED', `Cup ${cup.id} is crowned, so its standings are final.`);
    }
    const projection = await this.deps.open.readProjection(cup, await this.deps.squads.findAllOfLeague(leagueId));
    this.deps.logger?.debug({ action: 'cup.projection', data: { leagueId, cupId, liveContestCount: projection.contests.length } }, 'Projected a cup from its live contests');
    return projection;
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
    const contest = await this.deps.contests.findContest(contestId);
    if (contest === null) return [];
    const [cups, definitions] = await Promise.all([
      this.deps.cups.findByLeagueSeason(contest.leagueId, contest.sportLeagueSeasonId),
      this.deps.cups.findDefinitionsOfSeason(contest.sportLeagueSeasonId),
    ]);
    const counting = new Set(definitions.filter((definition) => contestCountsInCup(contest, definition)).map((definition) => definition.id));
    return cups.filter((cup) => counting.has(cup.cupDefinitionId));
  }

  /** What crowning the cup would write, when it is due (`OpenCupReader.crowningOf`); null while it is not, and once it is crowned. */
  async crowningOf(cup: Cup): Promise<CupCrowning | null> {
    if (cup.status !== CupStatus.OPEN) return null;
    return this.deps.open.crowningOf(cup, await this.deps.squads.findAllOfLeague(cup.leagueId));
  }

  /**
   * The contests, by id, that make crowning this crowned cup again now save a different record from
   * the one its crowning saved (#4542): what a correction since has changed. None for an open cup.
   */
  async contestsCrowningDifferently(cup: Cup): Promise<string[]> {
    const saved = await this.deps.crowned.readCrowningResults(cup.id);
    return saved === null ? [] : contestsCrowningDifferently(saved.contests, await this.deps.open.crownedContestsNow(cup, saved.pointsProfileId));
  }

  /** What an open cup whose slots have all finished still waits on (`OpenCupReader.crowningHoldOf`); null when nothing holds it. */
  async crowningHoldOf(cup: Cup): Promise<CupCrowningHold | null> {
    return cup.status === CupStatus.OPEN ? this.deps.open.crowningHoldOf(cup) : null;
  }

  /**
   * The championship year of a crowned cup, which a route's plan gate reads (#961); null for an
   * open cup, whose year is never closed, and for a cup that is not there.
   */
  async crownedYearOf(cupId: string): Promise<number | null> {
    const cup = await this.deps.cups.findById(cupId);
    return cup?.status === CupStatus.CROWNED ? this.deps.crowned.yearOf(cupId) : null;
  }

  private async requireLeagueCup(leagueId: string, cupId: string): Promise<Cup> {
    const cup = await this.deps.cups.findById(cupId);
    if (cup === null || cup.leagueId !== leagueId) {
      this.deps.logger?.warn({ action: 'cup.notFound', data: { leagueId, cupId } }, 'Cup not found in the league');
      throw new CodedError('CUP_NOT_FOUND', `Cup ${cupId} was not found in this league.`);
    }
    return cup;
  }
}

/** The open cups read that no crowning has taken since: one in both reads is crowned. */
function stillOpen(open: readonly Cup[], crowned: ReadonlyArray<{ cup: Pick<Cup, 'id'> }>): Cup[] {
  return open.filter((cup) => !crowned.some((row) => row.cup.id === cup.id));
}

const BY_NAME_KIND = compareByEnumOrder(CupNameOrder);

/** The order a season's cups are listed in: by sports league, then by the cup's name kind (Season Cup first). */
function compareCupViews(left: Pick<CupView, 'cup'>, right: Pick<CupView, 'cup'>): number {
  return left.cup.sportLeagueName.localeCompare(right.cup.sportLeagueName) || BY_NAME_KIND(left.cup.nameKind, right.cup.nameKind);
}
