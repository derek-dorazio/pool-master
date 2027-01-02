import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { useSportLeagueSyncsQuery } from './use-sport-league-page';

const refuse = () => vi.fn().mockResolvedValue({ error: { error: { code: 'SPORT_LEAGUE_NOT_FOUND', kind: 'NOT_FOUND', message: 'No such league.' } }, status: 404 });

bindApiMocks({
  listSportLeagueSyncs: refuse(),
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

describe('the League page reads', () => {
  it('fails the syncs read when the API refuses it', async () => {
    const { result } = renderHook(() => useSportLeagueSyncsQuery('sport-league-1'), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
  });
});
