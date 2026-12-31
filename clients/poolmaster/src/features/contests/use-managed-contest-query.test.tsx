import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { useManagedContestQuery } from './use-managed-contest-query';

const { configurationMock } = vi.hoisted(() => ({ configurationMock: vi.fn() }));
bindApiMocks({ getContestConfiguration: configurationMock });

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe('useManagedContestQuery', () => {
  beforeEach(() => {
    configurationMock.mockReset();
    configurationMock.mockResolvedValue({ data: { contest: { id: 'contest-1', name: 'Week 1' } } });
  });

  it('answers the contest of the configuration read once the league and the contest are known', async () => {
    const { result } = renderHook(() => useManagedContestQuery('league-1', 'contest-1'), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual({ id: 'contest-1', name: 'Week 1' }));
    expect(configurationMock).toHaveBeenCalledTimes(1);
  });

  it('asks the API nothing while the league is not known yet', async () => {
    const { result } = renderHook(() => useManagedContestQuery(undefined, 'contest-1'), { wrapper });

    await waitFor(() => expect(result.current.fetchStatus).toBe('idle'));
    expect(configurationMock).not.toHaveBeenCalled();
    expect(result.current.data).toBeUndefined();
  });

  it('asks the API nothing while the contest is not known yet', async () => {
    const { result } = renderHook(() => useManagedContestQuery('league-1', ''), { wrapper });

    await waitFor(() => expect(result.current.fetchStatus).toBe('idle'));
    expect(configurationMock).not.toHaveBeenCalled();
  });
});
