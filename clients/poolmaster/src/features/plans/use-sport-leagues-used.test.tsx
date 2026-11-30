import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { sportLeaguesUsedQuery, useSportLeaguesUsed } from './use-sport-leagues-used';

const listSportLeaguesUsedMock = vi.fn();
bindApiMocks({ listSportLeaguesUsed: listSportLeaguesUsedMock });

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

const NFL = '00000000-0000-4000-8000-000000000001';

describe('useSportLeaguesUsed', () => {
  beforeEach(() => {
    listSportLeaguesUsedMock.mockReset();
  });

  it('keys each offered championship year\'s answer by its year', async () => {
    listSportLeaguesUsedMock.mockImplementation(({ query }: { query: { championshipYear: number } }) => Promise.resolve({
      data: { championshipYear: query.championshipYear, sportLeagueIds: [NFL], overCapSportLeagueIds: [] },
    }));

    const { result } = renderHook(() => useSportLeaguesUsed('league-1', [
      { championshipYear: 2026, sportLeagueIds: [NFL] },
      { championshipYear: 2027, sportLeagueIds: [NFL] },
    ], true), { wrapper });

    await waitFor(() => expect(result.current.size).toBe(2));
    expect(result.current.get(2027)?.sportLeagueIds).toEqual([NFL]);
  });

  it('asks about no year when the plan has no sports leagues cap', () => {
    const { result } = renderHook(() => useSportLeaguesUsed('league-1', [{ championshipYear: 2026, sportLeagueIds: [NFL] }], false), { wrapper });

    expect(result.current.size).toBe(0);
    expect(listSportLeaguesUsedMock).not.toHaveBeenCalled();
  });
});

describe('sportLeaguesUsedQuery', () => {
  beforeEach(() => {
    listSportLeaguesUsedMock.mockReset();
  });

  it('waits, asking nothing, while the championship year is not known', () => {
    const { result } = renderHook(() => useQuery(sportLeaguesUsedQuery('league-1', null, [NFL])), { wrapper });

    expect(result.current.isPending).toBe(true);
    expect(listSportLeaguesUsedMock).not.toHaveBeenCalled();
  });

  it('waits, asking nothing, until it has a league id', () => {
    renderHook(() => useQuery(sportLeaguesUsedQuery(undefined, 2026, [NFL])), { wrapper });

    expect(listSportLeaguesUsedMock).not.toHaveBeenCalled();
  });

  it('fails the read when the API answers with no data', async () => {
    listSportLeaguesUsedMock.mockResolvedValue({ error: { error: { code: 'LEAGUE_NOT_FOUND', message: 'No such league.' } }, status: 404 });

    const { result } = renderHook(() => useQuery(sportLeaguesUsedQuery('league-1', 2026, [NFL])), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
  });
});
