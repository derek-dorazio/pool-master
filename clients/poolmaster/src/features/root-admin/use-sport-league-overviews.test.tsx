import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { useSportLeagueOverviewsQuery } from './use-sport-league-overviews';

const listSportLeagueOverviewsMock = vi.fn();
bindApiMocks({ listSportLeagueOverviews: listSportLeagueOverviewsMock });

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

describe('the Sports page reads', () => {
  it('fails the overview read when the API refuses it', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ error: { error: { code: 'ROOT_ADMIN_ACCESS_REQUIRED', kind: 'NO_ACCESS', message: 'Root admins only.' } }, status: 403 });

    const { result } = renderHook(() => useSportLeagueOverviewsQuery(), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
  });
});
