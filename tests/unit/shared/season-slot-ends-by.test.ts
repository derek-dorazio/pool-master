import { expect } from '@jest/globals';
import { eventSyncKindsOf, hasSeasonSlotEnded, seasonSlotEndsBy, sportEventEndsBy, SportEventStatus, StartPrecision, ProviderCode, ProviderSyncKind } from '@poolmaster/shared/domain';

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

describe('hasSeasonSlotEnded (#3570)', () => {
  it('says a day-only end has passed only once its last day has ended in the league\'s zone, and a slot with no end never has', () => {
    const dayOnly = { endsAt: new Date('2027-04-11T00:00:00Z'), endsAtPrecision: StartPrecision.DATE };

    expect([
      hasSeasonSlotEnded(dayOnly, 'America/New_York', new Date('2027-04-12T03:59:00Z')),
      hasSeasonSlotEnded(dayOnly, 'America/New_York', new Date('2027-04-12T04:00:00Z')),
      hasSeasonSlotEnded({ endsAt: null, endsAtPrecision: null }, 'America/New_York', new Date('2030-01-01T00:00:00Z')),
    ]).toEqual([false, true, false]);
  });
});

describe('sportEventEndsBy (#3570)', () => {
  const lastDay = new Date('2027-04-11T00:00:00Z');

  it('reads a day-only event end as the end of its last day in the league\'s zone, a timed one as its instant, and none as none', () => {
    expect(sportEventEndsBy({ endDate: lastDay, endDatePrecision: StartPrecision.DATE }, 'America/New_York')).toEqual(new Date('2027-04-12T04:00:00Z'));
    expect(sportEventEndsBy({ endDate: lastDay, endDatePrecision: StartPrecision.DATE_TIME }, 'America/New_York')).toEqual(lastDay);
    expect(sportEventEndsBy({ endDate: null, endDatePrecision: null }, 'America/New_York')).toBeNull();
  });

  it('keeps a completed event with a day-only end in its correction window until the window passes the end of its last local day, not 00:00 UTC', () => {
    const endsBy = sportEventEndsBy({ endDate: lastDay, endDatePrecision: StartPrecision.DATE }, 'America/New_York') ?? undefined;
    const event = { status: SportEventStatus.COMPLETED, endsBy, syncProviderCode: ProviderCode.BALLDONTLIE, kindSyncProviders: [{ syncKind: ProviderSyncKind.SCORES }], syncCorrectionHours: 24, slotDefinitions: [], holdsUndecidedGame: false };

    // 24 hours after 00:00 UTC the stored instant would have closed the window; the local day's end keeps it open.
    expect(eventSyncKindsOf(event, new Date('2027-04-12T06:00:00Z'))).toContain(ProviderSyncKind.SCORES);
    expect(eventSyncKindsOf(event, new Date('2027-04-13T04:00:01Z'))).toEqual([]);
  });
});
