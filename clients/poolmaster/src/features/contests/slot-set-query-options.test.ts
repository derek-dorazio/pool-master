/**
 * One slot's set reads (#2044, #2635): its field with that slot's tiers and prices, and its tiers,
 * each refused with the API's error when the response carries no data.
 */
import { describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { slotFieldQueryOptions, slotTiersQueryOptions } from './slot-set-query-options';

const { listEventSlotParticipantsMock, listEventSlotTiersMock } = vi.hoisted(() => ({
  listEventSlotParticipantsMock: vi.fn(),
  listEventSlotTiersMock: vi.fn(),
}));

bindApiMocks({
  listEventSlotParticipants: listEventSlotParticipantsMock,
  listEventSlotTiers: listEventSlotTiersMock,
});

describe('one slot\'s set reads', () => {
  it('answers a slot\'s field and tiers as the API sends them, asking for that slot of that event', async () => {
    listEventSlotParticipantsMock.mockResolvedValue({ data: { participants: [{ id: 'row-1' }] } });
    listEventSlotTiersMock.mockResolvedValue({ data: { tiers: [{ id: 'tier-1' }] } });

    await expect(slotFieldQueryOptions('event-1', 'slot-1').queryFn()).resolves.toEqual([{ id: 'row-1' }]);
    await expect(slotTiersQueryOptions('event-1', 'slot-1').queryFn()).resolves.toEqual([{ id: 'tier-1' }]);
    expect(listEventSlotParticipantsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'event-1', seasonSlotId: 'slot-1' } }));
  });

  it('refuses a field or tiers response with no data, so the screen shows the read failed instead of an empty set', async () => {
    listEventSlotParticipantsMock.mockResolvedValue({ error: { code: 'INTERNAL', message: 'down' } });
    listEventSlotTiersMock.mockResolvedValue({ error: { code: 'INTERNAL', message: 'down' } });

    await expect(slotFieldQueryOptions('event-1', 'slot-1').queryFn()).rejects.toThrow();
    await expect(slotTiersQueryOptions('event-1', 'slot-1').queryFn()).rejects.toThrow();
  });

  it('reads nothing until both the event and the slot are chosen', () => {
    expect([slotFieldQueryOptions('', 'slot-1').enabled, slotTiersQueryOptions('event-1', '').enabled, slotFieldQueryOptions('event-1', 'slot-1').enabled]).toEqual([false, false, true]);
  });
});
