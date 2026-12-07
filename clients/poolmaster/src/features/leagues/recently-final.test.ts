import { describe, expect, it } from 'vitest';
import { buildContestResult } from '@/features/championships/test/fixtures';
import { RECENTLY_FINAL_DAYS, describeRecentlyFinal, pickRecentlyFinal, recentlyFinalSince, recentlyFinalYears } from './recently-final';

const NOW = new Date('2026-11-17T18:00:00.000Z');

describe('pickRecentlyFinal', () => {
  it(`keeps the contests gone final in the last ${String(RECENTLY_FINAL_DAYS)} days, newest first, and drops older ones`, () => {
    const contests = [
      buildContestResult({ contestId: 'two-days', completedAt: '2026-11-15T18:00:00.000Z' }),
      buildContestResult({ contestId: 'four-days', completedAt: '2026-11-13T18:00:00.000Z' }),
      buildContestResult({ contestId: 'today', completedAt: '2026-11-17T12:00:00.000Z' }),
    ];

    expect(pickRecentlyFinal(contests, NOW).map((contest) => contest.contestId)).toEqual(['today', 'two-days']);
  });
});

describe('recentlyFinalSince', () => {
  it('asks from the start of the UTC day the window opens on, so the read changes once a day, not every minute', () => {
    expect(recentlyFinalSince(new Date('2026-11-17T20:15:00.000Z'))).toBe('2026-11-14T00:00:00.000Z');
    expect(recentlyFinalSince(new Date('2026-11-17T23:59:00.000Z'))).toBe('2026-11-14T00:00:00.000Z');
  });
});

describe('recentlyFinalYears', () => {
  it('reads every open championship year and the newest closed one, whatever the date, and nothing before the calendar loads', () => {
    const year = (championshipYear: number, isClosed: boolean) => ({ championshipYear, isClosed, settlesAt: null, closesAfter: [], unfinishedContests: [] });
    expect(recentlyFinalYears({ currentYear: 2026, years: [year(2027, false), year(2026, false), year(2025, true), year(2024, true)] })).toEqual([2027, 2026, 2025]);
    expect(recentlyFinalYears({ currentYear: 2026, years: [year(2026, false)] })).toEqual([2026]);
    expect(recentlyFinalYears(undefined)).toEqual([]);
  });
});

describe('describeRecentlyFinal', () => {
  it('gives the team\'s place of every ranked entry, or the entry count for a team not in it', () => {
    expect(describeRecentlyFinal({ rankedEntryCount: 14, squadFinish: { tied: true, displayPlace: 'T3', place: 3, points: 0 } }, 'en-US')).toBe('Final · you were T3 of 14');
    expect(describeRecentlyFinal({ rankedEntryCount: 1, squadFinish: null }, 'en-US')).toBe('Final · 1 entry');
  });
});
