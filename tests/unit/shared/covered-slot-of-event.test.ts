import { ContestType, entryOnlySlotOf, eventOfCoveredSlot, firstCoveredSlotOfEvent, hasSeveralResults, startingSlotOf, type ContestCoveredSlot } from '@poolmaster/shared/domain';
import { buildCoveredSlot } from '../../factories';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

// A playoff event covered round by round, then a week of its own, in play order.
const contest = {
  coveredSlots: [
    buildCoveredSlot({ seasonSlotId: 'wild-card', sportEventId: 'playoffs' }),
    buildCoveredSlot({ seasonSlotId: 'divisional', sportEventId: 'playoffs' }),
    buildCoveredSlot({ seasonSlotId: 'week-18', sportEventId: 'week' }),
  ],
};

describe('startingSlotOf', () => {
  const later = buildCoveredSlot({ seasonSlotId: 'later', sportEventId: 'later-event', playOrder: 1 });

  it('answers the slot first in play order when the list holds a later one first, for the contest and for its one entry slot', () => {
    const coveredSlots = [later, buildCoveredSlot({ seasonSlotId: 'start', sportEventId: 'first-event', playOrder: 0 })];

    expect(startingSlotOf({ coveredSlots })).toMatchObject({ seasonSlotId: 'start', sportEventId: 'first-event' });
    expect(entryOnlySlotOf({ typeDefinition: typeDefinitionOf(ContestType.TIERED), coveredSlots })).toBe('contest-slot-start');
  });

  it('keeps a starting slot no event plays yet, so a later slot\'s event never passes for the one the contest starts on', () => {
    expect(startingSlotOf({ coveredSlots: [buildCoveredSlot({ seasonSlotId: 'start', playOrder: 0 }), later] })).toMatchObject({ seasonSlotId: 'start', sportEventId: null });
  });

  it('answers undefined for a contest that covers no slot', () => {
    const coveredSlots: ContestCoveredSlot[] = [];

    expect(startingSlotOf({ coveredSlots })).toBeUndefined();
  });
});

describe('hasSeveralResults', () => {
  const [wildCard, divisional, week18] = contest.coveredSlots;
  const unplayed = buildCoveredSlot({ seasonSlotId: 'later' });

  it.each([
    { name: 'a pick\'em over two slots of one event, each ranked on its own', type: ContestType.PICK_EM, coveredSlots: [wildCard, divisional], several: true },
    { name: 'a pick\'em over one slot', type: ContestType.PICK_EM, coveredSlots: [wildCard], several: false },
    { name: 'a lineup over two slots of one event, ranked over them together', type: ContestType.TIERED, coveredSlots: [wildCard, divisional], several: false },
    { name: 'a lineup over two events', type: ContestType.TIERED, coveredSlots: [divisional, week18], several: true },
    { name: 'a lineup whose second slot no event plays yet', type: ContestType.TIERED, coveredSlots: [wildCard, unplayed], several: false },
  ])('answers $several for $name', ({ type, coveredSlots, several }) => {
    expect(hasSeveralResults({ typeDefinition: typeDefinitionOf(type), coveredSlots })).toBe(several);
  });
});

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
