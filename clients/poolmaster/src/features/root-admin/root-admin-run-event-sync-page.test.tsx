import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { RootAdminRunEventSyncPage } from './root-admin-run-event-sync-page';
import type { SportLeagueDto, SportLeagueOverviewDto } from '@/lib/api';
import { sportLeagueFixture } from './sport-test-fixtures';
import { z } from 'zod';

const {
  listSportLeagueOverviewsMock,
  submitEventSyncMock,
  listSyncableEventsMock,
  listSportLeaguesMock,
  listSportLeagueSeasonsMock,
  mockLogger,
} = vi.hoisted(() => {
  const mockLogger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn(),
  };
  mockLogger.child.mockReturnValue(mockLogger);

  return {
    listSportLeagueOverviewsMock: vi.fn(),
    submitEventSyncMock: vi.fn(),
    listSyncableEventsMock: vi.fn(),
    listSportLeaguesMock: vi.fn(),
    listSportLeagueSeasonsMock: vi.fn(),
    mockLogger,
  };
});

bindApiMocks({
  listSportLeagueOverviews: listSportLeagueOverviewsMock,
  submitEventSync: submitEventSyncMock,
  listSyncableEvents: listSyncableEventsMock,
  listSportLeagues: listSportLeaguesMock,
  listSportLeagueSeasons: listSportLeagueSeasonsMock,
});

/** A sport league as the Sports page lists it: active, and synced from BALLDONTLIE unless overridden. */
function overview(overrides: Partial<SportLeagueOverviewDto> = {}): SportLeagueOverviewDto {
  return {
    id: 'pga-tour',
    sport: 'GOLF',
    sportUrlSegment: 'golf',
    sportDisplayOrder: 5,
    name: 'PGA TOUR',
    providerId: 'balldontlie',
    providerName: 'BALLDONTLIE',
    isActive: true,
    syncHealth: 'OK',
    issues: [],
    season: null,
    nextEventStartsAt: null,
    eventCount: 3,
    ...overrides,
  };
}

/** Each sport's one league, whose current Season is its 2026 one; every league has a 2025 and a 2026 Season. */
const SEASONS = ['2026', '2025'].map((year) => ({
  id: `season-${year}`, name: year, championshipYear: Number(year), startsAt: `${year}-01-01T00:00:00.000Z`, endsAt: `${year}-12-31T00:00:00.000Z`,
  isCurrent: year === '2026', providerMappings: [], phases: [],
}));

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

