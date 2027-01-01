import { eventFeedRef, eventProviderNameOf, feedEventIdOf, eventSyncKindsOf, eventTakesAdminResults, eventTakesScores, MatchFormat, SlotKind, SportEventStatus, isProviderSyncedEvent, ProviderCode, ProviderSyncKind, ProviderHealthStatus, providerHealthOfRuns } from '@poolmaster/shared/domain';
import { reg } from '../../support/provider-places';
import { ofKind } from '../../support/slot-kind-definitions';

describe('where a synced event is read at its provider (#2004, #2338, #3288)', () => {
  const balldontlie = { providerCode: ProviderCode.BALLDONTLIE, providerName: 'BALLDONTLIE', externalId: '1133' };
  const everyKindFrom = (providerCode: ProviderCode) => Object.values(ProviderSyncKind).map((syncKind) => ({ syncKind, providerCode }));

  it('reads the id the league\'s sync provider gave an event it names, with that provider\'s code and name', () => {
    const event = { providerMappings: [balldontlie], syncProviderCode: ProviderCode.BALLDONTLIE, kindSyncProviders: everyKindFrom(ProviderCode.BALLDONTLIE), syncProviderName: 'BALLDONTLIE' };

    expect(eventFeedRef(event, ProviderSyncKind.SCORES)).toEqual({ providerCode: ProviderCode.BALLDONTLIE, externalId: '1133' });
    expect(isProviderSyncedEvent(event)).toBe(true);
    expect(eventProviderNameOf(event)).toBe('BALLDONTLIE');
  });

  it('reads an event found by its Season slots as synced by its league\'s provider with no id of its own', () => {
    const event = { providerMappings: [], syncProviderCode: ProviderCode.BALLDONTLIE, kindSyncProviders: everyKindFrom(ProviderCode.BALLDONTLIE), syncProviderName: 'BALLDONTLIE' };

    expect(eventFeedRef(event, ProviderSyncKind.FIELD)).toEqual({ providerCode: ProviderCode.BALLDONTLIE, externalId: null });
    expect(isProviderSyncedEvent(event)).toBe(true);
    expect(eventProviderNameOf(event)).toBe('BALLDONTLIE');
  });

  it('reads none for an event no provider syncs (a test event, or a league no provider syncs), even one a provider once gave an id', () => {
    const event: { providerMappings: Array<typeof balldontlie>; kindSyncProviders: []; syncProviderCode?: ProviderCode; syncProviderName?: string } = { providerMappings: [balldontlie], kindSyncProviders: [] };

    expect(eventFeedRef(event, ProviderSyncKind.SCORES)).toBeUndefined();
    expect(isProviderSyncedEvent(event)).toBe(false);
    expect(eventProviderNameOf(event)).toBeNull();
  });

  it('reads no own id when the league\'s sync provider is another than the one with an id for the event', () => {
    expect(eventFeedRef({ providerMappings: [balldontlie], kindSyncProviders: everyKindFrom(ProviderCode.POOLMASTER) }, ProviderSyncKind.SCORES)).toEqual({ providerCode: ProviderCode.POOLMASTER, externalId: null });
  });

  it('reads each sync kind at its own kind\'s provider, and none for a kind the league does not sync', () => {
    const event = { providerMappings: [balldontlie], kindSyncProviders: [{ syncKind: ProviderSyncKind.SCORES, providerCode: ProviderCode.BALLDONTLIE }, { syncKind: ProviderSyncKind.FIELD, providerCode: ProviderCode.POOLMASTER }] };

    expect(eventFeedRef(event, ProviderSyncKind.SCORES)).toEqual({ providerCode: ProviderCode.BALLDONTLIE, externalId: '1133' });
    expect(eventFeedRef(event, ProviderSyncKind.FIELD)).toEqual({ providerCode: ProviderCode.POOLMASTER, externalId: null });
    expect(eventFeedRef(event, ProviderSyncKind.BOX_SCORES)).toBeUndefined();
  });
});

