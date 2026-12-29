import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { getCupProjectionOptions, getCupProjectionQueryKey, getSquadYearHistoryOptions, listCupsOptions, listCupsQueryKey, listSportsOptions, listSportsQueryKey } from './api';
import { readWhenKnown, readsOf } from './api-reads';
import { refreshAfterWrite } from './mutation-hooks';
import { bindApiMocks } from '@/test/msw-api';

const cupsOf = (leagueId: string, championshipYear: number) => ({ path: { id: leagueId }, query: { championshipYear } });
const projectionOf = (leagueId: string, cupId: string) => ({ path: { id: leagueId, cupId } });

function seededClient() {
  const queryClient = new QueryClient();
  queryClient.setQueryData(listCupsQueryKey(cupsOf('league-1', 2026)), { cups: [] });
  queryClient.setQueryData(listCupsQueryKey(cupsOf('league-1', 2027)), { cups: [] });
  queryClient.setQueryData(listCupsQueryKey(cupsOf('league-2', 2026)), { cups: [] });
  queryClient.setQueryData(getCupProjectionQueryKey(projectionOf('league-1', 'cup-1')), { projection: null });
  queryClient.setQueryData(getCupProjectionQueryKey(projectionOf('league-1', 'cup-2')), { projection: null });
  return queryClient;
}

const staleKeys = (queryClient: QueryClient) => queryClient.getQueryCache()
  .findAll({ predicate: (query) => query.state.isInvalidated })
  .map((query) => query.queryKey);

describe('readsOf', () => {
  it('marks stale a list read asked with the given path value, whatever its other values, and no other league\'s or operation\'s read', async () => {
    const queryClient = seededClient();

    await refreshAfterWrite(queryClient, [readsOf(listCupsQueryKey, { path: { id: 'league-1' } })]);

    expect(staleKeys(queryClient)).toEqual([
      listCupsQueryKey(cupsOf('league-1', 2026)),
      listCupsQueryKey(cupsOf('league-1', 2027)),
    ]);
  });

  it('marks stale the one detail read every path value names, and not its sibling', async () => {
    const queryClient = seededClient();

    await refreshAfterWrite(queryClient, [readsOf(getCupProjectionQueryKey, projectionOf('league-1', 'cup-2'))]);

    expect(staleKeys(queryClient)).toEqual([getCupProjectionQueryKey(projectionOf('league-1', 'cup-2'))]);
  });

  it('narrows by a query value as it does by a path value', async () => {
    const queryClient = seededClient();

    await refreshAfterWrite(queryClient, [readsOf(listCupsQueryKey, { query: { championshipYear: 2026 } })]);

    expect(staleKeys(queryClient)).toEqual([
      listCupsQueryKey(cupsOf('league-1', 2026)),
      listCupsQueryKey(cupsOf('league-2', 2026)),
    ]);
  });

  it('marks stale every read of the operation, and no other operation\'s, when no value is given', async () => {
    const queryClient = seededClient();

    await refreshAfterWrite(queryClient, [readsOf(listCupsQueryKey)]);

    expect(staleKeys(queryClient)).toEqual([
      listCupsQueryKey(cupsOf('league-1', 2026)),
      listCupsQueryKey(cupsOf('league-1', 2027)),
      listCupsQueryKey(cupsOf('league-2', 2026)),
    ]);
  });
});

describe('a read on the generated options', () => {
  const listCupsMock = vi.fn();
  const getSquadYearHistoryMock = vi.fn();
  bindApiMocks({ listCups: listCupsMock, getSquadYearHistory: getSquadYearHistoryMock });

  function wrapperOf(queryClient: QueryClient) {
    return function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    };
  }

  it('is read again from the API after a write names it stale, and the screen then shows the new answer', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    listCupsMock.mockResolvedValueOnce({ data: { cups: [] } });
    const { result } = renderHook(
      () => useQuery({ ...listCupsOptions(cupsOf('league-1', 2026)), select: (answer) => answer.cups.length }),
      { wrapper: wrapperOf(queryClient) },
    );
    await waitFor(() => expect(result.current.data).toBe(0));
    expect(listCupsMock).toHaveBeenCalledWith(expect.objectContaining(cupsOf('league-1', 2026)));

    listCupsMock.mockResolvedValueOnce({ data: { cups: [{ id: 'cup-1' }] } });
    await refreshAfterWrite(queryClient, [readsOf(listCupsQueryKey, { path: { id: 'league-1' } })]);

    await waitFor(() => expect(result.current.data).toBe(1));
    expect(listCupsMock).toHaveBeenCalledTimes(2);
  });

  it('asks nothing while a value it needs is unknown, then asks once the value is known', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    getSquadYearHistoryMock.mockResolvedValue({ data: { squadYearHistory: { year: 2026 } } });
    const { result, rerender } = renderHook(
      ({ year }: { year: number | null }) => useQuery(
        readWhenKnown(getSquadYearHistoryOptions, year === null ? null : { path: { id: 'league-1', squadId: 'squad-1' }, query: { year } }),
      ),
      { wrapper: wrapperOf(queryClient), initialProps: { year: null as number | null } },
    );

    expect(result.current.fetchStatus).toBe('idle');
    expect(result.current.data).toBeUndefined();
    expect(getSquadYearHistoryMock).not.toHaveBeenCalled();

    rerender({ year: 2026 });

    await waitFor(() => expect(result.current.data).toEqual({ squadYearHistory: { year: 2026 } }));
    expect(getSquadYearHistoryMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'squad-1' }, query: { year: 2026 } }));
  });

  it('does not compile for a read that can be asked with nothing, as that read never waits', () => {
    // @ts-expect-error listSports takes no required option, so it has no waiting state.
    expect(readWhenKnown(listSportsOptions, null).queryKey).toEqual(listSportsQueryKey());
  });

  it('keeps the options and key of an asked read as the generator made them', () => {
    const asked = projectionOf('league-1', 'cup-1');

    expect(readWhenKnown(getCupProjectionOptions, asked).queryKey).toEqual(getCupProjectionQueryKey(asked));
  });
});
