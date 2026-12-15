import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { apiSuccess } from '@/features/leagues/test/fixtures';
import { sportEventsQueryOptions } from './sport-events-query';
import { buildSportEvent } from './test/contest-admin-fixtures';

const listEventsMock = vi.fn();

bindApiMocks({ listEvents: listEventsMock });

afterEach(() => {
  listEventsMock.mockReset();
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>;
}

describe('sportEventsQueryOptions', () => {
  it("asks for the sport alone and keeps the API's order as sent, never re-sorting it: the API decides which events can take a contest and their order", async () => {
    const later = buildSportEvent({ id: 'event-2', startDate: '2099-05-14T12:00:00.000Z' });
    const sooner = buildSportEvent({ id: 'event-1', startDate: '2099-04-09T12:40:00.000Z' });
    listEventsMock.mockResolvedValue(apiSuccess({ events: [later, sooner] }));

    const { result } = renderHook(() => useQuery(sportEventsQueryOptions('GOLF', true)), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual([later, sooner]));
    expect(listEventsMock).toHaveBeenCalledWith(expect.objectContaining({ query: { sport: 'GOLF' } }));
  });

  it('reads no events while no sport is on offer', async () => {
    renderHook(() => useQuery(sportEventsQueryOptions(null, true)), { wrapper });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listEventsMock).not.toHaveBeenCalled();
  });
});