describe('the id a sync asks its provider by (#2338)', () => {
  const scope = { providerSeasonId: '2027', slotPlaces: [{ seasonSlotId: 'slot-REG:5', place: reg(5) }] };

  it('is the event\'s own id at the provider when it has one, whatever its scope', () => {
    expect(feedEventIdOf({ providerCode: ProviderCode.BALLDONTLIE, externalId: '1133' }, scope)).toBe('1133');
  });

  it('is the Season\'s provider id for an event found by its slots, read by their codes', () => {
    expect(feedEventIdOf({ providerCode: ProviderCode.BALLDONTLIE, externalId: null }, scope)).toBe('2027');
  });

  it('is the Season\'s provider id for an event found by slots with no code, which a provider reads as its whole Season (10h.2d)', () => {
    expect(feedEventIdOf({ providerCode: ProviderCode.BALLDONTLIE, externalId: null }, { providerSeasonId: '2027' })).toBe('2027');
  });

  it('is none for an event with no own id and no Season id to read it by', () => {
    expect(feedEventIdOf({ providerCode: ProviderCode.BALLDONTLIE, externalId: null }, { ...scope, providerSeasonId: null })).toBeNull();
    expect(feedEventIdOf({ providerCode: ProviderCode.BALLDONTLIE, externalId: null }, null)).toBeNull();
  });
});

describe('the sync kinds a root admin can run on an event now (#2234)', () => {
  const now = new Date('2026-12-02T12:00:00.000Z');
  const endedAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
  const knockout = [{ ...ofKind(SlotKind.SEMIFINAL), matchFormat: MatchFormat.HEAD_TO_HEAD }];
  const bothKinds = [{ syncKind: ProviderSyncKind.FIELD }, { syncKind: ProviderSyncKind.SCORES }];
  const synced = { syncProviderCode: ProviderCode.BALLDONTLIE, kindSyncProviders: bothKinds, syncCorrectionHours: 72, endsBy: endedAgo(1), slotDefinitions: knockout, holdsUndecidedGame: false };

  it.each([
    [SportEventStatus.DRAFT, ['FIELD']],
    [SportEventStatus.SCHEDULED, ['FIELD', 'SCORES']],
    [SportEventStatus.IN_PROGRESS, ['FIELD', 'SCORES']],
    [SportEventStatus.COMPLETED, ['FIELD', 'SCORES']],
    [SportEventStatus.CANCELLED, []],
  ])('a synced %s knockout event an hour past its end runs %j: its field from draft to completed, its scores once scheduled, since a first score is what starts it, in play, and completed within its correction window (#2618, #2640)', (status, kinds) => {
    expect(eventSyncKindsOf({ ...synced, status }, now)).toEqual(kinds);
  });

  it('a completed event runs its field and scores syncs until its correction window closes, and none after it (#2640)', () => {
    const completed = { ...synced, status: SportEventStatus.COMPLETED };

    expect(eventSyncKindsOf({ ...completed, endsBy: endedAgo(72) }, now)).toEqual(['FIELD', 'SCORES']);
    expect(eventSyncKindsOf({ ...completed, endsBy: endedAgo(73) }, now)).toEqual([]);
    expect(eventSyncKindsOf({ ...completed, endsBy: endedAgo(24 * 365) }, now)).toEqual([]);
  });

  it('a completed event that still holds a Game not decided runs its scores sync past its correction window, and its field sync only within it (#3786)', () => {
    const completed = { ...synced, status: SportEventStatus.COMPLETED, holdsUndecidedGame: true };

    expect(eventSyncKindsOf({ ...completed, endsBy: endedAgo(24 * 365) }, now)).toEqual(['SCORES']);
    expect(eventSyncKindsOf({ ...completed, endsBy: undefined }, now)).toEqual(['SCORES']);
    expect(eventTakesScores({ ...completed, endsBy: endedAgo(24 * 365) }, now)).toBe(true);
  });

  it('a cancelled event takes no scores, though a Game of it was never decided (#3786)', () => {
    expect(eventTakesScores({ ...synced, status: SportEventStatus.CANCELLED, holdsUndecidedGame: true }, now)).toBe(false);
  });

  it('a completed event with no stored end has no window to be within, so it runs no field sync', () => {
    expect(eventSyncKindsOf({ ...synced, endsBy: undefined, status: SportEventStatus.COMPLETED }, now)).toEqual([]);
  });

  it('an event no provider syncs runs no sync kind even in play', () => {
    expect(eventSyncKindsOf({ status: SportEventStatus.IN_PROGRESS, slotDefinitions: knockout, kindSyncProviders: [], holdsUndecidedGame: false }, now)).toEqual([]);
  });

  it('runs only the kinds a provider syncs the event by: a test event whose scores alone are loaded as documents runs its scores sync and no field sync (#3290)', () => {
    expect(eventSyncKindsOf({ ...synced, status: SportEventStatus.IN_PROGRESS, kindSyncProviders: [{ syncKind: ProviderSyncKind.SCORES }] }, now)).toEqual(['SCORES']);
  });

  it('a synced draft week of games runs its scores sync as well as its field (#3278), so a root admin can read a rating week\'s finals', () => {
    expect(eventSyncKindsOf({ ...synced, status: SportEventStatus.DRAFT, slotDefinitions: [{ ...ofKind(SlotKind.WEEK), matchFormat: MatchFormat.HEAD_TO_HEAD }] }, now)).toEqual(['FIELD', 'SCORES']);
  });
});

