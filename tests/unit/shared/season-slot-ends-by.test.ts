import { expect } from '@jest/globals';
import { seasonSlotEndsBy, StartPrecision } from '@poolmaster/shared/domain';

describe('seasonSlotEndsBy (#3570)', () => {
  const lastDay = new Date('2027-04-11T00:00:00Z');

  it.each([
    ['west of UTC', 'America/New_York', '2027-04-12T04:00:00Z'],
    ['east of UTC', 'Australia/Sydney', '2027-04-11T14:00:00Z'],
    ['on UTC', 'UTC', '2027-04-12T00:00:00Z'],
  ])('reads a day-only end as the end of its last day in the league\'s zone, not 00:00 UTC, %s', (_side, zone, endsBy) => {
    expect(seasonSlotEndsBy({ endsAt: lastDay, endsAtPrecision: StartPrecision.DATE }, zone)).toEqual(new Date(endsBy));
  });

  it('reads a timed end as its own instant, and no end as none', () => {
    const timed = new Date('2027-04-11T22:30:00Z');
    expect(seasonSlotEndsBy({ endsAt: timed, endsAtPrecision: StartPrecision.DATE_TIME }, 'America/New_York')).toEqual(timed);
    expect(seasonSlotEndsBy({ endsAt: null, endsAtPrecision: null }, 'America/New_York')).toBeNull();
  });
});
