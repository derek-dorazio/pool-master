/**
 * The declared moves of a championship year's and a cup's status (#3160). A year is OPEN until
 * the daily check settles it, and a cup is OPEN until its commissioner crowns it; neither is
 * reopened. Each moves only in its repository adapter.
 */
import { ChampionshipYearStatus, CupStatus } from '@poolmaster/contract';
import type { AnyStatusMove, StatusMove, StatusMoves } from './status-moves';

export const CHAMPIONSHIP_YEAR_STATUS_MOVES = {
  [ChampionshipYearStatus.OPEN]: [ChampionshipYearStatus.SETTLED],
  [ChampionshipYearStatus.SETTLED]: [],
} as const satisfies StatusMoves<ChampionshipYearStatus>;

/** The status a championship year is created in. */
export const CHAMPIONSHIP_YEAR_INITIAL_STATUS = ChampionshipYearStatus.OPEN;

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
