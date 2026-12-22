import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { refreshAfterWrite, useInvalidatingMutation } from './mutation-hooks';
import { listContestEntriesQueryKey, getContestQueryKey, listSportLeaguesQueryKey } from '@/lib/api';

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        {children}
      </QueryClientProvider>
    );
  };
}

describe('pool-master-rop.78.10: useInvalidatingMutation invalidation contract', () => {
  it('pool-master-rop.78.10: declares invalidation keys from mutation variables and invalidates them on success', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const invalidates = vi.fn((variables: { contestId: string }) => [
      getContestQueryKey({ path: { contestId: variables.contestId } }),
      listContestEntriesQueryKey({ path: { contestId: variables.contestId } }),
    ]);

    const { result } = renderHook(
      () =>
        useInvalidatingMutation({
          mutationFn: (variables: { contestId: string }) => Promise.resolve({
            saved: true,
            contestId: variables.contestId,
          }),
          invalidates: (_data, variables) => invalidates(variables),
        }),
      { wrapper: createWrapper(queryClient) },
    );

    result.current.mutate({ contestId: 'contest-1' });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidates).toHaveBeenCalledWith({ contestId: "contest-1" });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: getContestQueryKey({ path: { contestId: 'contest-1' } }),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: listContestEntriesQueryKey({ path: { contestId: 'contest-1' } }),
    });
  });

  it('a list read still in flight when the save lands is read again, so a page opened after the save shows the saved row', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const listKey = listSportLeaguesQueryKey({ query: { sport: 'GOLF' } });
    let savedTours = ['Tour A'];
    let releaseFirstRead: () => void = () => undefined;
    const firstReadHeld = new Promise<void>((resolve) => {
      releaseFirstRead = resolve;
    });
    let reads = 0;
    const readTours = async (): Promise<string[]> => {
      reads += 1;
      // What the server answers is fixed when the read reaches it, not when the answer arrives.
      const answer = [...savedTours];
      if (reads === 1) {
        await firstReadHeld;
      }
      return answer;
    };

    // The list page asked for the list, and the admin left for the New page before it answered.
    void queryClient.query({ queryKey: listKey, queryFn: readTours }).catch(() => undefined);

    const { result: save } = renderHook(
      () =>
        useInvalidatingMutation({
          mutationFn: () => {
            savedTours = [...savedTours, 'Tour B'];
            return Promise.resolve();
          },
          invalidates: [listSportLeaguesQueryKey()],
        }),
      { wrapper: createWrapper(queryClient) },
    );
    save.current.mutate();
    await waitFor(() => expect(save.current.isSuccess).toBe(true));

    // Back on the list page; the read from before the save answers only now.
    const { result: list } = renderHook(
      () => useQuery({ queryKey: listKey, queryFn: readTours }),
      { wrapper: createWrapper(queryClient) },
    );
    releaseFirstRead();

    await waitFor(() => expect(list.current.data).toEqual(['Tour A', 'Tour B']));
  });

  it('marking reads stale without refetching still cancels a read in flight, so its pre-write answer is never kept and the next reader reads again', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const entriesKey = listContestEntriesQueryKey({ path: { contestId: 'contest-1' } });
    let entryStatus = 'SUBMITTED';
    let releaseFirstRead: () => void = () => undefined;
    const firstReadHeld = new Promise<void>((resolve) => {
      releaseFirstRead = resolve;
    });
    let reads = 0;
    const readEntries = async (): Promise<string> => {
      reads += 1;
      const answer = entryStatus;
      if (reads === 1) {
        await firstReadHeld;
      }
      return answer;
    };
    void queryClient.query({ queryKey: entriesKey, queryFn: readEntries }).catch(() => undefined);

    // A pick change sends the entry back to draft; nothing on this page reads the list again.
    entryStatus = 'DRAFT';
    await refreshAfterWrite(queryClient, [entriesKey], { refetchType: 'none' });
    releaseFirstRead();
    expect(reads).toBe(1);

    const { result: entries } = renderHook(
      () => useQuery({ queryKey: entriesKey, queryFn: readEntries }),
      { wrapper: createWrapper(queryClient) },
    );
    await waitFor(() => expect(entries.current.data).toBe('DRAFT'));
  });

  it('pool-master-rop.78.10: supports explicit no-invalidation mutations', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHook(
      () =>
        useInvalidatingMutation({
          mutationFn: () => Promise.resolve({ updated: true }),
          invalidates: [],
        }),
      { wrapper: createWrapper(queryClient) },
    );

    result.current.mutate();

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidateSpy).not.toHaveBeenCalled();
  });
});

describe('useInvalidatingMutation runs the options of the render the screen shows (#3613)', () => {
  /**
   * A form whose submit reads render state, and which presses its own submit in the commit that
   * enables it: a layout effect declared after the mutation runs inside that commit, before
   * React's passive effects, where TanStack Query refreshes a mutation's options. That is the
   * moment a person's press, or a loaded test runner's, can land in (#3533).
   */
  function PressedInTheEnablingCommit({ sent }: { sent: (setup: string) => void }) {
    const [setup, setSetup] = useState<string | null>(null);
    const save = useInvalidatingMutation({
      mutationFn: () => {
        sent(setup ?? 'none chosen');
        return Promise.resolve(setup);
      },
      invalidates: [],
    });
    const enabled = setup !== null;
    const { mutate } = save;
    useLayoutEffect(() => {
      if (enabled) mutate();
    }, [enabled, mutate]);
    // The setup arrives as data does, not from a press: React flushes a press's own effects at the
    // end of its commit, but leaves this commit's passive effects for later.
    return <button type="button" onClick={() => { setTimeout(() => { setSetup('bracket'); }, 0); }}>Choose bracket</button>;
  }

  it('sends the state that enabled the press, not the previous render\'s, when the press lands in the enabling commit', async () => {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const sent = vi.fn<(setup: string) => void>();
    render(
      <QueryClientProvider client={queryClient}>
        <PressedInTheEnablingCommit sent={sent} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Choose bracket' }));

    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(sent).toHaveBeenCalledWith('bracket');
  });

  it('calls the current render\'s onMutate, onSuccess and onSettled too', async () => {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const seen: string[] = [];
    const { result, rerender } = renderHook(
      ({ label }: { label: string }) => useInvalidatingMutation({
        mutationFn: () => Promise.resolve(label),
        onMutate: () => { seen.push(`mutate ${label}`); },
        onSuccess: (data) => { seen.push(`success ${data}`); },
        onSettled: () => { seen.push(`settled ${label}`); },
        invalidates: [],
      }),
      { wrapper: createWrapper(queryClient), initialProps: { label: 'first' } },
    );

    rerender({ label: 'second' });
    result.current.mutate();

    await waitFor(() => expect(seen).toEqual(['mutate second', 'success second', 'settled second']));
  });
});
