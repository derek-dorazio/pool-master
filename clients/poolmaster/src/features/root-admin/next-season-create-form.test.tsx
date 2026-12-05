import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CreateSportLeagueSeasonRequest, NextSportLeagueSeasonProposalResponse } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { NextSeasonCreateForm } from './next-season-create-form';

// The League page's Add next Season form (#1995): the API's proposal prefills the year and dates,
// the latest name and provider id are shown for reference only, and the admin's confirmed values
// are what is sent.

const { createSportLeagueSeasonMock, getNextSportLeagueSeasonProposalMock, mockLogger } = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockReturnValue(logger);
  return { createSportLeagueSeasonMock: vi.fn(), getNextSportLeagueSeasonProposalMock: vi.fn(), mockLogger: logger };
});

bindApiMocks({
  createSportLeagueSeason: createSportLeagueSeasonMock,
  getNextSportLeagueSeasonProposal: getNextSportLeagueSeasonProposalMock,
});

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

const PROPOSAL: NextSportLeagueSeasonProposalResponse = {
  previousName: '2027-28',
  previousProviderSeasonId: '2027',
  championshipYear: 2029,
  startsAt: '2028-11-01T04:00:00.000Z',
  endsAt: '2029-05-01T03:59:00.000Z',
};

function renderForm(proposal: NextSportLeagueSeasonProposalResponse = PROPOSAL) {
  getNextSportLeagueSeasonProposalMock.mockResolvedValue({ data: proposal });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NextSeasonCreateForm sportLeagueId="league-1" timeZone="America/New_York" />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('NextSeasonCreateForm', () => {
  it('prefills the proposed year and dates in the league\'s time zone, leaves the name and provider id blank, and shows the latest ones for reference', async () => {
    renderForm();

    await waitFor(() => expect(screen.getByTestId('root-admin-next-season-create-year')).toHaveValue('2029'));
    expect(screen.getByTestId('root-admin-next-season-create-start')).toHaveValue('2028-11-01T00:00');
    expect(screen.getByTestId('root-admin-next-season-create-end')).toHaveValue('2029-04-30T23:59');
    expect(screen.getByTestId('root-admin-next-season-create-name')).toHaveValue('');
    expect(screen.getByTestId('root-admin-next-season-create-provider-season-id')).toHaveValue('');
    expect(screen.getByText('Latest: 2027-28')).toBeInTheDocument();
    expect(screen.getByText('Latest: 2027')).toBeInTheDocument();
  });

  it('sends the confirmed values, with the dates as instants in the league\'s time zone', async () => {
    createSportLeagueSeasonMock.mockResolvedValue({ data: { sportLeagueSeasonId: '00000000-0000-4000-8000-000000000009' } });
    renderForm();
    await waitFor(() => expect(screen.getByTestId('root-admin-next-season-create-year')).toHaveValue('2029'));

    fireEvent.change(screen.getByTestId('root-admin-next-season-create-name'), { target: { value: '2028-29' } });
    fireEvent.change(screen.getByTestId('root-admin-next-season-create-provider-season-id'), { target: { value: '2028' } });
    fireEvent.click(screen.getByTestId('root-admin-next-season-create-submit'));

    await waitFor(() => expect(createSportLeagueSeasonMock).toHaveBeenCalledTimes(1));
    const call = createSportLeagueSeasonMock.mock.calls[0][0] as { path: { sportLeagueId: string }; body: CreateSportLeagueSeasonRequest };
    expect(call).toMatchObject({
      path: { sportLeagueId: 'league-1' },
      body: { name: '2028-29', championshipYear: 2029, startsAt: '2028-11-01T04:00:00.000Z', endsAt: '2029-05-01T03:59:00.000Z', providerSeasonId: '2028' },
    });
  });

  it('starts blank with nothing proposed, and refuses to send without a name, year, dates and provider id', async () => {
    renderForm({ previousName: null, previousProviderSeasonId: null, championshipYear: null, startsAt: null, endsAt: null });
    await waitFor(() => expect(getNextSportLeagueSeasonProposalMock).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('root-admin-next-season-create-submit'));

    expect(await screen.findByText('A name is required')).toBeInTheDocument();
    expect(screen.getByText('A four-digit year is required')).toBeInTheDocument();
    expect(screen.getByText('The provider\'s id is required')).toBeInTheDocument();
    expect(createSportLeagueSeasonMock).not.toHaveBeenCalled();
  });

  it('shows the API\'s refusal, such as a Season not after the latest', async () => {
    createSportLeagueSeasonMock.mockResolvedValue({ error: { error: { code: 'SEASON_NOT_AFTER_LATEST', message: 'not after' } }, response: { status: 422 } });
    renderForm();
    await waitFor(() => expect(screen.getByTestId('root-admin-next-season-create-year')).toHaveValue('2029'));

    fireEvent.change(screen.getByTestId('root-admin-next-season-create-name'), { target: { value: '2028-29' } });
    fireEvent.change(screen.getByTestId('root-admin-next-season-create-provider-season-id'), { target: { value: '2028' } });
    fireEvent.click(screen.getByTestId('root-admin-next-season-create-submit'));

    await waitFor(() => expect(createSportLeagueSeasonMock).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});
