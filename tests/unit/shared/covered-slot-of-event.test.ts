import { eventOfCoveredSlot, firstCoveredSlotOfEvent } from '@poolmaster/shared/domain';
import { buildCoveredSlot } from '../../factories';

// A playoff event covered round by round, then a week of its own, in play order.
const contest = {
  coveredSlots: [
    buildCoveredSlot({ seasonSlotId: 'wild-card', sportEventId: 'playoffs' }),
    buildCoveredSlot({ seasonSlotId: 'divisional', sportEventId: 'playoffs' }),
    buildCoveredSlot({ seasonSlotId: 'week-18', sportEventId: 'week' }),
  ],
};

describe('firstCoveredSlotOfEvent', () => {
  it('keeps an event covered by several slots on its first in play order, where its standings and board are kept', () => {
    expect(firstCoveredSlotOfEvent(contest, 'playoffs')).toBe('contest-slot-wild-card');
    expect(firstCoveredSlotOfEvent(contest, 'week')).toBe('contest-slot-week-18');
  });

  it('answers null for an event the contest covers no slot of', () => {
    expect(firstCoveredSlotOfEvent(contest, 'elsewhere')).toBeNull();
  });
});

describe('eventOfCoveredSlot', () => {
  it('names the event each covered slot sits in, every slot of a several-slot event included', () => {
    expect(eventOfCoveredSlot(contest, 'contest-slot-divisional')).toBe('playoffs');
    expect(eventOfCoveredSlot(contest, 'contest-slot-week-18')).toBe('week');
  });

  it('answers null for a slot the contest does not cover', () => {
    expect(eventOfCoveredSlot(contest, 'contest-slot-other')).toBeNull();
  });
});
