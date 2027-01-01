/**
 * What a league's history looks like to the pages that show it, whichever reader it came from: a
 * closed year's saved rows (`ClosedHistoryReader`) or an open one's contests (`OpenHistoryReader`).
 */
import type { FinishedContest, TrophyRun } from '@poolmaster/shared/db';
import { type ContestResultCount, type ContestType, type ContestTypeDefinition, EnteredBy, type CupTrophy, type Medals, type PlanFeature, type RecordType, type Squad, type SummaryTile, type TrophyKind } from '@poolmaster/shared/domain';
import type { SquadChampionshipPlaceView, SquadChampionshipView } from '../championship/championship-views';
import type { CupIdentityView, CupPlaceView } from '../cups/cup-views';
import type { PerpetualPlate, PerpetualTrophy } from './perpetual-trophies';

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
  championship: SquadChampionshipPlaceView | null;
  cups: SquadCupView[];
}

/** A trophy on a squad's shelf: a championship finished on the podium in a year that is over, or a crowned cup's trophy. */
export type SquadTrophyView =
  | { kind: typeof TrophyKind.CHAMPIONSHIP; year: number; trophy: CupTrophy; cupName: string }
  | { kind: typeof TrophyKind.CUP; year: number; trophy: CupTrophy; cup: CupIdentityView };

/** A squad's year for its Team history page (#4122): a locked section holds nothing, and names the feature the league lacks. */
export interface SquadYearHistoryView {
  squad: Squad;
  year: number;
  isOver: boolean;
  championship: { lockedBy: PlanFeature | null; place: SquadChampionshipView | null };
  cups: { lockedBy: PlanFeature | null; places: SquadCupView[] };
  /** The counted contests it placed in; without the championship, every final contest it entered. */
  contests: { areCounted: boolean; results: ContestResultView[] };
}

/** One record a squad holds, with each time it set the best value, newest year first. */
export interface HeldRecordView {
  type: RecordType;
  value: number;
  holdings: Pick<RecordHolderView, 'year' | 'contest'>[];
}

/** A squad's history over every year of the league, for its All time page (#4122), locked as `SquadYearHistoryView`. */
export interface SquadAllTimeHistoryView {
  squad: Squad;
  trophyCase: {
    lockedBy: PlanFeature | null;
    /** Its medals over every contest it placed in, counted or not: "All contests" (#2022); null when locked. */
    medals: Medals | null;
    /** Newest first; within a year the championship first, then cups by sports league. */
    trophies: SquadTrophyView[];
    /** The perpetual trophy plates its name is on (#3140): newest Season first, then in trophy order. */
    plates: SquadPlateView[];
  };
  recurringContests: { lockedBy: PlanFeature | null; sportLeagues: RecurringSportLeagueView[] };
  records: { lockedBy: PlanFeature | null; held: HeldRecordView[] };
  /** The years it placed in, newest first, each without the rows the league's plan hides. */
  years: { lockedBy: PlanFeature | null; placed: SquadYearView[] };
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
export interface PerpetualPlateView extends Pick<PerpetualPlate<TrophyRun>, 'seasonId' | 'seasonName' | 'year'> {
  /** In name order. */
  winners: Squad[];
}

/** One plate a squad's name is on, with the trophy it is on (#3140). */
export interface SquadPlateView {
  trophy: Omit<PerpetualTrophyView, 'plates'>;
  plate: PerpetualPlateView;
}

/** One perpetual trophy (#874, #2024): a contest setup the league runs Season after Season, with a plate per Season. */
export interface PerpetualTrophyView extends Omit<PerpetualTrophy<TrophyRun>, 'plates'> {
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

/** A team's newest past contests, and whether All would show more. */
export interface SquadLatestContestsView {
  contests: ContestResultView[];
  /** Whether All would show more: a contest past these, or another year. */
  hasMore: boolean;
}

/** A final contest as a list that names no winner shows it. */
export function finishedContestView({ entryCount, rankedEntryCount, typeDefinition, ...contest }: FinishedContest): FinishedContestView {
  return { ...contest, rankedEntryCount: entriesShown(typeDefinition, entryCount, rankedEntryCount) };
}

/** The entries a list shows of a final contest: the ranked ones, or for a contest entered by holding a box, which ranks none, every entry in it. */
export function entriesShown({ enteredBy }: Pick<ContestTypeDefinition, 'enteredBy'>, entryCount: number, rankedEntryCount: number): number {
  return enteredBy === EnteredBy.HOLDING_A_BOX ? entryCount : rankedEntryCount;
}

/** The squads of the ids, in name order. */
export function namedSquads(squadIds: readonly string[], squadById: ReadonlyMap<string, Squad>): Squad[] {
  return byName(squadIds.flatMap((squadId) => squadById.get(squadId) ?? []));
}

/** The squads in name order. */
export function byName(squads: readonly Squad[]): Squad[] {
  return [...squads].sort((left, right) => left.name.localeCompare(right.name));
}
