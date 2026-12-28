/**
 * League history (#837): what happened in a championship year, contest by contest, and the All
 * years summary. It stores nothing. A closed year and a crowned cup are read from what their close
 * and crowning saved (#3971); an open year from its contests and the finishes settlement wrote.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { ChampionshipRepository, ClosedYearContest, ClosedYearReader, FinalContest, HistoryContest, LeagueRepository, SquadRepository } from '@poolmaster/shared/db';
import {
  ContestResultCount,
  contestResultCountOf,
  CupStatus,
  type CupTrophy,
  SummaryTile,
  TrophyKind,
  countsInChampionship,
  medalsOf,
  pointsOf,
  trophyForPlace,
  type Medals,
  type RecordType,
  ContestType,
  type SettledContestSquadFinish,
  type Squad,
} from '@poolmaster/shared/domain';

import { ChampionshipLeagueNotFoundError, squadChampionshipYearOf, type ChampionshipService, type SquadChampionshipView } from '../championship/service';
import type { CupIdentityView, CupPlaceView, CupService, SquadCupView as SquadCupRow } from '../cups/service';
import { buildPerpetualTrophies, type PerpetualPlate, type PerpetualTrophy } from './perpetual-trophies';
import { rankRecords, type RecordStand } from './records';

type HistoryLogger = Pick<FastifyBaseLogger, 'debug' | 'warn'>;

export class HistorySquadNotFoundError extends Error {
  readonly code = 'SQUAD_NOT_FOUND';

  constructor(message: string) {
    super(message);
    this.name = 'HistorySquadNotFoundError';
  }
}

export interface ContestResultSquadFinishView {
  place: number;
  /** Whether another squad shares the place. */
  tied: boolean;
  /** Tenths of a point. */
  points: number;
}

/** One final contest on a contest list, of an open year or a closed one. */
export interface FinishedContestView {
  /** The row's own id, unique in the list: the contest's in an open year, the closed year's saved row's in a closed one. */
  id: string;
  /** The contest, for the link to its page; null once a closed year's contest is gone. */
  contestId: string | null;
  name: string;
  sportLeagueName: string;
  contestType: ContestType;
  completedAt: Date;
  /** Entries ranked in it; for a squares contest, every entry in it. */
  rankedEntryCount: number;
}

/** A final contest with who won it. */
export interface ContestResultView extends FinishedContestView {
  count: ContestResultCount;
  /** In name order. */
  winners: Squad[];
  /** The finish of the squad the list is for; null when it did not place, or the list is for no squad. */
  squadFinish: ContestResultSquadFinishView | null;
}

export interface HistorySummaryTileView {
  tile: SummaryTile;
  count: number;
  squads: Squad[];
}

export interface HistoryCupView {
  cup: CupIdentityView;
  contestsCounted: number;
  /** A crowned cup's champions; an open cup's leaders. */
  winners: Squad[];
}

export interface HistoryYearView {
  year: number;
  isOver: boolean;
  /** The championship's champions once the year is over, its leaders before. */
  champions: Squad[];
  cups: HistoryCupView[];
}

export interface HistorySummaryView {
  tiles: HistorySummaryTileView[];
  years: HistoryYearView[];
}

/** One squad's row of a cup it has a row in. */
export interface SquadCupView {
  cup: CupIdentityView;
  contestsCounted: number;
  /** How many squads the cup places. */
  squadCount: number;
  standing: CupPlaceView;
}

export interface SquadYearView {
  squad: Squad;
  year: number;
  /** True once the league's year is closed (#2021), whether or not the squad has a championship row. */
  isOver: boolean;
  championship: SquadChampionshipView | null;
  cups: SquadCupView[];
}

/** A trophy on a squad's shelf: a championship finished on the podium in a year that is over, or a crowned cup's trophy. */
export type SquadTrophyView =
  | { kind: typeof TrophyKind.CHAMPIONSHIP; year: number; trophy: CupTrophy; cupName: string }
  | { kind: typeof TrophyKind.CUP; year: number; trophy: CupTrophy; cup: CupIdentityView };

