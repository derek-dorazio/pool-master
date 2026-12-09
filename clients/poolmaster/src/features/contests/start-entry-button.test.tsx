import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { firstEntryAction } from './start-entry-action';
import { StartEntryButton } from './start-entry-button';

const { enterContestMock } = vi.hoisted(() => ({ enterContestMock: vi.fn() }));

bindApiMocks({ enterContest: enterContestMock });

const REFUSAL = 'You already have the most entries this contest allows.';

function renderButton() {
  enterContestMock.mockResolvedValue({ error: { error: { code: 'CONTEST_ENTRY_LIMIT_REACHED', message: REFUSAL } }, status: 409 });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <StartEntryButton action="make-picks" contestId="contest-1" label="Make your picks" leagueCode="BIGDAWGS" testId="start" />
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

describe('StartEntryButton — the action it names', () => {
  it('names a first entry the member picks make-picks and one a draw deals join-draw, from the API\'s membersPick', () => {
    expect(firstEntryAction(true)).toBe('make-picks');
    expect(firstEntryAction(false)).toBe('join-draw');
  });

  it('carries its action as data-action, which the screen-matches-API browser spec compares with the API', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <StartEntryButton action="join-draw" contestId="contest-1" label="Join the draw" leagueCode="BIGDAWGS" testId="start" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('start')).toHaveAttribute('data-action', 'join-draw');
  });
});
