import type { SportEventPlay, UnitOfWork } from '@poolmaster/shared/db';
import { EventWrite, type EventChange } from '../../../packages/core-api/src/modules/events/event-derivations';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { EventDerivations } from '../../../packages/core-api/src/modules/events/event-derivations';
import { buildSportEvent } from '../../factories';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import type { SlotSetByAdmin } from '../../../packages/core-api/src/modules/events/slot-status-service';
import { sportEventPlayOf } from '../../support/sport-event-reads';

// An event's derived facts are written in its writer's unit of work, each step reading what the
// last wrote (#3111): the facts the writer's change can move first, then every status.
function derivations(unitOfWork: UnitOfWork = passThroughUnitOfWork, slotsFail = false, tiebreakersChanged: string[] = []) {
  const steps: string[] = [];
  const step = (name: string, changedCount: number) => async (...args: unknown[]) => {
    steps.push(`${name}(${args.map((arg) => JSON.stringify(arg)).join(', ')})`);
    return { changedCount, replacedCount: 0, changedEventIds: [] };
  };
  const service = new EventDerivations({
    dates: { refreshFromGames: step('dates', 1) },
    locks: {
      refreshHeldEventLocks: async (sportEventIds, created) => {
        steps.push(`locks(${JSON.stringify(sportEventIds)}${created.length > 0 ? `, created ${JSON.stringify(created)}` : ''})`);
        return { changedCount: 1 };
      },
      refreshHeldSlotLocks: async (sportEventId, seasonSlotId) => { steps.push(`slotLocks(${sportEventId}, ${seasonSlotId})`); return { changedCount: 1 }; },
    },
    tiebreakers: {
      refreshHeldSlot: async (sportEventId, seasonSlotId) => { steps.push(`slotTiebreaker(${sportEventId}, ${seasonSlotId})`); return { changedCount: 1, replacedCount: 0, changedEventIds: tiebreakersChanged }; },
      refreshHeld: async (sportEventIds, options) => {
        steps.push(`tiebreakers(${JSON.stringify(sportEventIds)}${options?.recordsResults === false ? '' : ', records'})`);
        return { changedCount: 1, replacedCount: 0, changedEventIds: tiebreakersChanged };
      },
    },
    scopeLocks: { lockEach: async (_kind, ids) => { steps.push(`rowLocks(${JSON.stringify(ids)})`); } },
    slotStatuses: {
      refreshSlots: async (sportEventIds, held?: readonly SportEventPlay[], setByAdmin?: readonly SlotSetByAdmin[]) => {
        const heldIds = (held ?? []).map((event) => event.id);
        const setIds = (setByAdmin ?? []).map((set) => set.seasonSlotId);
        steps.push(`slots(${JSON.stringify(sportEventIds)}${heldIds.length > 0 ? `, held ${JSON.stringify(heldIds)}` : ''}${setIds.length > 0 ? `, set ${JSON.stringify(setIds)}` : ''})`);
        if (slotsFail) throw new Error('lost a deadlock');
        return { changedCount: 1, movedCompetitionIds: ['playoffs'], events: sportEventIds.map((id) => sportEventPlayOf(buildSportEvent({ id }))), followEvents: () => step('event', 1)(sportEventIds) };
      },
    },
    competitions: { refreshOfEvents: async (events, moved) => { steps.push(`competitions(${JSON.stringify(events.map((event) => event.id))}, ${JSON.stringify(moved)})`); } },
    results: {
      record: async (ids, changes) => {
        if (ids.length > 0 || changes.length > 0) steps.push(`results(${JSON.stringify(ids)}, ${JSON.stringify(changes.map((change) => change.type))})`);
        return ids.length;
      },
    },
    schedule: {
      markScheduleChanged: async (ids) => { if (ids.length > 0) steps.push(`schedule(${JSON.stringify(ids)})`); },
    },
    unitOfWork,
  });
  return { service, steps };
}

/** The statuses for event-1: the champion's FINAL competitions are read only after a result. */
const statuses = (champion: boolean) => ['slots(["event-1"])', 'event(["event-1"])', `competitions(${champion ? '["event-1"]' : '[]'}, ["playoffs"])`];
const STATUSES = statuses(false);
const AFTER_A_RESULT = statuses(true);

