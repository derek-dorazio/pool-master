/**
 * The one global calendar-week rule (#2142): Week 1 is the Monday-to-Sunday week, in the league's
 * time zone, holding the competition's first game; later weeks follow by the calendar.
 */
import { calendarWeek } from '@poolmaster/shared/domain';

const at = (iso: string) => new Date(iso);

describe('calendarWeek', () => {
  it('makes Week 1 the Monday-to-Sunday week, in the league\'s time zone, that holds a Tuesday-night opener, and says which week it is', () => {
    // Tuesday 2026-10-20, 7:30 PM Eastern.
    expect(calendarWeek(at('2026-10-20T23:30:00Z'), 'America/New_York', 1)).toEqual({
      weekNumber: 1,
      startsAt: at('2026-10-19T04:00:00Z'),
      endsAt: at('2026-10-26T04:00:00Z'),
    });
  });

  it('dates a game just after local midnight on a Monday to the week starting that day, though in UTC it is still Monday', () => {
    // Monday 00:30 Eastern is 04:30 UTC Monday.
    expect(calendarWeek(at('2026-10-26T04:30:00Z'), 'America/New_York', 1).startsAt).toEqual(at('2026-10-26T04:00:00Z'));
  });

  it('dates a late Sunday-night game to the week ending that night, though in UTC it is already Monday', () => {
    // Sunday 2026-10-25, 10 PM Pacific is Monday 05:00 UTC.
    expect(calendarWeek(at('2026-10-26T05:00:00Z'), 'America/Los_Angeles', 1)).toEqual({
      weekNumber: 1,
      startsAt: at('2026-10-19T07:00:00Z'),
      endsAt: at('2026-10-26T07:00:00Z'),
    });
  });

  it('starts each later week at local midnight on its Monday, so the week holding the autumn clock change is 169 hours long', () => {
    // US clocks fall back on Sunday 2026-11-01.
    const week = calendarWeek(at('2026-10-20T23:30:00Z'), 'America/New_York', 2);

    expect(week).toEqual({ weekNumber: 2, startsAt: at('2026-10-26T04:00:00Z'), endsAt: at('2026-11-02T05:00:00Z') });
    expect((week.endsAt.getTime() - week.startsAt.getTime()) / 3_600_000).toBe(169);
  });

  it('makes the week holding the spring clock change 167 hours long, and the one after it starts at Eastern Daylight midnight', () => {
    // US clocks spring forward on Sunday 2027-03-14. Opener Wednesday 2027-03-03.
    const opener = at('2027-03-04T00:00:00Z');

    expect(calendarWeek(opener, 'America/New_York', 2)).toEqual({ weekNumber: 2, startsAt: at('2027-03-08T05:00:00Z'), endsAt: at('2027-03-15T04:00:00Z') });
    expect(calendarWeek(opener, 'America/New_York', 3).startsAt).toEqual(at('2027-03-15T04:00:00Z'));
  });

  it('places week 26 twenty-five calendar weeks after Week 1, in a zone with no clock changes', () => {
    expect(calendarWeek(at('2026-10-21T02:00:00Z'), 'UTC', 26)).toEqual({ weekNumber: 26, startsAt: at('2027-04-12T00:00:00Z'), endsAt: at('2027-04-19T00:00:00Z') });
  });

  it('refuses a week number below 1', () => {
    expect(() => calendarWeek(at('2026-10-21T02:00:00Z'), 'UTC', 0)).toThrow(RangeError);
  });
});
