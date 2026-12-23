/**
 * An event's shown name (#2314): its stored name, else a week event's league and week number,
 * worked out once by `eventNameOf` and worded once by `eventNameLabel`.
 */
import { expect } from '@jest/globals';
import { eventNameLabel } from '@poolmaster/shared/display-strings';
import { compareEventNames, EventGrouping, eventNameOf, eventNameSourceOf, EventNameSetBy, ProviderSyncKind, SlotKind, type HandEntryState } from '@poolmaster/shared/domain';

const WEEK_5 = { slotKind: SlotKind.WEEK, weekNumber: 5 };

describe('eventNameOf', () => {
  it('answers an event\'s stored name over its week, so a slot\'s or competition\'s proper name wins', () => {
    expect(eventNameOf({ id: 'e1', name: 'Super Bowl LXI' }, { leagueName: 'NFL', slots: [WEEK_5] }))
      .toEqual({ name: 'Super Bowl LXI', weekName: null });
  });

  it('answers a nameless week event by its league\'s name and its WEEK slot\'s number, skipping slots of other kinds', () => {
    expect(eventNameOf({ id: 'e1', name: null }, { leagueName: 'NFL', slots: [{ slotKind: SlotKind.FINAL, weekNumber: null }, WEEK_5] }))
      .toEqual({ name: null, weekName: { league: 'NFL', weekNumber: 5 } });
  });

  it('refuses a nameless event that covers no numbered week slot rather than make a name up', () => {
    expect(() => eventNameOf({ id: 'e1', name: null }, null)).toThrow('Sport event e1 has no name and covers no week slot.');
    expect(() => eventNameOf({ id: 'e1', name: null }, { leagueName: 'NFL', slots: [{ slotKind: SlotKind.WEEK, weekNumber: null }] })).toThrow('covers no week slot');
  });
});

describe('eventNameSourceOf (#3285)', () => {
  const SYNCED = { testEvent: false, fedKinds: [ProviderSyncKind.EVENTS] };
  const HAND_MADE_TEST = { testEvent: true, fedKinds: [] };
  const LOADED_TEST = { testEvent: true, fedKinds: [ProviderSyncKind.EVENTS] };
  const perSlot = (slotKind: SlotKind, slotName: string | null, handEntry: HandEntryState = SYNCED) => ({ handEntry, eventGrouping: EventGrouping.EVENT_PER_SLOT, slotKind, slotName });
  const oneEvent = (competitionName: string | null, handEntry: HandEntryState = SYNCED) => ({ handEntry, eventGrouping: EventGrouping.ONE_EVENT, competitionName });

  it('answers the feed for a tournament of a competition with no proper name and for a nameless slot that is no week, so only those names are a root admin\'s to correct', () => {
    expect([eventNameSourceOf(oneEvent(null)), eventNameSourceOf(perSlot(SlotKind.FINAL, null))]).toEqual([{ setBy: EventNameSetBy.FEED }, { setBy: EventNameSetBy.FEED }]);
  });

  it('answers the competition with its name for a one-event competition that has one, and the slot definition for a bowl\'s proper name or a nameless week', () => {
    expect([eventNameSourceOf(oneEvent('Ryder Cup')), eventNameSourceOf(perSlot(SlotKind.FINAL, 'Rose Bowl')), eventNameSourceOf(perSlot(SlotKind.WEEK, null))]).toEqual([
      { setBy: EventNameSetBy.COMPETITION, name: 'Ryder Cup' },
      { setBy: EventNameSetBy.SLOT_DEFINITION, name: 'Rose Bowl' },
      { setBy: EventNameSetBy.SLOT_DEFINITION, name: null },
    ]);
  });

  it('answers the admin for a test event no provider feeds whatever its competition or slot names, as the root admin who made it names it', () => {
    expect([eventNameSourceOf(oneEvent('Ryder Cup', HAND_MADE_TEST)), eventNameSourceOf(perSlot(SlotKind.WEEK, null, HAND_MADE_TEST))]).toEqual([{ setBy: EventNameSetBy.ADMIN }, { setBy: EventNameSetBy.ADMIN }]);
  });

  it('answers a test event loaded as documents as any synced event, so its name is the feed\'s and an edit is an override (#3290)', () => {
    expect([eventNameSourceOf(oneEvent(null, LOADED_TEST)), eventNameSourceOf(oneEvent('Ryder Cup', LOADED_TEST))]).toEqual([{ setBy: EventNameSetBy.FEED }, { setBy: EventNameSetBy.COMPETITION, name: 'Ryder Cup' }]);
  });
});

describe('compareEventNames', () => {
  it('orders events by name or league, then week events by week number rather than by their worded name', () => {
    const week10 = { name: null, weekName: { league: 'NFL', weekNumber: 10 } };
    const week9 = { name: null, weekName: { league: 'NFL', weekNumber: 9 } };
    const masters = { name: 'Masters Tournament', weekName: null };

    expect([week10, masters, week9].sort(compareEventNames)).toEqual([masters, week9, week10]);
  });
});

describe('eventNameLabel', () => {
  it('shows a stored name as it is, and fills the week wording from a week event\'s league and number', () => {
    expect(eventNameLabel({ name: 'The Masters', weekName: null })).toBe('The Masters');
    expect(eventNameLabel({ name: null, weekName: { league: 'Premier League', weekNumber: 12 } })).toBe('Premier League Week 12');
  });

  it('refuses an event name with neither part instead of showing a blank name', () => {
    expect(() => eventNameLabel({ name: null, weekName: null })).toThrow('neither a name nor a week name');
  });
});
