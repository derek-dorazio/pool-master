/**
 * What the suite's rows play (test code): each feed league's contest types, by the league's URL
 * segment, and the row file that plays them. `coverage.season.ts` reads this against what the
 * reference data offers. A row's change to what it plays changes this list in the same PR.
 */
import type { ContestConfigTemplateListResponse } from '@poolmaster/shared/generated/hey-api';

export interface CoveredSetup {
  league: string;
  contestType: ContestConfigTemplateListResponse['templates'][number]['contestType'];
  /** The row's file in this folder: the guard checks it is there. */
  row: string;
}

export const COVERED: readonly CoveredSetup[] = [
  { league: 'nfl', contestType: 'PICK_EM', row: 'season.season.ts' },
  { league: 'nfl', contestType: 'SURVIVOR', row: 'season.season.ts' },
  { league: 'nfl', contestType: 'BRACKET', row: 'playoffs.season.ts' },
  { league: 'nfl', contestType: 'TIERED', row: 'playoffs.season.ts' },
  { league: 'nfl', contestType: 'BUDGET_PICK', row: 'playoffs.season.ts' },
  { league: 'nfl', contestType: 'RANDOM_DRAW', row: 'playoffs.season.ts' },
  { league: 'nfl', contestType: 'SQUARES', row: 'playoffs.season.ts' },
  { league: 'nfl', contestType: 'CLUTCH_CARD', row: 'playoffs.season.ts' },
  { league: 'f1', contestType: 'TIERED', row: 'race.season.ts' },
  { league: 'f1', contestType: 'BUDGET_PICK', row: 'race.season.ts' },
  { league: 'f1', contestType: 'RANDOM_DRAW', row: 'race.season.ts' },
  { league: 'pga', contestType: 'TIERED', row: 'golf.season.ts' },
  { league: 'pga', contestType: 'BUDGET_PICK', row: 'golf.season.ts' },
  { league: 'pga', contestType: 'RANDOM_DRAW', row: 'golf.season.ts' },
  { league: 'epl', contestType: 'PICK_EM', row: 'soccer.season.ts' },
  { league: 'epl', contestType: 'SURVIVOR', row: 'soccer.season.ts' },
  { league: 'ncaamf', contestType: 'PICK_EM', row: 'college-football.season.ts' },
  { league: 'wnba', contestType: 'BRACKET', row: 'series-playoffs.season.ts' },
  { league: 'wnba', contestType: 'SURVIVOR', row: 'series-playoffs.season.ts' },
  { league: 'wnba', contestType: 'RANDOM_DRAW', row: 'series-playoffs.season.ts' },
  { league: 'nhl', contestType: 'BRACKET', row: 'series-playoffs.season.ts' },
  { league: 'nhl', contestType: 'SURVIVOR', row: 'series-playoffs.season.ts' },
  { league: 'nhl', contestType: 'RANDOM_DRAW', row: 'series-playoffs.season.ts' },
  { league: 'mlb', contestType: 'BRACKET', row: 'series-playoffs.season.ts' },
  { league: 'mlb', contestType: 'SURVIVOR', row: 'series-playoffs.season.ts' },
  { league: 'mlb', contestType: 'RANDOM_DRAW', row: 'series-playoffs.season.ts' },
  { league: 'nba', contestType: 'BRACKET', row: 'series-playoffs.season.ts' },
  { league: 'nba', contestType: 'SURVIVOR', row: 'series-playoffs.season.ts' },
  { league: 'nba', contestType: 'RANDOM_DRAW', row: 'series-playoffs.season.ts' },
];