describe('whether an event takes its feed\'s scores (#3278)', () => {
  const now = new Date('2026-12-02T12:00:00.000Z');
  const week = { ...ofKind(SlotKind.WEEK), matchFormat: MatchFormat.HEAD_TO_HEAD };
  const groupMatchday = week;
  const round = { ...ofKind(SlotKind.QUARTERFINAL), matchFormat: MatchFormat.HEAD_TO_HEAD };
  const golfRound = { ...ofKind(SlotKind.TOURNAMENT), matchFormat: MatchFormat.FIELD };
  const draft = (slotDefinitions: Parameters<typeof eventTakesScores>[0]['slotDefinitions']) => eventTakesScores({ status: SportEventStatus.DRAFT, slotDefinitions, holdsUndecidedGame: false }, now);

  it('takes them on a draft of one week of games, whose pairings are the feed\'s own games', () => {
    expect(draft([week])).toBe(true);
  });

  it('takes none on a draft with a knockout round, whose bracket can still change before release', () => {
    expect(draft([round])).toBe(false);
  });

  it('takes none on a draft played as a field, such as a golf tournament', () => {
    expect(draft([golfRound])).toBe(false);
  });

  it('takes none on a draft that covers no slot', () => {
    expect(draft([])).toBe(false);
  });

  it('takes none on a tournament draft of group matchdays and knockout rounds in one event', () => {
    expect(draft([groupMatchday, round])).toBe(false);
  });

  it('takes them on a released knockout event whatever its slots, as before', () => {
    expect(eventTakesScores({ status: SportEventStatus.SCHEDULED, slotDefinitions: [round], holdsUndecidedGame: false }, now)).toBe(true);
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

describe('whether a root admin may enter a result on an event (#3798)', () => {
  const knockout = [{ ...ofKind(SlotKind.SEMIFINAL), matchFormat: MatchFormat.HEAD_TO_HEAD }];
  const roundsOfGames = [{ ...ofKind(SlotKind.WEEK), matchFormat: MatchFormat.HEAD_TO_HEAD }];

  it.each([
    [SportEventStatus.SCHEDULED, true],
    [SportEventStatus.IN_PROGRESS, true],
    [SportEventStatus.COMPLETED, true],
    [SportEventStatus.CANCELLED, false],
    [SportEventStatus.DRAFT, false],
  ])('a %s knockout event takes a root admin\'s result: %s, with no correction window asked, since the window bounds only the feed', (status, takes) => {
    expect(eventTakesAdminResults({ status, slotDefinitions: knockout })).toBe(takes);
  });

  it('a draft that plays only rounds of games takes a root admin\'s result, as it takes the feed\'s (#3278)', () => {
    expect(eventTakesAdminResults({ status: SportEventStatus.DRAFT, slotDefinitions: roundsOfGames })).toBe(true);
  });
});
