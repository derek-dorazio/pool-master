import { describe, expect, it } from 'vitest';
import {
  entryCurrentSlotStatus,
  entryEventStatus,
  entrySlotStatus,
  eventOfCurrentSlot,
  eventOfFirstSlot,
  eventOfLastSlot,
  eventOfSlot,
  hasContestEventStarted,
} from './contest-events';
import { buildContestSportEvent } from './test/contest-admin-fixtures';
import { coverageOfEvents } from './test/covered-slots';

const NOW = new Date('2026-09-15T12:00:00.000Z');

const week1 = buildContestSportEvent({ sportEventId: 'week-1', name: 'Week 1', startDate: '2026-09-06T17:00:00.000Z', status: 'COMPLETED' });
const week2 = buildContestSportEvent({ sportEventId: 'week-2', name: 'Week 2', startDate: '2026-09-20T17:00:00.000Z' });
const week3 = buildContestSportEvent({ sportEventId: 'week-3', name: 'Week 3', startDate: '2026-09-27T17:00:00.000Z' });

describe('hasContestEventStarted', () => {
  it('counts a scheduled event as started once its start time has passed, though its status still says scheduled', () => {
    expect(hasContestEventStarted({ startDate: '2026-09-15T11:59:00.000Z', status: 'SCHEDULED' }, NOW)).toBe(true);
  });

  it('counts an event starting at this very moment as started', () => {
    expect(hasContestEventStarted({ startDate: NOW.toISOString(), status: 'SCHEDULED' }, NOW)).toBe(true);
  });

  it('counts a scheduled event whose start is still ahead as not started', () => {
    expect(hasContestEventStarted({ startDate: '2026-09-15T12:01:00.000Z', status: 'SCHEDULED' }, NOW)).toBe(false);
  });

  it.each(['IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const)(
    'counts an event whose status is %s as started even when its start time is still ahead',
    (status) => {
      expect(hasContestEventStarted({ startDate: '2099-01-01T00:00:00.000Z', status }, NOW)).toBe(true);
    },
  );

  it.each(['DRAFT', 'SCHEDULED'] as const)(
    'counts a %s event whose start time is still ahead as not started',
    (status) => {
      expect(hasContestEventStarted({ startDate: '2099-01-01T00:00:00.000Z', status }, NOW)).toBe(false);
    },
  );
});

describe('the contest\'s current slot and its event', () => {
  it('opens on the event that plays the covered slot the API names current', () => {
    const sportEvents = [week1, week2, week3];
    const contest = { sportEvents, ...coverageOfEvents({ sportEvents }), currentSlotId: 'slot-week-2' };

    expect(eventOfCurrentSlot(contest)?.sportEventId).toBe('week-2');
  });

  it('names no current event when the API names no current slot', () => {
    const sportEvents = [week1];
    const contest = { sportEvents, ...coverageOfEvents({ sportEvents }), currentSlotId: null };

    expect(eventOfCurrentSlot(contest)).toBeNull();
  });
});

describe('eventOfFirstSlot and eventOfLastSlot', () => {
  it('name the events of the contest\'s first and last covered slots, in play order', () => {
    const sportEvents = [week1, week2, week3];
    const contest = { sportEvents, ...coverageOfEvents({ sportEvents }) };

    expect(eventOfFirstSlot(contest)?.sportEventId).toBe('week-1');
    expect(eventOfLastSlot(contest)?.sportEventId).toBe('week-3');
  });

  it('name one event for both when several covered slots are rounds of one event', () => {
    const sportEvents = [week1];
    const [round] = coverageOfEvents({ sportEvents }).coveredSlots;
    const rounds = [round, { ...round, seasonSlotId: 'slot-r2' }];

    expect(eventOfFirstSlot({ sportEvents, coveredSlots: rounds })?.sportEventId).toBe('week-1');
    expect(eventOfLastSlot({ sportEvents, coveredSlots: rounds })?.sportEventId).toBe('week-1');
  });

  it('return null for a contest that covers no slot, or a slot no event plays yet', () => {
    const [slot] = coverageOfEvents({ sportEvents: [week1] }).coveredSlots;

    expect(eventOfFirstSlot({ sportEvents: [], coveredSlots: [] })).toBeNull();
    expect(eventOfLastSlot({ sportEvents: [], coveredSlots: [] })).toBeNull();
    expect(eventOfSlot({ sportEvents: [week1] }, { ...slot, sportEventId: null })).toBeNull();
  });
});

describe('entryEventStatus', () => {
  const entry = {
    slots: [
      { contestSeasonSlotId: 'slot-week-1', status: 'SUBMITTED' as const, submittedAt: '2026-09-05T00:00:00.000Z' },
      { contestSeasonSlotId: 'slot-week-2', status: 'DRAFT' as const, submittedAt: null },
    ],
  };
  // Each week's covered slot names the entry slot its picks are kept on (18.A0).
  const contest = {
    coveredSlots: coverageOfEvents({ sportEvents: ['week-1', 'week-2', 'week-3'].map((sportEventId) => buildContestSportEvent({ sportEventId })) })
      .coveredSlots.map((slot) => ({ ...slot, entrySlotId: `slot-${slot.sportEventId ?? ''}` })),
  };

  it('reads the entry\'s status on the entry slot the API names for the event', () => {
    expect(entryEventStatus(entry, contest, 'week-1')).toBe('SUBMITTED');
    expect(entryEventStatus(entry, contest, 'week-2')).toBe('DRAFT');
  });

  it('defaults to DRAFT for an event whose entry slot the entry has no row on yet', () => {
    expect(entryEventStatus(entry, contest, 'week-3')).toBe('DRAFT');
  });

  it('defaults to DRAFT when no event, or one the contest does not cover, is named', () => {
    expect(entryEventStatus(entry, contest, null)).toBe('DRAFT');
    expect(entryEventStatus(entry, contest, undefined)).toBe('DRAFT');
    expect(entryEventStatus(entry, contest, 'week-9')).toBe('DRAFT');
  });
});

describe('entrySlotStatus and entryCurrentSlotStatus', () => {
  // A season of two weeks, each its own covered slot picked on its own entry slot (18.A0).
  const { coveredSlots } = coverageOfEvents({ sportEvents: ['week-1', 'week-2'].map((sportEventId) => buildContestSportEvent({ sportEventId })) });
  const [week1, week2] = coveredSlots;
  const entry = {
    slots: [{ contestSeasonSlotId: week1.entrySlotId, status: 'SUBMITTED' as const, submittedAt: '2026-09-05T00:00:00.000Z' }],
  };

  it('reads the entry\'s status on the slot\'s own entry slot, and DRAFT for a slot it has no row on or no slot', () => {
    expect(entrySlotStatus(entry, week1)).toBe('SUBMITTED');
    expect(entrySlotStatus(entry, week2)).toBe('DRAFT');
    expect(entrySlotStatus(entry, null)).toBe('DRAFT');
  });

  it('reads the entry\'s status for the slot the contest opens on, as the API names it', () => {
    expect(entryCurrentSlotStatus(entry, { coveredSlots, currentSlotId: week1.seasonSlotId })).toBe('SUBMITTED');
    expect(entryCurrentSlotStatus(entry, { coveredSlots, currentSlotId: week2.seasonSlotId })).toBe('DRAFT');
    expect(entryCurrentSlotStatus(entry, { coveredSlots, currentSlotId: null })).toBe('DRAFT');
  });
});
