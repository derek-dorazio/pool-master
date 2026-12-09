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
  platformPricingProfilesFixture,
  sportLeagueFixture,
  sportEventFixture,
  sportEventOverviewFixture,
  tierFixture,
  valuationFixture,
} from './sport-test-fixtures';
import { z } from 'zod';

// The Field section's automatic tiers and prices (#1890), which replaced the tiers page's buttons.

const {
  getEventMock,
  listEventSlotTiersMock,
  listEventPlayerFieldMock,
  listEventSlotParticipantsMock,
  autoAssignEventSlotTiersMock,
  autoAssignEventSlotPricesMock,
  previewEventSlotPricesMock,
  updateEventParticipantsMock,
  listPlatformPricingProfilesMock,
  getSportLeagueMock,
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
    previewEventSlotPricesMock: vi.fn(),
    updateEventParticipantsMock: vi.fn(),
    listPlatformPricingProfilesMock: vi.fn(),
    getSportLeagueMock: vi.fn(),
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
  previewEventSlotPrices: previewEventSlotPricesMock,
  updateEventParticipants: updateEventParticipantsMock,
  listPlatformPricingProfiles: listPlatformPricingProfilesMock,
  getSportLeague: getSportLeagueMock,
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
  // The API's preview (#2107): what it answers for the Standard values on a field of three, and
  // its refusal of a floor above the top, as the assignment would refuse it.
  previewEventSlotPricesMock.mockImplementation(({ query }: { query: { topSharePercent: number; floorSharePercent: number } }) => Promise.resolve(
    query.floorSharePercent > query.topSharePercent
      ? { error: { error: { code: 'PRICING_CONFIG_INVALID', message: 'The worst seed\'s share can\'t be above the best seed\'s.' } } }
      : { data: { activeParticipantCount: 3, bestPrice: 12000, worstPrice: 6000 } },
  ));
  listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: platformPricingProfilesFixture() } });
  getSportLeagueMock.mockResolvedValue({ data: { sportLeague: sportLeagueFixture() } });
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/manage/sports/golf/events/evt-1/field']}>
        <Routes>
          <Route element={<EventTabOutlet overview={sportEventOverviewFixture()} />} path="/manage/sports/:sport/events/:eventId">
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

  it('prices the field with its sport league\'s profile, previewing the best and worst price in domain words, and with a changed one', async () => {
    seed({ tournament: { pricing: null } });
    const [small] = platformPricingProfilesFixture();
    autoAssignEventSlotPricesMock.mockResolvedValue({ data: { participants: [] } });
    renderPage();

    await waitFor(() => expect(screen.getByTestId('root-admin-tier-auto-prices')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-tier-auto-prices'));
    expect(screen.getByTestId('root-admin-tier-auto-prices-profile')).toHaveDisplayValue('Standard');
    expect(screen.getByTestId('root-admin-tier-auto-prices-salaryCap')).toHaveValue('50000');
    expect(await screen.findByTestId('root-admin-tier-auto-prices-preview')).toHaveTextContent(
      'Best participant $12,000, worst $6,000, across 3 active participants.',
    );
    // The prices are the API's, for the slot and the five values (#2107).
    expect(previewEventSlotPricesMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { eventId: 'evt-1', seasonSlotId: 'slot-1' },
      query: { salaryCap: 50000, unit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 4 },
    }));

    await userEvent.selectOptions(screen.getByTestId('root-admin-tier-auto-prices-profile'), 'Small');
    expect(screen.getByTestId('root-admin-tier-auto-prices-salaryCap')).toHaveValue('5000');
    await userEvent.clear(screen.getByTestId('root-admin-tier-auto-prices-steepness'));
    await userEvent.type(screen.getByTestId('root-admin-tier-auto-prices-steepness'), '1');
    await userEvent.click(screen.getByTestId('root-admin-tier-auto-prices-confirm'));

    await waitFor(() =>
      expect(autoAssignEventSlotPricesMock).toHaveBeenCalledWith(
        expect.objectContaining({
          path: { eventId: 'evt-1', seasonSlotId: 'slot-1' },
          // The profile goes by its id; its name is the picker's label only (#2044).
          body: { platformPricingProfileId: small.id, salaryCap: 5000, unit: 10, topSharePercent: 24, floorSharePercent: 12, steepness: 1 },
        }),
      ),
    );
  });

  it('starts the price dialog on the sport league\'s pricing profile, not the first profile by name', async () => {
    seed({ tournament: { pricing: null } });
    const [small] = platformPricingProfilesFixture();
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: sportLeagueFixture({ platformPricingProfileId: small.id }) } });
    renderPage();

    await waitFor(() => expect(screen.getByTestId('root-admin-tier-auto-prices')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-tier-auto-prices'));
    expect(screen.getByTestId('root-admin-tier-auto-prices-profile')).toHaveDisplayValue('Small');
    expect(screen.getByTestId('root-admin-tier-auto-prices-salaryCap')).toHaveValue('5000');
    const request = z.object({ path: z.object({ sportLeagueId: z.string() }) }).parse(getSportLeagueMock.mock.calls[0]?.[0]);
    expect(request.path.sportLeagueId).toBe('league-1');
  });

  it('auto-assigns tiers, and keeps the confirmation open with the reason when the server refuses', async () => {
    seed();
    autoAssignEventSlotTiersMock.mockResolvedValue({
      error: { error: { code: 'SPORT_EVENT_TIERS_LOCKED', message: 'Tiers are locked for this tournament.' } },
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

  it('shows the API\'s refusal of pricing values that contradict each other, and refuses values that are not numbers, naming the problem', async () => {
    seed();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('root-admin-tier-auto-prices')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-tier-auto-prices'));
    const floor = screen.getByTestId('root-admin-tier-auto-prices-floorSharePercent');
    const confirm = screen.getByTestId('root-admin-tier-auto-prices-confirm');

    await userEvent.clear(floor);
    await userEvent.type(floor, '30');
    expect(await screen.findByText(/the worst participant’s share can’t be above the best’s/)).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-tier-auto-prices-preview')).not.toBeInTheDocument();
    expect(confirm).toBeDisabled();

    await userEvent.clear(screen.getByTestId('root-admin-tier-auto-prices-salaryCap'));
    await userEvent.type(screen.getByTestId('root-admin-tier-auto-prices-salaryCap'), '500.5');
    expect(screen.getByText('Enter whole dollars for the cap and rounding, and shares and steepness above 0.')).toBeInTheDocument();
    expect(confirm).toBeDisabled();
    expect(autoAssignEventSlotPricesMock).not.toHaveBeenCalled();
  });

  it('opens the price dialog on the profile the event was priced from even after a root admin renamed it, lists profiles by their display names, and sends the chosen one\'s id', async () => {
    const [small, standard] = platformPricingProfilesFixture();
    seed({ tournament: { pricing: { platformPricingProfileId: small.id, salaryCap: 5000, unit: 10, topSharePercent: 24, floorSharePercent: 12, steepness: 4 } } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: [
      { ...small, name: 'Renamed small one' },
      { ...standard, name: 'Renamed standard one' },
    ] } });
    autoAssignEventSlotPricesMock.mockResolvedValue({ data: { participants: [] } });
    renderPage();

    await waitFor(() => expect(screen.getByTestId('root-admin-tier-auto-prices')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-tier-auto-prices'));
    const picker = screen.getByTestId('root-admin-tier-auto-prices-profile');
    expect(picker).toHaveValue(small.id);
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['Small', 'Standard']);

    await userEvent.selectOptions(picker, 'Standard');
    await userEvent.click(screen.getByTestId('root-admin-tier-auto-prices-confirm'));

    await waitFor(() => expect(autoAssignEventSlotPricesMock).toHaveBeenCalledWith(expect.objectContaining({
      body: { platformPricingProfileId: standard.id, salaryCap: 50000, unit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 4 },
    })));
  });

  it('starts the price dialog from the values the event was last priced with', async () => {
    seed({ tournament: { pricing: { platformPricingProfileId: '00000000-0000-4000-8000-0000000000b2', salaryCap: 50000, unit: 100, topSharePercent: 30, floorSharePercent: 12, steepness: 4 } } });
    renderPage();

    await waitFor(() => expect(screen.getByTestId('root-admin-tier-auto-prices')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-tier-auto-prices'));
    expect(screen.getByTestId('root-admin-tier-auto-prices-topSharePercent')).toHaveValue('30');
    expect(screen.getByTestId('root-admin-tier-auto-prices-confirm')).toHaveTextContent('Replace prices');
  });
});
