import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { useLeagueFinishedContestsQuery } from './use-league-contests-query';

const listYearFinishedContestsMock = vi.fn();
bindApiMocks({ listYearFinishedContests: listYearFinishedContestsMock });

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

describe('useLeagueFinishedContestsQuery', () => {
  it('reads the contests that went final in the chosen championship year', async () => {
    listYearFinishedContestsMock.mockResolvedValue({ data: { contests: [{ id: 'contest-1' }] } });

    const { result } = renderHook(() => useLeagueFinishedContestsQuery('league-1', 2026), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual([{ id: 'contest-1' }]));
    expect(listYearFinishedContestsMock).toHaveBeenCalledWith(expect.objectContaining({ query: { year: 2026 } }));
  });

  it('asks for nothing until a year is chosen', () => {
    const { result } = renderHook(() => useLeagueFinishedContestsQuery('league-1', null), { wrapper });

    expect(result.current.fetchStatus).toBe('idle');
    expect(listYearFinishedContestsMock).not.toHaveBeenCalled();
  });
});
