import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Toaster } from '@/features/shared/ui';
import type { NextSportLeagueSeasonProposalResponse } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { LeagueSeasonsSection } from './league-seasons-section';
import { useSyncFindingCountsQuery } from './use-sync-findings';

// Add next Season (#1995), opened from the Seasons list: the API's proposal fills the year and
// dates, the latest name and provider id are shown for reference only, and what is confirmed is sent.

const { countFindingsMock, createSeasonMock, listSeasonsMock, proposalMock } = vi.hoisted(() => ({ countFindingsMock: vi.fn(), createSeasonMock: vi.fn(), listSeasonsMock: vi.fn(), proposalMock: vi.fn() }));
bindApiMocks({ countProviderSyncFindings: countFindingsMock, createSportLeagueSeason: createSeasonMock, getNextSportLeagueSeasonProposal: proposalMock, listSportLeagueSeasons: listSeasonsMock });

const PROPOSAL: NextSportLeagueSeasonProposalResponse = {
  previousName: '2027-28',
  previousProviderSeasonId: '2027',
  championshipYear: 2029,
  startsAt: '2028-11-01T04:00:00.000Z',
  endsAt: '2029-05-01T03:59:00.000Z',
};
const NOTHING: NextSportLeagueSeasonProposalResponse = { previousName: null, previousProviderSeasonId: null, championshipYear: null, startsAt: null, endsAt: null };

/** Stands in for Manage's menu, which shows the Findings count. */
function FindingsCount() {
  return <span data-testid="findings-count">{useSyncFindingCountsQuery().data}</span>;
}

const box = (key: string) => screen.findByTestId(`root-admin-next-season-${key}`);
const save = () => userEvent.click(screen.getByTestId('root-admin-next-season-save'));

async function open() {
  listSeasonsMock.mockResolvedValue({ data: { seasons: [] } });
  countFindingsMock.mockResolvedValue({ data: { needsAction: 0, sportLeagues: [], withoutSportLeague: 0 } });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><LeagueSeasonsSection hasProvider sportLeagueId="league-1" timeZone="America/New_York" /><FindingsCount /><Toaster /></MemoryRouter>
    </QueryClientProvider>,
  );
  await userEvent.click(await screen.findByTestId('root-admin-league-structure-seasons-create'));
  return screen.findByTestId('root-admin-next-season-dialog');
}

async function openAndFill() {
  const dialog = await open();
  await userEvent.type(await box('name'), '2028-29');
  await userEvent.type(await box('providerSeasonId'), '2028');
  return dialog;
}

afterEach(() => vi.clearAllMocks());

describe('NextSeasonForm', () => {
  it('starts with the proposed year and dates in the league\'s time zone, leaves the name and provider id blank, and shows the latest ones beside them', async () => {
    proposalMock.mockResolvedValue({ data: PROPOSAL });
    const dialog = await open();

    expect(await box('championshipYear')).toHaveValue('2029');
    expect(await box('startsAt')).toHaveValue('2028-11-01T00:00');
    expect(await box('endsAt')).toHaveValue('2029-04-30T23:59');
    expect(await box('name')).toHaveValue('');
    expect(await box('providerSeasonId')).toHaveValue('');
    expect(within(dialog).getByText('Latest: 2027-28')).toBeInTheDocument();
    expect(within(dialog).getByText('Latest: 2027')).toBeInTheDocument();
  });

  it('sends what was confirmed, with a changed date as the instant in the league\'s time zone, then names the Season added and reads the Seasons and the Findings count again', async () => {
    proposalMock.mockResolvedValue({ data: PROPOSAL });
    createSeasonMock.mockResolvedValue({ data: { sportLeagueSeasonId: '00000000-0000-4000-8000-000000000009' } });
    await openAndFill();
    fireEvent.change(await box('startsAt'), { target: { value: '2028-11-02T12:00' } });
    await waitFor(() => expect(countFindingsMock).toHaveBeenCalledTimes(1));
    await save();

    expect(await screen.findByText('Added Season 2028-29')).toBeInTheDocument();
    expect(createSeasonMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: { sportLeagueId: 'league-1' },
      body: { name: '2028-29', championshipYear: 2029, startsAt: '2028-11-02T16:00:00.000Z', endsAt: '2029-05-01T03:59:00.000Z', providerSeasonId: '2028' },
    }));
    await waitFor(() => expect(screen.queryByTestId('root-admin-next-season-dialog')).not.toBeInTheDocument());
    // The league's "next Season missing" finding resolves with the write.
    await waitFor(() => expect(countFindingsMock).toHaveBeenCalledTimes(2));
    expect(listSeasonsMock).toHaveBeenCalledTimes(2);
  });

  it('starts blank with nothing proposed, and refuses to send without a name, year, dates and provider id', async () => {
    proposalMock.mockResolvedValue({ data: NOTHING });
    const dialog = await open();
    expect(await box('championshipYear')).toHaveValue('');
    expect(within(dialog).queryByText(/Latest/)).not.toBeInTheDocument();
    await save();

    for (const label of ['Season', 'Championship year', 'Starts', 'Ends', 'Provider season id']) {
      expect(await within(dialog).findByText(`${label} is required.`)).toBeInTheDocument();
    }
    expect(createSeasonMock).not.toHaveBeenCalled();
  });

  it('keeps what was typed and says why when the API refuses the Season', async () => {
    proposalMock.mockResolvedValue({ data: PROPOSAL });
    createSeasonMock.mockResolvedValue({ error: { error: { code: 'SEASON_NOT_AFTER_LATEST', kind: 'VALIDATION', message: 'not after' } }, response: { status: 422 } });
    const dialog = await openAndFill();
    await save();

    expect(await within(dialog).findByTestId('root-admin-next-season-message')).not.toBeEmptyDOMElement();
    expect(await box('name')).toHaveValue('2028-29');
  });
});
