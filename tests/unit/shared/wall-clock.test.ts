/**
 * The one reading of a time zone's wall clock (#2638): the API's overnight-email day, the weekly
 * digest's Monday, the calendar-week rule and the web's date-and-time box all read it here.
 */
import { wallClock, wallClockDate, zoneOffsetAt } from '@poolmaster/shared/domain';

const at = (iso: string) => new Date(iso);

describe('wallClock', () => {
  it('reads the date and 24-hour time an instant shows in a zone, a late UTC evening being the next day in Tokyo', () => {
    expect(wallClock(at('2026-12-06T23:30:15Z'), 'Asia/Tokyo')).toEqual({ year: 2026, month: 12, day: 7, hour: 8, minute: 30, second: 15 });
  });

  it('reads midnight as hour 0, never 24', () => {
    expect(wallClock(at('2026-12-07T05:00:00Z'), 'America/New_York').hour).toBe(0);
  });
});

describe('wallClockDate', () => {
  it('writes the zone\'s date as YYYY-MM-DD, the day before in UTC for an Eastern evening', () => {
    expect(wallClockDate(at('2026-12-07T03:00:00Z'), 'America/New_York')).toBe('2026-12-06');
  });
});

describe('zoneOffsetAt', () => {
  it('answers the zone\'s offset either side of a daylight saving change: -5 hours in Eastern winter, -4 in summer', () => {
    expect(zoneOffsetAt(at('2026-01-15T12:00:00Z'), 'America/New_York')).toBe(-5 * 60 * 60 * 1000);
    expect(zoneOffsetAt(at('2026-07-15T12:00:00Z'), 'America/New_York')).toBe(-4 * 60 * 60 * 1000);
  });
});
