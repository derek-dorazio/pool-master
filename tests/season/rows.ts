/**
 * What the suite's rows play (test code): each feed league's contest types, by the league's URL
 * segment, and the row file that plays them. `coverage.season.ts` reads this against what the
 * reference data offers, and fails on any offered type that is neither here nor in `PENDING`. A
 * row's change to what it plays changes this list in the same PR.
 */
import type { ContestConfigTemplateListResponse } from '@poolmaster/contract/sdk';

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
  { league: 'world-cup', contestType: 'PICK_EM', row: 'world-cup-set.season.ts' },
  { league: 'world-cup', contestType: 'RANDOM_DRAW', row: 'world-cup-set.season.ts' },
  { league: 'world-cup', contestType: 'BRACKET', row: 'playoff-pools-world-cup.season.ts' },
  { league: 'world-cup', contestType: 'SURVIVOR', row: 'playoff-pools-world-cup.season.ts' },
  { league: 'epl', contestType: 'SURVIVOR', row: 'soccer.season.ts' },
  { league: 'mls', contestType: 'PICK_EM', row: 'soccer.season.ts' },
  { league: 'mls', contestType: 'SURVIVOR', row: 'soccer.season.ts' },
  { league: 'mls', contestType: 'BRACKET', row: 'playoff-pools-knockouts.season.ts' },
  { league: 'mls', contestType: 'TIERED', row: 'played-set.season.ts' },
  { league: 'mls', contestType: 'BUDGET_PICK', row: 'played-set.season.ts' },
  { league: 'mls', contestType: 'RANDOM_DRAW', row: 'played-set.season.ts' },
  { league: 'ncaamf', contestType: 'PICK_EM', row: 'college-football.season.ts' },
  { league: 'ncaamf', contestType: 'BRACKET', row: 'cfp-playoff.season.ts' },
  { league: 'ncaamf', contestType: 'SURVIVOR', row: 'cfp-playoff.season.ts' },
  { league: 'ncaamf', contestType: 'TIERED', row: 'cfp-playoff.season.ts' },
  { league: 'ncaamf', contestType: 'BUDGET_PICK', row: 'cfp-playoff.season.ts' },
  { league: 'ncaamf', contestType: 'RANDOM_DRAW', row: 'cfp-playoff.season.ts' },
  { league: 'ncaamf', contestType: 'SQUARES', row: 'cfp-playoff.season.ts' },
  { league: 'ncaamf', contestType: 'CLUTCH_CARD', row: 'cfp-playoff.season.ts' },
  { league: 'wnba', contestType: 'BRACKET', row: 'wnba-playoffs.season.ts' },
  { league: 'wnba', contestType: 'SURVIVOR', row: 'wnba-playoffs.season.ts' },
  { league: 'wnba', contestType: 'RANDOM_DRAW', row: 'wnba-playoffs.season.ts' },
  { league: 'wnba', contestType: 'CLUTCH_CARD', row: 'wnba-playoffs.season.ts' },
  { league: 'nhl', contestType: 'BRACKET', row: 'nhl-playoffs.season.ts' },
  { league: 'nhl', contestType: 'SURVIVOR', row: 'nhl-playoffs.season.ts' },
  { league: 'nhl', contestType: 'RANDOM_DRAW', row: 'nhl-playoffs.season.ts' },
  { league: 'nhl', contestType: 'TIERED', row: 'nhl-playoffs.season.ts' },
  { league: 'nhl', contestType: 'BUDGET_PICK', row: 'nhl-playoffs.season.ts' },
  { league: 'nhl', contestType: 'CLUTCH_CARD', row: 'nhl-playoffs.season.ts' },
  { league: 'mlb', contestType: 'BRACKET', row: 'mlb-playoffs.season.ts' },
  { league: 'mlb', contestType: 'SURVIVOR', row: 'mlb-playoffs.season.ts' },
  { league: 'mlb', contestType: 'RANDOM_DRAW', row: 'mlb-playoffs.season.ts' },
  { league: 'mlb', contestType: 'TIERED', row: 'mlb-playoffs.season.ts' },
  { league: 'mlb', contestType: 'BUDGET_PICK', row: 'mlb-playoffs.season.ts' },
  { league: 'mlb', contestType: 'CLUTCH_CARD', row: 'mlb-playoffs.season.ts' },
  { league: 'nba', contestType: 'BRACKET', row: 'nba-playoffs.season.ts' },
  { league: 'nba', contestType: 'SURVIVOR', row: 'nba-playoffs.season.ts' },
  { league: 'nba', contestType: 'RANDOM_DRAW', row: 'nba-playoffs.season.ts' },
  { league: 'nba', contestType: 'TIERED', row: 'nba-playoffs.season.ts' },
  { league: 'nba', contestType: 'BUDGET_PICK', row: 'nba-playoffs.season.ts' },
  { league: 'nba', contestType: 'CLUTCH_CARD', row: 'nba-playoffs.season.ts' },
  { league: 'ncaamb', contestType: 'BRACKET', row: 'ncaa-men-tournament.season.ts' },
  { league: 'ncaamb', contestType: 'SURVIVOR', row: 'ncaa-men-tournament.season.ts' },
  { league: 'ncaamb', contestType: 'RANDOM_DRAW', row: 'ncaa-men-tournament.season.ts' },
  { league: 'ncaamb', contestType: 'TIERED', row: 'ncaa-men-tournament.season.ts' },
  { league: 'ncaamb', contestType: 'BUDGET_PICK', row: 'ncaa-men-tournament.season.ts' },
  { league: 'ncaamb', contestType: 'SQUARES', row: 'ncaa-men-tournament.season.ts' },
  { league: 'ncaamb', contestType: 'CLUTCH_CARD', row: 'ncaa-men-tournament.season.ts' },
  { league: 'ncaawb', contestType: 'BRACKET', row: 'ncaa-women-tournament.season.ts' },
  { league: 'ncaawb', contestType: 'SURVIVOR', row: 'ncaa-women-tournament.season.ts' },
  { league: 'ncaawb', contestType: 'RANDOM_DRAW', row: 'ncaa-women-tournament.season.ts' },
  { league: 'ncaawb', contestType: 'TIERED', row: 'ncaa-women-tournament.season.ts' },
  { league: 'ncaawb', contestType: 'BUDGET_PICK', row: 'ncaa-women-tournament.season.ts' },
  { league: 'ncaawb', contestType: 'SQUARES', row: 'ncaa-women-tournament.season.ts' },
  { league: 'ncaawb', contestType: 'CLUTCH_CARD', row: 'ncaa-women-tournament.season.ts' },
];