describe('EventDerivations.afterWrite', () => {
  it('runs the slots and the event, then asks for the moved slots\' competitions, in that order for a write that changed no schedule fact, adding up what the slots and the event moved', async () => {
    const { service, steps } = derivations();

    await expect(service.afterWrite(['event-1'], [])).resolves.toEqual({
      changedCount: 2, dates: 0, locks: 0, tiebreakers: 0, slotStatuses: 1, eventStatus: 1, results: 0,
    });
    expect(steps).toEqual(STATUSES);
  });

  // One row per change: the steps its handlers queued as jobs before #3117, then the statuses,
  // which read the event's FINAL competitions for their champion only after a result, and last
  // the results step (#3113) for a change to a result a board reads, which gives the event a new
  // results version, saying the result changes the report says by itself (#3913).
  it.each([
    [EventWrite.GAMES_CHANGED, ['dates', 'locks', 'tiebreakers'], false, false, []],
    [EventWrite.SLOTS_RESCHEDULED, ['locks', 'tiebreakers'], false, false, []],
    [EventWrite.GAMES_POSTPONED_OR_MOVED, ['locks'], false, false, []],
    [EventWrite.SLOT_WINDOW_SET, ['locks'], false, false, []],
    [EventWrite.GAME_DECIDED, ['tiebreakers'], true, false, []],
    [EventWrite.MATCH_STATUS_MOVED, [], true, false, []],
    [EventWrite.GAMES_CANCELLED, ['locks'], true, false, ['GAME_CANCELLATIONS_CHANGED']],
    [EventWrite.SIDES_CHANGED, [], false, false, ['MATCH_SIDES_CHANGED']],
    [EventWrite.LIFECYCLE_RESUMED, [], false, false, []],
    [EventWrite.EVENT_START_MOVED, [], false, true, []],
  ])('a write that reports %s runs exactly %j before the statuses, after the event\'s row lock when a lock or tiebreaker step runs and the write is no result (a writer of results holds it already), and reads its FINAL competitions\' champion and gives the event a new results version: %s; a new schedule version: %s; and says the result changes %j', async (wrote, before, result, schedule, says) => {
    const { service, steps } = derivations();

    await service.afterWrite(['event-1'], [wrote]);

    const rowLocks = !result && before.some((name: string) => name === 'locks' || name === 'tiebreakers') ? ['rowLocks(["event-1"])'] : [];
    expect(steps).toEqual([
      ...rowLocks,
      ...before.map((name) => `${name}(["event-1"])`),
      ...statuses(result),
      ...(schedule ? ['schedule(["event-1"])'] : []),
      // A change said by the report alone reaches its event through the change, not as a result write.
      ...(result || says.length > 0 ? [`results(${JSON.stringify(result ? ['event-1'] : [])}, ${JSON.stringify(says)})`] : []),
    ]);
  });

  it('says each result change a report holds once per event, however many writes of the event report it, and none for a plain final (#3913)', async () => {
    const { service, steps } = derivations();

    await service.afterEachWrite([
      { sportEventId: 'event-1', wrote: [EventWrite.GAME_DECIDED, EventWrite.SIDES_CHANGED] },
      { sportEventId: 'event-1', wrote: [EventWrite.SIDES_CHANGED, EventWrite.GAMES_CANCELLED] },
      { sportEventId: 'event-2', wrote: [EventWrite.GAME_DECIDED] },
    ]);

    expect(steps.at(-1)).toBe('results(["event-1","event-2"], ["MATCH_SIDES_CHANGED","GAME_CANCELLATIONS_CHANGED"])');
  });

  it('hands the lock step the events a write created, so their first locks give them no schedule version, and the events it only moved without them (#3114)', async () => {
    const { service, steps } = derivations();

    await service.writeAndDerive(async () => ({ changed: [
      { sportEventId: 'event-1', wrote: [EventWrite.EVENT_CREATED] },
      { sportEventId: 'event-2', wrote: [EventWrite.SLOT_WINDOW_SET] },
    ] }));

    expect(steps.slice(0, 2)).toEqual(['rowLocks(["event-1","event-2"])', 'locks(["event-1","event-2"], created ["event-1"])']);
  });

  it('hands the results step the result changes a write made, after the statuses, with each event they reached', async () => {
    const { service, steps } = derivations();

    await expect(service.afterWrite(['event-1'], [EventWrite.GAMES_CHANGED], [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: 'event-2' }]))
      .resolves.toMatchObject({ results: 1 });
    expect(steps.slice(-2)).toEqual(['competitions([], ["playoffs"])', 'results(["event-2"], ["SPORT_EVENT_RESULTS_CHANGED"])']);
  });

  it('records a tiebreaker game the step changed as a new version of its event\'s results, once with the write\'s own, and leaves the step to record nothing itself (#3113)', async () => {
    const decided = derivations(passThroughUnitOfWork, false, ['event-1']);
    await expect(decided.service.afterWrite(['event-1'], [EventWrite.GAME_DECIDED])).resolves.toMatchObject({ results: 1 });
    expect(decided.steps[0]).toBe('tiebreakers(["event-1"])');
    expect(decided.steps.at(-1)).toBe('results(["event-1"], [])');

    const moved = derivations(passThroughUnitOfWork, false, ['event-2']);
    await expect(moved.service.afterWrite(['event-1', 'event-2'], [EventWrite.SLOTS_RESCHEDULED])).resolves.toMatchObject({ results: 1 });
    expect(moved.steps.at(-1)).toBe('results(["event-2"], ["SPORT_EVENT_RESULTS_CHANGED"])');
  });

  it('runs the results step alone for a write whose only change is a result, in one unit of work', async () => {
    const units: string[] = [];
    const unitOfWork: UnitOfWork = {
      run: async (work) => { units.push('open'); try { return await work(); } finally { units.push('close'); } },
      runApart: (work) => work(),
      runOrUndo: (work) => work(),
    };
    const { service, steps } = derivations(unitOfWork);

    await expect(service.afterResults([{ type: DomainEventType.GAME_DECIDED, sportEventId: 'event-1', sportEventRoundMatchId: 'match-1', decidedAt: new Date('2026-12-23T00:00:00Z') }]))
      .resolves.toMatchObject({ changedCount: 1, results: 1, slotStatuses: 0 });
    expect(steps).toEqual(['results(["event-1"], ["GAME_DECIDED"])']);
    expect(units).toEqual(['open', 'close']);
  });

  it('runs no step at all for no result change', async () => {
    const { service, steps } = derivations();

    await expect(service.afterResults([])).resolves.toMatchObject({ changedCount: 0, results: 0 });
    expect(steps).toEqual([]);
  });

  it('runs each step once, in plan order, for a write that reports several changes, taking no row lock of the event its writer of results holds already, and the statuses last', async () => {
    const { service, steps } = derivations();

    await expect(service.afterWrite(['event-1'], [EventWrite.GAME_DECIDED, EventWrite.MATCH_STATUS_MOVED, EventWrite.GAMES_CHANGED, EventWrite.GAME_DECIDED])).resolves.toMatchObject({ dates: 1, locks: 1, tiebreakers: 1 });
    expect(steps).toEqual(['dates(["event-1"])', 'locks(["event-1"])', 'tiebreakers(["event-1"])', ...AFTER_A_RESULT, 'results(["event-1"], [])']);
  });

  it('takes the row lock only of the events whose write made no result change, since a writer of results holds its event\'s lock from before its first write (#3113)', async () => {
    const { service, steps } = derivations();

    await service.afterWrite(['event-1', 'event-2'], [EventWrite.SLOTS_RESCHEDULED], [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: 'event-1' }]);

    expect(steps.slice(0, 2)).toEqual(['rowLocks(["event-2"])', 'locks(["event-1","event-2"])']);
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
      runOrUndo: (work) => work(),
    };
    const { service, steps } = derivations(unitOfWork);
    const original = steps.push.bind(steps);
    steps.push = (...items: string[]) => { seen.push(open); return original(...items); };

    await service.afterWrite(['event-1'], [EventWrite.GAMES_CHANGED, EventWrite.EVENT_START_MOVED]);

    expect(seen).toHaveLength(8);
    expect(seen.every(Boolean)).toBe(true);
  });

  it('derives every event of the set in one pass: each step once, for all the events, the statuses for every one of them', async () => {
    const { service, steps } = derivations();

    await expect(service.afterWrite(['event-1', 'event-2'], [EventWrite.SLOTS_RESCHEDULED])).resolves.toMatchObject({ locks: 1, tiebreakers: 1, slotStatuses: 1 });
    expect(steps).toEqual([
      'rowLocks(["event-1","event-2"])', 'locks(["event-1","event-2"])', 'tiebreakers(["event-1","event-2"])',
      'slots(["event-1","event-2"])', 'event(["event-1","event-2"])', 'competitions([], ["playoffs"])',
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
      runOrUndo: (work) => work(),
    };
    const { service, steps } = derivations(unitOfWork);
    const changed: EventChange[] = [
      { sportEventId: 'event-1', wrote: [EventWrite.GAME_DECIDED] },
      { sportEventId: 'event-2', wrote: [EventWrite.GAMES_POSTPONED_OR_MOVED], results: [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: 'event-2' }] },
      { sportEventId: 'event-1', wrote: [EventWrite.MATCH_STATUS_MOVED] },
    ];

    const written = await service.writeAndDerive(async () => { steps.push('write'); return { changed, games: 2 }; });

    expect(written).toEqual({ changed, games: 2 });
    expect(steps).toEqual([
      // Both events' writers of results hold their row locks already, so the steps take none.
      'write', 'locks(["event-2"])', 'tiebreakers(["event-1"])',
      // Only event-1 had a result, so only its FINAL competitions are read for a champion.
      'slots(["event-1","event-2"])', 'event(["event-1","event-2"])', 'competitions(["event-1"], ["playoffs"])',
      // event-2's postponement can move a pick reveal (#3114).
      // event-1's result writes and event-2's result change, in one write of their new versions.
      'results(["event-1","event-2"], ["SPORT_EVENT_RESULTS_CHANGED"])',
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

describe('EventDerivations.afterAdminSlotSet', () => {
  const set: SlotSetByAdmin = { sportEventId: 'event-1', seasonSlotId: 'slot-1', slots: [] };

  it('hands the slot step the slot the admin set with the event it holds, and reads the competitions\' champion, since a slot set COMPLETED can finish a FINAL', async () => {
    const { service, steps } = derivations();

    await service.afterAdminSlotSet(set, sportEventPlayOf(buildSportEvent({ id: 'event-1' })), { startsNow: false });

    expect(steps).toEqual(['slots(["event-1"], held ["event-1"], set ["slot-1"])', 'event(["event-1"])', 'competitions(["event-1"], ["playoffs"])']);
  });

  it('works out the started test slot\'s own locks and tiebreaker game again first, and no other slot of the event, under the event\'s row lock its caller already holds, taken no second time (#3080)', async () => {
    const { service, steps } = derivations();

    await service.afterAdminSlotSet(set, sportEventPlayOf(buildSportEvent({ id: 'event-1' })), { startsNow: true });

    expect(steps.slice(0, 3)).toEqual(['slotLocks(event-1, slot-1)', 'slotTiebreaker(event-1, slot-1)', 'slots(["event-1"], held ["event-1"], set ["slot-1"])']);
    expect(steps.some((step) => /^(rowLocks|locks|tiebreakers)\(/.test(step))).toBe(false);
  });
});

describe('EventDerivations.afterSlotStartEntered (#4124)', () => {
  it('works out the entered slot\'s own lock and tiebreaker game and no other slot of the event, behind the event\'s row lock, then the statuses as any write does', async () => {
    const { service, steps } = derivations();

    await service.afterSlotStartEntered({ sportEventId: 'event-1', seasonSlotId: 'slot-1' });

    expect(steps.slice(0, 3)).toEqual(['rowLocks(["event-1"])', 'slotLocks(event-1, slot-1)', 'slotTiebreaker(event-1, slot-1)']);
    expect(steps.slice(3, 6)).toEqual(STATUSES);
    expect(steps.some((step) => /^(dates|locks|tiebreakers)\(/.test(step))).toBe(false);
  });
});
