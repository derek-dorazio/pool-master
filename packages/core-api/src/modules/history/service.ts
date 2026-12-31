/**
 * League history (#837): what happened in a championship year, contest by contest, and the All
 * years summary. It stores nothing. A closed year and a crowned cup are read from what their close
 * and crowning saved (#3971); an open year from its contests and the finishes settlement wrote.
 *
 * The service puts each page together from the two readers: `ClosedHistoryReader`, which cannot
 * reach an in-season table, and `OpenHistoryReader`, which answers for open years only.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { HistoryContest, LeagueRepository, SquadRepository, SquadTrophyRun, TrophyRun } from '@poolmaster/shared/db';
import { CupStatus, hasYearToShow, isActiveSquad, medalsOf, PlanFeature, type Squad, SummaryTile, TrophyKind, trophyForPlace } from '@poolmaster/shared/domain';

import { type SquadChampionshipYearView, squadChampionshipYearOf } from '../championship/championship-views';
import type { OpenYears } from '../championship/open-championship-reader';
import type { ChampionshipService } from '../championship/service';
import type { SquadCupView as SquadCupRow } from '../cups/cup-views';
import type { CupService } from '../cups/service';
import type { ClosedHistoryReader } from './closed-history-reader';
import { byName, type ContestResultView, namedSquads, type FinishedContestView, type HeldRecordView, type HistorySummaryTileView, type HistorySummaryView, type HistoryYearView, type PerpetualTrophyView, type RecordHolderView, type RecordStandView, type RecordView, type RecurringSportLeagueView, type SquadAllTimeHistoryView, type SquadCupView, type SquadLatestContestsView, type SquadPlateView, type SquadTrophyView, type SquadYearHistoryView, type SquadYearView } from './history-views';
import type { OpenHistoryReader } from './open-history-reader';
import { buildPerpetualTrophies, plateWinnersOf, squadTrophyRunsOf } from './perpetual-trophies';
import { lockedBy, squadYearInPlan, yearLinesLockedBy } from './plan-visibility';
import { type ChampionshipYearChampions, type RankedRecord, rankRecords, type RecordStand } from './records';

type HistoryLogger = Pick<FastifyBaseLogger, 'debug' | 'warn'>;

export class HistorySquadNotFoundError extends Error {
  readonly code = 'SQUAD_NOT_FOUND';

  constructor(message: string) {
    super(message);
    this.name = 'HistorySquadNotFoundError';
  }
}

export interface HistoryServiceDeps {
  /** The years that are over, from what their closes saved. */
  closed: ClosedHistoryReader;
  /** The years still running, from their contests and settled finishes. */
  open: OpenHistoryReader;
  squads: Pick<SquadRepository, 'findAllOfLeague' | 'findById'>;
  /** Whether the league shows its Hall of Lame (#873). */
  leagues: Pick<LeagueRepository, 'findById'>;
  championship: Pick<ChampionshipService, 'getClosedSquadYear' | 'getOpenYear' | 'getSquadYears' | 'getYear' | 'listClosedSquadYears' | 'listClosedYears' | 'listOpenYears' | 'loadOpenYear' | 'loadOpenYears'>;
  cups: Pick<CupService, 'listCrownedStandings' | 'listCupChampions' | 'listSquadCups' | 'listSquadCupsOfClosedYear' | 'listSquadCupsOfYear'>;
  /** Only decides where League Home's recently final window opens (#3135). */
  now: Clock;
  logger?: HistoryLogger;
}

/** How long a contest stays on League Home's More contests once it is final (#1763), before only My team lists it. */
const RECENTLY_FINAL_DAYS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

/** How many of a team's newest past contests My team shows before All (#1763). */
const LATEST_PAST_CONTESTS = 3;

/** What the league's records are ranked from. */
interface RecordBookFacts {
  contests: readonly HistoryContest[];
  championships: readonly ChampionshipYearChampions[];
  /** Whether the league shows its Hall of Lame. */
  hallOfLame: boolean;
}

/** Reads a league's history from the championship's stored finishes; it stores nothing. */
export class HistoryService {
  constructor(private readonly deps: HistoryServiceDeps) {}

