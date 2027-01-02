import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { useCreateContestSetUpQuery } from './use-contest-offerings-query';

const getCreateContestSetUpMock = vi.fn();

bindApiMocks({ getCreateContestSetUp: getCreateContestSetUpMock });

function renderSetUp(leagueId: string | undefined, sportEventId: string | undefined) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useCreateContestSetUpQuery(leagueId, sportEventId), { wrapper });
}

describe('useCreateContestSetUpQuery', () => {
  beforeEach(() => {
    getCreateContestSetUpMock.mockReset();
  });

  it('answers what the league can set up on the event asked and the event\'s next slot as the API sends them', async () => {
    const body = { contestTypes: [], event: { sportEventId: 'event-1', nextSlotName: 'Super Bowl' } };
    getCreateContestSetUpMock.mockResolvedValue({ data: body });

    const { result } = renderSetUp('league-1', 'event-1');

    await waitFor(() => expect(result.current.data).toEqual(body));
    expect(getCreateContestSetUpMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' }, query: { sportEventId: 'event-1' } }));
  });

  it('fails with the API\'s error when the response carries no answer', async () => {
    getCreateContestSetUpMock.mockResolvedValue({ error: { code: 'NOT_FOUND', kind: 'INVALID_REQUEST', message: 'League not found.' } });

    const { result } = renderSetUp('league-1', 'event-1');

    await waitFor(() => expect(result.current.isError).toBe(true));
  });

  it('reads nothing until a league is chosen', () => {
    const { result } = renderSetUp(undefined, 'event-1');

    expect(result.current.fetchStatus).toBe('idle');
    expect(getCreateContestSetUpMock).not.toHaveBeenCalled();
  });

  it('reads nothing until the event is known', () => {
    const { result } = renderSetUp('league-1', undefined);

    expect(result.current.fetchStatus).toBe('idle');
    expect(getCreateContestSetUpMock).not.toHaveBeenCalled();
  });
});
