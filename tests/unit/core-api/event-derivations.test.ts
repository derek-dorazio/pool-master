import type { UnitOfWork } from '@poolmaster/shared/db';
import { EventWrite, type EventChange } from '../../../packages/core-api/src/modules/events/event-derivations';
import { EventDerivations } from '../../../packages/core-api/src/modules/events/event-derivations';
import { buildSportEvent } from '../../factories';
import { passThroughUnitOfWork } from '../../support/unit-of-work';

// An event's derived facts are written in its writer's unit of work, each step reading what the
// last wrote (#3111): the facts the writer's change can move first, then every status.
function derivations(unitOfWork: UnitOfWork = passThroughUnitOfWork, slotsFail = false) {
  const steps: string[] = [];
  const step = (name: string, changedCount: number) => async (...args: unknown[]) => {
    steps.push(`${name}(${args.map((arg) => JSON.stringify(arg)).join(', ')})`);
    return { changedCount, replacedCount: 0 };
  };
  const service = new EventDerivations({
    dates: { refreshFromGames: step('dates', 1) },
    locks: { refreshEventLocks: step('locks', 1) },
    tiebreakers: { refresh: step('tiebreakers', 1) },
    slotStatuses: {
      refreshSlots: async (sportEventIds) => {
        steps.push(`slots(${JSON.stringify(sportEventIds)})`);
        if (slotsFail) throw new Error('lost a deadlock');
        return { changedCount: 1, movedCompetitionIds: ['playoffs'], events: sportEventIds.map((id) => buildSportEvent({ id })), followEvents: () => step('event', 1)(sportEventIds) };
      },
    },
    competitions: { refreshOfEvents: async (events, moved) => step('competitions', 1)(events.map((event) => event.id), moved) },
    unitOfWork,
  });
  return { service, steps };
}

const STATUSES = ['slots(["event-1"])', 'event(["event-1"])', 'competitions(["event-1"], ["playoffs"])'];

describe('EventDerivations.afterWrite', () => {
  it('runs the slots, the event and the moved slots\' competitions in that order for a write that changed no schedule fact, adding up what each moved', async () => {
    const { service, steps } = derivations();

    await expect(service.afterWrite(['event-1'], [])).resolves.toEqual({
      changedCount: 3, dates: 0, locks: 0, tiebreakers: 0, slotStatuses: 1, eventStatus: 1, competitions: 1,
    });
    expect(steps).toEqual(STATUSES);
  });

  // One row per change: the steps its handlers queued as jobs before #3117, then the statuses.
  it.each([
    [EventWrite.GAMES_CHANGED, ['dates', 'locks', 'tiebreakers']],
    [EventWrite.SLOTS_RESCHEDULED, ['locks', 'tiebreakers']],
    [EventWrite.GAMES_POSTPONED_OR_MOVED, ['locks']],
    [EventWrite.SLOT_WINDOW_SET, ['locks']],
    [EventWrite.EVENT_CREATED, ['locks']],
    [EventWrite.GAME_DECIDED, ['tiebreakers']],
    [EventWrite.MATCH_STATUS_MOVED, []],
    [EventWrite.GAMES_CANCELLED, ['locks']],
    [EventWrite.LIFECYCLE_RESUMED, []],
  ])('a write that reports %s runs exactly %j before the statuses', async (wrote, before) => {
    const { service, steps } = derivations();

    await service.afterWrite(['event-1'], [wrote]);

    expect(steps).toEqual([...before.map((name) => `${name}(["event-1"])`), ...STATUSES]);
  });

  it('runs each step once, in plan order, for a write that reports several changes, and the statuses last', async () => {
    const { service, steps } = derivations();

    await expect(service.afterWrite(['event-1'], [EventWrite.GAME_DECIDED, EventWrite.MATCH_STATUS_MOVED, EventWrite.GAMES_CHANGED, EventWrite.GAME_DECIDED])).resolves.toMatchObject({ dates: 1, locks: 1, tiebreakers: 1 });
    expect(steps).toEqual(['dates(["event-1"])', 'locks(["event-1"])', 'tiebreakers(["event-1"])', ...STATUSES]);
  });

  it('runs every step inside one unit of work, so they commit with the write or not at all', async () => {
    let open = false;
    const seen: boolean[] = [];
    const unitOfWork: UnitOfWork = {
      run: async (work) => {
        open = true;
        try { return await work(); } finally { open = false; }
      },
      runApart: (work) => work(),
    };
    const { service, steps } = derivations(unitOfWork);
    const original = steps.push.bind(steps);
    steps.push = (...items: string[]) => { seen.push(open); return original(...items); };

    await service.afterWrite(['event-1'], [EventWrite.GAMES_CHANGED]);

    expect(seen).toHaveLength(6);
    expect(seen.every(Boolean)).toBe(true);
  });

  it('derives every event of the set in one pass: each step once, for all the events, the statuses for every one of them', async () => {
    const { service, steps } = derivations();

    await expect(service.afterWrite(['event-1', 'event-2'], [EventWrite.SLOTS_RESCHEDULED])).resolves.toMatchObject({ locks: 1, tiebreakers: 1, slotStatuses: 1 });
    expect(steps).toEqual([
      'locks(["event-1","event-2"])', 'tiebreakers(["event-1","event-2"])',
      'slots(["event-1","event-2"])', 'event(["event-1","event-2"])', 'competitions(["event-1","event-2"], ["playoffs"])',
    ]);
  });

  it('derives nothing, and opens no step, for no events', async () => {
    const { service, steps } = derivations();

    await expect(service.afterWrite([], [EventWrite.GAMES_CHANGED])).resolves.toMatchObject({ changedCount: 0 });
    expect(steps).toEqual([]);
  });
});