  /**
   * All years: every year with a champion or a shown cup, newest first, with the
   * championship's champions (its leaders while the year runs) and each cup's champions (its
   * leaders while open); and the tiles for most championships and most cups won.
   */
  async getSummary(leagueId: string): Promise<HistorySummaryView> {
    const leagueSquads = await this.deps.squads.findAllOfLeague(leagueId);
    const { closedYears, years: closedChampions } = await this.deps.championship.listClosedYears(leagueId, leagueSquads);
    const openYears = await this.deps.championship.loadOpenYears(leagueId, closedYears, leagueSquads);
    const cups = await this.deps.cups.listCupChampions(openYears);
    const championsByYear = new Map([...closedChampions, ...this.deps.championship.listOpenYears(openYears)].map((row) => [row.year, row.leaders]));
    const closed = new Set(closedYears);

    const years = [...new Set([...championsByYear.keys(), ...cups.map((row) => row.cup.championshipYear)])]
      .sort((left, right) => right - left)
      .map((year): HistoryYearView => ({
        year,
        isOver: closed.has(year),
        champions: byName(championsByYear.get(year) ?? []),
        // A cup shows from its first counted contest (#2036).
        cups: cups
          .filter((row) => row.isShown && row.cup.championshipYear === year)
          .map(({ cup, contestsCounted, winners }) => ({ cup, contestsCounted, winners })),
      }))
      .filter((row) => hasYearToShow({ champions: row.champions, shownCups: row.cups }));

    const championships = years.filter((row) => row.isOver).flatMap((row) => row.champions);
    const cupWins = years.flatMap((row) => row.cups.filter((cup) => cup.cup.status === CupStatus.CROWNED).flatMap((cup) => cup.winners));
    this.deps.logger?.debug({ action: 'history.summary', data: { leagueId, yearCount: years.length } }, 'Read the league\'s All years summary');
    return {
      tiles: [mostOf(SummaryTile.MOST_CHAMPIONSHIPS, championships), mostOf(SummaryTile.MOST_CUPS, cupWins)],
      years,
    };
  }

  /**
   * The record book (#873): every record somebody holds, worked out from the league's
   * contest finishes and its championships of years over, with the Hall of Lame's records unless
   * the league hides them. A squad that has since gone inactive still holds its records.
   */
  async getRecords(leagueId: string): Promise<RecordView[]> {
    const squads = await this.deps.squads.findAllOfLeague(leagueId);
    const ranked = rankedRecordsOf(await this.readRecordBookFacts(leagueId, squads));
    const squadsById = byId(squads);
    const standView = (stand: RecordStand): RecordStandView => ({
      value: stand.value,
      holders: stand.holders
        .flatMap((holder): RecordHolderView[] => {
          const squad = squadsById.get(holder.squadId);
          return squad === undefined ? [] : [{ squad, year: holder.year, contest: holder.contest }];
        })
        .sort((left, right) => left.squad.name.localeCompare(right.squad.name) || newestHoldingFirst(left, right)),
    });
    this.deps.logger?.debug({ action: 'history.records', data: { leagueId, recordCount: ranked.length } }, 'Read the league\'s record book');
    return ranked.map((record) => ({ type: record.type, best: standView(record.best), nextBest: record.nextBest === null ? null : standView(record.nextBest) }));
  }

  /**
   * What the league's records are worked out from: every year's contests with every squad's finish,
   * and the championships of the years over. A team's All time page works its trophies out from the
   * same contests, so it reads them once.
   * Don't use for: a page without the record book (`readTrophyRuns`, `readSquadTrophyRuns`).
   */
  private async readRecordBookFacts(leagueId: string, leagueSquads: readonly Squad[]): Promise<RecordBookFacts> {
    const league = await this.deps.leagues.findById(leagueId);
    const { closedYears, years: championships } = await this.deps.championship.listClosedYears(leagueId, leagueSquads);
    return {
      contests: await this.readHistoryContests(leagueId, closedYears),
      championships: championships.map((row) => ({ year: row.year, championSquadIds: row.leaders.map((squad) => squad.id) })),
      // The route has checked membership, so the league is there; were it gone, the Hall of Lame stays hidden.
      hallOfLame: league?.hallOfLameVisible ?? false,
    };
  }

  /**
   * The league's perpetual trophies (#874, #2024): one per template (and, for a ONE_SLOT contest,
   * the slots it covers) from its first Season, with a plate per Season naming its winners. A ONE_SLOT
   * contest on a slot that awards no trophy (a week, an early round) earns none. A squad that has
   * since gone inactive keeps its plates.
   */
  async getPerpetualTrophies(leagueId: string): Promise<PerpetualTrophyView[]> {
    const [closedYears, squads] = await Promise.all([this.deps.closed.readYearNumbers(leagueId), this.deps.squads.findAllOfLeague(leagueId)]);
    const trophies = perpetualTrophiesOf(await this.readTrophyRuns(leagueId, closedYears), squads);
    this.deps.logger?.debug({ action: 'history.perpetualTrophies', data: { leagueId, trophyCount: trophies.length } }, 'Read the league\'s perpetual trophies');
    return trophies;
  }

