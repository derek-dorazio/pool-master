/**
 * #2184 — a match's sides are side 1 and side 2 once each: one side, three sides, or the same
 * side twice is refused. #3284 — a side's line names no shoot-out
 * among its periods: a shoot-out goes with its final score.
 */
import { expect } from '@jest/globals';
import { RoundMatchupDtoSchema, SaveGameSideLineRequestSchema } from '@poolmaster/shared/dto';

const sides = (...numbers: number[]) => ({ matchNumber: 1, sides: numbers.map((sideNumber) => ({ sideNumber, sportEventParticipantId: `00000000-0000-4000-8000-00000000000${String(sideNumber)}` })) });

describe('a match\'s sides', () => {
  it('takes side 1 and side 2 once each, in either order', () => {
    expect(RoundMatchupDtoSchema.safeParse(sides(1, 2)).success).toBe(true);
    expect(RoundMatchupDtoSchema.safeParse(sides(2, 1)).success).toBe(true);
  });

  it('refuses one side, the same side twice, or three sides', () => {
    expect(RoundMatchupDtoSchema.safeParse(sides(1)).success).toBe(false);
    expect(RoundMatchupDtoSchema.safeParse(sides(1, 1)).success).toBe(false);
    expect(RoundMatchupDtoSchema.safeParse(sides(1, 2, 1)).success).toBe(false);
  });
});

describe('a side\'s line of a Game', () => {
  const line = (kind: string) => ({ periodScores: [{ kind, periodNumber: 1, score: 3 }], note: null });

  it('takes periods of regulation and of overtime, and refuses a shoot-out among them', () => {
    expect([line('REGULAR'), line('OVERTIME'), line('SHOOTOUT')].map((each) => SaveGameSideLineRequestSchema.safeParse(each).success)).toEqual([true, true, false]);
  });
});
