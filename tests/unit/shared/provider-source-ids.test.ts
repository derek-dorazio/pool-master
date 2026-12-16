import { eventFeedRef, eventProviderNameOf, feedEventIdOf, eventSyncKindsOf, SportEventStatus, isProviderSyncedEvent, ProviderCode, providerCodeOfSourceId, ProviderSyncKind, ProviderHealthStatus, providerHealthOfRuns, providerSourceIdOf } from '@poolmaster/shared/domain';
import { reg } from '../../support/provider-places';

// The providerId a Provider row's events carry, and back: a scheduled sync of synced leagues asks
// only providers with a row, so a feed with none (the QA mock) syncs no league.

describe('provider source ids', () => {
  it('reads every Provider code back from the source id its events carry', () => {
    for (const code of Object.values(ProviderCode)) {
      expect(providerCodeOfSourceId(providerSourceIdOf(code))).toBe(code);
    }
  });

  it('gives BALLDONTLIE\'s events the adapter id balldontlie', () => {
    expect(providerSourceIdOf(ProviderCode.BALLDONTLIE)).toBe('balldontlie');
  });

  it('names no Provider code for a source id no Provider row has, such as the mock feed\'s', () => {
    expect(providerCodeOfSourceId('mock-contest-feed')).toBeUndefined();
    expect(providerCodeOfSourceId('')).toBeUndefined();
  });
});

describe('where a synced event is read at its provider (#2004, #2338, #3288)', () => {
  const balldontlie = { providerCode: ProviderCode.BALLDONTLIE, providerName: 'BALLDONTLIE', externalId: '1133' };
  const everyKindFrom = (providerId: string) => Object.values(ProviderSyncKind).map((syncKind) => ({ syncKind, providerId }));

  it('reads the id the league\'s sync provider gave an event it names, with that provider\'s adapter id and name', () => {
    const event = { providerMappings: [balldontlie], syncProviderId: 'balldontlie', kindSyncProviders: everyKindFrom('balldontlie'), syncProviderName: 'BALLDONTLIE' };

    expect(eventFeedRef(event, ProviderSyncKind.SCORES)).toEqual({ providerId: 'balldontlie', externalId: '1133' });
    expect(isProviderSyncedEvent(event)).toBe(true);
    expect(eventProviderNameOf(event)).toBe('BALLDONTLIE');
  });

  it('reads an event found by its Season slots as synced by its league\'s provider with no id of its own', () => {
    const event = { providerMappings: [], syncProviderId: 'balldontlie', kindSyncProviders: everyKindFrom('balldontlie'), syncProviderName: 'BALLDONTLIE' };

    expect(eventFeedRef(event, ProviderSyncKind.FIELD)).toEqual({ providerId: 'balldontlie', externalId: null });
    expect(isProviderSyncedEvent(event)).toBe(true);
    expect(eventProviderNameOf(event)).toBe('BALLDONTLIE');
  });

  it('reads none for an event no provider syncs (a test event, or a league no provider syncs), even one a provider once gave an id', () => {
    const event: { providerMappings: Array<typeof balldontlie>; kindSyncProviders: []; syncProviderId?: string; syncProviderName?: string } = { providerMappings: [balldontlie], kindSyncProviders: [] };

    expect(eventFeedRef(event, ProviderSyncKind.SCORES)).toBeUndefined();
    expect(isProviderSyncedEvent(event)).toBe(false);
    expect(eventProviderNameOf(event)).toBeNull();
  });

  it('reads no own id when the league\'s sync provider is another than the one with an id for the event', () => {
    expect(eventFeedRef({ providerMappings: [balldontlie], kindSyncProviders: everyKindFrom('other-feed') }, ProviderSyncKind.SCORES)).toEqual({ providerId: 'other-feed', externalId: null });
  });

  it('reads each sync kind at its own kind\'s provider, and none for a kind the league does not sync', () => {
    const event = { providerMappings: [balldontlie], kindSyncProviders: [{ syncKind: ProviderSyncKind.SCORES, providerId: 'balldontlie' }, { syncKind: ProviderSyncKind.FIELD, providerId: 'poolmaster' }] };

    expect(eventFeedRef(event, ProviderSyncKind.SCORES)).toEqual({ providerId: 'balldontlie', externalId: '1133' });
    expect(eventFeedRef(event, ProviderSyncKind.FIELD)).toEqual({ providerId: 'poolmaster', externalId: null });
    expect(eventFeedRef(event, ProviderSyncKind.BOX_SCORES)).toBeUndefined();
  });
});