  /**
   * One squad's year for its Team history page (#4122): its row of the championship and of each cup
   * of the season, read through the same services the league pages use, so the two can never
   * disagree, and its contests of the year. Of a closed year, only what its close saved is read. A
   * section `features` lacks is not read, and names the feature. Without the championship nothing
   * counted, so the contests are the ones it entered.
   */
  async getSquadYearHistory(leagueId: string, squadId: string, year: number, features: ReadonlySet<PlanFeature>): Promise<SquadYearHistoryView> {
    const leagueSquads = await this.deps.squads.findAllOfLeague(leagueId);
    const squad = this.requireSquadOf(leagueSquads.find((row) => row.id === squadId), leagueId, squadId, 'history.squadYear.squadNotFound');
    const closed = await this.deps.championship.getClosedSquadYear(leagueId, squad, year);
    const { championship, cups, contests } = closed === null
      ? await this.readOpenSquadYear(squad, year, leagueSquads, features)
      : await this.readClosedSquadYear(squad, closed, leagueSquads, features);
    this.deps.logger?.debug({ action: 'history.squadYear', data: { leagueId, squadId, year, isClosed: closed !== null, cupCount: cups.length, contestCount: contests.length } }, 'Read a squad\'s year');
    return {
      squad,
      year,
      isOver: closed !== null,
      championship: { lockedBy: lockedBy(features, PlanFeature.CHAMPIONSHIP), place: championship },
      cups: { lockedBy: lockedBy(features, PlanFeature.CUP_STANDINGS), places: shownCups(cups) },
      contests: { areCounted: features.has(PlanFeature.CHAMPIONSHIP), results: contests },
    };
  }

  /** A closed year of a squad: its championship row, already read, its saved cups' and its saved contests. */
  private async readClosedSquadYear(squad: Squad, closed: SquadChampionshipYearView, leagueSquads: readonly Squad[], features: ReadonlySet<PlanFeature>) {
    const [{ leagueId, id: squadId }, squadById] = [squad, byId(leagueSquads)];
    const hasChampionship = features.has(PlanFeature.CHAMPIONSHIP);
    const [cups, contests] = await Promise.all([
      features.has(PlanFeature.CUP_STANDINGS) ? this.deps.cups.listSquadCupsOfClosedYear(leagueId, squad, closed.year) : [],
      hasChampionship
        ? this.readSquadCountedContests(leagueId, squadId, closed.year, null, squadById)
        : this.readSquadEnteredContests(leagueId, squadId, closed.year, squadById),
    ]);
    return { championship: hasChampionship ? closed.championship : null, cups, contests };
  }

  /** A squad's year still running: its championship row, its cups' and its contests, on one read of the year's finishes and scoring. */
  private async readOpenSquadYear(squad: Squad, year: number, leagueSquads: readonly Squad[], features: ReadonlySet<PlanFeature>) {
    const openYear = await this.deps.championship.loadOpenYear(squad.leagueId, year, leagueSquads);
    const hasChampionship = features.has(PlanFeature.CHAMPIONSHIP);
    const [standings, cups, contests] = await Promise.all([
      hasChampionship ? this.deps.championship.getOpenYear(openYear, year) : null,
      features.has(PlanFeature.CUP_STANDINGS) ? this.deps.cups.listSquadCupsOfYear(openYear, squad, year) : [],
      hasChampionship
        ? this.deps.open.readCountedOfLoadedYear(openYear, squad.id, year)
        : this.deps.open.readEnteredOfLoadedYear(openYear, squad.id, year),
    ]);
    return {
      championship: standings === null ? null : squadChampionshipYearOf(standings, squad.id).championship,
      cups,
      contests: contests.sort(newestFinalFirst),
    };
  }

