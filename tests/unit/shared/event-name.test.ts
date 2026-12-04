/**
 * An event's shown name (#2314): its stored name, else a week event's league and week number,
 * worked out once by `eventNameOf` and worded once by `eventNameLabel`.
 */
import { expect } from '@jest/globals';
import { eventNameLabel, eventSearchWords } from '@poolmaster/shared/display-strings';
import { compareEventNames, EventGrouping, eventNameOf, isWeekEventSlot, SlotKind } from '@poolmaster/shared/domain';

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

describe('isWeekEventSlot', () => {
  it('stores no name only for a WEEK slot of a competition that makes an event per slot', () => {
    expect(isWeekEventSlot({ eventGrouping: EventGrouping.EVENT_PER_SLOT, slotKind: SlotKind.WEEK })).toBe(true);
    expect(isWeekEventSlot({ eventGrouping: EventGrouping.EVENT_PER_SLOT, slotKind: SlotKind.FINAL })).toBe(false);
    expect(isWeekEventSlot({ eventGrouping: EventGrouping.ONE_EVENT, slotKind: SlotKind.WEEK })).toBe(false);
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

describe('eventSearchWords', () => {
  it('splits a search into words, reads a whole number as a week number too, and leaves out the word for a week, so the shown name of a week event finds it', () => {
    expect(eventSearchWords('  NFL Week 5 ')).toEqual([{ text: 'NFL', weekNumber: null }, { text: '5', weekNumber: 5 }]);
    expect(eventSearchWords('masters 2026')).toEqual([{ text: 'masters', weekNumber: null }, { text: '2026', weekNumber: 2026 }]);
  });

  it('keeps the word for a week when it is the whole search, to look for it in stored names', () => {
    expect(eventSearchWords('week')).toEqual([{ text: 'week', weekNumber: null }]);
  });
});
