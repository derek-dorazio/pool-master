import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ContestStatus } from '@poolmaster/shared/domain';
import { bindApiMocks } from '@/test/msw-api';
import { useLeaderboardEventGames } from './use-event-games';

const getEventBracketMock = vi.fn();
bindApiMocks({ getEventBracket: getEventBracketMock });

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

describe('useLeaderboardEventGames', () => {
  it.each([ContestStatus.ACTIVE, ContestStatus.COMPLETED])('reads the event\'s games beside a %s contest\'s leaderboard', async (status) => {
    getEventBracketMock.mockResolvedValue({ data: { matches: [{ id: 'match-1' }] } });

    const { result } = renderHook(() => useLeaderboardEventGames('event-1', status, true), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual([{ id: 'match-1' }]));
  });
});
