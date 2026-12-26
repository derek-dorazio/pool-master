import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Sport } from '@poolmaster/contract';
import { bindApiMocks } from '@/test/msw-api';
import { useContestOfferingsQuery } from './use-contest-offerings-query';

const listContestOfferingsMock = vi.fn();

bindApiMocks({ listContestOfferings: listContestOfferingsMock });

function renderOfferings(leagueId: string | undefined, sport: Sport | undefined) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useContestOfferingsQuery(leagueId, sport), { wrapper });
}

describe('useContestOfferingsQuery', () => {
  beforeEach(() => {
    listContestOfferingsMock.mockReset();
  });

  it('answers the league\'s offerings in the sport asked and their events as the API sends them', async () => {
    const body = { offerings: [], events: [{ sportEventId: 'event-1', nextSlotName: 'Super Bowl' }] };
    listContestOfferingsMock.mockResolvedValue({ data: body });

    const { result } = renderOfferings('league-1', Sport.FOOTBALL);

    await waitFor(() => expect(result.current.data).toEqual(body));
    expect(listContestOfferingsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' }, query: { sport: Sport.FOOTBALL } }));
  });

  it('fails with the API\'s error when the response carries no offerings', async () => {
    listContestOfferingsMock.mockResolvedValue({ error: { code: 'NOT_FOUND', message: 'League not found.' } });

    const { result } = renderOfferings('league-1', Sport.FOOTBALL);

    await waitFor(() => expect(result.current.isError).toBe(true));
  });

  it('reads nothing until a league is chosen', () => {
    const { result } = renderOfferings(undefined, Sport.FOOTBALL);

    expect(result.current.fetchStatus).toBe('idle');
    expect(listContestOfferingsMock).not.toHaveBeenCalled();
  });

  it('reads nothing until a sport is known (issue 3953)', () => {
    const { result } = renderOfferings('league-1', undefined);

    expect(result.current.fetchStatus).toBe('idle');
    expect(listContestOfferingsMock).not.toHaveBeenCalled();
  });
});
