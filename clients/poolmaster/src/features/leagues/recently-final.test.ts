import { describe, expect, it } from 'vitest';
import { describeRecentlyFinal } from './recently-final';

describe('describeRecentlyFinal', () => {
  it('gives the team\'s place of every ranked entry, or the entry count for a team not in it', () => {
    expect(describeRecentlyFinal({ rankedEntryCount: 14, squadFinish: { tied: true, displayPlace: 'T3', place: 3, points: 0 } }, 'en-US')).toBe('Final · you were T3 of 14');
    expect(describeRecentlyFinal({ rankedEntryCount: 1, squadFinish: null }, 'en-US')).toBe('Final · 1 entry');
  });
});
