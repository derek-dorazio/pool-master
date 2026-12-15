import { TiebreakerKind } from './enums';

/** A score against par as golf reads it: "E", "+3", "-12". */
export function formatStrokesToPar(value: number): string {
  return value === 0 ? 'E' : value > 0 ? `+${String(value)}` : String(value);
}

/**
 * A tiebreaker guess as words, by its kind (#2018): a winning score reads as a golf total does
 * ("E", "+3", "-12"), a game's total points as the number.
 */
export function formatTiebreakerGuess(kind: TiebreakerKind, guess: number): string {
  switch (kind) {
    case TiebreakerKind.WINNING_SCORE_TO_PAR:
      return formatStrokesToPar(guess);
    case TiebreakerKind.GAME_TOTAL_POINTS:
      return String(guess);
  }
}