describe('the id a sync asks its provider by (#2338)', () => {
  const scope = { providerSeasonId: '2027', slotPlaces: [{ seasonSlotId: 'slot-REG:5', place: reg(5) }] };

  it('is the event\'s own id at the provider when it has one, whatever its scope', () => {
    expect(feedEventIdOf({ providerId: 'balldontlie', externalId: '1133' }, scope)).toBe('1133');
  });

  it('is the Season\'s provider id for an event found by its slots, read by their codes', () => {
    expect(feedEventIdOf({ providerId: 'balldontlie', externalId: null }, scope)).toBe('2027');
  });

  it('is the Season\'s provider id for an event found by slots with no code, which a provider reads as its whole Season (10h.2d)', () => {
    expect(feedEventIdOf({ providerId: 'balldontlie', externalId: null }, { providerSeasonId: '2027' })).toBe('2027');
  });

  it('is none for an event with no own id and no Season id to read it by', () => {
    expect(feedEventIdOf({ providerId: 'balldontlie', externalId: null }, { ...scope, providerSeasonId: null })).toBeNull();
    expect(feedEventIdOf({ providerId: 'balldontlie', externalId: null }, null)).toBeNull();
  });
});

describe('the sync kinds a root admin can run on an event now (#2234)', () => {
  const now = new Date('2026-12-02T12:00:00.000Z');
  const endedAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
  const synced = { syncProviderId: 'balldontlie', syncCorrectionHours: 72, endDate: endedAgo(1) };

  it.each([
    [SportEventStatus.DRAFT, ['FIELD']],
    [SportEventStatus.SCHEDULED, ['FIELD', 'SCORES']],
    [SportEventStatus.IN_PROGRESS, ['FIELD', 'SCORES']],
    [SportEventStatus.COMPLETED, ['FIELD', 'SCORES']],
    [SportEventStatus.CANCELLED, []],
  ])('a synced %s event an hour past its end runs %j: its field from draft to completed, its scores once scheduled, since a first score is what starts it, in play, and completed within its correction window (#2618, #2640)', (status, kinds) => {
    expect(eventSyncKindsOf({ ...synced, status }, now)).toEqual(kinds);
  });

  it('a completed event runs its field and scores syncs until its correction window closes, and none after it (#2640)', () => {
    const completed = { ...synced, status: SportEventStatus.COMPLETED };

    expect(eventSyncKindsOf({ ...completed, endDate: endedAgo(72) }, now)).toEqual(['FIELD', 'SCORES']);
    expect(eventSyncKindsOf({ ...completed, endDate: endedAgo(73) }, now)).toEqual([]);
    expect(eventSyncKindsOf({ ...completed, endDate: endedAgo(24 * 365) }, now)).toEqual([]);
  });

  it('a completed event with no stored end has no window to be within, so it runs no field sync', () => {
    expect(eventSyncKindsOf({ ...synced, endDate: undefined, status: SportEventStatus.COMPLETED }, now)).toEqual([]);
  });

  it('an event no provider syncs, such as a test event, runs no sync kind even in play', () => {
    expect(eventSyncKindsOf({ status: SportEventStatus.IN_PROGRESS }, now)).toEqual([]);
  });
});

describe('providerHealthOfRuns', () => {
  it('is unknown with no runs counted, or none finished', () => {
    expect(providerHealthOfRuns(undefined)).toEqual({ status: null, errorRate: null });
    expect(providerHealthOfRuns({ finished: 0, failed: 0 })).toEqual({ status: null, errorRate: null });
  });

  it('is HEALTHY when none failed, DEGRADED when some did, and DOWN when all did, with the failed share as the error rate', () => {
    expect(providerHealthOfRuns({ finished: 5, failed: 0 })).toEqual({ status: ProviderHealthStatus.HEALTHY, errorRate: 0 });
    expect(providerHealthOfRuns({ finished: 4, failed: 1 })).toEqual({ status: ProviderHealthStatus.DEGRADED, errorRate: 0.25 });
    expect(providerHealthOfRuns({ finished: 3, failed: 3 })).toEqual({ status: ProviderHealthStatus.DOWN, errorRate: 1 });
  });
});
