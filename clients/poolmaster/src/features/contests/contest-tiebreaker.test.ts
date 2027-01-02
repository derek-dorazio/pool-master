import { describe, expect, it } from 'vitest';
import { parseTiebreakerGuess } from './contest-tiebreaker';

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
