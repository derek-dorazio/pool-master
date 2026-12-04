import { SportStat } from '@poolmaster/shared/domain';
import { compositeScore, sumScoresByParticipant, weightedStatPoints, type ScoringWeight } from '../../../packages/core-api/src/modules/player-scores/composite-score';

// The five composites as seeded (#2027), checked against the formulas they replaced (20f9da3^).
const REDZONE: ScoringWeight[] = [
  { stat: SportStat.PASSING_TOUCHDOWNS, points: 6, perUnits: 1 },
  { stat: SportStat.RUSHING_TOUCHDOWNS, points: 6, perUnits: 1 },
  { stat: SportStat.RECEIVING_TOUCHDOWNS, points: 6, perUnits: 1 },
  { stat: SportStat.RECEPTIONS, points: 1, perUnits: 1 },
  { stat: SportStat.PASSING_YARDS, points: 1, perUnits: 10 },
  { stat: SportStat.RUSHING_YARDS, points: 1, perUnits: 10 },
  { stat: SportStat.RECEIVING_YARDS, points: 1, perUnits: 10 },
];
const POWER_PLAY: ScoringWeight[] = [
  { stat: SportStat.GOALS, points: 2, perUnits: 1 },
  { stat: SportStat.ASSISTS, points: 1, perUnits: 1 },
  { stat: SportStat.SHOTS_ON_GOAL, points: 1, perUnits: 1 },
];

/** Redzone as it was written in code before #1998: 6 x TDs + receptions + floor(yards / 10). */
function oldRedzone(line: Partial<Record<SportStat, number>>): number {
  const v = (stat: SportStat) => line[stat] ?? 0;
  return 6 * (v(SportStat.PASSING_TOUCHDOWNS) + v(SportStat.RUSHING_TOUCHDOWNS) + v(SportStat.RECEIVING_TOUCHDOWNS))
    + v(SportStat.RECEPTIONS)
    + Math.floor((v(SportStat.PASSING_YARDS) + v(SportStat.RUSHING_YARDS) + v(SportStat.RECEIVING_YARDS)) / 10);
}

describe('compositeScore', () => {
  it('scores a Game as the weighted sum of its stats', () => {
    expect(compositeScore(POWER_PLAY, { [SportStat.GOALS]: 2, [SportStat.ASSISTS]: 1, [SportStat.SHOTS_ON_GOAL]: 5 })).toBe(10);
  });

  it('counts a stat the weights name but the box score lacks as 0, and ignores a stat no weight names', () => {
    expect(compositeScore(POWER_PLAY, { [SportStat.GOALS]: 1, [SportStat.POINTS]: 40 })).toBe(2);
    expect(compositeScore(POWER_PLAY, {})).toBe(0);
  });

  it('rounds the total down only once, so 1 point per 10 yards over three yard stats matches the old Redzone exactly', () => {
    const line = { [SportStat.PASSING_YARDS]: 285, [SportStat.RUSHING_YARDS]: 14, [SportStat.RECEIVING_YARDS]: 6, [SportStat.PASSING_TOUCHDOWNS]: 2, [SportStat.RECEPTIONS]: 1 };
    // 305 yards: 30 points, where rounding each yard stat down would give 28 + 1 + 0 = 29.
    expect(compositeScore(REDZONE, line)).toBe(43);
    expect(compositeScore(REDZONE, line)).toBe(oldRedzone(line));
  });

  it('works in whole numbers, so 290 yards at 1 point per 10 is 29 and never 28 from floating-point error', () => {
    expect(compositeScore(REDZONE, { [SportStat.PASSING_YARDS]: 290 })).toBe(29);
    for (let yards = 0; yards <= 600; yards += 1) {
      expect(compositeScore(REDZONE, { [SportStat.RUSHING_YARDS]: yards })).toBe(oldRedzone({ [SportStat.RUSHING_YARDS]: yards }));
    }
  });
});

describe('sumScoresByParticipant', () => {
  it('sums a card over several slots of one event by player, whatever Games or slots the scores came from', () => {
    const totals = sumScoresByParticipant([
      { participantId: 'mahomes', sportEventRoundMatchGameId: 'semifinal', value: 31 },
      { participantId: 'kelce', sportEventRoundMatchGameId: 'semifinal', value: 12 },
      { participantId: 'mahomes', sportEventRoundMatchGameId: 'final', value: 24 },
    ]);
    expect(totals).toEqual(new Map([['mahomes', 55], ['kelce', 12]]));
  });
});

describe('weightedStatPoints', () => {
  it('gives a summed stat its points under one weight, unrounded, so 295 yards at 1 per 10 is 29.5 and 2 touchdowns at 6 each is 12', () => {
    expect(weightedStatPoints({ stat: SportStat.PASSING_YARDS, points: 1, perUnits: 10 }, 295)).toBe(29.5);
    expect(weightedStatPoints({ stat: SportStat.PASSING_TOUCHDOWNS, points: 6, perUnits: 1 }, 2)).toBe(12);
  });
});
