import type { UnitOfWork } from '@poolmaster/shared/db';
import { EventWrite, type EventChange } from '../../../packages/core-api/src/modules/events/event-derivations';
import { EventDerivations } from '../../../packages/core-api/src/modules/events/event-derivations';
import { buildSportEvent } from '../../factories';
import { passThroughUnitOfWork } from '../../support/unit-of-work';

// An event's derived facts are written in its writer's unit of work, each step reading what the
// last wrote (#3111): the facts the writer's change can move first, then every status.
function derivations(unitOfWork: UnitOfWork = passThroughUnitOfWork, eventFound = true) {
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
      refreshSlots: async (sportEventId: string) => {
        steps.push(`slots("${sportEventId}")`);
        return { changedCount: 1, movedCompetitionIds: ['playoffs'], event: eventFound ? buildSportEvent({ id: sportEventId }) : null, followEvent: () => step('event', 1)(sportEventId) };
      },
    },
    competitions: { refreshOfEvent: async (event, moved) => step('competitions', 1)(event.id, moved) },
    unitOfWork,
  });
  return { service, steps };
}

const STATUSES = ['slots("event-1")', 'event("event-1")', 'competitions("event-1", ["playoffs"])'];

describe('EventDerivations.afterWrite', () => {
  it('runs the slots, the event and the moved slots\' competitions in that order for a write that changed no schedule fact, adding up what each moved', async () => {
    const { service, steps } = derivations();

    await expect(service.afterWrite('event-1', [])).resolves.toEqual({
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
    [EventWrite.MATCH_STATUS_MOVED, ['locks']],
    [EventWrite.LIFECYCLE_RESUMED, []],
  ])('a write that reports %s runs exactly %j before the statuses', async (wrote, before) => {
    const { service, steps } = derivations();

    await service.afterWrite('event-1', [wrote]);

    expect(steps).toEqual([...before.map((name) => `${name}("event-1")`), ...STATUSES]);
  });

  it('runs each step once, in plan order, for a write that reports several changes, and the statuses last', async () => {
    const { service, steps } = derivations();

    await expect(service.afterWrite('event-1', [EventWrite.GAME_DECIDED, EventWrite.MATCH_STATUS_MOVED, EventWrite.GAMES_CHANGED, EventWrite.GAME_DECIDED])).resolves.toMatchObject({ dates: 1, locks: 1, tiebreakers: 1 });
    expect(steps).toEqual(['dates("event-1")', 'locks("event-1")', 'tiebreakers("event-1")', ...STATUSES]);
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

    await service.afterWrite('event-1', [EventWrite.GAMES_CHANGED]);

    expect(seen).toHaveLength(6);
    expect(seen.every(Boolean)).toBe(true);
  });

  it('moves no competition for an event the slot step found gone', async () => {
    const { service, steps } = derivations(passThroughUnitOfWork, false);

    await expect(service.afterWrite('event-1', [])).resolves.toMatchObject({ competitions: 0 });
    expect(steps).toEqual(['slots("event-1")', 'event("event-1")']);
  });
});

describe('EventDerivations.writeAndDerive', () => {
  it('runs the write, then derives each event it changed once, with every change it reported there, in one unit of work, answering what was written', async () => {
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
    expect(steps.filter((each) => !each.startsWith('slots') && !each.startsWith('event(') && !each.startsWith('competitions'))).toEqual([
      'write', 'locks("event-1")', 'tiebreakers("event-1")', 'locks("event-2")',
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
    const { service } = derivations();
    const failing = Object.assign(service, { afterWrite: () => Promise.reject(new Error('lost a deadlock')) });

    await expect(failing.writeAndDerive(async () => ({ changed: [{ sportEventId: 'event-1', wrote: [EventWrite.MATCH_STATUS_MOVED] }] }))).rejects.toThrow('lost a deadlock');
  });
});
