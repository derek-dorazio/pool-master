import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { useContestOfferingsQuery } from './use-contest-offerings-query';

const listContestOfferingsMock = vi.fn();

bindApiMocks({ listContestOfferings: listContestOfferingsMock });

function renderOfferings(leagueId: string | undefined, sportEventId: string | undefined) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useContestOfferingsQuery(leagueId, sportEventId), { wrapper });
}

describe('useContestOfferingsQuery', () => {
  beforeEach(() => {
    listContestOfferingsMock.mockReset();
  });

  it('answers the league\'s offerings on the event asked and the event\'s next slot as the API sends them', async () => {
    const body = { offerings: [], event: { sportEventId: 'event-1', nextSlotName: 'Super Bowl' } };
    listContestOfferingsMock.mockResolvedValue({ data: body });

    const { result } = renderOfferings('league-1', 'event-1');

    await waitFor(() => expect(result.current.data).toEqual(body));
    expect(listContestOfferingsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' }, query: { sportEventId: 'event-1' } }));
  });

  it('fails with the API\'s error when the response carries no offerings', async () => {
    listContestOfferingsMock.mockResolvedValue({ error: { code: 'NOT_FOUND', kind: 'INVALID_REQUEST', message: 'League not found.' } });

    const { result } = renderOfferings('league-1', 'event-1');

    await waitFor(() => expect(result.current.isError).toBe(true));
  });

  it('reads nothing until a league is chosen', () => {
    const { result } = renderOfferings(undefined, 'event-1');

    expect(result.current.fetchStatus).toBe('idle');
    expect(listContestOfferingsMock).not.toHaveBeenCalled();
  });

  it('reads nothing until the event is known', () => {
    const { result } = renderOfferings('league-1', undefined);

    expect(result.current.fetchStatus).toBe('idle');
    expect(listContestOfferingsMock).not.toHaveBeenCalled();
  });
});
