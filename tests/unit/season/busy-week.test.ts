import { busyWeekKickoffs } from '../../season/busy-week';

/** The calendar date an instant falls on in a time zone. */
const dateIn = (at: Date, timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

describe('busyWeekKickoffs', () => {
  // A run at 03:16Z on a Thursday dated the games from Monday 03:16Z: Sunday 22:16 in New York, and its third game Monday 00:16 there.
  const lateSundayInNewYork = new Date('2026-12-24T03:16:00.000Z');

  it('puts every game of the busy week on one calendar date in each league time zone, for a run that starts late on a Sunday there', () => {
    const kickoffs = busyWeekKickoffs(lateSundayInNewYork, 3);
    for (const timeZone of ['America/New_York', 'America/Los_Angeles', 'Pacific/Honolulu', 'Europe/London', 'Asia/Tokyo']) {
      expect(new Set(kickoffs.map((at) => dateIn(at, timeZone))).size).toBe(1);
    }
  });

  it('dates the games ten days before the run, an hour apart, all before the run starts', () => {
    const kickoffs = busyWeekKickoffs(lateSundayInNewYork, 3);
    expect(kickoffs.map((at) => at.toISOString())).toEqual(['2026-12-14T12:00:00.000Z', '2026-12-14T13:00:00.000Z', '2026-12-14T14:00:00.000Z']);
  });
});
