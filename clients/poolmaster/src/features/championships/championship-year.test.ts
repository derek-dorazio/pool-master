import { describe, expect, it } from 'vitest';
import type { ChampionshipCalendarResponse } from '@/lib/api';
import {
  championshipsTitle,
  championshipsYearTabPaths,
  championshipYearsOffered,
  isChampionshipYearClosed,
  openChampionshipYears,
  parseChampionshipYearParam,
} from './championship-year';

const calendar: ChampionshipCalendarResponse = {
  currentYear: 2025,
  years: [
    { championshipYear: 2026, isClosed: false, closesAfter: [], unfinishedContests: [] },
    { championshipYear: 2025, isClosed: false, closesAfter: [], unfinishedContests: [] },
    { championshipYear: 2024, isClosed: true, closesAfter: [], unfinishedContests: [] },
  ],
};

describe('championship year', () => {
  it('offers the calendar\'s years and every championship year and cup season once, newest first', () => {
    expect(championshipYearsOffered([2026, 2024], [2025, 2024], [2026])).toEqual([2026, 2025, 2024]);
    expect(championshipYearsOffered([], [], [2027])).toEqual([2027]);
  });

  it('reads a year as closed only when the calendar closed it, and lists the open years the picker marks Open', () => {
    expect([isChampionshipYearClosed(calendar, 2024), isChampionshipYearClosed(calendar, 2025), isChampionshipYearClosed(calendar, 2019), isChampionshipYearClosed(undefined, 2024)]).toEqual([true, false, false, false]);
    expect(openChampionshipYears(calendar)).toEqual([2026, 2025]);
    expect(openChampionshipYears(undefined)).toEqual([]);
  });

  it('opens each year-based Championships tab at its own address for the year', () => {
    expect(championshipsYearTabPaths('BIGDAWGS', 2025)).toEqual({
      championship: '/league/BIGDAWGS/championships/2025',
      trophies: '/league/BIGDAWGS/championships/2025/trophies',
      race: '/league/BIGDAWGS/championships/2025/race',
    });
  });

  it('reads a four-digit year from the route and nothing else', () => {
    expect([parseChampionshipYearParam('2025'), parseChampionshipYearParam('latest'), parseChampionshipYearParam(undefined)]).toEqual([2025, null, null]);
  });

  it('titles an open year as its race and a closed year as its championships, whatever the calendar date', () => {
    expect([championshipsTitle(2025, false), championshipsTitle(2025, true)]).toEqual(['2025 Championship Race', '2025 Championships']);
  });
});
