import { describe, expect, it } from 'vitest';
import type { ChampionshipCalendarResponse } from '@/lib/api';
import type { DisplayPreferences } from '@/features/shared/ui';
import {
  championshipYears,
  championshipsTitle,
  describeYearClose,
  championshipsYearTabPaths,
  isChampionshipYearClosed,
  parseChampionshipYearParam,
} from './championship-year';

const calendar: ChampionshipCalendarResponse = {
  currentYear: 2025,
  years: [
    { championshipYear: 2026, isClosed: false, settlesAt: null, closesAfter: [], unfinishedContests: [] },
    { championshipYear: 2025, isClosed: false, settlesAt: null, closesAfter: [], unfinishedContests: [] },
    { championshipYear: 2024, isClosed: true, settlesAt: null, closesAfter: [], unfinishedContests: [] },
  ],
};

const US: DisplayPreferences = { timeZone: 'America/New_York', locale: 'en-US', hour12: true };

const slot = (sportLeagueName: string, name: string, startsAt: string | null, endsAt: string | null, lastDay: string | null = null) => ({
  sportLeagueId: `sport-league-${sportLeagueName}`, sportLeagueName, key: 'FINAL', name, slotKind: 'FINAL' as const, weekNumber: null, startsAt, endsAt, lastDay,
});

const closingCalendar: ChampionshipCalendarResponse = {
  currentYear: 2025,
  years: [
    { championshipYear: 2027, isClosed: false, settlesAt: null, closesAfter: [], unfinishedContests: [{ contestId: 'a', name: 'Spring pool' }, { contestId: 'b', name: 'Summer pool' }] },
    { championshipYear: 2026, isClosed: false, settlesAt: null, closesAfter: [], unfinishedContests: [{ contestId: 'c', name: 'Playoff pool' }] },
    {
      championshipYear: 2025,
      isClosed: false, settlesAt: null,
      closesAfter: [slot('NFL', 'Super Bowl', '2026-02-08T23:30:00.000Z', null), slot('NBA', 'NBA Finals', null, null)],
      unfinishedContests: [],
    },
    { championshipYear: 2024, isClosed: false, settlesAt: null, closesAfter: [], unfinishedContests: [] },
    // Everything played and final: 2022 waits only on its stat correction window.
    { championshipYear: 2022, isClosed: false, settlesAt: '2023-02-16T03:30:00.000Z', closesAfter: [], unfinishedContests: [] },
    { championshipYear: 2023, isClosed: true, settlesAt: null, closesAfter: [], unfinishedContests: [] },
  ],
};

describe('championship year', () => {
  it('says an open year closes after each sport league\'s last slot, dated by its end or else its start and undated when it has neither', () => {
    expect(describeYearClose(closingCalendar, 2025, US)).toBe('2025 closes after Super Bowl (2/8/2026) and NBA Finals.');
  });

  it('dates a slot known by its last day alone with that day, for a member east of the league and one west of it', () => {
    // 8 February in New York ends at midnight there, which is the 9th for everybody east of it.
    const dayOnly: ChampionshipCalendarResponse = {
      ...closingCalendar,
      years: [{ championshipYear: 2025, isClosed: false, settlesAt: null, unfinishedContests: [], closesAfter: [slot('NFL', 'Super Bowl', '2026-02-08T05:00:00.000Z', '2026-02-09T05:00:00.000Z', '2026-02-08')] }],
    };

    for (const timeZone of ['Pacific/Auckland', 'America/New_York', 'Pacific/Honolulu']) {
      expect(describeYearClose(dayOnly, 2025, { ...US, timeZone })).toBe('2025 closes after Super Bowl (2/8/2026).');
    }
  });

  it('says an open year with no slot left closes when its contests go final, one contest or several', () => {
    expect(describeYearClose(closingCalendar, 2026, US)).toBe('2026 closes when Playoff pool goes final.');
    expect(describeYearClose(closingCalendar, 2027, US)).toBe('2027 closes when Spring pool and Summer pool go final.');
  });

  it('says an open year whose games are all played and final closes on its settle date', () => {
    expect(describeYearClose(closingCalendar, 2022, US)).toBe('2022 closes on 2/15/2023, once the official stats are final.');
  });

  it('says nothing for a closed year, a year with nothing holding it, a year the calendar lacks, or before the calendar loads', () => {
    expect([2023, 2024, 2019].map((year) => describeYearClose(closingCalendar, year, US))).toEqual([null, null, null]);
    expect(describeYearClose(undefined, 2025, US)).toBeNull();
  });

  it('reads a year as closed only when the calendar closed it, and lists every year with whether it is closed for the picker, none before the calendar loads', () => {
    expect([isChampionshipYearClosed(calendar, 2024), isChampionshipYearClosed(calendar, 2025), isChampionshipYearClosed(calendar, 2019), isChampionshipYearClosed(undefined, 2024)]).toEqual([true, false, false, false]);
    expect(championshipYears(calendar)).toEqual([{ year: 2026, isClosed: false }, { year: 2025, isClosed: false }, { year: 2024, isClosed: true }]);
    expect(championshipYears(undefined)).toEqual([]);
  });

  it('opens each year-based Championships tab at its own address for the year', () => {
    expect(championshipsYearTabPaths('BIGDAWGS', 2025)).toEqual({
      championship: '/league/BIGDAWGS/championships/2025',
      trophies: '/league/BIGDAWGS/championships/2025/trophies',
      race: '/league/BIGDAWGS/championships/2025/race',
      teams: '/league/BIGDAWGS/championships/2025/teams',
    });
  });

  it('reads a four-digit year from the route and nothing else', () => {
    expect([parseChampionshipYearParam('2025'), parseChampionshipYearParam('latest'), parseChampionshipYearParam(undefined)]).toEqual([2025, null, null]);
  });

  it('titles an open year as its race and a closed year as its championships, whatever the calendar date', () => {
    expect([championshipsTitle(2025, false), championshipsTitle(2025, true)]).toEqual(['2025 Championship Race', '2025 Championships']);
  });
});
