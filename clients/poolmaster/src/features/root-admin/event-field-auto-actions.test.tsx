import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { EventFieldTab } from './event-field-tab';
import { EventTabOutlet } from './test/event-tab-outlet';
import {
  fieldEntryFixture,
  participantFixture,
  sportLeagueFixture,
  sportEventFixture,
  sportEventOverviewFixture,
  tierFixture,
  valuationFixture,
} from './sport-test-fixtures';

// The Field section's automatic tiers and prices (#1890), which replaced the tiers page's buttons.

const {
  getEventMock,
  listEventSlotTiersMock,
  listEventPlayerFieldMock,
  listEventSlotParticipantsMock,
  autoAssignEventSlotTiersMock,
  autoAssignEventSlotPricesMock,
  updateEventParticipantsMock,
  mockLogger,
} = vi.hoisted(() => {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn(),
  };
  logger.child.mockReturnValue(logger);
  return {
    getEventMock: vi.fn(),
    listEventSlotTiersMock: vi.fn(),
    listEventPlayerFieldMock: vi.fn(),
    listEventSlotParticipantsMock: vi.fn(),
    autoAssignEventSlotTiersMock: vi.fn(),
    autoAssignEventSlotPricesMock: vi.fn(),
    updateEventParticipantsMock: vi.fn(),
    mockLogger: logger,
  };
});

bindApiMocks({
  getEvent: getEventMock,
  listEventSlotTiers: listEventSlotTiersMock,
  listEventPlayerField: listEventPlayerFieldMock,
  listEventSlotParticipants: listEventSlotParticipantsMock,
  autoAssignEventSlotTiers: autoAssignEventSlotTiersMock,
  autoAssignEventSlotPrices: autoAssignEventSlotPricesMock,
  updateEventParticipants: updateEventParticipantsMock,
});

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

function tournament(overrides: Parameters<typeof sportEventFixture>[0] = {}) {
  return sportEventFixture({
    id: 'evt-1',
    name: 'The Open',
    venue: 'Royal Liverpool',
    location: 'Hoylake',
    startDate: '2026-07-16T08:00:00.000Z',
    endDate: '2026-07-19T20:00:00.000Z',
    status: 'DRAFT',
    roundCount: 4,
    sportLeagueSeasonId: 'season-2026',
    championshipYear: 2026,
    sportLeagueId: 'league-1',
    autoLifecycleEnabled: true,
    participantCount: 3,
    tierCount: 2,
    adminCounts: { untieredParticipantCount: 0, unpricedParticipantCount: 0, emptyTierNumbers: [], contestCount: 0 },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });
}

// #236: a golfer's tier and order are on its valuation; tiers carry no assignments.
function fieldEntry(
  sep: string,
  name: string,
  price: number | null = 9000,
  tierId: string | null = null,
  tierOrderIndex: number | null = null,
) {
  return fieldEntryFixture({
    id: sep,
    participantId: `p-${sep}`,
    participant: participantFixture({ id: `p-${sep}`, name }),
    ranking: 3,
    oddsToWin: 8,
    seedNumber: 3,
    valuation: valuationFixture({ sportEventTierId: tierId, tierOrderIndex, price }),
  });
}

function tier(n: number, tierNumber = n) {
  return tierFixture({ id: `tier-id-${n}`, tierKey: `tier-${n}`, tierNumber });
}

function seed(overrides: { tournament?: Parameters<typeof tournament>[0] } = {}) {
  getEventMock.mockResolvedValue({
    data: { event: tournament(overrides.tournament) },
  });
  listEventSlotParticipantsMock.mockResolvedValue({
    data: {
      participants: [
        fieldEntry('sep-1', 'Rory', 9000, 'tier-id-1', 0),
        fieldEntry('sep-2', 'Scottie', 9800, 'tier-id-1', 1),
        fieldEntry('sep-3', 'Jon', 8500),
      ],
    },
  });
  listEventPlayerFieldMock.mockResolvedValue({ data: { players: [] } });
  listEventSlotTiersMock.mockResolvedValue({
    data: { tiers: [tier(1), tier(2), tier(3)] },
  });
}