/** A contest type on offer that no row can play yet, held by an open ticket outside the suite. */
export interface PendingSetup {
  league: string;
  contestType: CoveredSetup['contestType'];
  /** The number of the open GitHub issue that blocks it: once that issue closes, the guard fails until a row plays it or the entry comes off. */
  ticket: number;
}

/**
 * The offered contest types no row plays yet, each blocked by an open ticket: the only exceptions
 * the coverage guard allows, and only while the ticket is open. The guard fails on an entry here
 * whose ticket is closed (or is not an issue), that a row now covers, or that is no longer
 * offered, so the list only shrinks.
 */
export const PENDING: readonly PendingSetup[] = [
  // The World Cup's whole-tournament tiered and budget contests come with their Season-team
  // valuation (#3075); its Clutch Card with a soccer roster read and box scores (#3878).
  ...(['TIERED', 'BUDGET_PICK'] as const).map((contestType) => ({ league: 'world-cup', contestType, ticket: 3075 })),
  { league: 'world-cup', contestType: 'CLUTCH_CARD', ticket: 3878 },
  // MLS's Clutch Cards on its conference finals and MLS Cup need box scores its test data set
  // does not have yet (#3878).
  { league: 'mls', contestType: 'CLUTCH_CARD', ticket: 3878 },
];