  /**
   * A squad's history over every year of the league, for its All time page (#4122): its trophy case
   * (medals over every contest it placed in, counted or not, #2022; championship podiums in years
   * that are over, crowned cups' trophies; perpetual plates), its recurring contests, the records
   * it holds, and the years it placed in. A section `features` lacks is not read, and names the
   * feature.
   */
  async getSquadAllTimeHistory(leagueId: string, squadId: string, features: ReadonlySet<PlanFeature>): Promise<SquadAllTimeHistoryView> {
    const leagueSquads = await this.deps.squads.findAllOfLeague(leagueId);
    const squad = this.requireSquadOf(leagueSquads.find((row) => row.id === squadId), leagueId, squadId, 'history.squadAllTime.squadNotFound');
    const locks = {
      shelf: lockedBy(features, PlanFeature.TROPHY_SHELF),
      records: lockedBy(features, PlanFeature.RECORD_BOOK),
      years: yearLinesLockedBy(features),
    };
    const recordBookRead = locks.records === null ? this.readRecordBookFacts(leagueId, leagueSquads) : Promise.resolve(null);
    const [byYear, recordBook] = await Promise.all([
      locks.shelf === null || locks.years === null ? this.readSquadYears(leagueId, squad, leagueSquads, { withShelf: locks.shelf === null, recordBookRead }) : null,
      recordBookRead,
    ]);
    const held = recordBook === null ? [] : squadRecordsOf(recordBook, squadId);
    const { shelf, years } = byYear ?? { shelf: null, years: [] };
    this.deps.logger?.debug({ action: 'history.squadAllTime', data: { leagueId, squadId, yearCount: years.length, recordCount: held.length } }, 'Read a squad\'s history over every year');
    return {
      squad,
      trophyCase: { lockedBy: locks.shelf, medals: shelf?.medals ?? null, trophies: shelf === null ? [] : years.flatMap(squadYearTrophies), plates: shelf?.plates ?? [] },
      recurringContests: { lockedBy: locks.shelf, sportLeagues: shelf?.recurringContests ?? [] },
      records: { lockedBy: locks.records, held },
      years: { lockedBy: locks.years, placed: locks.years === null ? years.map((year) => squadYearInPlan(year, features)).filter(isYearPlaced) : [] },
    };
  }

  /**
   * A squad's rows of every year the league has a championship or a cup season in, newest first,
   * and with `withShelf` its medals, plates and recurring contests. Every read is split on one
   * list of closed years, so a year closing meanwhile is in one part; the plates and recurring
   * contests come from the page's record book where it has one, which is split on its own.
   */
  private async readSquadYears(leagueId: string, squad: Squad, leagueSquads: readonly Squad[], { withShelf, recordBookRead }: { withShelf: boolean; recordBookRead: Promise<RecordBookFacts | null> }) {
    const closed = await this.deps.championship.listClosedSquadYears(leagueId, squad);
    const closedYears = closed.years.map((row) => row.year);
    const openYears = await this.deps.championship.loadOpenYears(leagueId, closedYears, leagueSquads);
    const [cups, shelf] = await Promise.all([
      this.deps.cups.listSquadCups(openYears, squad),
      withShelf ? this.readShelf(squad, leagueSquads, closedYears, openYears, recordBookRead) : null,
    ]);
    const championships = this.deps.championship.getSquadYears(closed, openYears, squad, new Set(cups.map((row) => row.cup.championshipYear)));
    const years = championships.map((championship): SquadYearView => ({
      squad,
      ...championship,
      cups: shownCups(cups.filter((row) => row.cup.championshipYear === championship.year)),
    }));
    return { shelf, years };
  }

  /** What a squad's trophy shelf holds beside its yearly trophies: medals, perpetual plates and recurring contests. */
  private async readShelf(squad: Squad, leagueSquads: readonly Squad[], closedYears: readonly number[], openYears: OpenYears, recordBookRead: Promise<RecordBookFacts | null>) {
    const recordBook = await recordBookRead;
    const [trophyRuns, closedPlaces] = await Promise.all([
      // The record book's contests hold every squad's place, so a page that read them reads no runs.
      recordBook === null ? this.readSquadTrophyRuns(squad.leagueId, squad.id, closedYears) : squadTrophyRunsOf(recordBook.contests, squad.id),
      this.deps.closed.readSquadPlaces(squad.leagueId, squad.id, closedYears),
    ]);
    const openPlaces = openYears.finishes.filter((finish) => finish.squadId === squad.id).map((finish) => finish.place);
    return {
      medals: medalsOf([...closedPlaces, ...openPlaces]),
      plates: squadPlatesOf(perpetualTrophiesOf(trophyRuns, leagueSquads), squad.id),
      recurringContests: squadRecurringContestsOf(trophyRuns),
    };
  }