/** A squad's whole history in the league: contest medals, its trophy shelf, and every year's rows. */
export interface SquadHistoryView {
  squad: Squad;
  /** Counted contests it finished 1st, 2nd and 3rd in, all time. */
  /** Its medals over every contest it placed in, counted or not: "All contests" (#2022). */
  medals: Medals;
  /** Newest first; within a year the championship first, then cups by sports league. */
  trophies: SquadTrophyView[];
  /** Every year the league has a championship or a cup season, newest first. */
  years: SquadYearView[];
  /** The perpetual trophy plates its name is on (#3140): newest Season first, then in trophy order. */
  plates: SquadPlateView[];
}

/** One holder of a record value: the squad, and the year or contest it was set in when the record names one. */
export interface RecordHolderView {
  squad: Squad;
  year: number | null;
  /** The contest it was set in: its name, and its id for the link while it still exists. */
  contest: { contestId: string | null; name: string } | null;
}

export interface RecordStandView {
  value: number;
  /** In squad name order, then newest year first. */
  holders: RecordHolderView[];
}

/** One record of the league's record book (#873): its holders, every one on a tie, and the next best. */
export interface RecordView {
  type: RecordType;
  best: RecordStandView;
  nextBest: RecordStandView | null;
}

/** A plate of a perpetual trophy (#874, #2024): a Season's contests on it and their winners, none for no result. */
export interface PerpetualPlateView extends Pick<PerpetualPlate, 'seasonId' | 'seasonName' | 'year'> {
  /** In name order. */
  winners: Squad[];
}

/** One plate a squad's name is on, with the trophy it is on (#3140). */
export interface SquadPlateView {
  trophy: Omit<PerpetualTrophyView, 'plates'>;
  plate: PerpetualPlateView;
}

/** One perpetual trophy (#874, #2024): a contest setup the league runs Season after Season, with a plate per Season. */
export interface PerpetualTrophyView extends Omit<PerpetualTrophy, 'plates'> {
  plates: PerpetualPlateView[];
}

/** A squad's finish in one contest of a recurring contest (#1996). */
export interface RecurringContestFinishView {
  /** The contest's row id, unique in the list: the contest's in an open year, the closed year's saved row's in a closed one. */
  id: string;
  /** The contest, for the link to its page; null once a closed year's contest is gone. */
  contestId: string | null;
  place: number;
  tied: boolean;
  rankedEntryCount: number;
}

/** One Season the league ran a recurring contest: the squad's finishes in it, none when it did not play. */
export interface RecurringContestSeasonView {
  seasonId: string;
  seasonName: string;
  year: number;
  finishes: RecurringContestFinishView[];
}

/** A recurring contest (a perpetual trophy's identity) and the squad's place in it each Season. */
export interface RecurringContestHistoryView {
  templateId: string;
  slotDefinitionIds: string[];
  name: string;
  contestType: ContestType;
  seasons: RecurringContestSeasonView[];
}

/** A sport league's recurring contests, the first of a team's two history pickers. */
export interface RecurringSportLeagueView {
  sportLeagueId: string;
  sportLeagueName: string;
  recurringContests: RecurringContestHistoryView[];
}

export interface HistoryServiceDeps {
  /** The open years' contests and finishes. */
  finishes: Pick<ChampionshipRepository, 'findWinnersAndSquadFinishes' | 'findFinalContestsOfYear' | 'findFinishedContestsOfYear' | 'findFinalContestsPlacedIn' | 'findFinalContestsEntered' | 'findLatestFinalContestsEntered' | 'findFinalContestsSince' | 'findOpenFinalYears' | 'countContestEntries' | 'findOpenHistoryContests' | 'findSquadPlaces'>;
  squads: Pick<SquadRepository, 'findActiveOfLeague' | 'findAllOfLeague' | 'findById'>;
  leagues: Pick<LeagueRepository, 'findById'>;
  championship: Pick<ChampionshipService, 'getSquadYear' | 'getSquadYears' | 'getYear' | 'listYears' | 'scoringOf'>;
  cups: Pick<CupService, 'listCrownedStandings' | 'listCupChampions' | 'listSquadCups' | 'listSquadCupsOfYear'>;
  /** Which of the league's years are closed (#2021), and what their closes saved of their contests (#3971). */
  closedYears: Pick<ClosedYearReader, 'findYearNumbers' | 'findSquadPlaces' | 'findContests' | 'findFinishedContests' | 'findSquadCountedContests' | 'findSquadEnteredContests' | 'findSquadLatestContests' | 'findContestsFinalSince' | 'findYearsWithContests' | 'findHistoryContests'>;
  /** Only decides where League Home's recently final window opens (#3135). */
  now: Clock;
  logger?: HistoryLogger;
}

