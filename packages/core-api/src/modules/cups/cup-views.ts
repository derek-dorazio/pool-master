/**
 * What a sports league cup looks like to the pages that show it, whichever reader it came from: a
 * crowned one's saved rows (`CrownedCupHistory`) or an open one's contests (`OpenCupReader`).
 */
import type { CrownedCup, OpenCupContest } from '@poolmaster/shared/db';
import type { ContestType, Cup, CupContestCount, CupStatus, CupTrophy, EventNameFields, PodiumStanding, Squad, SquadContestFinish } from '@poolmaster/shared/domain';

export class CupNotFoundError extends Error {
  readonly code = 'CUP_NOT_FOUND';

  constructor(message: string) {
    super(message);
    this.name = 'CupNotFoundError';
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
export interface CupStandingView extends CupPlaceView, PodiumStanding {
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
  contestType: ContestType;
  firstEventStartsAt: Date;
  /** When it went final; null before, and for one completed before the time was kept. */
  completedAt: Date | null;
  count: CupContestCount;
  /** The squads that won it, several on a tie; empty unless it counted. */
  winners: Squad[];
}

/** The contest that will count next in an open cup, a live one before one still open. */
export type CupNextContestView = Pick<CupContestView, 'id' | 'name' | 'count' | 'firstEventStartsAt'>;

/** When an open cup is expected to crown: the end of the last slot it covers. */
export interface CupExpectedCrowning {
  at: Date;
  /** The day that slot is played until, when its end states a day alone: shown as that day in every time zone; null when it states a time. */
  lastDay: string | null;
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
  /** The contest that will count next; null when none is waiting, and once crowned. */
  nextContestToCount: CupNextContestView | null;
  /** Whether screens show it: once a contest has counted in it (#2036). */
  isShown: boolean;
  /** Whether its season is behind it: crowned, or every slot it covers finished and every contest it counts final. */
  isOver: boolean;
  /** When it is expected to crown; null once crowned, and while a covered slot's end is unknown. */
  expectedCrowning: CupExpectedCrowning | null;
  /** Crowned within the last few days (`isCupRecentlyCrowned`): screens say who won it. */
  isRecentlyCrowned: boolean;
  /** Whether its standings can be projected now (`CupService.getProjection`): it is open and a contest it counts is live. */
  isProjectionOffered: boolean;
}

/** A cup in its season's list, which knows the sports league's other cups. */
export interface SeasonCupView extends CupView {
  /** Whether it is the cup to open when only its sports league is named; one of each sports league's cups is. */
  isSportLeagueDefault: boolean;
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
  /** When it was worked out. */
  asOf: Date;
  /** The live contests the projection counts. */
  contests: OpenCupContest[];
  standings: CupProjectedStandingView[];
}

/** The squads in name order: who won or leads a cup. */
export function byName(squads: readonly Squad[]): Squad[] {
  return [...squads].sort((left, right) => left.name.localeCompare(right.name));
}

