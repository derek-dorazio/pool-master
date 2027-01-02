import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listContestEntriesQueryKey, listMyContestEntriesQueryKey } from '@/lib/api';
import { EmptyState, Toaster } from '@/features/shared/ui';
import { bindApiMocks } from '@/test/msw-api';
import { firstEntryAction } from './start-entry-action';
import { StartEntryButton } from './start-entry-button';
import { useStartEntry } from './use-start-entry';
import { myContestEntriesData } from '../test/contest-admin-fixtures';

const { enterContestMock } = vi.hoisted(() => ({ enterContestMock: vi.fn() }));

bindApiMocks({ enterContest: enterContestMock });

const REFUSAL = 'You already have the most entries this contest allows.';

function renderButton() {
  enterContestMock.mockResolvedValue({ error: { error: { code: 'CONTEST_ENTRY_LIMIT_REACHED', kind: 'CONFLICT', message: REFUSAL } }, status: 409 });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <StartEntryButton action="make-picks" contest={{ id: 'contest-1' }} label="Make your picks" leagueCode="BIGDAWGS" testId="start" />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByTestId('start'));
}

afterEach(() => {
  enterContestMock.mockReset();
});

describe('StartEntryButton — a refused new entry', () => {
  it('says the refusal in the app-level message, which stays until dismissed', async () => {
    renderButton();

    expect(await screen.findByTestId('app-toast')).toHaveTextContent(REFUSAL);
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
  });
});

describe('StartEntryButton — a new entry', () => {
  it('re-reads the contest\'s entries and the viewer\'s own entries, and leaves another contest\'s entries as they were', async () => {
    enterContestMock.mockResolvedValue({ data: { entry: { id: 'entry-9' } } });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // The request names the contest and not its league, so the viewer's entries are read again
    // in whichever league shows them.
    const myEntries = listMyContestEntriesQueryKey({ path: { id: 'league-1' } });
    const thisContest = listContestEntriesQueryKey({ path: { contestId: 'contest-1' } });
    const otherContest = listContestEntriesQueryKey({ path: { contestId: 'contest-2' } });
    queryClient.setQueryData(myEntries, myContestEntriesData([]));
    queryClient.setQueryData(thisContest, { entries: [] });
    queryClient.setQueryData(otherContest, { entries: [] });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <StartEntryButton action="make-picks" contest={{ id: 'contest-1' }} label="Make your picks" leagueCode="BIGDAWGS" testId="start" />
          <Toaster />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId('start'));

    await waitFor(() => expect(queryClient.getQueryState(myEntries)?.isInvalidated).toBe(true));
    expect(queryClient.getQueryState(thisContest)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherContest)?.isInvalidated).toBe(false);
    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Entry started');
  });
});

describe('StartEntryButton — the action it names', () => {
  it('names a first entry the member picks make-picks and one a draw deals join-draw, from the API\'s membersPick', () => {
    expect(firstEntryAction(true)).toBe('make-picks');
    expect(firstEntryAction(false)).toBe('join-draw');
  });

  it('carries its action as data-action, which the screen-matches-API browser spec compares with the API', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <StartEntryButton action="join-draw" contest={{ id: 'contest-1' }} label="Join the draw" leagueCode="BIGDAWGS" testId="start" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('start')).toHaveAttribute('data-action', 'join-draw');
  });
});

type EnteredContest = Parameters<typeof useStartEntry>[0];

function StartsFromEmptyList({ contest }: { contest: EnteredContest }) {
  return (
    <>
      <EmptyState action={useStartEntry(contest, { leagueCode: 'BIGDAWGS', testId: 'start' })} title="No entries yet" />
      <output data-testid="address">{useLocation().pathname}</output>
    </>
  );
}

function renderAction(contest: Partial<EnteredContest>) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <StartsFromEmptyList contest={{ entryRefusal: null, id: 'contest-1', membersPick: true, myEntryIds: [], ...contest }} />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('useStartEntry — starting an entry as an action in a shared slot', () => {
  it.each([
    [{}, 'Make your picks', 'make-picks'],
    [{ membersPick: false }, 'Join the draw', 'join-draw'],
    [{ myEntryIds: ['entry-1'] }, 'Create another entry', 'add-entry'],
  ] as const)('with %o offers "%s" and names it %s', (contest, label, name) => {
    renderAction({ ...contest, myEntryIds: 'myEntryIds' in contest ? [...contest.myEntryIds] : [] });
    expect(screen.getByRole('button', { name: label })).toHaveAttribute('data-action', name);
  });

  it('offers nothing while the API refuses the viewer an entry', () => {
    renderAction({ entryRefusal: 'TEAM_ENTRIES_USED' });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('opens the new entry\'s pick screen once the API has made it', async () => {
    enterContestMock.mockResolvedValue({ data: { entry: { id: 'entry-9' } } });
    renderAction({});

    fireEvent.click(screen.getByTestId('start'));

    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(/\/contests\/contest-1\/entries\/entry-9/));
  });

  it('stays on the page when the API refuses, and says why in the app message', async () => {
    enterContestMock.mockResolvedValue({ error: { error: { code: 'CONTEST_ENTRY_LIMIT_REACHED', kind: 'CONFLICT', message: REFUSAL } }, status: 409 });
    renderAction({});

    fireEvent.click(screen.getByTestId('start'));

    expect(await screen.findByTestId('app-toast')).toHaveTextContent(REFUSAL);
    expect(screen.getByTestId('address')).toHaveTextContent(/^\/$/);
  });
});