function renderPage(sportLeague = sportLeagueFixture()) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/manage/sports/golf/events/evt-1/field']}>
        <Routes>
          <Route element={<EventTabOutlet overview={sportEventOverviewFixture()} sportLeague={sportLeague} />} path="/manage/sports/:sport/events/:eventId">
            <Route element={<EventFieldTab />} path="field" />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('the Field section\'s automatic tiers and prices', () => {
  afterEach(() => {
    vi.clearAllMocks();
    mockLogger.child.mockReturnValue(mockLogger);
  });

  it('auto-assigns tiers with one button behind a confirmation that names the value ordering the field, sending no source', async () => {
    seed();
    autoAssignEventSlotTiersMock.mockResolvedValue({ data: null });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-tier-auto-tiers'));
    expect(screen.getByTestId('root-admin-tier-auto-tiers-modal')).toHaveTextContent('Ordered by odds, shortest first.');
    await userEvent.click(screen.getByTestId('root-admin-tier-auto-tiers-confirm'));

    await waitFor(() =>
      expect(autoAssignEventSlotTiersMock).toHaveBeenCalledWith(
        expect.objectContaining({
          path: { eventId: 'evt-1', seasonSlotId: 'slot-1' },
          body: {},
        }),
      ),
    );
  });

  it('closes the tier confirmation on Escape without auto-assigning', async () => {
    seed();
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-tier-auto-tiers'));
    expect(screen.getByTestId('root-admin-tier-auto-tiers-modal')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByTestId('root-admin-tier-auto-tiers-modal')).not.toBeInTheDocument());
    expect(autoAssignEventSlotTiersMock).not.toHaveBeenCalled();
  });

  it('prices the field when confirmed, sending the slot and no values, and closes the dialog', async () => {
    seed({ tournament: { salaryCap: null } });
    autoAssignEventSlotPricesMock.mockResolvedValue({ data: { participants: [] } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-tier-auto-prices'));
    expect(screen.getByTestId('root-admin-tier-auto-prices-confirm')).toHaveTextContent('Assign prices');
    expect(within(screen.getByTestId('root-admin-tier-auto-prices-modal')).queryByRole('textbox')).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('root-admin-tier-auto-prices-confirm'));

    await waitFor(() => expect(screen.queryByTestId('root-admin-tier-auto-prices-modal')).not.toBeInTheDocument());
    expect(autoAssignEventSlotPricesMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: { eventId: 'evt-1', seasonSlotId: 'slot-1' } }));
  });

  it('auto-assigns tiers, and keeps the confirmation open with the reason when the server refuses', async () => {
    seed();
    autoAssignEventSlotTiersMock.mockResolvedValue({
      error: { error: { code: 'SPORT_EVENT_TIERS_LOCKED', kind: 'CONFLICT', message: 'Tiers are locked for this tournament.' } },
      response: { status: 409 },
    });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-tier-auto-tiers'));
    await userEvent.click(screen.getByTestId('root-admin-tier-auto-tiers-confirm'));

    await waitFor(() =>
      expect(autoAssignEventSlotTiersMock).toHaveBeenCalledWith(
        expect.objectContaining({ body: {} }),
      ),
    );
    const modal = screen.getByTestId('root-admin-tier-auto-tiers-modal');
    expect(await within(modal).findByText('This event has been released, so its tiers and prices are locked.')).toBeInTheDocument();
  });

  it('keeps the price dialog open with the reason when the server refuses to price the field', async () => {
    seed();
    autoAssignEventSlotPricesMock.mockResolvedValue({
      error: { error: { code: 'SPORT_EVENT_TIERS_LOCKED', kind: 'CONFLICT', message: 'Prices are locked for this tournament.' } },
      response: { status: 409 },
    });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-tier-auto-prices'));
    await userEvent.click(screen.getByTestId('root-admin-tier-auto-prices-confirm'));

    const modal = screen.getByTestId('root-admin-tier-auto-prices-modal');
    expect(await within(modal).findByText('This event has been released, so its tiers and prices are locked.')).toBeInTheDocument();
  });

  it('closes the price confirmation on Cancel and on Escape without pricing the field', async () => {
    seed();
    renderPage();

    for (const dismiss of [() => userEvent.click(within(screen.getByTestId('root-admin-tier-auto-prices-modal')).getByRole('button', { name: 'Cancel' })), () => userEvent.keyboard('{Escape}')]) {
      await userEvent.click(await screen.findByTestId('root-admin-tier-auto-prices'));
      await dismiss();
      await waitFor(() => expect(screen.queryByTestId('root-admin-tier-auto-prices-modal')).not.toBeInTheDocument());
    }
    expect(autoAssignEventSlotPricesMock).not.toHaveBeenCalled();
  });

  it('offers to replace the prices of an event already priced', async () => {
    seed({ tournament: { salaryCap: 50000 } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-tier-auto-prices'));
    expect(screen.getByTestId('root-admin-tier-auto-prices-confirm')).toHaveTextContent('Replace prices');
  });
});
