import { describe, expect, it } from 'vitest';
import { entryTiebreakerUi, parseTiebreakerGuess } from './contest-tiebreaker';

describe('a tiebreaker guess as typed', () => {
  const range = { min: -30, max: 10 };

  it('takes a whole number within the contest\'s range, negative ones and the ends included', () => {
    expect(parseTiebreakerGuess(' -12 ', range)).toBe(-12);
    expect(parseTiebreakerGuess('-30', range)).toBe(-30);
    expect(parseTiebreakerGuess('10', range)).toBe(10);
  });

  it('refuses a guess outside the range, a fraction or words', () => {
    expect(parseTiebreakerGuess('-31', range)).toBeNull();
    expect(parseTiebreakerGuess('11', range)).toBeNull();
    expect(parseTiebreakerGuess('1.5', range)).toBeNull();
    expect(parseTiebreakerGuess('ten', range)).toBeNull();
  });
});

describe('a roster entry\'s tiebreaker select', () => {
  it('asks no guess when the contest has no tiebreaker', () => {
    expect(entryTiebreakerUi(null)).toBeNull();
    expect(entryTiebreakerUi(undefined)).toBeNull();
  });

  it('offers every guess in the range, highest first, a winning score read as golf totals are', () => {
    const tiebreaker = entryTiebreakerUi({ kind: 'WINNING_SCORE_TO_PAR', min: -2, max: 1 });

    expect(tiebreaker?.options).toEqual([1, 0, -1, -2]);
    expect(tiebreaker?.options.map((value) => tiebreaker.format(value))).toEqual(['+1', 'E', '-1', '-2']);
    expect(tiebreaker?.describe(-1)).toBe(`${tiebreaker?.label ?? ''}: -1`);
  });

  it('reads a game total points guess as the number', () => {
    const tiebreaker = entryTiebreakerUi({ kind: 'GAME_TOTAL_POINTS', min: 0, max: 2 });

    expect(tiebreaker?.options.map((value) => tiebreaker.format(value))).toEqual(['2', '1', '0']);
  });
});
