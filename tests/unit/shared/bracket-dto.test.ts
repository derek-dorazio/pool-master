/**
 * #2184 — a match request names side 1 and side 2 once each: one side, three sides, or the same
 * side twice is refused before it reaches the route. #3284 — a side's line names no shoot-out
 * among its periods: a shoot-out goes with its final score.
 */
import { expect } from '@jest/globals';
import { RecordSportEventRoundMatchResultRequestSchema, SaveGameSideLineRequestSchema } from '@poolmaster/shared/dto';

const sides = (...numbers: number[]) => ({ winnerSideNumber: 1, sides: numbers.map((sideNumber) => ({ sideNumber, score: sideNumber === 1 ? 5 : 3 })) });

describe('a match request\'s sides', () => {
  it('takes side 1 and side 2 once each, in either order', () => {
    expect(RecordSportEventRoundMatchResultRequestSchema.safeParse(sides(1, 2)).success).toBe(true);
    expect(RecordSportEventRoundMatchResultRequestSchema.safeParse(sides(2, 1)).success).toBe(true);
  });

  it('refuses one side, the same side twice, or three sides', () => {
    expect(RecordSportEventRoundMatchResultRequestSchema.safeParse(sides(1)).success).toBe(false);
    expect(RecordSportEventRoundMatchResultRequestSchema.safeParse(sides(1, 1)).success).toBe(false);
    expect(RecordSportEventRoundMatchResultRequestSchema.safeParse(sides(1, 2, 1)).success).toBe(false);
  });
});

describe('a side\'s line of a Game', () => {
  const line = (kind: string) => ({ periodScores: [{ kind, periodNumber: 1, score: 3 }], note: null });

  it('takes periods of regulation and of overtime, and refuses a shoot-out among them', () => {
    expect([line('REGULAR'), line('OVERTIME'), line('SHOOTOUT')].map((each) => SaveGameSideLineRequestSchema.safeParse(each).success)).toEqual([true, true, false]);
  });
});
