import type { SeriesFormat } from '@poolmaster/contract';
import { type DisplayStringKey, displayString } from '@poolmaster/contract/display-strings';
import type { ContestDetailDto } from '@/lib/api';
import { contestMatchNoun, contestScoreUnit } from './contest-sport';

/**
 * What a tiebreaker guesses, in words (#4622): the final's score, its last game's when it is a
 * best-of series, or the score over every leg of a tie. The API says which (`tiebreakerSeriesFormat`);
 * one sentence per format, so no screen words it for a format it has not been told.
 */
const BRACKET_TIEBREAKER = {
  SINGLE_GAME: 'page.contests.bracketTiebreakerSINGLE_GAME',
  BEST_OF: 'page.contests.bracketTiebreakerBEST_OF',
  AGGREGATE: 'page.contests.bracketTiebreakerAGGREGATE',
} as const satisfies Record<SeriesFormat, DisplayStringKey>;

const BRACKET_GUESS = {
  SINGLE_GAME: 'page.contests.layoutTiebreakerSINGLE_GAME',
  BEST_OF: 'page.contests.layoutTiebreakerBEST_OF',
  AGGREGATE: 'page.contests.layoutTiebreakerAGGREGATE',
} as const satisfies Record<SeriesFormat, DisplayStringKey>;

const FINAL_TOTAL = {
  SINGLE_GAME: 'page.contests.boardFinalTotalSINGLE_GAME',
  BEST_OF: 'page.contests.boardFinalTotalBEST_OF',
  AGGREGATE: 'page.contests.boardFinalTotalAGGREGATE',
} as const satisfies Record<SeriesFormat, DisplayStringKey>;

const WEEK_TIEBREAKER = {
  SINGLE_GAME: 'page.contests.weekTiebreakerLabelSINGLE_GAME',
  BEST_OF: 'page.contests.weekTiebreakerLabelBEST_OF',
  AGGREGATE: 'page.contests.weekTiebreakerLabelAGGREGATE',
} as const satisfies Record<SeriesFormat, DisplayStringKey>;

type ContestSport = ContestDetailDto['sport'];

/** "points" and "game": what the sport's scores count and what it calls one match. */
function sportValues(sport: ContestSport): { unit: string; match: string } {
  return { unit: contestScoreUnit(sport), match: contestMatchNoun(sport).one };
}

/** The bracket's tiebreaker field: "Tiebreaker · total points in the last game of the final". */
export function bracketTiebreakerLabel(format: SeriesFormat, sport: ContestSport): string {
  return displayString(BRACKET_TIEBREAKER[format], sportValues(sport));
}

/** The guess a bracket was submitted with: "Tiebreaker: 212 total points in the last game of the final." */
export function bracketTiebreakerGuess(format: SeriesFormat, value: number, sport: ContestSport): string {
  return displayString(BRACKET_GUESS[format], { value, ...sportValues(sport) });
}

/** What a bracket board's tiebreakers were measured against: "The last game of the final scored 212 total points: ..." */
export function finalTotalLine(format: SeriesFormat, points: number, sport: ContestSport): string {
  return displayString(FINAL_TOTAL[format], { points, ...sportValues(sport) });
}

/** A week's tiebreaker field, naming its game (#1769): "Tiebreaker · total points, Seahawks at 49ers". */
export function weekTiebreakerLabel(format: SeriesFormat, matchup: string, sport: ContestSport): string {
  return displayString(WEEK_TIEBREAKER[format], { matchup, ...sportValues(sport) });
}
