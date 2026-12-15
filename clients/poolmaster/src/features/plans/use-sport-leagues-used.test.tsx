import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { refreshAfterWrite } from '@/lib/mutation-hooks';
import { sportLeaguesUsedReads, useSportLeaguesUsed, useSportLeaguesUsedQuery } from './use-sport-leagues-used';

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

describe('useSportLeaguesUsedQuery', () => {
  beforeEach(() => {
    listSportLeaguesUsedMock.mockReset();
  });

  it('waits, asking nothing, while the championship year is not known', () => {
    const { result } = renderHook(() => useSportLeaguesUsedQuery('league-1', null, [NFL], true), { wrapper });

    expect(result.current.isPending).toBe(true);
    expect(listSportLeaguesUsedMock).not.toHaveBeenCalled();
  });

  it('waits, asking nothing, until it has a league id', () => {
    renderHook(() => useSportLeaguesUsedQuery(undefined, 2026, [NFL], true), { wrapper });

    expect(listSportLeaguesUsedMock).not.toHaveBeenCalled();
  });

  it('fails the read when the API answers with no data', async () => {
    listSportLeaguesUsedMock.mockResolvedValue({ error: { error: { code: 'LEAGUE_NOT_FOUND', message: 'No such league.' } }, status: 404 });

    const { result } = renderHook(() => useSportLeaguesUsedQuery('league-1', 2026, [NFL], true), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
  });

  it('a new contest in a league reads every year\'s sports leagues used again, and no other league\'s', async () => {
    listSportLeaguesUsedMock.mockImplementation(({ query }: { query: { championshipYear: number } }) => Promise.resolve({
      data: { championshipYear: query.championshipYear, sportLeagueIds: [NFL], overCapSportLeagueIds: [] },
    }));
    const queryClient = new QueryClient();
    const shared = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const offerings = [{ championshipYear: 2026, sportLeagueIds: [NFL] }, { championshipYear: 2027, sportLeagueIds: [NFL] }];
    renderHook(() => useSportLeaguesUsed('league-1', offerings, true), { wrapper: shared });
    renderHook(() => useSportLeaguesUsed('league-2', offerings.slice(0, 1), true), { wrapper: shared });
    await waitFor(() => expect(listSportLeaguesUsedMock).toHaveBeenCalledTimes(3));

    await refreshAfterWrite(queryClient, sportLeaguesUsedReads('league-1'));

    await waitFor(() => expect(listSportLeaguesUsedMock).toHaveBeenCalledTimes(5));
    // Both reads again (calls 4 and 5) are league-1's.
    expect(listSportLeaguesUsedMock).toHaveBeenNthCalledWith(4, expect.objectContaining({ path: { id: 'league-1' } }));
    expect(listSportLeaguesUsedMock).toHaveBeenNthCalledWith(5, expect.objectContaining({ path: { id: 'league-1' } }));
  });
});