describe('EventDerivations.writeAndDerive', () => {
  it('runs the write, then derives every event it changed together, each step once for the events whose changes reach it, in one unit of work, answering what was written', async () => {
    const units: string[] = [];
    const unitOfWork: UnitOfWork = {
      run: async (work) => { units.push('open'); try { return await work(); } finally { units.push('close'); } },
      runApart: (work) => work(),
    };
    const { service, steps } = derivations(unitOfWork);
    const changed: EventChange[] = [
      { sportEventId: 'event-1', wrote: [EventWrite.GAME_DECIDED] },
      { sportEventId: 'event-2', wrote: [EventWrite.GAMES_POSTPONED_OR_MOVED] },
      { sportEventId: 'event-1', wrote: [EventWrite.MATCH_STATUS_MOVED] },
    ];

    const written = await service.writeAndDerive(async () => { steps.push('write'); return { changed, games: 2 }; });

    expect(written).toEqual({ changed, games: 2 });
    expect(steps).toEqual([
      'write', 'locks(["event-2"])', 'tiebreakers(["event-1"])',
      'slots(["event-1","event-2"])', 'event(["event-1","event-2"])', 'competitions(["event-1","event-2"], ["playoffs"])',
    ]);
    expect(units[0]).toBe('open');
    expect(units[units.length - 1]).toBe('close');
  });

  it('derives nothing for a write that changed nothing, or reported no change for an event', async () => {
    const { service, steps } = derivations();

    await expect(service.writeAndDerive(async () => ({ changed: [{ sportEventId: 'event-1', wrote: [] }] }))).resolves.toEqual({ changed: [{ sportEventId: 'event-1', wrote: [] }] });
    expect(steps).toEqual([]);
  });

  it('answers the derivation\'s failure, so the unit of work rolls the write back', async () => {
    const { service } = derivations(passThroughUnitOfWork, true);

    await expect(service.writeAndDerive(async () => ({ changed: [{ sportEventId: 'event-1', wrote: [EventWrite.MATCH_STATUS_MOVED] }] }))).rejects.toThrow('lost a deadlock');
  });
});
