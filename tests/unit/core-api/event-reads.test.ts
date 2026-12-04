/**
 * One fan-out's shared reads (#1199): an event's data read once for all of its contests, a read
 * that fails read again by the next contest, and each answer the contest's own to change.
 */
import { legacyMatch } from '../../support/match-sides';
import { TierSetKind, type SportEvent, type SportEventRoundMatch } from '@poolmaster/shared/domain';
import {
  readEventMatchesOnce,
  readEventsOnce,
  readOncePerKey,
  readTiersOnce,
} from '../../../packages/core-api/src/modules/events/event-reads';
import type { SportEventTierGroup } from '../../../packages/core-api/src/modules/events/sport-event-tier-service';

function event(id: string): SportEvent {
  return { id, name: `Event ${id}` } as SportEvent;
}

function match(sportEventId: string, matchNumber: number): SportEventRoundMatch {
  return legacyMatch({ id: `${sportEventId}-game-${String(matchNumber)}`, sportEventId, matchNumber });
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
      const findByIds = jest.fn(async (ids: readonly string[]) => ids.filter((id) => id !== 'gone').map(event));
      const sportEvents = readEventsOnce({ findByIds }, [event('known')]);

      await expect(sportEvents.findByIds(['b', 'known', 'a', 'gone'])).resolves.toEqual([event('b'), event('known'), event('a')]);
      await expect(sportEvents.findByIds(['a', 'b'])).resolves.toEqual([event('a'), event('b')]);
      await expect(sportEvents.findByIds(['known'])).resolves.toEqual([event('known')]);
      expect(findByIds.mock.calls).toEqual([[['b', 'a', 'gone']]]);
    });

    it('reads only the events not read yet when a later contest covers more of the season', async () => {
      const findByIds = jest.fn(async (ids: readonly string[]) => ids.map(event));
      const sportEvents = readEventsOnce({ findByIds });

      await sportEvents.findByIds(['week-1']);
      await sportEvents.findByIds(['week-1', 'week-2']);

      expect(findByIds.mock.calls).toEqual([[['week-1']], [['week-2']]]);
    });
  });

  describe('readEventMatchesOnce', () => {
    it('reads the events not read yet together, by event or across events, and answers by event then match number', async () => {
      const all = [match('week-1', 1), match('week-1', 2), match('week-2', 1), match('week-3', 1)];
      const findBySportEvents = jest.fn(async (ids: readonly string[]) => all.filter((game) => ids.includes(game.sportEventId)));
      const matches = readEventMatchesOnce({ findBySportEvents });

      await expect(matches.findBySportEvent('week-2')).resolves.toEqual([match('week-2', 1)]);
      await expect(matches.findBySportEvents(['week-3', 'week-1', 'week-2'])).resolves.toEqual([
        match('week-1', 1), match('week-1', 2), match('week-2', 1), match('week-3', 1),
      ]);
      await expect(matches.findBySportEvent('week-1')).resolves.toEqual([match('week-1', 1), match('week-1', 2)]);
      expect(findBySportEvents.mock.calls).toEqual([[['week-2']], [['week-1', 'week-3']]]);
    });

    it('hands each caller its own copy of an event\'s matches to change', async () => {
      const findBySportEvents = jest.fn(async () => [match('week-1', 1), match('week-1', 2)]);
      const matches = readEventMatchesOnce({ findBySportEvents });

      (await matches.findBySportEvent('week-1')).reverse();

      expect((await matches.findBySportEvent('week-1')).map((game) => game.matchNumber)).toEqual([1, 2]);
      expect(findBySportEvents).toHaveBeenCalledTimes(1);
    });

    it('answers an event with no matches with none, without reading it again', async () => {
      const findBySportEvents = jest.fn(async () => [] as SportEventRoundMatch[]);
      const matches = readEventMatchesOnce({ findBySportEvents });

      await expect(matches.findBySportEvent('golf-major')).resolves.toEqual([]);
      await expect(matches.findBySportEvent('golf-major')).resolves.toEqual([]);
      expect(findBySportEvents).toHaveBeenCalledTimes(1);
    });
  });
});

describe('readTiersOnce', () => {
  it('reads each event\'s set once per choice of slot and gives later callers that answer, while a different slot or coverage reads again', async () => {
    const load = jest.fn(async (sportEventId: string) => [{ sportEventId } as unknown as SportEventTierGroup]);
    const tiers = readTiersOnce({ getEffectiveTiersForSportEvent: load, salaryCaps: jest.fn() });

    await Promise.all([
      tiers.getEffectiveTiersForSportEvent('event-1'),
      tiers.getEffectiveTiersForSportEvent('event-1'),
      tiers.getEffectiveTiersForSportEvent('event-1', { seasonSlotId: 'slot-2' }),
      tiers.getEffectiveTiersForSportEvent('event-1', { seasonSlotId: 'slot-2' }),
      tiers.getEffectiveTiersForSportEvent('event-1', { coveredSlotDefinitionIds: ['def-b', 'def-a'], setKind: TierSetKind.FIELD }),
      tiers.getEffectiveTiersForSportEvent('event-1', { coveredSlotDefinitionIds: ['def-a', 'def-b'], setKind: TierSetKind.FIELD }),
      tiers.getEffectiveTiersForSportEvent('event-1', { coveredSlotDefinitionIds: ['def-c'], setKind: TierSetKind.FIELD }),
      tiers.getEffectiveTiersForSportEvent('event-2'),
    ]);

    expect(load.mock.calls).toEqual([
      ['event-1', undefined],
      ['event-1', { seasonSlotId: 'slot-2' }],
      ['event-1', { coveredSlotDefinitionIds: ['def-b', 'def-a'], setKind: TierSetKind.FIELD }],
      ['event-1', { coveredSlotDefinitionIds: ['def-c'], setKind: TierSetKind.FIELD }],
      ['event-2', undefined],
    ]);
  });

  it('reads the events\' salary caps once per choice of slot, whatever order the events are asked in, while different events or coverage read again', async () => {
    const load = jest.fn(async (sportEventIds: readonly string[]) => new Map(sportEventIds.map((sportEventId): [string, number] => [sportEventId, 50_000])));
    const tiers = readTiersOnce({ getEffectiveTiersForSportEvent: jest.fn(), salaryCaps: load });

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