  /**
   * Who won each run of the league's perpetual trophies in every year, split on the one list of
   * closed years the page read: the trophies page.
   * Don't use for: the record book, which reads every finish (`readHistoryContests`), or a squad's
   * plates and recurring contests (`readSquadTrophyRuns`).
   */
  private async readTrophyRuns(leagueId: string, closedYears: readonly number[]): Promise<TrophyRun[]> {
    const [closed, open] = await Promise.all([
      this.deps.closed.readTrophyRuns(leagueId, closedYears),
      this.deps.open.readTrophyRuns(leagueId, closedYears),
    ]);
    return [...closed, ...open];
  }

  /**
   * Who won each run of the league's perpetual trophies in every year and the squad's place in it,
   * closed and open split on one list of closed years: its plates and recurring contests.
   * Don't use for: the trophies page (`readTrophyRuns`), or a page that has read the record book's
   * contests (`squadTrophyRunsOf`).
   */
  private async readSquadTrophyRuns(leagueId: string, squadId: string, closedYears: readonly number[]): Promise<SquadTrophyRun[]> {
    const [closed, open] = await Promise.all([
      this.deps.closed.readSquadTrophyRuns(leagueId, squadId, closedYears),
      this.deps.open.readSquadTrophyRuns(leagueId, squadId, closedYears),
    ]);
    return [...closed, ...open];
  }

  /**
   * The league's final contests of every year with every squad's finish, as its record book is
   * worked out from them: the closed years' from what their closes saved, the open years' in
   * season. Both parts are split on the one list of closed years the page read, so a year closing
   * meanwhile is in one of them.
   */
  private async readHistoryContests(leagueId: string, closedYears: readonly number[]): Promise<HistoryContest[]> {
    const [closed, open] = await Promise.all([
      this.deps.closed.readHistoryContests(leagueId, closedYears),
      this.deps.open.readHistoryContests(leagueId, closedYears),
    ]);
    return [...closed, ...open];
  }

  private async requireLeagueSquad(leagueId: string, squadId: string, action: string): Promise<Squad> {
    return this.requireSquadOf(await this.deps.squads.findById(squadId), leagueId, squadId, action);
  }

  private requireSquadOf(squad: Squad | null | undefined, leagueId: string, squadId: string, action: string): Squad {
    if (squad == null || squad.leagueId !== leagueId) {
      this.deps.logger?.warn({ action, data: { leagueId, squadId } }, 'Squad history asked for a squad outside the league');
      throw new HistorySquadNotFoundError(`Squad ${squadId} is not in this league.`);
    }
    return squad;
  }

  /**
   * Every active squad's year (#872 slice 4, the year in review), from one read of the closed
   * year's championship and one of its crowned cups, by squad name. The review goes out once the
   * year has closed, when every cup of it is crowned.
   */
  async getLeagueSquadYears(leagueId: string, year: number): Promise<SquadYearView[]> {
    const leagueSquads = await this.deps.squads.findAllOfLeague(leagueId);
    const [championship, cups] = await Promise.all([
      this.deps.championship.getYear(leagueId, year),
      this.deps.cups.listCrownedStandings(leagueId, year, leagueSquads),
    ]);
    return byName(leagueSquads.filter(isActiveSquad)).map((squad): SquadYearView => ({
      squad,
      ...squadChampionshipYearOf(championship, squad.id),
      cups: shownCups(cups.map(({ standings, ...cup }) => ({
        ...cup,
        squadCount: standings.length,
        standing: standings.find((row) => row.squad.id === squad.id) ?? null,
      }))),
    }));
  }

  /**
   * The contests that went final in the last `RECENTLY_FINAL_DAYS` days (#1763, #3135), newest
   * first, whatever championship year each counts in: League Home's More contests. Each carries the
   * finish of the viewer's squad, when the page names one. The window is the API's, so the web
   * neither keeps it nor re-filters or re-sorts the answer.
   */
  async listRecentlyFinal(leagueId: string, squadId: string | null): Promise<ContestResultView[]> {
    if (squadId !== null) await this.requireLeagueSquad(leagueId, squadId, 'history.recentlyFinal.squadNotFound');
    const since = new Date(this.deps.now().getTime() - RECENTLY_FINAL_DAYS * DAY_MS);
    const closedYears = await this.deps.closed.readYearNumbers(leagueId);
    const squadById = await this.readSquadsById(leagueId);
    const [closed, open] = await Promise.all([
      this.deps.closed.readContestsFinalSince(leagueId, closedYears, since, squadId, squadById),
      this.deps.open.readContestsFinalSince(leagueId, closedYears, since, squadId, squadById),
    ]);
    const views = [...closed, ...open].sort(newestFinalFirst);
    this.deps.logger?.debug({ action: 'history.recentlyFinal', data: { leagueId, contestCount: views.length } }, 'Listed the recently final contests');
    return views;
  }

