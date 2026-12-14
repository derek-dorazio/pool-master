/**
 * League history (#837): what happened in a championship year, contest by contest, and the All
 * years summary. It stores nothing: it reads the finishes the championship wrote at settlement, so
 * every list matches the finish matrix it drills from, and the championship's and cups' own reads.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { ChampionshipRepository, ContestRepository, FinalContest, LeagueChampionshipYearRepository, LeagueRepository, SquadRepository } from '@poolmaster/shared/db';
import {
  ContestResultCount,
  CupContestCount,
  CupStatus,
  CupTrophy,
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

import { ChampionshipLeagueNotFoundError, type ChampionshipService, type ChampionshipStandingView, type ChampionshipYearView } from '../championship/service';
import { compareCupViews, type CupService, type CupStandingView, type CupView } from '../cups/service';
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

export class HistorySquadRequiredError extends Error {
  readonly code = 'SQUAD_ID_REQUIRED';

  constructor(message: string) {
    super(message);
    this.name = 'HistorySquadRequiredError';
  }
}

/** Narrows a year's contests to one squad's counted ones, or to one cell of its matrix row. */
export interface ContestResultFilter {
  squadId?: string;
  /** 1st to 10th; only with `squadId`. */
  place?: number;
  /**
   * The squad whose finish each listed contest carries, without narrowing the list (#1570): the
   * viewer's team on Contests > Past. Defaults to `squadId`.
   */
  finishOf?: string;
  /**
   * Only the contests that went final at or after this instant (#1782): League Home's last few
   * days of finals. The contests and finishes are read only for that window, never the whole year.
   */
  finishedSince?: Date;
  /** Only the contests `finishOf`'s squad has an entry in, placed or not (#3135): a team's Past contests. Needs `finishOf`. */
  enteredOnly?: boolean;
}

export interface ContestResultSquadFinishView {
  place: number;
  /** Whether another squad shares the place. */
  tied: boolean;
  /** Tenths of a point. */
  points: number;
}

export interface ContestResultView {
  contestId: string;
  name: string;
  sportLeagueName: string;
  contestType: ContestType;
  completedAt: Date;
  rankedEntryCount: number;
  count: ContestResultCount;
  winners: Squad[];
  squadFinish: ContestResultSquadFinishView | null;
  /** Whether `finishOf`'s squad had an entry in it, placed or not; false without `finishOf`. */
  squadEntered: boolean;
}

export interface HistorySummaryTileView {
  tile: SummaryTile;
  count: number;
  squads: Squad[];
}

export interface HistoryCupView {
  view: CupView;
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

/** One squad's row of a cup. */
export interface SquadCupView {
  view: CupView;
  contestsCounted: number;
  standing: CupStandingView;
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
  | { kind: typeof TrophyKind.CUP; year: number; trophy: CupTrophy; cup: CupView };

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
  contest: FinalContest | null;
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
export interface PerpetualPlateView extends Omit<PerpetualPlate, 'winnerSquadIds' | 'previousSeasonId'> {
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
  contestId: string;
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
  finishes: Pick<ChampionshipRepository, 'findByLeague' | 'findByLeagueYear' | 'findFinalContests' | 'findFinalContestsSince' | 'findSquadPlaces' | 'countContestEntries' | 'findEnteredContestIds' | 'findTrophyContests'>;
  squads: Pick<SquadRepository, 'findById' | 'findByLeague'>;
  leagues: Pick<LeagueRepository, 'findById'>;
  championship: Pick<ChampionshipService, 'getAllYears' | 'getYear' | 'listYears' | 'scoringOf'>;
  cups: Pick<CupService, 'listLeagueSeasons' | 'listSeasonCups'>;
  /** The league's closed years (#2021), which decide whether a year is over. */
  closedYears: Pick<LeagueChampionshipYearRepository, 'findClosedYears'>;
  /** The championship years a contest of the league went final in, newest first: where a team's latest past contests are read from. */
  contests: Pick<ContestRepository, 'findFinishedYearsByLeague'>;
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
    const [championshipYears, seasons, closedYears] = await Promise.all([
      this.deps.championship.listYears(leagueId),
      this.deps.cups.listLeagueSeasons(leagueId),
      this.deps.closedYears.findClosedYears(leagueId),
    ]);
    const cupsBySeason = new Map(seasons.map((season) => [season.championshipYear, season.cups]));
    const championsByYear = new Map(championshipYears.map((row) => [row.year, row.leaders]));
    const closed = new Set(closedYears.map((row) => row.championshipYear));