/** Picks the sport league whose Season of events the page reads: the page picks none itself (#3136). */
async function pickSportLeague(sportLeagueId = 'league-GOLF') {
  const select = await screen.findByTestId('root-admin-event-sync-sport-league');
  await waitFor(() => expect(within(select).queryAllByRole('option').map((option) => (option as HTMLOptionElement).value)).toContain(sportLeagueId));
  fireEvent.change(select, { target: { value: sportLeagueId } });
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <RootAdminRunEventSyncPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** A scheduled synced golf event, which the API lists under FIELD. */
const SCHEDULED_EVENT = {
  id: 'event-internal-1',
  providerMappings: [{ providerCode: 'MOCK_CONTEST_FEED', providerName: 'Mock contest feed', externalId: 'golf-masters-2026' }],
  sport: 'GOLF',
  name: 'Manual Test Golf Tournament',
  venue: 'QA Course',
  location: 'Test City',
  status: 'SCHEDULED',
  startDate: '2026-04-27T16:00:00.000Z',
  endDate: null,
  participantCount: 144,
  readinessStatus: 'CONTEST_ELIGIBLE',
  readinessReasons: [],
  contestEligible: true,
  isTestData: false,
  syncKinds: ['FIELD'],
};

describe('RootAdminRunEventSyncPage', () => {
  beforeEach(() => {
    listSportLeagueOverviewsMock.mockReset();
    submitEventSyncMock.mockReset();
    listSyncableEventsMock.mockReset();
    listSportLeaguesMock.mockImplementation(({ query }: { query: { sport: SportLeagueDto['sport'] } }) => Promise.resolve({
      data: { sportLeagues: [sportLeagueFixture({ id: `league-${query.sport}`, sport: query.sport, currentSeasonId: 'season-2026' })] },
    }));
    listSportLeagueSeasonsMock.mockResolvedValue({ data: { seasons: SEASONS } });

    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: [overview()] } });
    submitEventSyncMock.mockResolvedValue({
      data: {
        sport: 'GOLF',
        eventId: 'golf-masters-2026',
        requestedKinds: ['FIELD'],
        syncRuns: [{ id: 'sync-run-2' }],
      },
    });
    listSyncableEventsMock.mockResolvedValue({ data: { events: [{ ...SCHEDULED_EVENT }] } });
  });

  it('pool-master-dxd.34 selects a loaded event and submits the sync by the event\'s own id', async () => {
    renderPage();

    expect(
      await screen.findByTestId('root-admin-run-event-sync-page'),
    ).toBeInTheDocument();
    await pickSportLeague();

    await waitFor(() => {
      expect(listSyncableEventsMock).toHaveBeenCalledWith({ query: { sportLeagueSeasonId: 'season-2026', kind: 'FIELD' } });
    });

    expect(screen.queryByPlaceholderText('golf-masters-2026')).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-event-sync-now')).toBeDisabled();

    fireEvent.change(screen.getByTestId('root-admin-event-sync-event-id'), {
      target: { value: 'event-internal-1' },
    });

    expect(screen.getByTestId('root-admin-event-sync-now')).toBeEnabled();
    fireEvent.click(screen.getByTestId('root-admin-event-sync-now'));

    await waitFor(() => {
      expect(submitEventSyncMock).toHaveBeenCalledWith({
        path: { eventId: 'event-internal-1' },
        body: { kinds: ['FIELD'] },
      });
    });

    expect(
      await screen.findByTestId('root-admin-event-sync-response'),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('root-admin-event-sync-response'),
    ).toHaveTextContent('golf-masters-2026');
  });

  it('offers the two event sync kinds, field and scores, by their display names', async () => {
    renderPage();

    const kindSelect = await screen.findByTestId('root-admin-event-sync-kind');
    expect(within(kindSelect).getAllByRole('option').map((option) => [(option as HTMLOptionElement).value, option.textContent]))
      .toEqual([['FIELD', 'Field'], ['SCORES', 'Live scores and results']]);
  });

  it('reads only the sport league\'s current Season of events, never every Season of the sport, and reads another Season when it is picked', async () => {
    renderPage();
    await pickSportLeague();

    await waitFor(() => {
      expect(listSyncableEventsMock).toHaveBeenCalledWith({ query: { sportLeagueSeasonId: 'season-2026', kind: 'FIELD' } });
    });
    expect(listSportLeaguesMock).toHaveBeenCalledWith(expect.objectContaining({ query: { sport: 'GOLF' } }));
    expect(listSportLeagueSeasonsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'league-GOLF' } }));

    fireEvent.change(await screen.findByTestId('root-admin-event-sync-season'), { target: { value: 'season-2025' } });

    await waitFor(() => {
      expect(listSyncableEventsMock).toHaveBeenCalledWith({ query: { sportLeagueSeasonId: 'season-2025', kind: 'FIELD' } });
    });
    const seasonsAsked = listSyncableEventsMock.mock.calls.map(([options]) => z.object({ query: z.object({ sportLeagueSeasonId: z.string() }) }).parse(options).query.sportLeagueSeasonId);
    expect(seasonsAsked).toEqual(['season-2026', 'season-2025']);
  });

  it('reads no events and offers none until a sport league is picked', async () => {
    renderPage();

    const leagueSelect = await screen.findByTestId('root-admin-event-sync-sport-league');
    await waitFor(() => expect(within(leagueSelect).getAllByRole('option').map((option) => (option as HTMLOptionElement).value)).toEqual(['', 'league-GOLF']));
    expect(leagueSelect).toHaveValue('');
    expect(listSyncableEventsMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/No synced golf events match this sync/)).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-event-sync-now')).toBeDisabled();
  });

  it('names the sport by its display name, and explains the empty list when the API lists no event that can run the sync', async () => {
    listSyncableEventsMock.mockResolvedValue({ data: { events: [] } });

    renderPage();
    await pickSportLeague();

    expect(await screen.findByText(/No synced golf events match this sync/)).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Golf' })).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-event-sync-now')).toBeDisabled();
  });

  it('offers only the sports with an active synced league, in the sports\' order, and opens on the first', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({
      data: {
        sportLeagues: [
          overview(),
          overview({ id: 'nba', sport: 'BASKETBALL', sportUrlSegment: 'basketball', sportDisplayOrder: 3, name: 'NBA' }),
          overview({ id: 'mlb', sport: 'BASEBALL', sportUrlSegment: 'baseball', sportDisplayOrder: 2, name: 'MLB', isActive: false }),
          overview({ id: 'thoroughbred', sport: 'HORSE_RACING', sportUrlSegment: 'horse-racing', sportDisplayOrder: 9, name: 'US Thoroughbred', providerId: null, providerName: null }),
        ],
      },
    });
    listSyncableEventsMock.mockResolvedValue({ data: { events: [] } });

    renderPage();

    await waitFor(() => {
      expect(listSportLeaguesMock).toHaveBeenCalledWith(expect.objectContaining({ query: { sport: 'BASKETBALL' } }));
    });
    expect(screen.getByTestId('root-admin-event-sync-sport')).toHaveValue('BASKETBALL');
    expect(screen.getAllByRole('option', { name: /^(Basketball|Golf|Baseball|Horse racing)$/ }).map((option) => option.textContent)).toEqual(['Basketball', 'Golf']);
  });

  it('says there is nothing to sync when no active league is synced from a provider', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: [overview({ providerId: null, providerName: null })] } });

    renderPage();

    expect(await screen.findByText('No active sport league is synced from a provider, so there is nothing to sync.')).toBeInTheDocument();
    expect(listSportLeaguesMock).not.toHaveBeenCalled();
    expect(listSyncableEventsMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('root-admin-event-sync-now')).toBeDisabled();
  });

  it('drops the selected event when the chosen sync rules it out, so sync cannot run on it', async () => {
    listSyncableEventsMock.mockImplementation(({ query }: { query: { kind: string } }) => (query.kind === 'FIELD'
      ? Promise.resolve({ data: { events: [{ ...SCHEDULED_EVENT }] } })
      : Promise.resolve({ data: { events: [] } })));
    renderPage();
    await pickSportLeague();

    await screen.findByRole('option', { name: /Manual Test Golf Tournament/ });
    fireEvent.change(screen.getByTestId('root-admin-event-sync-event-id'), {
      target: { value: 'event-internal-1' },
    });
    expect(screen.getByTestId('root-admin-event-sync-now')).toBeEnabled();

    // The API lists a scheduled event under FIELD only, so choosing SCORES rules it out.
    fireEvent.change(screen.getByTestId('root-admin-event-sync-kind'), {
      target: { value: 'SCORES' },
    });

    await waitFor(() => expect(listSyncableEventsMock).toHaveBeenCalledWith({ query: { sportLeagueSeasonId: 'season-2026', kind: 'SCORES' } }));
    expect(screen.getByTestId('root-admin-event-sync-event-id')).toHaveValue('');
    expect(screen.getByTestId('root-admin-event-sync-now')).toBeDisabled();
  });

  it('drops the selected event when another Season is picked, even if the new Season lists an event with the same id', async () => {
    listSyncableEventsMock.mockResolvedValue({ data: { events: [{ ...SCHEDULED_EVENT }] } });
    renderPage();
    await pickSportLeague();

    await screen.findByRole('option', { name: /Manual Test Golf Tournament/ });
    fireEvent.change(screen.getByTestId('root-admin-event-sync-event-id'), {
      target: { value: 'event-internal-1' },
    });
    expect(screen.getByTestId('root-admin-event-sync-now')).toBeEnabled();

    fireEvent.change(await screen.findByTestId('root-admin-event-sync-season'), { target: { value: 'season-2025' } });

    await waitFor(() => expect(listSyncableEventsMock).toHaveBeenCalledWith({ query: { sportLeagueSeasonId: 'season-2025', kind: 'FIELD' } }));
    expect(screen.getByTestId('root-admin-event-sync-event-id')).toHaveValue('');
    expect(screen.getByTestId('root-admin-event-sync-now')).toBeDisabled();
  });

  it('offers under each sync kind the events the API lists for that kind, and filters none itself', async () => {
    const inPlay = {
      providerMappings: [{ providerCode: 'BALLDONTLIE', providerName: 'BALLDONTLIE', externalId: '7' }],
      sport: 'GOLF', venue: null, location: null, status: 'IN_PROGRESS', startDate: '2026-04-27T16:00:00.000Z', endDate: null,
      participantCount: 144, readinessStatus: 'STARTED', readinessReasons: [], contestEligible: false, isTestData: false,
    };
    const scoresOpen = { ...inPlay, id: 'event-scores', name: 'Scores Open', syncKinds: ['FIELD', 'SCORES'] };
    const fieldOnlyOpen = { ...inPlay, id: 'event-field-only', name: 'Field Only Open', syncKinds: ['FIELD'] };
    listSyncableEventsMock.mockImplementation(({ query }: { query: { kind: string } }) => Promise.resolve({
      data: { events: query.kind === 'SCORES' ? [scoresOpen] : [scoresOpen, fieldOnlyOpen] },
    }));
    renderPage();
    await pickSportLeague();

    expect(await screen.findByRole('option', { name: /Field Only Open/ })).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('root-admin-event-sync-kind'), { target: { value: 'SCORES' } });

    expect(await screen.findByRole('option', { name: /Scores Open/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('option', { name: /Field Only Open/ })).not.toBeInTheDocument());
  });

  it('sends the chosen event by its own id when two providers\' events share an external id', async () => {
    const linkedEvent = {
      sport: 'GOLF',
      venue: 'QA Course',
      location: 'Test City',
      status: 'SCHEDULED',
      startDate: '2026-04-27T16:00:00.000Z',
      endDate: null,
      participantCount: 144,
      readinessStatus: 'CONTEST_ELIGIBLE',
      readinessReasons: [],
      contestEligible: true,
      isTestData: false,
      syncKinds: ['FIELD'],
    };
    listSyncableEventsMock.mockResolvedValue({
      data: {
        events: [
          { ...linkedEvent, id: 'event-bdl', providerMappings: [{ providerCode: 'BALLDONTLIE', providerName: 'BALLDONTLIE', externalId: '41' }], name: 'BALLDONTLIE Open' },
          { ...linkedEvent, id: 'event-b', providerMappings: [{ providerCode: 'FEED_B', providerName: 'Feed B', externalId: '41' }], name: 'Feed B Open' },
        ],
      },
    });
    renderPage();
    await pickSportLeague();

    expect(await screen.findByRole('option', { name: /BALLDONTLIE Open/ })).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('root-admin-event-sync-event-id'), { target: { value: 'event-bdl' } });
    fireEvent.click(screen.getByTestId('root-admin-event-sync-now'));
    await waitFor(() => {
      expect(submitEventSyncMock).toHaveBeenCalledWith({
        path: { eventId: 'event-bdl' },
        body: { kinds: ['FIELD'] },
      });
    });

  });

  it('says the sport leagues could not be loaded when their list fails, and offers no sport', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ error: { error: { code: 'TEST_UNKNOWN', message: 'Leagues are down.' } } });

    renderPage();

    expect(await screen.findByText(/The sport leagues could not be loaded|Leagues are down/)).toBeInTheDocument();
    expect(listSyncableEventsMock).not.toHaveBeenCalled();
  });

  it('says so when the Season\'s events fail to load', async () => {
    listSyncableEventsMock.mockResolvedValue({ error: { error: { code: 'TEST_UNKNOWN', message: 'Events are down.' } } });

    renderPage();
    await pickSportLeague();

    expect(await screen.findByText('Loaded events are unavailable right now.')).toBeInTheDocument();
  });

  it('says the sync could not be submitted when the API refuses it, and logs it as a warning naming the event', async () => {
    submitEventSyncMock.mockResolvedValue({ error: { error: { code: 'TEST_UNKNOWN', message: 'That event cannot sync now.' } } });
    renderPage();
    await pickSportLeague();

    await screen.findByRole('option', { name: /Manual Test Golf Tournament/ });
    fireEvent.change(screen.getByTestId('root-admin-event-sync-event-id'), { target: { value: 'event-internal-1' } });
    await waitFor(() => expect(screen.getByTestId('root-admin-event-sync-now')).toBeEnabled());
    fireEvent.click(screen.getByTestId('root-admin-event-sync-now'));

    expect(await screen.findByText('We could not submit the event sync right now.')).toBeInTheDocument();
    const [fields, message] = mockLogger.warn.mock.calls.at(-1) as [{ action: string; data: { eventId: string | null } }, string];
    expect(fields).toMatchObject({ action: 'rootAdmin.eventSync.failed', data: { eventId: 'event-internal-1' } });
    expect(message).toBe('Manual provider event sync failed');
  });

});