  /**
   * A team's newest `LATEST_PAST_CONTESTS` past contests (#1763, #3135), the ones it entered,
   * newest first, each with its finish: My team's Past contests. Early in a year they run back into
   * the year before, read only when the newest year holds too few. Says whether All would show more.
   */
  async listSquadLatestContests(leagueId: string, squadId: string): Promise<SquadLatestContestsView> {
    await this.requireLeagueSquad(leagueId, squadId, 'history.latestContests.squadNotFound');
    const years = await this.listContestYears(leagueId);
    const newest = years.at(0);
    const previous = years.at(1);
    if (newest === undefined) return { contests: [], hasMore: false };
    const squadById = await this.readSquadsById(leagueId);
    const latest = await this.readSquadLatestContests(leagueId, squadId, newest, squadById);
    const withPrevious = latest.length < LATEST_PAST_CONTESTS && previous !== undefined
      ? [...latest, ...await this.readSquadLatestContests(leagueId, squadId, previous, squadById)]
      : latest;
    return {
      contests: withPrevious.slice(0, LATEST_PAST_CONTESTS),
      hasMore: withPrevious.length > LATEST_PAST_CONTESTS || years.length > 1,
    };
  }

  /** The squad's newest past contests of one year, from the closed year's saved rows or the open one's: the few on show, and one more to say whether the year holds more. */
  private async readSquadLatestContests(leagueId: string, squadId: string, year: number, squadById: ReadonlyMap<string, Squad>): Promise<ContestResultView[]> {
    const limit = LATEST_PAST_CONTESTS + 1;
    const closed = await this.deps.closed.readSquadLatestContests(leagueId, squadId, year, limit, squadById);
    const views = closed ?? await this.deps.open.readSquadLatestContests(leagueId, squadId, year, limit, squadById);
    this.deps.logger?.debug({ action: 'history.latestContests', data: { leagueId, squadId, year, isClosed: closed !== null, contestCount: views.length } }, 'Read a squad\'s latest past contests');
    return views.sort(newestFinalFirst);
  }

  /**
   * Every championship year the league has a final contest in, newest first: the closed ones from
   * what their closes saved, the open ones in season.
   */
  async listContestYears(leagueId: string): Promise<number[]> {
    const closedYears = await this.deps.closed.readYearsWithContests(leagueId);
    const openYears = await this.deps.open.readYearsWithContests(leagueId, closedYears);
    return [...openYears, ...closedYears].sort((left, right) => right - left);
  }

  /** Every contest that went final in a championship year, counted or not, newest first, with its winners: the Championship page's list. */
  async listYearContests(leagueId: string, year: number): Promise<ContestResultView[]> {
    const squadById = await this.readSquadsById(leagueId);
    const closed = await this.deps.closed.readContests(leagueId, year, squadById);
    const views = closed ?? await this.deps.open.readContests(leagueId, year, squadById);
    this.deps.logger?.debug({ action: 'history.yearContests', data: { leagueId, year, isClosed: closed !== null, contestCount: views.length } }, 'Listed a year\'s final contests');
    return views.sort(newestFinalFirst);
  }

  /**
   * Every contest that went final in a championship year, newest first, named with its entries and
   * not who won it: Manage contests' History (#4066). No squad, league or profile is read for it.
   */
  async listYearFinishedContests(leagueId: string, year: number): Promise<FinishedContestView[]> {
    const closed = await this.deps.closed.readFinishedContests(leagueId, year);
    const contests = closed ?? await this.deps.open.readFinishedContests(leagueId, year);
    this.deps.logger?.debug({ action: 'history.yearFinishedContests', data: { leagueId, year, isClosed: closed !== null, contestCount: contests.length } }, 'Listed a year\'s finished contests');
    return contests.sort(newestFinalFirst);
  }

