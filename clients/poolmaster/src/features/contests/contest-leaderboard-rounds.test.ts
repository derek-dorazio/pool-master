import { describe, expect, it } from 'vitest';
import { formatCurrentRoundLabel } from './contest-leaderboard-rounds';

describe('formatCurrentRoundLabel', () => {
  const numberedRound = (roundNumber: number) => `Round ${String(roundNumber)}`;
  it('says nothing when there is no round to name', () => {
    expect(formatCurrentRoundLabel(null, numberedRound)).toBeNull();
  });

  it('labels a round still being played', () => {
    expect(formatCurrentRoundLabel({ roundNumber: 2, isComplete: false }, numberedRound))
      .toBe('Round 2 — In Progress');
  });

  it('labels a finished round', () => {
    expect(formatCurrentRoundLabel({ roundNumber: 4, isComplete: true }, numberedRound))
      .toBe('Round 4 — Complete');
  });
});
