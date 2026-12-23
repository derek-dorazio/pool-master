import { addCalendarMonths, addCalendarYears } from '../../../packages/core-api/src/core/calendar';

describe('calendar arithmetic on a given date', () => {
  it('adds whole months and keeps the day and time of day', () => {
    expect(addCalendarMonths(new Date('2026-03-15T10:30:00Z'), 6)).toEqual(new Date('2026-09-15T10:30:00Z'));
  });

  it('holds a day the target month lacks at that month\'s last day, as Aug 31 plus six months is Feb 28', () => {
    expect(addCalendarMonths(new Date('2026-08-31T00:00:00Z'), 6)).toEqual(new Date('2027-02-28T00:00:00Z'));
    expect(addCalendarMonths(new Date('2027-08-31T00:00:00Z'), 6)).toEqual(new Date('2028-02-29T00:00:00Z'));
  });

  it('crosses a year end when the months run past December', () => {
    expect(addCalendarMonths(new Date('2026-11-30T12:00:00Z'), 3)).toEqual(new Date('2027-02-28T12:00:00Z'));
  });

  it('adds whole years and keeps the month, day and time of day', () => {
    expect(addCalendarYears(new Date('2025-09-04T00:20:00Z'), 2)).toEqual(new Date('2027-09-04T00:20:00Z'));
  });

  it('moves a date back when the years are negative', () => {
    expect(addCalendarYears(new Date('2026-02-07T23:30:00Z'), -1)).toEqual(new Date('2025-02-07T23:30:00Z'));
  });

  it('holds Feb 29 plus a year at Feb 28, as a month added holds a day the month lacks', () => {
    expect(addCalendarYears(new Date('2028-02-29T12:00:00.000Z'), 1)).toEqual(new Date('2029-02-28T12:00:00.000Z'));
  });

  it('holds Mar 31 less a month at Feb 28, never rolling into March', () => {
    expect(addCalendarMonths(new Date('2027-03-31T04:00:00.000Z'), -1)).toEqual(new Date('2027-02-28T04:00:00.000Z'));
  });
});