  /**
   * The contests of a championship year that counted and the squad placed in (its Played count), or
   * with a place only those it finished in that place (its cell of the finish matrix), newest
   * first, each with its finish.
   */
  async listSquadCountedContests(leagueId: string, squadId: string, year: number, place: number | null): Promise<ContestResultView[]> {
    const squadById = await this.readSquadsById(leagueId);
    this.requireSquadOf(squadById.get(squadId), leagueId, squadId, 'history.countedContests.squadNotFound');
    return this.readSquadCountedContests(leagueId, squadId, year, place, squadById);
  }

  private async readSquadCountedContests(leagueId: string, squadId: string, year: number, place: number | null, squadById: ReadonlyMap<string, Squad>): Promise<ContestResultView[]> {
    const closed = await this.deps.closed.readSquadCountedContests(leagueId, squadId, year, place, squadById);
    const views = closed ?? await this.deps.open.readSquadCountedContests(leagueId, squadId, year, place, squadById);
    this.deps.logger?.debug({ action: 'history.countedContests', data: { leagueId, squadId, year, place, isClosed: closed !== null, contestCount: views.length } }, 'Listed a squad\'s counted contests');
    return views.sort(newestFinalFirst);
  }

  /** The contests of a championship year the squad entered, placed or not, newest first, each with its finish: a team's Past contests, a year at a time. */
  async listSquadEnteredContests(leagueId: string, squadId: string, year: number): Promise<ContestResultView[]> {
    const squadById = await this.readSquadsById(leagueId);
    this.requireSquadOf(squadById.get(squadId), leagueId, squadId, 'history.enteredContests.squadNotFound');
    return this.readSquadEnteredContests(leagueId, squadId, year, squadById);
  }

  private async readSquadEnteredContests(leagueId: string, squadId: string, year: number, squadById: ReadonlyMap<string, Squad>): Promise<ContestResultView[]> {
    const closed = await this.deps.closed.readSquadEnteredContests(leagueId, squadId, year, squadById);
    const views = closed ?? await this.deps.open.readSquadEnteredContests(leagueId, squadId, year, squadById);
    this.deps.logger?.debug({ action: 'history.enteredContests', data: { leagueId, squadId, year, isClosed: closed !== null, contestCount: views.length } }, 'Listed a squad\'s entered contests');
    return views.sort(newestFinalFirst);
  }

  /** The league's squads by id, inactive ones too: a winner is named whether or not it still plays. */
  private async readSquadsById(leagueId: string): Promise<ReadonlyMap<string, Squad>> {
    return byId(await this.deps.squads.findAllOfLeague(leagueId));
  }
}

function byId(squads: readonly Squad[]): ReadonlyMap<string, Squad> {
  return new Map(squads.map((squad) => [squad.id, squad]));
}

/** A record's holdings, newest year first. */
function newestHoldingFirst(left: { year: number | null }, right: { year: number | null }): number {
  return (right.year ?? 0) - (left.year ?? 0);
}

/** Newest final first, then by name: every list of final contests. */
function newestFinalFirst(left: FinishedContestView, right: FinishedContestView): number {
  return right.completedAt.getTime() - left.completedAt.getTime() || left.name.localeCompare(right.name);
}

/** The perpetual trophies of a league's final contests, each plate naming its winners in name order. */
function perpetualTrophiesOf(runs: readonly TrophyRun[], leagueSquads: readonly Squad[]): PerpetualTrophyView[] {
  const squadsById = byId(leagueSquads);
  return buildPerpetualTrophies(runs).map((trophy) => ({
    ...trophy,
    plates: trophy.plates.map((plate) => ({
      seasonId: plate.seasonId,
      seasonName: plate.seasonName,
      year: plate.year,
      winners: namedSquads(plateWinnersOf(plate, (run) => run.winnerSquadIds), squadsById),
    })),
  }));
}

/**
 * A squad's history in each recurring contest (#1996), for its All time page: the contests the league
 * runs Season after Season, by sport league, each with a row per Season the league ran it and
 * the squad's place there, or none when it did not play. A recurring contest is a perpetual
 * trophy's key (`trophyKeyOf`, Derek 11-24): its template and, for a ONE_SLOT contest, the slots
 * it covers. Only those somebody placed in are listed.
 */
