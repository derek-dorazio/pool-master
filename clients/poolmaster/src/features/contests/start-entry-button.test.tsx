import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listMyContestEntriesQueryKey } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { firstEntryAction } from './start-entry-action';
import { StartEntryButton } from './start-entry-button';
import { myContestEntriesData } from '@/features/contests/test/contest-admin-fixtures';

const { enterContestMock } = vi.hoisted(() => ({ enterContestMock: vi.fn() }));

bindApiMocks({ enterContest: enterContestMock });

const REFUSAL = 'You already have the most entries this contest allows.';

function renderButton() {
  enterContestMock.mockResolvedValue({ error: { error: { code: 'CONTEST_ENTRY_LIMIT_REACHED', message: REFUSAL } }, status: 409 });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <StartEntryButton action="make-picks" contest={{ id: 'contest-1', leagueId: 'league-1' }} label="Make your picks" leagueCode="BIGDAWGS" testId="start" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByTestId('start'));
}

afterEach(() => {
  enterContestMock.mockReset();
});

describe('StartEntryButton — a refused new entry', () => {
  it('shows the refusal in a danger notice on an ordinary page', async () => {
    renderButton();

    const refusal = await screen.findByTestId('start-error');
    expect(refusal).toHaveTextContent(REFUSAL);
    expect(refusal).toHaveClass('rounded-lg');
  });
});

describe('StartEntryButton — a new entry', () => {
  it('re-reads the viewer\'s entries in the contest\'s league, and leaves another league\'s as they were', async () => {
    enterContestMock.mockResolvedValue({ data: { entry: { id: 'entry-9' } } });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const thisLeague = listMyContestEntriesQueryKey({ path: { id: 'league-1' } });
    const otherLeague = listMyContestEntriesQueryKey({ path: { id: 'league-2' } });
    queryClient.setQueryData(thisLeague, myContestEntriesData([]));
    queryClient.setQueryData(otherLeague, myContestEntriesData([]));
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <StartEntryButton action="make-picks" contest={{ id: 'contest-1', leagueId: 'league-1' }} label="Make your picks" leagueCode="BIGDAWGS" testId="start" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId('start'));

    await waitFor(() => expect(queryClient.getQueryState(thisLeague)?.isInvalidated).toBe(true));
    expect(queryClient.getQueryState(otherLeague)?.isInvalidated).toBe(false);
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
          <StartEntryButton action="join-draw" contest={{ id: 'contest-1', leagueId: 'league-1' }} label="Join the draw" leagueCode="BIGDAWGS" testId="start" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('start')).toHaveAttribute('data-action', 'join-draw');
  });
});