/** How long a contest stays on League Home's More contests once it is final (#1763), before only My team lists it. */
const RECENTLY_FINAL_DAYS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

/** How many of a team's newest past contests My team shows before All (#1763). */
const LATEST_PAST_CONTESTS = 3;

/** A team's newest past contests, and whether All would show more. */
export interface SquadLatestContestsView {
  contests: ContestResultView[];
  /** Whether All would show more: a contest past these, or another year. */
  hasMore: boolean;
}

/** Reads a league's history from the championship's stored finishes; it stores nothing. */
export class HistoryService {
  constructor(private readonly deps: HistoryServiceDeps) {}

  /**
   * All years: every year with a counted championship contest or a cup, newest first, with the
   * championship's champions (its leaders while the year runs) and each cup's champions (its
   * leaders while open); and the tiles for most championships and most cups won.
   */
  async getSummary(leagueId: string): Promise<HistorySummaryView> {
    const [championshipYears, cups, closedYears] = await Promise.all([
      this.deps.championship.listYears(leagueId),
      this.deps.cups.listCupChampions(leagueId),
      this.deps.closedYears.findYearNumbers(leagueId),
    ]);
    const championsByYear = new Map(championshipYears.map((row) => [row.year, row.leaders]));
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
      }));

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
    const [contests, championshipYears, squads, league] = await Promise.all([
      this.readHistoryContests(leagueId),
      this.deps.championship.listYears(leagueId),
      this.deps.squads.findAllOfLeague(leagueId),
      this.deps.leagues.findById(leagueId),
    ]);
    // The route has checked membership, so the league is there; were it gone, the Hall of Lame stays hidden.
    const hallOfLame = league?.hallOfLameVisible ?? false;
    const ranked = rankRecords(contests, championshipYears
      .filter((row) => row.isOver)
      .map((row) => ({ year: row.year, championSquadIds: row.leaders.map((squad) => squad.id) })), buildPerpetualTrophies(contests), { hallOfLame });
    const squadsById = new Map(squads.map((squad) => [squad.id, squad]));
    const standView = (stand: RecordStand): RecordStandView => ({
      value: stand.value,
      holders: stand.holders
        .flatMap((holder): RecordHolderView[] => {
          const squad = squadsById.get(holder.squadId);
          return squad === undefined ? [] : [{ squad, year: holder.year, contest: holder.contest }];
        })
        .sort((left, right) => left.squad.name.localeCompare(right.squad.name) || (right.year ?? 0) - (left.year ?? 0)),
    });
    this.deps.logger?.debug({ action: 'history.records', data: { leagueId, recordCount: ranked.length, hallOfLame } }, 'Read the league\'s record book');
    return ranked.map((record) => ({ type: record.type, best: standView(record.best), nextBest: record.nextBest === null ? null : standView(record.nextBest) }));
  }

  /**
   * The league's perpetual trophies (#874, #2024): one per template (and, for a ONE_SLOT contest,
   * the slots it covers) from its first Season, with a plate per Season naming its winners. A ONE_SLOT
   * contest on a slot that awards no trophy (a week, an early round) earns none. A squad that has
   * since gone inactive keeps its plates.
   */
  async getPerpetualTrophies(leagueId: string): Promise<PerpetualTrophyView[]> {
    const [contests, squads] = await Promise.all([
      this.readHistoryContests(leagueId),
      this.deps.squads.findAllOfLeague(leagueId),
    ]);
    const squadsById = new Map(squads.map((squad) => [squad.id, squad]));
    const trophies = buildPerpetualTrophies(contests).map((trophy) => ({
      ...trophy,
      plates: trophy.plates.map((plate) => ({
        seasonId: plate.seasonId,
        seasonName: plate.seasonName,
        year: plate.year,
        winners: plate.winnerSquadIds
          .flatMap((squadId) => squadsById.get(squadId) ?? [])
          .sort((left, right) => left.name.localeCompare(right.name)),
      })),
    }));
    this.deps.logger?.debug({ action: 'history.perpetualTrophies', data: { leagueId, trophyCount: trophies.length } }, 'Read the league\'s perpetual trophies');
    return trophies;
  }

  /**
   * A squad's history in each recurring contest (#1996), for its team page: the contests the league
   * runs Season after Season, by sport league, each with a row per Season the league ran it and
   * the squad's place there, or none when it did not play. A recurring contest is a perpetual
   * trophy's key (`trophyKeyOf`, Derek 11-24): its template and, for a ONE_SLOT contest, the slots
   * it covers. Only those with finishes are listed. Read from the same contests as the trophies.
   */
  async getSquadRecurringContests(leagueId: string, squadId: string): Promise<RecurringSportLeagueView[]> {
    await this.requireLeagueSquad(leagueId, squadId, 'history.squadRecurringContests.squadNotFound');
    const sportLeagues = new Map<string, RecurringSportLeagueView>();
    for (const trophy of buildPerpetualTrophies(await this.readHistoryContests(leagueId))) {
      if (!trophy.plates.some((plate) => plate.contests.some((contest) => contest.finishes.length > 0))) continue;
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
          finishes: plate.contests.flatMap(({ id, contestId, rankedEntryCount, finishes }) => finishes
            .filter((finish) => finish.squadId === squadId)
            .map((finish) => ({ id, contestId, place: finish.place, tied: finish.tiedCount > 1, rankedEntryCount }))),
        })),
      });
      sportLeagues.set(trophy.sportLeagueId, sportLeague);
    }
    const view = [...sportLeagues.values()];
    this.deps.logger?.debug({ action: 'history.squadRecurringContests', data: { leagueId, squadId, recurringContestCount: view.reduce((sum, league) => sum + league.recurringContests.length, 0) } }, 'Read a squad\'s recurring contests');
    return view;
  }

  /**
   * One squad's year for its squad page (#872): its row of the championship and of each cup of the
   * season, read through the same services the league pages use, so the two can never disagree. Of
   * a closed year, only the squad's own saved rows are read.
   */
  async getSquadYear(leagueId: string, squadId: string, year: number): Promise<SquadYearView> {
    const squad = await this.requireLeagueSquad(leagueId, squadId, 'history.squadYear.squadNotFound');
    const [championship, cups] = await Promise.all([
      this.deps.championship.getSquadYear(leagueId, squad, year),
      this.deps.cups.listSquadCupsOfYear(leagueId, squad, year),
    ]);
    const view: SquadYearView = { squad, ...championship, cups: shownCups(cups) };
    this.deps.logger?.debug({ action: 'history.squadYear', data: { leagueId, squadId, year, cupCount: view.cups.length } }, 'Read a squad\'s year');
    return view;
  }

  /**
   * A squad's whole history for its squad page (#872): its medals over every contest it placed in
   * (#2022, counted or not), its trophy
   * shelf (championship podiums in years that are over, crowned cups' trophies), and its rows of
   * every year the league has a championship or a cup season in, newest first.
   */
  async getSquadHistory(leagueId: string, squadId: string): Promise<SquadHistoryView> {
    const squad = await this.requireLeagueSquad(leagueId, squadId, 'history.squadHistory.squadNotFound');
    const [cups, closedYears, perpetualTrophies] = await Promise.all([
      this.deps.cups.listSquadCups(leagueId, squad),
      this.deps.closedYears.findYearNumbers(leagueId),
      this.getPerpetualTrophies(leagueId),
    ]);
    // Every year read at once, each as the squad's year page reads it. Its places come in two parts
    // split on the same closed years, so a year closing meanwhile is in one of them.
    const [championships, closedPlaces, openPlaces] = await Promise.all([
      this.deps.championship.getSquadYears(leagueId, squad, [...new Set(cups.map((row) => row.cup.championshipYear))]),
      this.deps.closedYears.findSquadPlaces(leagueId, squadId, closedYears),
      this.deps.finishes.findSquadPlaces(leagueId, squadId, closedYears),
    ]);
    const years = championships.map((championship): SquadYearView => ({
      squad,
      ...championship,
      cups: shownCups(cups.filter((row) => row.cup.championshipYear === championship.year)),
    }));
    const trophies = years.flatMap(squadYearTrophies);
    this.deps.logger?.debug({ action: 'history.squadHistory', data: { leagueId, squadId, yearCount: years.length, trophyCount: trophies.length } }, 'Read a squad\'s history');
    return {
      squad,
      medals: medalsOf([...closedPlaces, ...openPlaces]),
      trophies,
      years,
      plates: squadPlatesOf(perpetualTrophies, squad.id),
    };
  }

  /**
   * The league's final contests of every year, as its trophies and records are worked out from
   * them: the closed years' from what their closes saved, the open years' in season. Both parts are
   * split on the one list of closed years, so a year closing meanwhile is in one of them.
   */
  private async readHistoryContests(leagueId: string): Promise<HistoryContest[]> {
    const closedYears = await this.deps.closedYears.findYearNumbers(leagueId);
    const [closed, open] = await Promise.all([
      this.deps.closedYears.findHistoryContests(leagueId, closedYears),
      this.deps.finishes.findOpenHistoryContests(leagueId, closedYears),
    ]);
    return [...closed, ...open];
  }

  private async requireLeagueSquad(leagueId: string, squadId: string, action: string): Promise<Squad> {
    const squad = await this.deps.squads.findById(squadId);
    if (squad === null || squad.leagueId !== leagueId) {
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
    const [squads, championship, cups] = await Promise.all([
      this.deps.squads.findActiveOfLeague(leagueId),
      this.deps.championship.getYear(leagueId, year),
      this.deps.cups.listCrownedStandings(leagueId, year),
    ]);
    return byName(squads).map((squad): SquadYearView => ({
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
    const closedYears = await this.deps.closedYears.findYearNumbers(leagueId);
    const [closed, open, squadById] = await Promise.all([
      this.deps.closedYears.findContestsFinalSince(leagueId, closedYears, since, squadId),
      this.deps.finishes.findFinalContestsSince(leagueId, since, closedYears),
      this.readSquadsById(leagueId),
    ]);
    const views = [
      ...closed.map((contest) => closedResultView(contest, contest.squadFinish, squadById)),
      ...(await this.openResultViews(leagueId, open, squadId, squadById)),
    ].sort(newestFinalFirst);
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
    const closed = await this.deps.closedYears.findSquadLatestContests({ leagueId, championshipYear: year }, squadId, limit);
    const views = closed === null
      ? await this.openResultViews(leagueId, await this.deps.finishes.findLatestFinalContestsEntered(leagueId, year, squadId, limit), squadId, squadById)
      : closed.map((contest) => closedResultView(contest, contest.squadFinish, squadById));
    this.deps.logger?.debug({ action: 'history.latestContests', data: { leagueId, squadId, year, isClosed: closed !== null, contestCount: views.length } }, 'Read a squad\'s latest past contests');
    return views.sort(newestFinalFirst);
  }

  /**
   * Every championship year the league has a final contest in, newest first: the closed ones from
   * what their closes saved, the open ones in season.
   */
  async listContestYears(leagueId: string): Promise<number[]> {
    const closedYears = await this.deps.closedYears.findYearsWithContests(leagueId);
    const openYears = await this.deps.finishes.findOpenFinalYears(leagueId, closedYears);
    return [...openYears, ...closedYears].sort((left, right) => right - left);
  }

  /** Every contest that went final in a championship year, counted or not, newest first, with its winners: the Championship page's list. */
  async listYearContests(leagueId: string, year: number): Promise<ContestResultView[]> {
    const [closed, squadById] = await Promise.all([
      this.deps.closedYears.findContests({ leagueId, championshipYear: year }),
      this.readSquadsById(leagueId),
    ]);
    const views = closed === null
      ? await this.openResultViews(leagueId, await this.deps.finishes.findFinalContestsOfYear(leagueId, year), null, squadById)
      : closed.map((contest) => closedResultView(contest, null, squadById));
    this.deps.logger?.debug({ action: 'history.yearContests', data: { leagueId, year, isClosed: closed !== null, contestCount: views.length } }, 'Listed a year\'s final contests');
    return views.sort(newestFinalFirst);
  }

  /**
   * Every contest that went final in a championship year, newest first, named with its entries and
   * not who won it: Manage contests' History (#4066). No squad, league or profile is read for it.
   */
  async listYearFinishedContests(leagueId: string, year: number): Promise<FinishedContestView[]> {
    const closed = await this.deps.closedYears.findFinishedContests({ leagueId, championshipYear: year });
    const contests = closed ?? await this.deps.finishes.findFinishedContestsOfYear(leagueId, year);
    this.deps.logger?.debug({ action: 'history.yearFinishedContests', data: { leagueId, year, isClosed: closed !== null, contestCount: contests.length } }, 'Listed a year\'s finished contests');
    return contests
      .map(({ entryCount, rankedEntryCount, ...contest }) => ({ ...contest, rankedEntryCount: entriesShown(contest.contestType, entryCount, rankedEntryCount) }))
      .sort(newestFinalFirst);
  }

  /**
   * The contests of a championship year that counted and the squad placed in (its Played count), or
   * with a place only those it finished in that place (its cell of the finish matrix), newest
   * first, each with its finish.
   */
  async listSquadCountedContests(leagueId: string, squadId: string, year: number, place: number | null): Promise<ContestResultView[]> {
    await this.requireLeagueSquad(leagueId, squadId, 'history.countedContests.squadNotFound');
    const [closed, squadById] = await Promise.all([
      this.deps.closedYears.findSquadCountedContests({ leagueId, championshipYear: year }, squadId, place),
      this.readSquadsById(leagueId),
    ]);
    const views = closed === null
      ? (await this.openResultViews(leagueId, await this.deps.finishes.findFinalContestsPlacedIn(leagueId, year, squadId, place), squadId, squadById))
        .filter((view) => view.count === ContestResultCount.COUNTED)
      : closed.map((contest) => closedResultView(contest, contest.squadFinish, squadById));
    this.deps.logger?.debug({ action: 'history.countedContests', data: { leagueId, squadId, year, place, isClosed: closed !== null, contestCount: views.length } }, 'Listed a squad\'s counted contests');
    return views.sort(newestFinalFirst);
  }

  /** The contests of a championship year the squad entered, placed or not, newest first, each with its finish: a team's Past contests, a year at a time. */
  async listSquadEnteredContests(leagueId: string, squadId: string, year: number): Promise<ContestResultView[]> {
    await this.requireLeagueSquad(leagueId, squadId, 'history.enteredContests.squadNotFound');
    const [closed, squadById] = await Promise.all([
      this.deps.closedYears.findSquadEnteredContests({ leagueId, championshipYear: year }, squadId),
      this.readSquadsById(leagueId),
    ]);
    const views = closed === null
      ? await this.openResultViews(leagueId, await this.deps.finishes.findFinalContestsEntered(leagueId, year, squadId), squadId, squadById)
      : closed.map((contest) => closedResultView(contest, contest.squadFinish, squadById));
    this.deps.logger?.debug({ action: 'history.enteredContests', data: { leagueId, squadId, year, isClosed: closed !== null, contestCount: views.length } }, 'Listed a squad\'s entered contests');
    return views.sort(newestFinalFirst);
  }

  /** The league's squads by id, inactive ones too: a winner is named whether or not it still plays. */
  private async readSquadsById(leagueId: string): Promise<ReadonlyMap<string, Squad>> {
    return new Map((await this.deps.squads.findAllOfLeague(leagueId)).map((squad) => [squad.id, squad]));
  }

  /** Open years' contests as a list shows them, scored on the league's profiles, each with the squad's finish when the list is for one. */
  private async openResultViews(leagueId: string, contests: readonly FinalContest[], squadId: string | null, squadById: ReadonlyMap<string, Squad>): Promise<ContestResultView[]> {
    if (contests.length === 0) return [];
    const contestIds = contests.map((contest) => contest.id);
    // A squares contest writes no finishes, so it lists with its entry count; its own page shows the winning boxes.
    const squaresIds = contests.filter((contest) => contest.contestType === ContestType.SQUARES).map((contest) => contest.id);
    const [finishes, league, entryCounts] = await Promise.all([
      this.deps.finishes.findWinnersAndSquadFinishes(contestIds, squadId),
      this.deps.leagues.findById(leagueId),
      squaresIds.length === 0 ? new Map<string, number>() : this.deps.finishes.countContestEntries(squaresIds),
    ]);
    // The route has checked membership, so the league is there; the championship's own error if it is gone.
    if (league === null) throw new ChampionshipLeagueNotFoundError(`League ${leagueId} was not found.`);
    const { profiles, cupContestIds } = await this.deps.championship.scoringOf(league, [...new Set(contests.map((contest) => contest.championshipYear))]);
    const byContest = new Map<string, SettledContestSquadFinish[]>();
    for (const finish of finishes) byContest.set(finish.contestId, [...(byContest.get(finish.contestId) ?? []), finish]);
    return contests.flatMap((contest): ContestResultView[] => {
      const rows = byContest.get(contest.id) ?? [];
      const completedAt = contest.completedAt ?? rows.at(0)?.settledAt;
      if (completedAt === undefined) return [];
      const own = rows.find((row) => row.squadId === squadId);
      return [{
        id: contest.id,
        contestId: contest.id,
        name: contest.name,
        sportLeagueName: contest.sportLeagueName,
        contestType: contest.contestType,
        completedAt,
        rankedEntryCount: entryCounts.get(contest.id) ?? rows.at(0)?.rankedEntryCount ?? 0,
        count: contestResultCountOf({
          contestType: contest.contestType,
          // The winners' rows answer whether anybody placed.
          finishCount: rows.length,
          counted: countsInChampionship(profiles.championship, contest.id, cupContestIds),
        }),
        winners: namedSquads(rows.filter((row) => row.place === 1).map((row) => row.squadId), squadById),
        squadFinish: own === undefined ? null : { place: own.place, tied: own.tiedCount > 1, points: pointsOf(profiles.points, own) },
      }];
    });
  }
}

/** A closed year's contest as a list shows it, from what the close saved. */
function closedResultView(contest: ClosedYearContest, squadFinish: ContestResultSquadFinishView | null, squadById: ReadonlyMap<string, Squad>): ContestResultView {
  return {
    id: contest.id,
    contestId: contest.contestId,
    name: contest.name,
    sportLeagueName: contest.sportLeagueName,
    contestType: contest.contestType,
    completedAt: contest.completedAt,
    rankedEntryCount: entriesShown(contest.contestType, contest.entryCount, contest.rankedEntryCount),
    count: contest.championshipCount,
    winners: namedSquads(contest.winnerSquadIds, squadById),
    squadFinish,
  };
}

/** The entries a list shows of a final contest: the ranked ones, or a squares contest's whole field, which ranks none. */
function entriesShown(contestType: ContestType, entryCount: number, rankedEntryCount: number): number {
  return contestType === ContestType.SQUARES ? entryCount : rankedEntryCount;
}

/** The squads of the ids, in name order. */
function namedSquads(squadIds: readonly string[], squadById: ReadonlyMap<string, Squad>): Squad[] {
  return byName(squadIds.flatMap((squadId) => squadById.get(squadId) ?? []));
}

/** Newest final first, then by name: every list of final contests. */
function newestFinalFirst(left: FinishedContestView, right: FinishedContestView): number {
  return right.completedAt.getTime() - left.completedAt.getTime() || left.name.localeCompare(right.name);
}

function byName(squads: readonly Squad[]): Squad[] {
  return [...squads].sort((left, right) => left.name.localeCompare(right.name));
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
