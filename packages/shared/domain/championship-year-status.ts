/**
 * The declared moves of a championship year's and a cup's status (#3160). A year is OPEN until the
 * hourly check begins to close it, CLOSING while its leagues' year ends run, then SETTLED (#4017); a
 * cup is OPEN until it is crowned; neither is reopened. Each moves only in its repository adapter.
 */
import { ChampionshipYearStatus, CupStatus } from '@poolmaster/contract';
import type { AnyStatusMove, StatusMove, StatusMoves } from './status-moves';

export const CHAMPIONSHIP_YEAR_STATUS_MOVES = {
  [ChampionshipYearStatus.OPEN]: [ChampionshipYearStatus.CLOSING],
  [ChampionshipYearStatus.CLOSING]: [ChampionshipYearStatus.SETTLED],
  [ChampionshipYearStatus.SETTLED]: [],
} as const satisfies StatusMoves<ChampionshipYearStatus>;

/** The status a championship year is created in. */
export const CHAMPIONSHIP_YEAR_INITIAL_STATUS = ChampionshipYearStatus.OPEN;

/** Whether each status freezes its year: a new status does not compile without its answer. */
const FROZEN: Readonly<Record<ChampionshipYearStatus, boolean>> = {
  [ChampionshipYearStatus.OPEN]: false,
  [ChampionshipYearStatus.CLOSING]: true,
  [ChampionshipYearStatus.SETTLED]: true,
};

/**
 * The statuses in which a championship year takes no change (#4017): from CLOSING on, when the
 * leagues' year ends are copying its results into their closed years. The one answer of "is this
 * year frozen", for every league alike, as a read filters rows by it: for a Season, a Season slot
 * or an event `ChampionshipYearRepository.isFrozen`, and for a list of them `FrozenPlaces`.
 * Don't use for: whether one league has closed its year (`LeagueChampionshipYearRepository.isClosed`).
 */
export const FROZEN_CHAMPIONSHIP_YEAR_STATUSES: readonly ChampionshipYearStatus[] = Object.values(ChampionshipYearStatus).filter((status) => FROZEN[status]);

/** A declared move of a championship year's status: into `To`, or any declared move. */
export type ChampionshipYearStatusMove<To extends ChampionshipYearStatus = ChampionshipYearStatus> = To extends ChampionshipYearStatus
  ? ([To] extends [AnyStatusMove<typeof CHAMPIONSHIP_YEAR_STATUS_MOVES>['to']] ? StatusMove<typeof CHAMPIONSHIP_YEAR_STATUS_MOVES, To> : never)
  : never;

export const CUP_STATUS_MOVES = {
  [CupStatus.OPEN]: [CupStatus.CROWNED],
  [CupStatus.CROWNED]: [],
} as const satisfies StatusMoves<CupStatus>;

/** The status a cup is created in. */
export const CUP_INITIAL_STATUS = CupStatus.OPEN;

/** A declared move of a cup's status: into `To`, or any declared move. */
export type CupStatusMove<To extends CupStatus = CupStatus> = To extends CupStatus
  ? ([To] extends [AnyStatusMove<typeof CUP_STATUS_MOVES>['to']] ? StatusMove<typeof CUP_STATUS_MOVES, To> : never)
  : never;
