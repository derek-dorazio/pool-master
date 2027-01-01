import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { useSyncableProviderLeaguesQuery } from './use-syncable-provider-leagues-query';

const listSyncableProviderLeaguesMock = vi.fn();
bindApiMocks({ listSyncableProviderLeagues: listSyncableProviderLeaguesMock });

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

describe('the syncable provider leagues read', () => {
  it('fails the read when the API refuses it', async () => {
    listSyncableProviderLeaguesMock.mockResolvedValue({ error: { error: { code: 'SPORT_LEAGUE_NOT_FOUND', kind: 'NOT_FOUND', message: 'Sport league not found.' } }, status: 404 });

    const { result } = renderHook(() => useSyncableProviderLeaguesQuery('missing-league'), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
  });

  it('answers the provider leagues the API lists', async () => {
    const providerLeagues = [{ providerLeagueId: 'provider-league-1', providerLeagueName: 'NFL', providerName: 'BALLDONTLIE' }];
    listSyncableProviderLeaguesMock.mockResolvedValue({ data: { providerLeagues } });

    const { result } = renderHook(() => useSyncableProviderLeaguesQuery('league-1'), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual(providerLeagues));
  });
});
