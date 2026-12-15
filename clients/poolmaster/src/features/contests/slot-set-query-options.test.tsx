/**
 * One slot's set reads (#2044, #2635): its field with that slot's tiers and prices, and its tiers.
 */
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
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

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>;
}

describe('one slot\'s set reads', () => {
  it('answers a slot\'s field and tiers as the API sends them, asking for that slot of that event', async () => {
    listEventSlotParticipantsMock.mockResolvedValue({ data: { participants: [{ id: 'row-1' }] } });
    listEventSlotTiersMock.mockResolvedValue({ data: { tiers: [{ id: 'tier-1' }] } });

    const { result: fieldResult } = renderHook(() => useQuery(slotFieldQueryOptions('event-1', 'slot-1')), { wrapper });
    const { result: tiersResult } = renderHook(() => useQuery(slotTiersQueryOptions('event-1', 'slot-1')), { wrapper });

    await waitFor(() => expect(fieldResult.current.data).toEqual([{ id: 'row-1' }]));
    await waitFor(() => expect(tiersResult.current.data).toEqual([{ id: 'tier-1' }]));
    expect(listEventSlotParticipantsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'event-1', seasonSlotId: 'slot-1' } }));
  });

  it('reads nothing until both the event and the slot are chosen', async () => {
    renderHook(() => useQuery(slotFieldQueryOptions('', 'slot-1')), { wrapper });
    renderHook(() => useQuery(slotTiersQueryOptions('event-1', '')), { wrapper });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listEventSlotParticipantsMock).not.toHaveBeenCalled();
    expect(listEventSlotTiersMock).not.toHaveBeenCalled();
  });
});
