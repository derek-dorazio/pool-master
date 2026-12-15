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
