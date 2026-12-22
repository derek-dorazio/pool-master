import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Sport } from '@poolmaster/contract';
import type { AdminOverrideResponse } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { upcomingGame } from './test/upcoming-starts-fixtures';
import { EnterKickoffDialog } from './upcoming-start-dialogs';

// Enter kickoff's view of a kickoff already entered (#3281): the override is read only when the
// Game has one, and its removal is offered only when the API's answer offers it.

const mocks = vi.hoisted(() => ({
  getAdminOverride: vi.fn(),
  enterGameKickoff: vi.fn(),
}));

bindApiMocks(mocks);

const TEST_ID = 'root-admin-upcoming-start-kickoff';
const REMOVE = { action: 'REMOVE_OVERRIDE' as const, removal: 'CLEARS_VALUE' as const, feedValue: null, feedValueAt: null, automaticResettle: null };

function entered(overrides: Partial<AdminOverrideResponse['adminOverride']>): AdminOverrideResponse {
  return {
    adminOverride: {
      id: 'override-1', fact: 'GAME_KICKOFF', kind: 'FILL', status: 'OPEN', where: { subject: 'GAME', sportEventId: 'event-1', gameId: 'game-1' },
      note: 'From the league site', enteredBy: { id: 'admin-1', displayName: 'Ada Admin' }, enteredAt: '2026-11-20T12:00:00.000Z',
      value: { fact: 'GAME_KICKOFF', kickoff: '2026-11-22T18:00:00.000Z', precision: 'DATE_TIME' }, heldFeedValue: null, heldFeedValueAt: null, periodsDifferingFromFeed: [],
      keptAgainstFeedValue: null, closeReason: null, closedValue: null, actions: [REMOVE], yearClosed: false,
      ...overrides,
    },
  };
}

function openDialog(kickoffOverrideId: string | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <EnterKickoffDialog eventId="event-1" game={upcomingGame({ id: 'game-1', kickoffOverrideId })} name="Duke at Houston" onClose={vi.fn()} sport={Sport.BASKETBALL} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('EnterKickoffDialog', () => {
  it('reads no override and shows no entered kickoff for a Game nobody has entered one for', () => {
    openDialog(null);

    expect(screen.getByTestId(`${TEST_ID}-value`)).toBeInTheDocument();
    expect(screen.queryByTestId(`${TEST_ID}-entered`)).not.toBeInTheDocument();
    expect(mocks.getAdminOverride).not.toHaveBeenCalled();
  });

  it('names who entered the kickoff with their note and offers its removal when the API offers it', async () => {
    mocks.getAdminOverride.mockResolvedValue({ data: entered({}) });

    openDialog('override-1');

    expect(await screen.findByTestId(`${TEST_ID}-override-who`)).toHaveTextContent('Ada Admin · ');
    expect(screen.getByTestId(`${TEST_ID}-override-who`)).toHaveTextContent('“From the league site”');
    expect(screen.getByTestId(`${TEST_ID}-override-remove`)).toHaveTextContent('Remove my override');
    expect(mocks.getAdminOverride).toHaveBeenCalledWith(expect.objectContaining({ path: { overrideId: 'override-1' } }));
  });

  it('shows the note with no name for an entry whose admin is gone, and no removal when the API offers none', async () => {
    mocks.getAdminOverride.mockResolvedValue({ data: entered({ enteredBy: null, actions: [] }) });

    openDialog('override-1');

    expect(await screen.findByTestId(`${TEST_ID}-override-who`)).toHaveTextContent('“From the league site”');
    expect(screen.getByTestId(`${TEST_ID}-override-who`)).not.toHaveTextContent('Ada Admin');
    expect(screen.queryByTestId(`${TEST_ID}-override-remove`)).not.toBeInTheDocument();
  });

  it('says the entered kickoff could not be loaded when its read fails, keeping the entry form', async () => {
    mocks.getAdminOverride.mockRejectedValue(new Error('boom'));

    openDialog('override-1');

    expect(await screen.findByText(/could not load the kickoff entered|boom/i)).toBeInTheDocument();
    expect(screen.getByTestId(`${TEST_ID}-note`)).toBeInTheDocument();
  });
});
