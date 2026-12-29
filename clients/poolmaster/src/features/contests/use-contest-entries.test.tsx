import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { myContestEntriesOf, useContestEntriesQuery, useMyContestEntries } from './use-contest-entries';
import { listContestEntriesQueryKey } from '@/lib/api';

const listContestEntriesMock = vi.fn();
const listMyContestEntriesMock = vi.fn();

bindApiMocks({ listContestEntries: listContestEntriesMock, listMyContestEntries: listMyContestEntriesMock });

function renderEntries(contestId: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const view = renderHook(() => useContestEntriesQuery(contestId), { wrapper });
  const refetchInterval = () => {
    const query = queryClient.getQueryCache().find({ queryKey: listContestEntriesQueryKey({ path: { contestId: contestId } }) });
    return (query?.observers[0]?.options as { refetchInterval?: unknown } | undefined)?.refetchInterval;
  };
  return { ...view, refetchInterval };
}

describe('useContestEntriesQuery', () => {
  beforeEach(() => {
    listContestEntriesMock.mockReset();
    listContestEntriesMock.mockResolvedValue({ data: { entries: [] } });
  });

  it('reads the one contest\'s entry list', async () => {
    const { result } = renderEntries('contest-1');

    await waitFor(() => expect(result.current.data).toEqual({ entries: [] }));
    expect(listContestEntriesMock).toHaveBeenCalledWith(expect.objectContaining({ path: { contestId: 'contest-1' } }));
  });

  it('reads nothing before the contest id is known', () => {
    const { result } = renderEntries('');

    expect(result.current.fetchStatus).toBe('idle');
    expect(listContestEntriesMock).not.toHaveBeenCalled();
  });

  it('never re-reads the entry list on a timer: it has no refetch interval', async () => {
    const { result, refetchInterval } = renderEntries('contest-1');

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(refetchInterval()).toBeUndefined();
  });

  it('surfaces a failed read as an error rather than an empty list', async () => {
    listContestEntriesMock.mockResolvedValue({ error: { error: { code: 'NOT_FOUND', message: 'No such contest.' } }, status: 404 });
    const { result } = renderEntries('contest-1');

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });
});

describe('useMyContestEntries', () => {
  function renderMine() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    return renderHook(() => useMyContestEntries('league-1', true), { wrapper });
  }

  it('hands the screens the API\'s rows as answered, each contest\'s picked out by its id, ranking nothing itself', async () => {
    const a1Place = { entryId: 'a-1', position: 7, tied: false, displayPosition: '7', isOut: false };
    const a2Place = { entryId: 'a-2', position: 3, tied: true, displayPosition: 'T3', isOut: false };
    const row = (id: string, contestId: string, place: typeof a1Place | null, isContestBest: boolean) => ({ id, name: id, contestId, status: 'SUBMITTED' as const, openPickSlot: null, canAddEntry: false, place, isContestBest });
    // The API's best entry is handed on as marked, even where it is not the lowest position here.
    const entries = [row('a-1', 'contest-a', a1Place, true), row('a-2', 'contest-a', a2Place, false), row('b-1', 'contest-b', null, false)];
    listMyContestEntriesMock.mockResolvedValue({ data: { entries } });

    const { result } = renderMine();

    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect(result.current.entries).toEqual(entries);
    expect(myContestEntriesOf(result.current.entries, 'contest-a').map((entry) => [entry.id, entry.isContestBest])).toEqual([['a-1', true], ['a-2', false]]);
    expect(myContestEntriesOf(result.current.entries, 'contest-c')).toEqual([]);
  });

  it('has no entries before they are read', () => {
    listMyContestEntriesMock.mockImplementation(() => new Promise(() => undefined));

    const { result } = renderMine();

    expect(result.current.state).toBe('loading');
    expect(result.current.entries).toEqual([]);
  });
});
