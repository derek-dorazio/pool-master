import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { useContestOfferingAtSlotQuery } from './use-contest-offering-at-slot-query';

const getContestOfferingAtSlotMock = vi.fn();

bindApiMocks({ getContestOfferingAtSlot: getContestOfferingAtSlotMock });

const ASK = { leagueId: 'league-1', templateId: 'template-1', seasonSlotId: 'slot-1' };

function renderAtSlot(input: typeof ASK | null) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useContestOfferingAtSlotQuery(input), { wrapper });
}

describe('useContestOfferingAtSlotQuery', () => {
  beforeEach(() => {
    getContestOfferingAtSlotMock.mockReset();
  });

  it('answers the league\'s contest already on the offering as the API sends it, asking with the template and slot', async () => {
    getContestOfferingAtSlotMock.mockResolvedValue({ data: { existingContestId: 'contest-1' } });

    const { result } = renderAtSlot(ASK);

    await waitFor(() => expect(result.current.data).toEqual({ existingContestId: 'contest-1' }));
    expect(getContestOfferingAtSlotMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' }, query: { templateId: 'template-1', seasonSlotId: 'slot-1' } }));
  });

  it('fails with the API\'s error when the response carries no answer', async () => {
    getContestOfferingAtSlotMock.mockResolvedValue({ error: { code: 'FORBIDDEN', kind: 'INVALID_REQUEST', message: 'Commissioners only.' } });

    const { result } = renderAtSlot(ASK);

    await waitFor(() => expect(result.current.isError).toBe(true));
  });

  it('reads nothing while there is no offer to ask about', () => {
    const { result } = renderAtSlot(null);

    expect(result.current.fetchStatus).toBe('idle');
    expect(getContestOfferingAtSlotMock).not.toHaveBeenCalled();
  });
});
