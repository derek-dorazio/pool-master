/**
 * A league's championship calendar (#2021): which year the league is in now, read from its contests
 * and Seasons and never from the clock, and what still holds each open year open.
 */
import { ContestStatus, LeaguePhase, SlotKind, StartPrecision, championshipCalendar, closingDayOf, currentChampionshipYear, type UnfinishedYearSlot } from '@poolmaster/shared/domain';

const slot = (overrides: Partial<UnfinishedYearSlot>): UnfinishedYearSlot => ({
  id: 'slot-week-18',
  championshipYear: 2025,
  sportLeagueId: 'nfl',
  sportLeagueName: 'NFL',
  phase: LeaguePhase.REGULAR,
  competitionOrderIndex: 1,
  key: 'WEEK_18',
  slotKind: SlotKind.WEEK,
  weekNumber: 18,
  name: null,
  startsAt: null,
  endsAt: null,
  lastDay: null,
  isTestData: false,
  label: null,
  ...overrides,
});

const superBowl = slot({
  phase: LeaguePhase.POSTSEASON,
  key: 'FINAL',
  slotKind: SlotKind.FINAL,
  weekNumber: null,
  name: 'Super Bowl',
  startsAt: new Date('2026-02-08T23:30:00.000Z'),
});

describe('current championship year', () => {
  const none = { openContestYears: [], liveContestYears: [], closedYears: [], currentSeasonYears: [] };

  it('is the earliest open year with a live contest, else the earliest open one, else the earliest current Season year not closed, else none', () => {
    expect(currentChampionshipYear({ ...none, openContestYears: [2024, 2025, 2026], liveContestYears: [2026, 2025] })).toBe(2025);
    expect(currentChampionshipYear({ ...none, openContestYears: [2027, 2026], currentSeasonYears: [2025] })).toBe(2026);
    expect(currentChampionshipYear({ ...none, closedYears: [2025], currentSeasonYears: [2027, 2025, 2026] })).toBe(2026);
    expect(currentChampionshipYear(none)).toBeNull();
  });
});

