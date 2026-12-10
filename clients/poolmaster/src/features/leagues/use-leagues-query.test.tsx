import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { buildLeague, buildLeagueMembership } from './test/fixtures';
import { useLeaguesQuery } from './use-leagues-query';

const listLeaguesMock = vi.fn();

bindApiMocks({ listLeagues: listLeaguesMock });

describe('useLeaguesQuery', () => {
  it('names the leagues the API says the viewer is a commissioner of, whatever their memberships read', async () => {
    listLeaguesMock.mockResolvedValue({
      data: {
        leagues: [buildLeague({ id: 'league-1' }), buildLeague({ id: 'league-2' })],
        // The membership in league-1 reads COMMISSIONER, but only the API's list decides.
        memberships: [buildLeagueMembership({ leagueId: 'league-1', role: 'COMMISSIONER' })],
        commissionerLeagueIds: ['league-2'],
      },
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useLeaguesQuery(), { wrapper });

    await waitFor(() => expect(result.current.leagues).toHaveLength(2));
    expect([...result.current.commissionerLeagueIds]).toEqual(['league-2']);
  });
});
