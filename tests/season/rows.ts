/**
 * What the suite's rows play (test code, #3864): the setups each row file creates contests from,
 * each by its sport league's URL segment and its template key, and the setups no row can play yet.
 * The harness holds each row to its list as it plays (`declared-setups.ts`): a contest made from a
 * setup its file does not list fails there, and a listed setup the file never made fails after it.
 * `coverage.season.ts` reads this list, and nothing else, for what the suite plays. A row's change
 * to what it plays changes this list in the same PR.
 */
import type { ProviderSyncFindingListResponse } from '@poolmaster/contract/sdk';

type FindingKind = ProviderSyncFindingListResponse['findings'][number]['kind'];

/** A setup a row plays: its sport league's URL segment and the template key. */
export interface PlayedSetup {
  league: string;
  templateKey: string;
}

/**
 * A committed set a row plays to its last due moment through `playCommittedSet`, by its folder
 * under `packages/test-data-documents/sets`. At the end of the play no finding of its league is
 * open, unless `leavesOpen` names the one kind the real data leaves open, and why.
 */
export interface PlayedSet {
  folder: string;
  leavesOpen?: { kind: FindingKind; why: string };
}

/** What a row file plays: the setups it creates contests from, and the sets it plays to their end. */
export interface RowPlays {
  setups: readonly PlayedSetup[];
  sets?: readonly PlayedSet[];
}