describe('championship calendar', () => {
  it('opens on the earliest open year with a live contest, passing over an earlier open year whose contests have not started', () => {
    const calendar = championshipCalendar({
      openContestYears: [2024, 2025, 2026],
      unfinishedContests: [
        { id: 'draft', name: 'Old draft', championshipYear: 2024, status: ContestStatus.OPEN },
        { id: 'playoffs', name: 'Playoff pool', championshipYear: 2025, status: ContestStatus.ACTIVE },
        { id: 'nba', name: 'NBA survivor', championshipYear: 2026, status: ContestStatus.ACTIVE },
      ],
      closedYears: [],
      unfinishedSlots: [],
      currentSeasonYears: [2026],
    });

    expect(calendar.currentYear).toBe(2025);
    expect(calendar.years.map((year) => [year.championshipYear, year.unfinishedContests])).toEqual([
      [2026, [{ id: 'nba', name: 'NBA survivor' }]],
      [2025, [{ id: 'playoffs', name: 'Playoff pool' }]],
      [2024, [{ id: 'draft', name: 'Old draft' }]],
    ]);
  });

  it('opens on the earliest open year when no contest is live, and leaves a closed year out of the choice', () => {
    const calendar = championshipCalendar({
      openContestYears: [2026, 2027],
      // A live contest in a closed year never makes it the current one.
      unfinishedContests: [{ id: 'late', name: 'Late pool', championshipYear: 2024, status: ContestStatus.ACTIVE }],
      closedYears: [2024],
      unfinishedSlots: [],
      currentSeasonYears: [2025],
    });

    expect(calendar.currentYear).toBe(2026);
  });

  it('opens a league with no contests on the earliest current Season year it has not closed, and on no year when there is none', () => {
    expect(championshipCalendar({ openContestYears: [], unfinishedContests: [], closedYears: [2025], unfinishedSlots: [], currentSeasonYears: [2027, 2025, 2026] }).currentYear).toBe(2026);
    expect(championshipCalendar({ openContestYears: [], unfinishedContests: [], closedYears: [2025], unfinishedSlots: [], currentSeasonYears: [2025] })).toEqual({ currentYear: null, years: [{ championshipYear: 2025, isClosed: true, closesAfter: [], unfinishedContests: [] }] });
  });

  it('lists every open contest year, closed year and, with no contest open, the current Season year once, newest first, each marked closed or open', () => {
    const calendarWith = (openContestYears: number[]) => championshipCalendar({
      openContestYears,
      unfinishedContests: [],
      closedYears: [2023, 2025],
      unfinishedSlots: [],
      currentSeasonYears: [2026],
    });
    const [noneOpen, withOpen] = [calendarWith([]), calendarWith([2024])];

    expect(noneOpen.years.map((year) => [year.championshipYear, year.isClosed])).toEqual([[2026, false], [2025, true], [2023, true]]);
    expect(noneOpen.currentYear).toBe(2026);
    expect(withOpen.years.map((year) => [year.championshipYear, year.isClosed])).toEqual([[2025, true], [2024, false], [2023, true]]);
    expect(withOpen.currentYear).toBe(2024);
  });

  it('names each sport league\'s last slot still to finish in play order, the Super Bowl after the last week however the dates fall, earliest date first and an undated one last', () => {
    const nbaFinals = slot({
      sportLeagueId: 'nba', sportLeagueName: 'NBA', phase: LeaguePhase.POSTSEASON, key: 'FINAL', slotKind: SlotKind.FINAL, weekNumber: null, name: 'NBA Finals',
    });
    const calendar = championshipCalendar({
      openContestYears: [2025],
      unfinishedContests: [],
      closedYears: [],
      unfinishedSlots: [
        nbaFinals,
        slot({ startsAt: new Date('2026-01-04T18:00:00.000Z') }),
        superBowl,
        slot({ phase: LeaguePhase.POSTSEASON, key: 'WILD_CARD', slotKind: SlotKind.ROUND_OF_16, weekNumber: null, startsAt: new Date('2026-01-10T18:00:00.000Z') }),
        slot({ championshipYear: 2024, key: 'FINAL', slotKind: SlotKind.FINAL, phase: LeaguePhase.POSTSEASON, name: 'Other year' }),
      ],
      currentSeasonYears: [],
    });

    const year = calendar.years.find((row) => row.championshipYear === 2025);
    expect(year?.closesAfter.map((row) => row.name)).toEqual(['Super Bowl', 'NBA Finals']);
  });

  it('holds a closed year open by nothing, whatever slots are passed for it', () => {
    const calendar = championshipCalendar({
      openContestYears: [],
      unfinishedContests: [{ id: 'late', name: 'Late pool', championshipYear: 2025, status: ContestStatus.OPEN }],
      closedYears: [2025],
      unfinishedSlots: [superBowl],
      currentSeasonYears: [],
    });

    expect(calendar.years).toEqual([{ championshipYear: 2025, isClosed: true, closesAfter: [], unfinishedContests: [] }]);
  });

  it('lists two sport leagues whose last slots end at the same moment by name', () => {
    const endsAt = new Date('2026-06-15T04:00:00.000Z');
    const calendar = championshipCalendar({
      openContestYears: [2025], unfinishedContests: [], closedYears: [], currentSeasonYears: [],
      unfinishedSlots: [slot({ sportLeagueId: 'nhl', sportLeagueName: 'NHL', endsAt }), slot({ sportLeagueId: 'nba', sportLeagueName: 'NBA', endsAt })],
    });

    expect(calendar.years[0]?.closesAfter.map((row) => row.sportLeagueName)).toEqual(['NBA', 'NHL']);
  });
});

describe('the day a slot is played until', () => {
  const [day, time] = [new Date('2026-02-08T00:00:00.000Z'), new Date('2026-02-08T23:30:00.000Z')];

  it('is its end\'s day when the end is a day only, whatever its start says, else with no end its start\'s day, and none once a time is stated or nothing is', () => {
    const { DATE, DATE_TIME } = StartPrecision;
    expect(closingDayOf({ startsAt: time, startsAtPrecision: DATE_TIME, endsAt: day, endsAtPrecision: DATE })).toBe('2026-02-08');
    expect(closingDayOf({ startsAt: day, startsAtPrecision: DATE, endsAt: null, endsAtPrecision: null })).toBe('2026-02-08');
    expect(closingDayOf({ startsAt: day, startsAtPrecision: DATE, endsAt: time, endsAtPrecision: DATE_TIME })).toBeNull();
    expect(closingDayOf({ startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null })).toBeNull();
  });
});