    const years = [...new Set([...championsByYear.keys(), ...cupsBySeason.keys()])]
      .sort((left, right) => right - left)
      .map((year): HistoryYearView => ({
        year,
        isOver: closed.has(year),
        champions: byName(championsByYear.get(year) ?? []),
        // A cup shows from its first counted contest (#2036).
        cups: (cupsBySeason.get(year) ?? [])
          .filter((view) => view.isShown)
          .map((view) => ({
            view,
            contestsCounted: view.contests.filter((contest) => contest.count === CupContestCount.COUNTED).length,
            winners: byName(view.cup.status === CupStatus.CROWNED
              ? view.standings.filter((row) => row.trophy === CupTrophy.CHAMPION).map((row) => row.squad)
              : view.standings.filter((row) => row.position === 1 && row.points > 0).map((row) => row.squad)),
          }))
          .sort((left, right) => compareCupViews(left.view, right.view)),
      }));

    const championships = years.filter((row) => row.isOver).flatMap((row) => row.champions);
    const cupWins = years.flatMap((row) => row.cups.filter((cup) => cup.view.cup.status === CupStatus.CROWNED).flatMap((cup) => cup.winners));
    this.deps.logger?.debug({ action: 'history.summary', data: { leagueId, yearCount: years.length } }, 'Read the league\'s All years summary');
    return {
      tiles: [mostOf(SummaryTile.MOST_CHAMPIONSHIPS, championships), mostOf(SummaryTile.MOST_CUPS, cupWins)],
      years,
    };
  }