function squadRecurringContestsOf(runs: readonly SquadTrophyRun[]): RecurringSportLeagueView[] {
  const sportLeagues = new Map<string, RecurringSportLeagueView>();
  for (const trophy of buildPerpetualTrophies(runs)) {
    if (!trophy.plates.some((plate) => plate.contests.some((contest) => contest.rankedEntryCount > 0))) continue;
    const sportLeague = sportLeagues.get(trophy.sportLeagueId) ?? { sportLeagueId: trophy.sportLeagueId, sportLeagueName: trophy.sportLeagueName, recurringContests: [] };
    sportLeague.recurringContests.push({
      templateId: trophy.templateId,
      slotDefinitionIds: trophy.slotDefinitionIds,
      name: trophy.name,
      contestType: trophy.contestType,
      seasons: trophy.plates.map((plate) => ({
        seasonId: plate.seasonId,
        seasonName: plate.seasonName,
        year: plate.year,
        finishes: plate.contests.flatMap(({ id, contestId, rankedEntryCount, squadFinish }) => (squadFinish === null
          ? []
          : [{ id, contestId, place: squadFinish.place, tied: squadFinish.tiedCount > 1, rankedEntryCount }])),
      })),
    });
    sportLeagues.set(trophy.sportLeagueId, sportLeague);
  }
  return [...sportLeagues.values()];
}

/** A tile: the most wins any squad has in `wins` (one entry per win), and every squad holding it. */
function mostOf(tile: SummaryTile, wins: readonly Squad[]): HistorySummaryTileView {
  const counts = new Map<string, { squad: Squad; count: number }>();
  for (const squad of wins) {
    counts.set(squad.id, { squad, count: (counts.get(squad.id)?.count ?? 0) + 1 });
  }
  const count = Math.max(0, ...[...counts.values()].map((row) => row.count));
  return {
    tile,
    count,
    squads: byName([...counts.values()].filter((row) => row.count === count && count > 0).map((row) => row.squad)),
  };
}

/** Whether a squad placed in the year: in the championship, or in a cup on show (every active squad has a 0-point row). */
function isYearPlaced(year: SquadYearView): boolean {
  return (year.championship?.standing.played ?? 0) > 0 || year.cups.some((cup) => cup.standing.contestsCounted > 0);
}

/** The cups a squad page lists: the ones it has a row in, once a contest has counted in them (#2036). */
function shownCups(cups: readonly SquadCupRow[]): SquadCupView[] {
  return cups.flatMap(({ cup, isShown, contestsCounted, squadCount, standing }) => (isShown && standing !== null ? [{ cup, contestsCounted, squadCount, standing }] : []));
}

/** The trophies a squad took in a year: its championship podium once the year is over, then its crowned cups'. */
export function squadYearTrophies(year: SquadYearView): SquadTrophyView[] {
  const { championship } = year;
  const podium = championship !== null && championship.isOver
    ? trophyForPlace(championship.standing.position, championship.standing.points)
    : null;
  return [
    ...(podium === null || championship === null ? [] : [{ kind: TrophyKind.CHAMPIONSHIP, year: year.year, trophy: podium, cupName: championship.cupName }]),
    ...year.cups.flatMap((cup) => cup.standing.trophy === null ? [] : [{ kind: TrophyKind.CUP, year: year.year, trophy: cup.standing.trophy, cup: cup.cup }]),
  ];
}

/** The plates a squad's name is on (#3140): newest Season first, then in trophy order (a stable sort keeps it). */
function squadPlatesOf(trophies: readonly PerpetualTrophyView[], squadId: string): SquadPlateView[] {
  return trophies
    .flatMap(({ plates, ...trophy }) => plates
      .filter((plate) => plate.winners.some((winner) => winner.id === squadId))
      .map((plate) => ({ trophy, plate })))
    .sort((left, right) => right.plate.year - left.plate.year);
}

/** The league's records ranked, with the Hall of Lame's unless the league hides them. */
function rankedRecordsOf({ contests, championships, hallOfLame }: RecordBookFacts): RankedRecord[] {
  return rankRecords(contests, championships, buildPerpetualTrophies(contests), { hallOfLame });
}

/**
 * The records one squad holds, outright or shared, in the record book's order: its All time page.
 * Don't use for: the record book, which names every holder and the next best (`getRecords`).
 */
function squadRecordsOf(facts: RecordBookFacts, squadId: string): HeldRecordView[] {
  return rankedRecordsOf(facts).flatMap(({ type, best }): HeldRecordView[] => {
    const holdings = best.holders
      .filter((holder) => holder.squadId === squadId)
      .map(({ year, contest }) => ({ year, contest }))
      .sort(newestHoldingFirst);
    return holdings.length === 0 ? [] : [{ type, value: best.value, holdings }];
  });
}
