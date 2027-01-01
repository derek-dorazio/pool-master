import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SportLeagueSeasonDto, SyncableProviderLeagueDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { SeasonProviderIdForm } from './season-provider-id-form';

// A Season's id at another provider league of the league (#2596): offered only where the league
// may re-map and the Season has no id yet, sent as entered, and the API's refusal shown.

const { addSportLeagueSeasonProviderIdMock, listSyncableProviderLeaguesMock, mockLogger } = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockReturnValue(logger);
  return { addSportLeagueSeasonProviderIdMock: vi.fn(), listSyncableProviderLeaguesMock: vi.fn(), mockLogger: logger };
});

bindApiMocks({
  addSportLeagueSeasonProviderId: addSportLeagueSeasonProviderIdMock,
  listSyncableProviderLeagues: listSyncableProviderLeaguesMock,
});

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

const SEASON: SportLeagueSeasonDto = {
  id: 'season-2029', name: '2028-29', championshipYear: 2029,
  startsAt: '2028-10-01T00:00:00.000Z', endsAt: '2029-06-30T00:00:00.000Z', isCurrent: false, scheduleState: null,
  providerMappings: [{ id: 'm1', providerId: 'p1', providerName: 'BALLDONTLIE', providerLeagueId: 'pl-selected', providerLeagueCode: 'nba', providerSeasonId: '2028' }],
  phases: [], slotsNeedingDates: 0,
};

function league(providerLeagueId: string, providerLeagueName: string, remapTarget: boolean): SyncableProviderLeagueDto {
  return { providerLeagueId, providerLeagueName, providerName: 'Feed', remapTarget };
}

function renderForm(leagues: SyncableProviderLeagueDto[], season: SportLeagueSeasonDto = SEASON) {
  listSyncableProviderLeaguesMock.mockResolvedValue({ data: { providerLeagues: leagues } });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <div data-testid="host"><SeasonProviderIdForm season={season} sportLeagueId="league-1" /></div>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.clearAllMocks();
  mockLogger.child.mockReturnValue(mockLogger);
});

describe('SeasonProviderIdForm', () => {
  it('offers only the provider leagues the league may re-map onto where the Season has no id, and sends the entered id', async () => {
    addSportLeagueSeasonProviderIdMock.mockResolvedValue({ data: { sportLeagueSeasonProviderMappingId: '00000000-0000-4000-8000-000000000009' } });
    renderForm([league('pl-selected', 'NBA', false), league('pl-other', 'NBA Two', true), league('pl-unmapped', 'G League', false)]);

    const select = await screen.findByTestId('root-admin-season-provider-id-league');
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['Choose a provider league', 'Feed NBA Two']);

    fireEvent.change(select, { target: { value: 'pl-other' } });
    fireEvent.change(screen.getByTestId('root-admin-season-provider-id-value'), { target: { value: '2028' } });
    fireEvent.click(screen.getByTestId('root-admin-season-provider-id-submit'));

    await waitFor(() => expect(addSportLeagueSeasonProviderIdMock).toHaveBeenCalledTimes(1));
    expect(addSportLeagueSeasonProviderIdMock.mock.calls[0][0]).toMatchObject({
      path: { sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-2029' },
      body: { providerLeagueId: 'pl-other', providerSeasonId: '2028' },
    });
  });

  it('shows nothing when every provider league it may re-map onto already has the Season\'s id', async () => {
    renderForm([league('pl-selected', 'NBA', true)]);

    await waitFor(() => expect(listSyncableProviderLeaguesMock).toHaveBeenCalled());
    expect(screen.queryByTestId('root-admin-season-provider-id-form')).not.toBeInTheDocument();
  });

  it('refuses to send without a provider league and an id', async () => {
    renderForm([league('pl-other', 'NBA Two', true)]);

    fireEvent.click(await screen.findByTestId('root-admin-season-provider-id-submit'));

    expect(await screen.findByText('A provider league is required')).toBeInTheDocument();
    expect(screen.getByText('The provider\'s id is required')).toBeInTheDocument();
    expect(addSportLeagueSeasonProviderIdMock).not.toHaveBeenCalled();
  });

  it('shows the API\'s refusal, such as an id another Season has there', async () => {
    addSportLeagueSeasonProviderIdMock.mockResolvedValue({ error: { error: { code: 'PROVIDER_SEASON_ID_TAKEN', kind: 'CONFLICT', message: 'taken' } }, response: { status: 409 } });
    renderForm([league('pl-other', 'NBA Two', true)]);

    fireEvent.change(await screen.findByTestId('root-admin-season-provider-id-league'), { target: { value: 'pl-other' } });
    fireEvent.change(screen.getByTestId('root-admin-season-provider-id-value'), { target: { value: '2027' } });
    fireEvent.click(screen.getByTestId('root-admin-season-provider-id-submit'));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});