  /**
   * The record book (#873): every record somebody holds, worked out from the league's counted
   * contest finishes and its championships of years over, with the Hall of Lame's records unless
   * the league hides them. A squad that has since gone inactive still holds its records.
   */
  async getRecords(leagueId: string): Promise<RecordView[]> {
    const [finishes, championshipYears, squads, league, trophyContests] = await Promise.all([
      this.deps.finishes.findByLeague(leagueId),
      this.deps.championship.listYears(leagueId),
      this.deps.squads.findByLeague(leagueId, true),
      this.deps.leagues.findById(leagueId),
      this.deps.finishes.findTrophyContests(leagueId),
    ]);
    // The route has checked membership, so the league is there; were it gone, the Hall of Lame stays hidden.
    const hallOfLame = league?.hallOfLameVisible ?? false;
    const ranked = rankRecords(finishes, championshipYears
      .filter((row) => row.isOver)
      .map((row) => ({ year: row.year, championSquadIds: row.leaders.map((squad) => squad.id) })), buildPerpetualTrophies(trophyContests, finishes), { hallOfLame });
    const contestIds = [...new Set(ranked.flatMap((record) => [record.best, ...(record.nextBest === null ? [] : [record.nextBest])])
      .flatMap((stand) => stand.holders.flatMap((holder) => holder.contestId ?? [])))];
    const contests = contestIds.length === 0 ? [] : await this.deps.finishes.findFinalContests(leagueId, { contestIds });
    const squadsById = new Map(squads.map((squad) => [squad.id, squad]));
    const contestsById = new Map(contests.map((contest) => [contest.id, contest]));
    const standView = (stand: RecordStand): RecordStandView => ({
      value: stand.value,
      holders: stand.holders
        .flatMap((holder): RecordHolderView[] => {
          const squad = squadsById.get(holder.squadId);
          return squad === undefined ? [] : [{ squad, year: holder.year, contest: holder.contestId === null ? null : contestsById.get(holder.contestId) ?? null }];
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
    const [contests, finishes, squads] = await Promise.all([
      this.deps.finishes.findTrophyContests(leagueId),
      this.deps.finishes.findByLeague(leagueId),
      this.deps.squads.findByLeague(leagueId, true),
    ]);
    const squadsById = new Map(squads.map((squad) => [squad.id, squad]));
    const trophies = buildPerpetualTrophies(contests, finishes).map((trophy) => ({
      ...trophy,
      plates: trophy.plates.map((plate) => ({
        seasonId: plate.seasonId,
        seasonName: plate.seasonName,
        year: plate.year,
        contestIds: plate.contestIds,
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
   * it covers. Only those with finishes are listed. Read from the same two reads as the trophies.
   */
  async getSquadRecurringContests(leagueId: string, squadId: string): Promise<RecurringSportLeagueView[]> {
    await this.requireLeagueSquad(leagueId, squadId, 'history.squadRecurringContests.squadNotFound');
    const [contests, finishes] = await Promise.all([
      this.deps.finishes.findTrophyContests(leagueId),
      this.deps.finishes.findByLeague(leagueId),
    ]);
    const finishedContestIds = new Set(finishes.map((finish) => finish.contestId));
    const squadFinishes = new Map(finishes.filter((finish) => finish.squadId === squadId).map((finish) => [finish.contestId, finish]));
    const sportLeagues = new Map<string, RecurringSportLeagueView>();
    for (const trophy of buildPerpetualTrophies(contests, finishes)) {
      if (!trophy.plates.some((plate) => plate.contestIds.some((contestId) => finishedContestIds.has(contestId)))) continue;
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
          finishes: plate.contestIds.flatMap((contestId) => {
            const finish = squadFinishes.get(contestId);
            return finish === undefined ? [] : [{ contestId, place: finish.place, tied: finish.tiedCount > 1, rankedEntryCount: finish.rankedEntryCount }];
          }),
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
   * season, read through the same services the league pages use, so the two can never disagree.
   */
  async getSquadYear(leagueId: string, squadId: string, year: number): Promise<SquadYearView> {
    const squad = await this.requireLeagueSquad(leagueId, squadId, 'history.squadYear.squadNotFound');
    const view = await this.readSquadYear(leagueId, squad, year);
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
    const [seasons, places, perpetualTrophies] = await Promise.all([
      this.deps.cups.listLeagueSeasons(leagueId),
      this.deps.finishes.findSquadPlaces(leagueId, squadId),
      this.getPerpetualTrophies(leagueId),
    ]);
    // Every year read at once, each as its own Championship tab and Cups page read it.
    const championships = await this.deps.championship.getAllYears(leagueId, seasons.map((season) => season.championshipYear));
    const cupsBySeason = new Map(seasons.map((season) => [season.championshipYear, season.cups]));
    const years = championships.map((championship) => squadYearFrom(squad, championship.year, championship, cupsBySeason.get(championship.year) ?? []));
    const trophies = years.flatMap(squadYearTrophies);
    this.deps.logger?.debug({ action: 'history.squadHistory', data: { leagueId, squadId, yearCount: years.length, trophyCount: trophies.length } }, 'Read a squad\'s history');
    return {
      squad,
      medals: medalsOf(places),
      trophies,
      years,
      plates: squadPlatesOf(perpetualTrophies, squad.id),
    };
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
   * Every active squad's year (#872 slice 4, the year in review), from one read of the year's
   * championship and cups, by squad name.
   */
  async getLeagueSquadYears(leagueId: string, year: number): Promise<SquadYearView[]> {
    const [squads, championship, cups] = await Promise.all([
      this.deps.squads.findByLeague(leagueId),
      this.deps.championship.getYear(leagueId, year),
      this.deps.cups.listSeasonCups(leagueId, year),
    ]);
    return [...squads]
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((squad) => squadYearFrom(squad, year, championship, cups));
  }

  /** One year of a squad, from the same championship and cup reads as the league pages. */
  private async readSquadYear(leagueId: string, squad: Squad, year: number): Promise<SquadYearView> {
    const [championship, cups] = await Promise.all([
      this.deps.championship.getYear(leagueId, year),
      this.deps.cups.listSeasonCups(leagueId, year),
    ]);
    return squadYearFrom(squad, year, championship, cups);
  }

  /**
   * The contests that went final in the last `RECENTLY_FINAL_DAYS` days (#1763, #3135), newest
   * first, whatever championship year each counts in: League Home's More contests. Each carries
   * `finishOf`'s finish, as a year's list does. The window is the API's, so the web neither keeps
   * it nor re-filters or re-sorts the answer.
   */
  async listRecentlyFinal(leagueId: string, finishOf: string | undefined): Promise<ContestResultView[]> {
    const finishedSince = new Date(this.deps.now().getTime() - RECENTLY_FINAL_DAYS * DAY_MS);
    // The years the recent finals count in: usually one, two around a year's close.
    const recent = await this.deps.finishes.findFinalContestsSince(leagueId, finishedSince);
    const years = [...new Set(recent.map((contest) => contest.championshipYear))];
    const lists = await Promise.all(years.map((year) => this.listYearContests(leagueId, year, { finishOf, finishedSince })));
    const views = lists.flat().sort(newestFinalFirst);
    this.deps.logger?.debug({ action: 'history.recentlyFinal', data: { leagueId, years, contestCount: views.length } }, 'Listed the recently final contests');
    return views;
  }

  /**
   * A team's newest `LATEST_PAST_CONTESTS` past contests (#1763, #3135), the ones it entered,
   * newest first, each with its finish: My team's Past contests. Early in a year they run back into
   * the year before, read only when the newest year holds too few. Says whether All would show more.
   */
  async listSquadLatestContests(leagueId: string, squadId: string): Promise<SquadLatestContestsView> {
    const years = await this.deps.contests.findFinishedYearsByLeague(leagueId);
    const newest = years.at(0);
    const previous = years.at(1);
    if (newest === undefined) {
      // No year to list, so no year's read checks the squad: check it here.
      const squad = await this.deps.squads.findById(squadId);
      if (squad === null || squad.leagueId !== leagueId) {
        this.deps.logger?.warn({ action: 'history.latestContests.squadNotFound', data: { leagueId, squadId } }, 'Latest past contests asked for a squad outside the league');
        throw new HistorySquadNotFoundError(`Squad ${squadId} is not in this league.`);
      }
      return { contests: [], hasMore: false };
    }
    const entered = { finishOf: squadId, enteredOnly: true };
    const latest = await this.listYearContests(leagueId, newest, entered);
    const withPrevious = latest.length < LATEST_PAST_CONTESTS && previous !== undefined
      ? [...latest, ...await this.listYearContests(leagueId, previous, entered)]
      : latest;
    return {
      contests: withPrevious.slice(0, LATEST_PAST_CONTESTS),
      hasMore: withPrevious.length > LATEST_PAST_CONTESTS || years.length > 1,
    };
  }

  /**
   * The contests that went final in a championship year, newest first. Unfiltered, every one,
   * counted or not. For a squad, only the counted contests it placed in (its Played count); with a
   * place, only those it finished in that place (its matrix cell). Each contest carries the finish
   * of `finishOf`, else of the filtered squad: any finish of `finishOf` in it, counted or not.
   * With `enteredOnly`, only the contests `finishOf`'s team entered.
   */
  async listYearContests(leagueId: string, year: number, filter: ContestResultFilter = {}): Promise<ContestResultView[]> {
    const { squadId, place } = filter;
    const finishOf = filter.finishOf ?? squadId;
    if (filter.enteredOnly === true && finishOf === undefined) {
      this.deps.logger?.warn({ action: 'history.contests.enteredOnlyWithoutSquad', data: { leagueId, year } }, 'Year contests asked for entered contests without a squad');
      throw new HistorySquadRequiredError('Entered contests need finishOf.');
    }
    if (squadId === undefined && place !== undefined) {
      this.deps.logger?.warn({ action: 'history.contests.squadRequired', data: { leagueId, year, place } }, 'Year contests asked for a place without a squad');
      throw new HistorySquadRequiredError('A place filter needs a squadId.');
    }
    if (squadId !== undefined) {
      const squad = await this.deps.squads.findById(squadId);
      if (squad === null || squad.leagueId !== leagueId) {
        this.deps.logger?.warn({ action: 'history.contests.squadNotFound', data: { leagueId, year, squadId } }, 'Year contests asked for a squad outside the league');
        throw new HistorySquadNotFoundError(`Squad ${squadId} is not in this league.`);
      }
    }

    const { finishedSince } = filter;
    // A contest settles once it is final, so a finish settled before `finishedSince` belongs to a
    // contest that went final before it too.
    const [finishes, league] = await Promise.all([
      this.deps.finishes.findByLeagueYear(leagueId, year, finishedSince),
      this.deps.leagues.findById(leagueId),
    ]);
    // The route has checked membership, so the league is there; the championship's own error if it is gone.
    if (league === null) throw new ChampionshipLeagueNotFoundError(`League ${leagueId} was not found.`);
    // The year's profiles (#2035): which contests count, and what a finish earns.
    const scoring = await this.deps.championship.scoringOf(league, year);
    const profiles = scoring.profilesOf(year);
    const counts = (contestId: string): boolean => countsInChampionship(profiles.championship, contestId, scoring.cupContestIds);
    const byContest = new Map<string, SettledContestSquadFinish[]>();
    for (const finish of finishes) {
      byContest.set(finish.contestId, [...(byContest.get(finish.contestId) ?? []), finish]);
    }
    // A squad's list is its counted finishes, as the matrix counts them.
    const squadRows = new Map(finishes
      .filter((finish) => finish.squadId === squadId && counts(finish.contestId) && (place === undefined || finish.place === place))
      .map((finish) => [finish.contestId, finish]));
    const [contests, squads] = await Promise.all([
      this.deps.finishes.findFinalContests(leagueId, { championshipYear: year, ...(finishedSince === undefined ? {} : { finishedSince }) }),
      this.deps.squads.findByLeague(leagueId, true),
    ]);
    const squadById = new Map(squads.map((squad) => [squad.id, squad]));
    if (finishOf !== undefined && !squadById.has(finishOf)) {
      this.deps.logger?.warn({ action: 'history.contests.finishSquadNotFound', data: { leagueId, year, finishOf } }, 'Year contests asked for the finish of a squad outside the league');
      throw new HistorySquadNotFoundError(`Squad ${finishOf} is not in this league.`);
    }
    // The filtered squad's finishes are its counted ones; another squad's are all of its own.
    const finishRows = filter.finishOf === undefined
      ? squadRows
      : new Map(finishes.filter((finish) => finish.squadId === finishOf).map((finish) => [finish.contestId, finish]));

    // Who entered each contest (#2022). A squares contest writes no finishes, so it lists with its
    // entry count and nothing more; its own page shows the winning boxes. `finishOf`'s team lists
    // every contest it entered, placed or not (its Past contests).
    const squaresIds = contests.filter((contest) => contest.contestType === ContestType.SQUARES).map((contest) => contest.id);
    const contestIds = contests.map((contest) => contest.id);
    const [entryCounts, entered] = await Promise.all([
      squaresIds.length === 0 ? new Map<string, number>() : this.deps.finishes.countContestEntries(squaresIds),
      finishOf === undefined || contestIds.length === 0 ? [] : this.deps.finishes.findEnteredContestIds(finishOf, contestIds),
    ]);
    const enteredByFinishOf = new Set(entered);

    const views = contests.flatMap((contest): ContestResultView[] => {
      if (squadId !== undefined && !squadRows.has(contest.id)) return [];
      if (filter.enteredOnly === true && !enteredByFinishOf.has(contest.id)) return [];
      if (contest.contestType === ContestType.SQUARES && contest.completedAt !== null) {
        return [{
          contestId: contest.id,
          name: contest.name,
          sportLeagueName: contest.sportLeagueName,
          contestType: contest.contestType,
          completedAt: contest.completedAt,
          rankedEntryCount: entryCounts.get(contest.id) ?? 0,
          count: ContestResultCount.NOT_IN_CHAMPIONSHIP,
          winners: [],
          squadFinish: null,
          squadEntered: enteredByFinishOf.has(contest.id),
        }];
      }
      const rows = byContest.get(contest.id) ?? [];
      const completedAt = contest.completedAt ?? rows.at(0)?.settledAt;
      if (completedAt === undefined || (finishedSince !== undefined && completedAt < finishedSince)) return [];
      const squadRow = finishRows.get(contest.id);
      return [{
        contestId: contest.id,
        name: contest.name,
        sportLeagueName: contest.sportLeagueName,
        contestType: contest.contestType,
        completedAt,
        rankedEntryCount: rows.at(0)?.rankedEntryCount ?? 0,
        count: resultCount(rows, counts(contest.id)),
        winners: rows
          .filter((row) => row.place === 1)
          .flatMap((row) => squadById.get(row.squadId) ?? [])
          .sort((left, right) => left.name.localeCompare(right.name)),
        squadFinish: squadRow === undefined ? null : { place: squadRow.place, tied: squadRow.tiedCount > 1, points: pointsOf(profiles.points, squadRow) },
        squadEntered: enteredByFinishOf.has(contest.id),
      }];
    }).sort(newestFinalFirst);
    this.deps.logger?.debug({ action: 'history.contests', data: { leagueId, year, squadId, place, contestCount: views.length } }, 'Listed a year\'s final contests');
    return views;
  }
}

/** Newest final first, then by name: every list of final contests. */
function newestFinalFirst(left: ContestResultView, right: ContestResultView): number {
  return right.completedAt.getTime() - left.completedAt.getTime() || left.name.localeCompare(right.name);
}

function resultCount(rows: readonly SettledContestSquadFinish[], counted: boolean): ContestResultCount {
  if (rows.length === 0) return ContestResultCount.NO_RESULT;
  return counted ? ContestResultCount.COUNTED : ContestResultCount.NOT_COUNTED;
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

/** A squad's rows of a year's championship and cups. */
function squadYearFrom(squad: Squad, year: number, championship: ChampionshipYearView, cups: readonly CupView[]): SquadYearView {
  const squadId = squad.id;
  const standing = championship.standings.find((row) => row.squad.id === squadId);
  const leaderPoints = championship.standings.at(0)?.points ?? 0;
  const squadCups = cups
    .filter((view) => view.isShown)
    .flatMap((view): SquadCupView[] => {
      const row = view.standings.find((candidate) => candidate.squad.id === squadId);
      return row === undefined ? [] : [{
        view,
        contestsCounted: view.contests.filter((contest) => contest.count === CupContestCount.COUNTED).length,
        standing: row,
      }];
    })
    .sort((left, right) => compareCupViews(left.view, right.view));
  return {
    squad,
    year,
    isOver: championship.isOver,
    championship: standing === undefined ? null : {
      cupName: championship.cupName,
      isOver: championship.isOver,
      standing,
      squadCount: championship.standings.length,
      pointsBehindLeader: leaderPoints - standing.points,
      contestsCounted: championship.contestsCounted,
      contestsToGo: championship.contestsToGo,
    },
    cups: squadCups,
  };
}

/** The trophies a squad took in a year: its championship podium once the year is over, then its crowned cups'. */
export function squadYearTrophies(year: SquadYearView): SquadTrophyView[] {
  const { championship } = year;
  const podium = championship !== null && championship.isOver
    ? trophyForPlace(championship.standing.position, championship.standing.points)
    : null;
  return [
    ...(podium === null || championship === null ? [] : [{ kind: TrophyKind.CHAMPIONSHIP, year: year.year, trophy: podium, cupName: championship.cupName }]),
    ...year.cups.flatMap((cup) => cup.standing.trophy === null ? [] : [{ kind: TrophyKind.CUP, year: year.year, trophy: cup.standing.trophy, cup: cup.view }]),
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
