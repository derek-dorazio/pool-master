import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Sport } from '@poolmaster/contract';
import type { AdminOverrideResponse } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { upcomingGame } from './test/upcoming-starts-fixtures';
import { EnterKickoffDialog, EnterSlotStartDialog } from './upcoming-start-dialogs';

// Enter kickoff's view of a kickoff already entered (#3281): the override is read only when the
// Game has one, and its removal is offered only when the API's answer offers it.

const mocks = vi.hoisted(() => ({
  getAdminOverride: vi.fn(),
  enterGameKickoff: vi.fn(),
  previewSeasonSlotStart: vi.fn(),
  enterSeasonSlotStart: vi.fn(),
}));

bindApiMocks(mocks);

const TEST_ID = 'root-admin-upcoming-start-kickoff';
const REMOVE = { action: 'REMOVE_OVERRIDE' as const, removal: 'CLEARS_VALUE' as const, contestCount: null, automaticResettle: null };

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

describe('EnterSlotStartDialog', () => {
  const SLOT_TEST_ID = 'root-admin-slot-start';

  function openSlotDialog() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <EnterSlotStartDialog name="The Masters" onClose={vi.fn()} slot={{ seasonSlotId: 'slot-1', startsAt: '2027-04-08T00:00:00.000Z', startsAtPrecision: 'DATE' }} />
      </QueryClientProvider>,
    );
  }

  it('states what the API says entering the start does before it is entered: how many contests lock, and that they lock at once', async () => {
    mocks.previewSeasonSlotStart.mockResolvedValue({ data: { contestCount: 3, locksAt: '2027-04-08T12:35:00.000Z', locksAtOnce: true } });

    openSlotDialog();

    expect(await screen.findByTestId(`${SLOT_TEST_ID}-consequence-text`)).toHaveTextContent('3 contests lock at once.');
    expect(mocks.previewSeasonSlotStart).toHaveBeenCalledWith(expect.objectContaining({ path: { seasonSlotId: 'slot-1' } }));
  });

  it('starts the entry on the day-only start\'s own day, not the evening before, so typing the tee time enters the right day', () => {
    mocks.previewSeasonSlotStart.mockResolvedValue({ data: { contestCount: 0, locksAt: null, locksAtOnce: false } });

    openSlotDialog();

    expect(screen.getByTestId(`${SLOT_TEST_ID}-value`)).toHaveValue('2027-04-08T00:00');
  });

  it('names one contest and the time it locks when it does not lock at once', async () => {
    mocks.previewSeasonSlotStart.mockResolvedValue({ data: { contestCount: 1, locksAt: '2027-04-08T12:35:00.000Z', locksAtOnce: false } });

    openSlotDialog();

    expect(await screen.findByTestId(`${SLOT_TEST_ID}-consequence-text`)).toHaveTextContent(/^1 contest locks at .+\.$/);
  });

  it('says what entering the start does could not be worked out when the preview fails', async () => {
    mocks.previewSeasonSlotStart.mockRejectedValue(new Error('boom'));

    openSlotDialog();

    expect(await screen.findByText(/could not work out what entering this start does|boom/i)).toBeInTheDocument();
  });

  it('says no contest locks by a slot no event plays yet', async () => {
    mocks.previewSeasonSlotStart.mockResolvedValue({ data: { contestCount: 0, locksAt: null, locksAtOnce: false } });

    openSlotDialog();

    expect(await screen.findByTestId(`${SLOT_TEST_ID}-consequence-text`)).toHaveTextContent('No event plays this slot yet');
  });

  it('enters the start with the note once a note is written, sending the slot, the instant and the trimmed note', async () => {
    mocks.previewSeasonSlotStart.mockResolvedValue({ data: { contestCount: 0, locksAt: null, locksAtOnce: false } });
    mocks.enterSeasonSlotStart.mockResolvedValue({ data: {} });
    openSlotDialog();

    fireEvent.change(screen.getByTestId(`${SLOT_TEST_ID}-note`), { target: { value: '  First tee time published  ' } });
    fireEvent.click(await screen.findByTestId(`${SLOT_TEST_ID}-confirm`));

    await waitFor(() => expect(mocks.enterSeasonSlotStart).toHaveBeenCalledWith(expect.objectContaining({ path: { seasonSlotId: 'slot-1' } })));
    expect(mocks.enterSeasonSlotStart).toHaveBeenCalledWith(expect.objectContaining({ body: expect.objectContaining({ note: 'First tee time published' }) as unknown }));
  });
});