export const ROWS: Readonly<Record<string, RowPlays>> = {
  'basketball-playoff-sets.season.ts': {
    setups: [
      { league: 'nba', templateKey: 'nba-budget-pick-3' },
      { league: 'nba', templateKey: 'nba-random-draw-straight-up' },
      { league: 'nba', templateKey: 'nba-tiered-pick-3' },
    ],
    sets: [
      { folder: 'basketball-2026-nba-playoffs/nba' },
      { folder: 'basketball-2026-wnba-playoffs/wnba' },
    ],
  },
  'bowl-games-set.season.ts': {
    setups: [
      { league: 'ncaamf', templateKey: 'bowls-pick-em-straight-up' },
      { league: 'ncaamf', templateKey: 'bowls-random-draw-straight-up' },
      { league: 'ncaamf', templateKey: 'bowls-squares' },
    ],
    sets: [
      { folder: 'american-football-2025-ncaa-bowls/ncaamf' },
    ],
  },
  'box-score-sets.season.ts': {
    setups: [
      { league: 'mlb', templateKey: 'mlb-budget-pick-3' },
      { league: 'mlb', templateKey: 'mlb-random-draw-straight-up' },
      { league: 'mlb', templateKey: 'mlb-tiered-pick-3' },
      { league: 'nhl', templateKey: 'nhl-budget-pick-3' },
      { league: 'nhl', templateKey: 'nhl-random-draw-straight-up' },
      { league: 'nhl', templateKey: 'nhl-tiered-pick-3' },
    ],
    sets: [
      { folder: 'baseball-2026-mlb-postseason/mlb' },
      { folder: 'hockey-2026-nhl-playoffs/nhl' },
    ],
  },
  'cfp-playoff-set.season.ts': {
    setups: [
      { league: 'ncaamf', templateKey: 'cfp-tiered-pick-3' },
    ],
    sets: [
      { folder: 'american-football-2025-cfp/ncaamf' },
    ],
  },
  'cfp-playoff.season.ts': {
    setups: [
      { league: 'ncaamf', templateKey: 'cfp-bracket-straight-up' },
      { league: 'ncaamf', templateKey: 'cfp-budget-pick-3' },
      { league: 'ncaamf', templateKey: 'cfp-pick-em-straight-up' },
      { league: 'ncaamf', templateKey: 'cfp-playoff-survivor' },
      { league: 'ncaamf', templateKey: 'cfp-random-draw-straight-up' },
      { league: 'ncaamf', templateKey: 'cfp-squares' },
      { league: 'ncaamf', templateKey: 'cfp-tiered-pick-3' },
      { league: 'ncaamf', templateKey: 'ncaamf-clutch-card-championship' },
      { league: 'ncaamf', templateKey: 'ncaamf-clutch-card-playoff' },
      { league: 'ncaamf', templateKey: 'ncaamf-clutch-card-semifinals' },
    ],
  },
  'college-football.season.ts': {
    setups: [
      { league: 'ncaamf', templateKey: 'bowls-pick-em-straight-up' },
      { league: 'ncaamf', templateKey: 'conference-championships-pick-em-straight-up' },
      { league: 'ncaamf', templateKey: 'conference-championships-squares' },
    ],
  },
  'college-football-week-set.season.ts': {
    setups: [
      { league: 'ncaamf', templateKey: 'ncaamf-pick-em-straight-up' },
    ],
    sets: [
      { folder: 'american-football-2025-ncaaf-week-6/ncaamf' },
    ],
  },
  'college-football-weeks.season.ts': {
    setups: [
      { league: 'ncaamf', templateKey: 'ncaamf-pick-em-confidence' },
      { league: 'ncaamf', templateKey: 'ncaamf-pick-em-straight-up' },
      { league: 'ncaamf', templateKey: 'ncaamf-survivor' },
    ],
  },
  'conference-tournaments.season.ts': {
    setups: [
      { league: 'ncaamb', templateKey: 'acc-tournament-bracket-doubling' },
      { league: 'ncaamb', templateKey: 'big-12-tournament-bracket-straight-up' },
    ],
  },
  'cross-sport.season.ts': {
    setups: [
      { league: 'nfl', templateKey: 'nfl-pick-em-straight-up' },
      { league: 'pga', templateKey: 'golf-tiered-pick-6-all-count' },
    ],
  },
  'document-sets.season.ts': {
    setups: [
      { league: 'pga', templateKey: 'golf-budget-pick-6-all-count' },
      { league: 'pga', templateKey: 'golf-random-draw-1' },
    ],
  },
  'fed-draw-pools.season.ts': {
    setups: [
      { league: 'ucl', templateKey: 'champions-league-knockout-survivor' },
      { league: 'ucl', templateKey: 'champions-league-random-draw-straight-up' },
    ],
    sets: [
      { folder: 'soccer-2026-uefa-champions-league/ucl' },
    ],
  },
  'golf.season.ts': {
    setups: [
      { league: 'pga', templateKey: 'golf-budget-pick-6-best-4' },
      { league: 'pga', templateKey: 'golf-random-draw-3-best-2' },
      { league: 'pga', templateKey: 'golf-tiered-pick-6-all-count' },
    ],
  },
  'knockout-offerings.season.ts': {
    setups: [
      { league: 'nba', templateKey: 'nba-bracket-doubling-upset-bonus' },
      { league: 'pwhl', templateKey: 'pwhl-playoff-survivor' },
      { league: 'pwhl', templateKey: 'pwhl-random-draw-doubling-upset-bonus' },
    ],
  },
  'loaded-documents.season.ts': {
    setups: [
      { league: 'lpga', templateKey: 'golf-tiered-pick-6-all-count' },
    ],
  },
  'mlb-playoffs.season.ts': {
    setups: [
      { league: 'mlb', templateKey: 'mlb-bracket-straight-up' },
      { league: 'mlb', templateKey: 'mlb-budget-pick-3' },
      { league: 'mlb', templateKey: 'mlb-clutch-card-lcs' },
      { league: 'mlb', templateKey: 'mlb-clutch-card-world-series' },
      { league: 'mlb', templateKey: 'mlb-playoff-survivor' },
      { league: 'mlb', templateKey: 'mlb-random-draw-straight-up' },
      { league: 'mlb', templateKey: 'mlb-tiered-pick-3' },
    ],
  },
  'nba-playoffs.season.ts': {
    setups: [
      { league: 'nba', templateKey: 'nba-bracket-straight-up' },
      { league: 'nba', templateKey: 'nba-budget-pick-3' },
      { league: 'nba', templateKey: 'nba-clutch-card-conference-finals' },
      { league: 'nba', templateKey: 'nba-clutch-card-finals' },
      { league: 'nba', templateKey: 'nba-playoff-survivor' },
      { league: 'nba', templateKey: 'nba-random-draw-straight-up' },
      { league: 'nba', templateKey: 'nba-tiered-pick-3' },
    ],
  },
  'ncaa-men-tournament.season.ts': {
    setups: [
      { league: 'ncaamb', templateKey: 'ncaa-men-bracket-straight-up' },
      { league: 'ncaamb', templateKey: 'ncaa-men-budget-pick-4' },
      { league: 'ncaamb', templateKey: 'ncaa-men-playoff-survivor' },
      { league: 'ncaamb', templateKey: 'ncaa-men-random-draw-straight-up' },
      { league: 'ncaamb', templateKey: 'ncaa-men-squares' },
      { league: 'ncaamb', templateKey: 'ncaa-men-tiered-pick-4' },
      { league: 'ncaamb', templateKey: 'ncaamb-clutch-card-championship' },
      { league: 'ncaamb', templateKey: 'ncaamb-clutch-card-semifinals' },
      { league: 'ncaamb', templateKey: 'ncaamb-clutch-card-tournament' },
    ],
  },
  'ncaa-tournament-sets.season.ts': {
    setups: [],
    sets: [
      { folder: 'basketball-2026-ncaa-tournaments/ncaamb' },
      { folder: 'basketball-2026-ncaa-tournaments/ncaawb' },
    ],
  },
  'ncaa-women-tournament.season.ts': {
    setups: [
      { league: 'ncaawb', templateKey: 'ncaa-women-bracket-straight-up' },
      { league: 'ncaawb', templateKey: 'ncaa-women-budget-pick-4' },
      { league: 'ncaawb', templateKey: 'ncaa-women-playoff-survivor' },
      { league: 'ncaawb', templateKey: 'ncaa-women-random-draw-straight-up' },
      { league: 'ncaawb', templateKey: 'ncaa-women-squares' },
      { league: 'ncaawb', templateKey: 'ncaa-women-tiered-pick-4' },
      { league: 'ncaawb', templateKey: 'ncaawb-clutch-card-championship' },
      { league: 'ncaawb', templateKey: 'ncaawb-clutch-card-semifinals' },
    ],
  },
  'nfl-playoffs-set.season.ts': {
    setups: [
      { league: 'nfl', templateKey: 'nfl-budget-pick-3' },
      { league: 'nfl', templateKey: 'nfl-clutch-card-playoffs' },
      { league: 'nfl', templateKey: 'nfl-random-draw-straight-up' },
      { league: 'nfl', templateKey: 'nfl-tiered-pick-3' },
    ],
  },
  'nhl-playoffs.season.ts': {
    setups: [
      { league: 'nhl', templateKey: 'nhl-bracket-straight-up' },
      { league: 'nhl', templateKey: 'nhl-budget-pick-3' },
      { league: 'nhl', templateKey: 'nhl-clutch-card-conference-finals' },
      { league: 'nhl', templateKey: 'nhl-clutch-card-stanley-cup-final' },
      { league: 'nhl', templateKey: 'nhl-playoff-survivor' },
      { league: 'nhl', templateKey: 'nhl-random-draw-straight-up' },
      { league: 'nhl', templateKey: 'nhl-tiered-pick-3' },
    ],
  },
  'played-set.season.ts': {
    setups: [
      { league: 'mls', templateKey: 'mls-budget-pick-3' },
      { league: 'mls', templateKey: 'mls-random-draw-straight-up' },
      { league: 'mls', templateKey: 'mls-tiered-pick-3' },
    ],
    sets: [
      { folder: 'basketball-2026-nba-playoffs/nba' },
      { folder: 'soccer-2025-mls/mls' },
    ],
  },
  'playoff-pools-college-basketball.season.ts': {
    setups: [
      { league: 'ncaamb', templateKey: 'ncaa-men-bracket-doubling-upset-bonus' },
      { league: 'ncaamb', templateKey: 'ncaa-men-playoff-survivor' },
    ],
    sets: [
      { folder: 'basketball-2026-ncaa-tournaments/ncaamb' },
    ],
  },
  'playoff-pools-college-hockey.season.ts': {
    setups: [
      { league: 'ncaamh', templateKey: 'ncaa-men-hockey-bracket-doubling-upset-bonus' },
      { league: 'ncaamh', templateKey: 'ncaa-men-hockey-playoff-survivor' },
      { league: 'ncaawh', templateKey: 'ncaa-women-hockey-bracket-doubling-upset-bonus' },
      { league: 'ncaawh', templateKey: 'ncaa-women-hockey-playoff-survivor' },
    ],
    sets: [
      { folder: 'hockey-2026-ncaa-tournaments/ncaamh' },
      { folder: 'hockey-2026-ncaa-tournaments/ncaawh' },
    ],
  },
  'playoff-pools-knockouts.season.ts': {
    setups: [
      { league: 'mls', templateKey: 'mls-bracket-doubling-upset-bonus' },
      { league: 'mls', templateKey: 'mls-knockout-survivor' },
      { league: 'ncaamf', templateKey: 'cfp-bracket-doubling-upset-bonus' },
      { league: 'ncaamf', templateKey: 'cfp-playoff-survivor' },
      { league: 'nfl', templateKey: 'nfl-bracket-doubling-upset-bonus' },
      { league: 'nfl', templateKey: 'nfl-playoff-survivor' },
      { league: 'nfl', templateKey: 'nfl-random-draw-doubling-upset-bonus' },
      { league: 'nwsl', templateKey: 'nwsl-bracket-doubling-upset-bonus' },
      { league: 'nwsl', templateKey: 'nwsl-knockout-survivor' },
    ],
    sets: [
      { folder: 'american-football-2025-cfp/ncaamf' },
      { folder: 'american-football-2026-nfl-playoffs/nfl' },
      { folder: 'soccer-2025-nwsl-playoffs/nwsl' },
    ],
  },
  'playoff-pools-nba-nhl.season.ts': {
    setups: [
      { league: 'nba', templateKey: 'nba-bracket-doubling-upset-bonus' },
      { league: 'nba', templateKey: 'nba-playoff-survivor' },
      { league: 'nhl', templateKey: 'nhl-bracket-doubling-upset-bonus' },
      { league: 'nhl', templateKey: 'nhl-playoff-survivor' },
    ],
    sets: [
      { folder: 'basketball-2026-nba-playoffs/nba' },
      { folder: 'hockey-2026-nhl-playoffs/nhl' },
    ],
  },
  'playoff-pools-series.season.ts': {
    setups: [
      { league: 'mlb', templateKey: 'mlb-bracket-doubling-upset-bonus' },
      { league: 'mlb', templateKey: 'mlb-playoff-survivor' },
      { league: 'pwhl', templateKey: 'pwhl-playoff-survivor' },
      { league: 'wnba', templateKey: 'wnba-bracket-doubling-upset-bonus' },
      { league: 'wnba', templateKey: 'wnba-playoff-survivor' },
    ],
    sets: [
      { folder: 'baseball-2026-mlb-postseason/mlb' },
      { folder: 'basketball-2026-wnba-playoffs/wnba' },
      { folder: 'hockey-2026-pwhl-playoffs/pwhl' },
    ],
  },
  'playoff-pools-tournaments.season.ts': {
    setups: [
      { league: 'copa-america', templateKey: 'copa-america-bracket-doubling' },
      { league: 'copa-america', templateKey: 'copa-america-knockout-survivor' },
      { league: 'euro', templateKey: 'euro-bracket-doubling' },
      { league: 'euro', templateKey: 'euro-knockout-survivor' },
      { league: 'ncaams', templateKey: 'ncaa-men-soccer-bracket-doubling' },
      { league: 'ncaaws', templateKey: 'ncaa-women-soccer-bracket-doubling' },
    ],
    sets: [
      { folder: 'soccer-2024-copa-america/copa-america' },
      { folder: 'soccer-2024-uefa-euro/euro' },
      { folder: 'soccer-2025-ncaa-tournaments/ncaams' },
      { folder: 'soccer-2025-ncaa-tournaments/ncaaws' },
    ],
  },
  'playoff-pools-world-cup.season.ts': {
    setups: [
      { league: 'world-cup', templateKey: 'world-cup-bracket-doubling' },
      { league: 'world-cup', templateKey: 'world-cup-knockout-survivor' },
    ],
    sets: [
      { folder: 'soccer-2026-fifa-world-cup/world-cup' },
    ],
  },
  'playoff-survivor-set.season.ts': {
    setups: [
      { league: 'nfl', templateKey: 'nfl-playoff-pick-em-confidence' },
      { league: 'nfl', templateKey: 'nfl-playoff-survivor' },
    ],
    sets: [
      { folder: 'american-football-2026-nfl-playoffs/nfl' },
    ],
  },
  'playoffs.season.ts': {
    setups: [
      { league: 'nfl', templateKey: 'nfl-bracket-straight-up' },
      { league: 'nfl', templateKey: 'nfl-budget-pick-3' },
      { league: 'nfl', templateKey: 'nfl-clutch-card-conference-finals' },
      { league: 'nfl', templateKey: 'nfl-clutch-card-playoffs' },
      { league: 'nfl', templateKey: 'nfl-clutch-card-super-bowl' },
      { league: 'nfl', templateKey: 'nfl-playoff-survivor' },
      { league: 'nfl', templateKey: 'nfl-random-draw-straight-up' },
      { league: 'nfl', templateKey: 'nfl-squares' },
      { league: 'nfl', templateKey: 'nfl-tiered-pick-3' },
    ],
  },
  'race.season.ts': {
    setups: [
      { league: 'f1', templateKey: 'formula-1-budget-points' },
      { league: 'f1', templateKey: 'formula-1-random-draw-points' },
      { league: 'f1', templateKey: 'formula-1-tiered-points' },
    ],
  },
  'season.season.ts': {
    setups: [
      { league: 'nfl', templateKey: 'nfl-pick-em-confidence' },
      { league: 'nfl', templateKey: 'nfl-pick-em-straight-up' },
      { league: 'nfl', templateKey: 'nfl-survivor' },
    ],
  },
  'sets-played.season.ts': {
    setups: [],
    sets: [
      { folder: 'american-football-2025-nfl-weeks/nfl' },
      { folder: 'auto-racing-2026/f1' },
      { folder: 'golf-2026/pga' },
      { folder: 'soccer-2025-premier-league-weeks/epl' },
      { folder: 'soccer-2026-premier-league-weeks/epl' },
    ],
  },
  'shortened-event.season.ts': {
    setups: [
      { league: 'lpga', templateKey: 'golf-tiered-pick-6-all-count' },
    ],
  },
  'soccer.season.ts': {
    setups: [
      { league: 'epl', templateKey: 'premier-league-pick-em-straight-up' },
      { league: 'epl', templateKey: 'premier-league-survivor' },
      { league: 'mls', templateKey: 'mls-pick-em-straight-up' },
      { league: 'mls', templateKey: 'mls-survivor' },
    ],
  },
  'split-documents-slate.season.ts': {
    setups: [
      { league: 'nfl', templateKey: 'nfl-pick-em-straight-up' },
    ],
  },
  'split-documents.season.ts': {
    setups: [
      { league: 'pga', templateKey: 'golf-tiered-pick-6' },
    ],
  },
  'tennis-rosters.season.ts': {
    setups: [
      { league: 'atp', templateKey: 'atp-budget-doubling-upset-bonus' },
      { league: 'atp', templateKey: 'atp-random-draw-straight-up' },
      { league: 'atp', templateKey: 'atp-tiered-doubling-upset-bonus' },
    ],
    sets: [
      { folder: 'tennis-2026-us-open/atp' },
    ],
  },
  'unseeded-bracket.season.ts': {
    setups: [
      { league: 'ncaams', templateKey: 'ncaa-men-soccer-bracket-doubling' },
      { league: 'ncaawh', templateKey: 'ncaa-women-hockey-bracket-doubling' },
    ],
  },
  'wnba-playoffs.season.ts': {
    setups: [
      { league: 'wnba', templateKey: 'wnba-bracket-straight-up' },
      { league: 'wnba', templateKey: 'wnba-clutch-card-finals' },
      { league: 'wnba', templateKey: 'wnba-clutch-card-semifinals' },
      { league: 'wnba', templateKey: 'wnba-playoff-survivor' },
      { league: 'wnba', templateKey: 'wnba-random-draw-straight-up' },
    ],
  },
  'world-cup-set.season.ts': {
    setups: [
      { league: 'world-cup', templateKey: 'world-cup-full-tournament-pick-em-straight-up' },
      { league: 'world-cup', templateKey: 'world-cup-full-tournament-random-draw-doubling' },
      { league: 'world-cup', templateKey: 'world-cup-full-tournament-random-draw-straight-up' },
      { league: 'world-cup', templateKey: 'world-cup-full-tournament-budget-pick-4' },
      { league: 'world-cup', templateKey: 'world-cup-full-tournament-survivor' },
      { league: 'world-cup', templateKey: 'world-cup-full-tournament-tiered-pick-4' },
      { league: 'world-cup', templateKey: 'world-cup-budget-pick-4' },
      { league: 'world-cup', templateKey: 'world-cup-tiered-pick-4' },
      { league: 'world-cup', templateKey: 'world-cup-matchday-pick-em-straight-up' },
      { league: 'world-cup', templateKey: 'world-cup-random-draw-doubling' },
    ],
    sets: [
      { folder: 'soccer-2026-fifa-world-cup/world-cup' },
    ],
  },
};

/** A setup on offer that no row can play yet, held by an open ticket outside the suite. */
export interface PendingSetup extends PlayedSetup {
  /** The number of the open GitHub issue that blocks it: once that issue closes, the guard fails until a row plays it or the entry comes off. */
  ticket: number;
}

/**
 * The setups whose situation or variant no row plays yet, each blocked by an open ticket: the only
 * exceptions the coverage guard allows, and only while the ticket is open. The guard fails on an
 * entry here whose ticket is closed (or is not an issue), that a row now plays, that is no longer
 * offered, or whose situation and variant a played setup already stands for, so the list only
 * shrinks.
 */
export const PENDING: readonly PendingSetup[] = [
  // A soccer Clutch Card comes with a soccer roster read and box scores (#3878).
  ...['world-cup-clutch-card-final', 'world-cup-clutch-card-semifinals'].map((templateKey) => ({ league: 'world-cup', templateKey, ticket: 3878 })),
];

/** A switched-on league's committed set no row can play to its end yet, held by an open ticket. */
export interface PendingSet {
  folder: string;
  ticket: number;
}

/** The switched-on leagues' sets no row plays to their end yet; the guard fails on one whose ticket is closed or that a row now plays. */
export const PENDING_SETS: readonly PendingSet[] = [];
