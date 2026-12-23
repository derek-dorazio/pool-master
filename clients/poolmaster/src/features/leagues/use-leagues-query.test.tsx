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
        offeredLeagueIds: ['league-1', 'league-2'],
        runningLeagueIds: ['league-2'],
        runsOnlyInactiveLeagues: false,
        openContests: [],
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

  it('hands each screen the leagues the API lists for it, in the API\'s order, filtering none itself', async () => {
    listLeaguesMock.mockResolvedValue({
      data: {
        leagues: [buildLeague({ id: 'league-1', status: 'ACTIVE' }), buildLeague({ id: 'league-2', status: 'INACTIVE' }), buildLeague({ id: 'league-3' })],
        memberships: [],
        commissionerLeagueIds: ['league-2', 'league-3'],
        // league-2 is inactive, and the API still offers it: the hook takes the API's word.
        offeredLeagueIds: ['league-3', 'league-2'],
        runningLeagueIds: ['league-3'],
        runsOnlyInactiveLeagues: false,
        openContests: [],
      },
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useLeaguesQuery(), { wrapper });

    await waitFor(() => expect(result.current.offeredLeagues).toBeDefined());
    expect(result.current.offeredLeagues?.map((league) => league.id)).toEqual(['league-3', 'league-2']);
    expect(result.current.commissionedLeagues?.map((league) => league.id)).toEqual(['league-2', 'league-3']);
    expect(result.current.runningLeagues?.map((league) => league.id)).toEqual(['league-3']);
    expect(result.current.runsOnlyInactiveLeagues).toBe(false);
  });
});
