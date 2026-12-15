import type { UnitOfWork } from '@poolmaster/shared/db';
import { EventDerivations } from '../../../packages/core-api/src/modules/events/event-derivations';
import { buildSportEvent } from '../../factories';
import { passThroughUnitOfWork } from '../../support/unit-of-work';

// An event's derived facts are written in its writer's unit of work, each step reading what the
// last wrote (#3111).
function derivations(unitOfWork: UnitOfWork = passThroughUnitOfWork, eventFound = true) {
  const steps: string[] = [];
  const step = (name: string, changedCount: number) => async (...args: unknown[]) => {
    steps.push(`${name}(${args.map((arg) => JSON.stringify(arg)).join(', ')})`);
    return { changedCount };
  };
  const service = new EventDerivations({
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

describe('EventDerivations.afterWrite', () => {
  it('runs the slots, the event and the moved slots\' competitions in that order, adding up what each moved', async () => {
    const { service, steps } = derivations();

    await expect(service.afterWrite('event-1')).resolves.toEqual({
      changedCount: 3, slotStatuses: 1, eventStatus: 1, competitions: 1,
    });
    expect(steps).toEqual([
      'slots("event-1")',
      'event("event-1")',
      'competitions("event-1", ["playoffs"])',
    ]);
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

    await service.afterWrite('event-1');

    expect(seen).toHaveLength(3);
    expect(seen.every(Boolean)).toBe(true);
  });

  it('moves no competition for an event the slot step found gone', async () => {
    const { service, steps } = derivations(passThroughUnitOfWork, false);

    await expect(service.afterWrite('event-1')).resolves.toMatchObject({ competitions: 0 });
    expect(steps).toEqual(['slots("event-1")', 'event("event-1")']);
  });
});

describe('EventDerivations.writeAndDerive', () => {
  it('runs the write, then derives the event in the same unit of work when the write moved a status, answering what was written', async () => {
    const units: string[] = [];
    const unitOfWork: UnitOfWork = {
      run: async (work) => { units.push('open'); try { return await work(); } finally { units.push('close'); } },
      runApart: (work) => work(),
    };
    const { service, steps } = derivations(unitOfWork);

    const written = await service.writeAndDerive('event-1', async () => { steps.push('write'); return { statusMoved: true, games: 2 }; });

    expect(written).toEqual({ statusMoved: true, games: 2 });
    expect(steps).toEqual(['write', 'slots("event-1")', 'event("event-1")', 'competitions("event-1", ["playoffs"])']);
    // The derivation joins the write's unit; the pass-through test unit opens once per run call.
    expect(units[0]).toBe('open');
    expect(units[units.length - 1]).toBe('close');
  });

  it('derives nothing for a write that moved no status', async () => {
    const { service, steps } = derivations();

    await expect(service.writeAndDerive('event-1', async () => ({ statusMoved: false }))).resolves.toEqual({ statusMoved: false });
    expect(steps).toEqual([]);
  });

  it('answers the derivation\'s failure, so the unit of work rolls the write back', async () => {
    const { service } = derivations();
    const failing = Object.assign(service, { afterWrite: () => Promise.reject(new Error('lost a deadlock')) });

    await expect(failing.writeAndDerive('event-1', async () => ({ statusMoved: true }))).rejects.toThrow('lost a deadlock');
  });
});
