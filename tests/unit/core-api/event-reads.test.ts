/**
 * One fan-out's shared reads (#1199): an event's data read once for all of its contests, a read
 * that fails read again by the next contest, and each answer the contest's own to change.
 */
import { TierSetKind, type SportEvent } from '@poolmaster/shared/domain';
import {
  readEventsOnce,
  readOncePerKey,
  readTiersOnce,
} from '../../../packages/core-api/src/modules/events/event-reads';

function event(id: string): SportEvent {
  return { id, name: `Event ${id}` } as SportEvent;
}

describe('fan-out event reads', () => {
  describe('readOncePerKey', () => {
    it('reads each key once and gives every later caller the same answer', async () => {
      const load = jest.fn(async (key: string) => `league ${key}`);
      const read = readOncePerKey(load);

      const answers = await Promise.all([read('a'), read('a'), read('b'), read('a')]);

      expect(answers).toEqual(['league a', 'league a', 'league b', 'league a']);
      expect(load.mock.calls).toEqual([['a'], ['b']]);
    });

    it('forgets a read that failed, so the next caller reads it again instead of sharing the failure', async () => {
      const load = jest.fn()
        .mockRejectedValueOnce(new Error('database unavailable'))
        .mockResolvedValue('league a');
      const read = readOncePerKey<string>(load);

      await expect(read('a')).rejects.toThrow('database unavailable');
      await expect(read('a')).resolves.toBe('league a');
      await expect(read('a')).resolves.toBe('league a');
      expect(load).toHaveBeenCalledTimes(2);
    });
  });

  describe('readEventsOnce', () => {
    it('never reads a known event, reads the rest together once, and answers in the order asked without the events not found', async () => {
      const findContestEvents = jest.fn(async (ids: readonly string[]) => ids.filter((id) => id !== 'gone').map(event));
      const sportEvents = readEventsOnce({ findContestEvents }, [event('known')]);

      await expect(sportEvents.findContestEvents(['b', 'known', 'a', 'gone'])).resolves.toEqual([event('b'), event('known'), event('a')]);
      await expect(sportEvents.findContestEvents(['a', 'b'])).resolves.toEqual([event('a'), event('b')]);
      await expect(sportEvents.findContestEvents(['known'])).resolves.toEqual([event('known')]);
      expect(findContestEvents.mock.calls).toEqual([[['b', 'a', 'gone']]]);
    });

    it('reads only the events not read yet when a later contest covers more of the season', async () => {
      const findContestEvents = jest.fn(async (ids: readonly string[]) => ids.map(event));
      const sportEvents = readEventsOnce({ findContestEvents });

      await sportEvents.findContestEvents(['week-1']);
      await sportEvents.findContestEvents(['week-1', 'week-2']);

      expect(findContestEvents.mock.calls).toEqual([[['week-1']], [['week-2']]]);
    });
  });
});

describe('readTiersOnce', () => {
  it('counts each event\'s set once per slots covered and kind of set, whatever order the slots are listed in, while different slots, another kind or another event counts again', async () => {
    const load = jest.fn(async () => 6);
    const tiers = readTiersOnce({ countTiersOfSet: load, salaryCaps: jest.fn() });

    const counts = await Promise.all([
      tiers.countTiersOfSet('event-1', { coveredSlotDefinitionIds: ['def-b', 'def-a'], setKind: TierSetKind.FIELD }),
      tiers.countTiersOfSet('event-1', { coveredSlotDefinitionIds: ['def-a', 'def-b'], setKind: TierSetKind.FIELD }),
      tiers.countTiersOfSet('event-1', { coveredSlotDefinitionIds: ['def-a', 'def-b'], setKind: TierSetKind.PLAYER }),
      tiers.countTiersOfSet('event-1', { coveredSlotDefinitionIds: ['def-c'], setKind: TierSetKind.FIELD }),
      tiers.countTiersOfSet('event-2', { coveredSlotDefinitionIds: ['def-c'], setKind: TierSetKind.FIELD }),
    ]);

    expect(counts).toEqual([6, 6, 6, 6, 6]);
    expect(load.mock.calls).toEqual([
      ['event-1', { coveredSlotDefinitionIds: ['def-b', 'def-a'], setKind: TierSetKind.FIELD }],
      ['event-1', { coveredSlotDefinitionIds: ['def-a', 'def-b'], setKind: TierSetKind.PLAYER }],
      ['event-1', { coveredSlotDefinitionIds: ['def-c'], setKind: TierSetKind.FIELD }],
      ['event-2', { coveredSlotDefinitionIds: ['def-c'], setKind: TierSetKind.FIELD }],
    ]);
  });

  it('asks once per event for a contest that picks from no set, apart from a contest that picks from one (#4080)', async () => {
    const load = jest.fn(async () => 0);
    const tiers = readTiersOnce({ countTiersOfSet: load, salaryCaps: jest.fn() });

    await Promise.all([
      tiers.countTiersOfSet('event-1', null),
      tiers.countTiersOfSet('event-1', null),
      tiers.countTiersOfSet('event-1', { coveredSlotDefinitionIds: ['def-a'], setKind: TierSetKind.FIELD }),
    ]);

    expect(load.mock.calls).toEqual([['event-1', null], ['event-1', { coveredSlotDefinitionIds: ['def-a'], setKind: TierSetKind.FIELD }]]);
  });

  it('reads the events\' salary caps once per choice of slot, whatever order the events are asked in, while different events or coverage read again', async () => {
    const load = jest.fn(async (sportEventIds: readonly string[]) => new Map(sportEventIds.map((sportEventId): [string, number] => [sportEventId, 50_000])));
    const tiers = readTiersOnce({ countTiersOfSet: jest.fn(), salaryCaps: load });

    const [first] = await Promise.all([
      tiers.salaryCaps(['event-1', 'event-2'], { coveredSlotDefinitionIds: ['def-a'], setKind: TierSetKind.FIELD }),
      tiers.salaryCaps(['event-2', 'event-1'], { coveredSlotDefinitionIds: ['def-a'], setKind: TierSetKind.FIELD }),
      tiers.salaryCaps(['event-1'], { coveredSlotDefinitionIds: ['def-a'], setKind: TierSetKind.FIELD }),
      tiers.salaryCaps(['event-1', 'event-2'], { coveredSlotDefinitionIds: ['def-b'], setKind: TierSetKind.FIELD }),
    ]);

    expect(first.get('event-1')).toBe(50_000);
    expect(load.mock.calls).toEqual([
      [['event-1', 'event-2'], { coveredSlotDefinitionIds: ['def-a'], setKind: TierSetKind.FIELD }],
      [['event-1'], { coveredSlotDefinitionIds: ['def-a'], setKind: TierSetKind.FIELD }],
      [['event-1', 'event-2'], { coveredSlotDefinitionIds: ['def-b'], setKind: TierSetKind.FIELD }],
    ]);
  });
});
