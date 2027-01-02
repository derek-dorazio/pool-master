import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Toaster } from '@/features/shared/ui';
import type { SportLeagueSeasonDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { LeagueSeasonsSection } from './league-seasons-section';

// The Season tab's Seasons list: what each Season is, one opened to read, and its id added at another provider league.

const { addProviderIdMock, listSeasonsMock, listSyncableProviderLeaguesMock } = vi.hoisted(() => ({ addProviderIdMock: vi.fn(), listSeasonsMock: vi.fn(), listSyncableProviderLeaguesMock: vi.fn() }));
bindApiMocks({ addSportLeagueSeasonProviderId: addProviderIdMock, listSportLeagueSeasons: listSeasonsMock, listSyncableProviderLeagues: listSyncableProviderLeaguesMock });

const OTHER_FEED = { providerLeagueId: '00000000-0000-4000-8000-0000000000d1', providerLeagueName: 'NFL', providerName: 'Other Feed', remapTarget: true };

type Competition = SportLeagueSeasonDto['phases'][number]['competitions'][number];

function competition(code: string, overrides: Partial<Competition>): Competition {
  return { id: `sc-${code}`, sportLeagueCompetitionId: `c-${code}`, code, orderIndex: 1, status: 'SCHEDULED', championParticipantId: null, championName: null, slots: [], slotsNeedingDates: 0, ...overrides };
}

function season(year: number, overrides: Partial<SportLeagueSeasonDto> = {}): SportLeagueSeasonDto {
  return {
    id: `s${year}`, name: String(year), championshipYear: year, startsAt: `${year}-01-01T00:00:00.000Z`, endsAt: `${year}-12-31T23:59:59.999Z`,
    isCurrent: false, providerMappings: [], phases: [], slotsNeedingDates: 0, scheduleState: null, ...overrides,
  };
}

const CURRENT = season(2026, {
  isCurrent: true,
  slotsNeedingDates: 2,
  providerMappings: [{ id: 'm1', providerId: '6f1e9a52-0000-4000-8000-000000000001', providerName: 'BALLDONTLIE', providerLeagueId: 'pl-nfl', providerLeagueCode: 'nfl', providerSeasonId: '2026' }],
  phases: [{ id: 'p-post', phase: 'POSTSEASON', isSynced: true, status: 'IN_PROGRESS', isOver: false, competitions: [
    competition('CFP', { status: 'COMPLETED', championParticipantId: 'osu', championName: 'Ohio State' }),
    competition('BOWLS', { status: 'IN_PROGRESS', slotsNeedingDates: 2 }),
  ] }],
});
const EARLIER = season(2025);

function renderSection(seasons: SportLeagueSeasonDto[] = [CURRENT, EARLIER]) {
  listSeasonsMock.mockResolvedValue({ data: { seasons } });
  listSyncableProviderLeaguesMock.mockResolvedValue({ data: { providerLeagues: [OTHER_FEED] } });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}><MemoryRouter><LeagueSeasonsSection hasProvider sportLeagueId="league-1" timeZone="America/New_York" /><Toaster /></MemoryRouter></QueryClientProvider>);
}

const row = (id: string) => screen.findByTestId(`root-admin-league-structure-seasons-row-${id}`);

async function openAddProviderId() {
  await userEvent.click(within(await row('s2025')).getByTestId('root-admin-league-structure-seasons-actions-s2025'));
  await userEvent.click(await screen.findByTestId('root-admin-league-structure-seasons-add-provider-id-s2025'));
  return screen.findByTestId('root-admin-season-provider-id-dialog');
}

afterEach(() => vi.clearAllMocks());

describe('LeagueSeasonsSection', () => {
  it('lists each Season with whether it is current, its provider ids and how many of its slots need dates', async () => {
    renderSection();

    expect(await row('s2026')).toHaveTextContent(/2026.*Yes.*BALLDONTLIE nfl · 2026.*2/);
    expect(await row('s2025')).toHaveTextContent(/2025.*No.*No provider.*0/);
  });

  it('opens a Season to read, without reading the list again: each competition with its status, its champion once decided, and how many of its slots need dates', async () => {
    renderSection();

    await userEvent.click(within(await row('s2026')).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-structure-season');
    const competitions = within(dialog).getByTestId('root-admin-league-structure-season-competitions');
    expect(within(competitions).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['CFP · Completed · Ohio State', 'BOWLS · In progress · 2 slots need dates']);
    expect(listSeasonsMock).toHaveBeenCalledTimes(1);
    expect(within(dialog).queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
  });

  it('opens a Season with no competitions to read as not current and with no provider', async () => {
    renderSection();

    await userEvent.click(within(await row('s2025')).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-structure-season');
    expect(dialog).toHaveTextContent(/Current\s*No/);
    expect(dialog).toHaveTextContent('No provider');
    expect(within(dialog).queryByTestId('root-admin-league-structure-season-competitions')).not.toBeInTheDocument();
  });

  it('says the league has no Seasons when it has none', async () => {
    renderSection([]);

    expect(await screen.findByText('No Seasons for this league.')).toBeInTheDocument();
  });

  it('adds a Season\'s id at another provider league from the row\'s menu, closes the form and reads the Seasons again', async () => {
    addProviderIdMock.mockResolvedValue({ data: { sportLeagueSeasonProviderMappingId: '00000000-0000-4000-8000-000000000009' } });
    renderSection();

    const dialog = await openAddProviderId();
    await userEvent.selectOptions(await within(dialog).findByTestId('root-admin-season-provider-id-providerLeagueId'), 'Other Feed · NFL');
    await userEvent.type(within(dialog).getByTestId('root-admin-season-provider-id-providerSeasonId'), ' 2025 ');
    await userEvent.click(within(dialog).getByTestId('root-admin-season-provider-id-save'));

    await waitFor(() => expect(addProviderIdMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { sportLeagueId: 'league-1', sportLeagueSeasonId: 's2025' },
      body: { providerLeagueId: OTHER_FEED.providerLeagueId, providerSeasonId: '2025' },
    })));
    await waitFor(() => expect(screen.queryByTestId('root-admin-season-provider-id-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(listSeasonsMock).toHaveBeenCalledTimes(2));
  });

  it('opens the form and says so, with Try again, when the provider leagues cannot be read', async () => {
    renderSection();
    listSyncableProviderLeaguesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Broken.' } } });

    const dialog = await openAddProviderId();
    const again = await within(dialog).findByRole('button', { name: 'Try again' });
    listSyncableProviderLeaguesMock.mockResolvedValue({ data: { providerLeagues: [OTHER_FEED] } });
    await userEvent.click(again);

    expect(await within(dialog).findByRole('option', { name: 'Other Feed · NFL' })).toBeInTheDocument();
  });

  it('sends nothing without a provider league and an id, and says each is required', async () => {
    renderSection();

    const dialog = await openAddProviderId();
    await userEvent.selectOptions(await within(dialog).findByTestId('root-admin-season-provider-id-providerLeagueId'), []);
    await userEvent.click(within(dialog).getByTestId('root-admin-season-provider-id-save'));

    expect(await within(dialog).findByText('Provider league is required.')).toBeInTheDocument();
    expect(within(dialog).getByText('Provider season id is required.')).toBeInTheDocument();
    expect(addProviderIdMock).not.toHaveBeenCalled();
  });

  it('keeps the form open with what was typed when the API refuses an id another Season has there', async () => {
    addProviderIdMock.mockResolvedValue({ error: { error: { code: 'PROVIDER_SEASON_ID_TAKEN', kind: 'CONFLICT', message: 'taken' } } });
    renderSection();

    const dialog = await openAddProviderId();
    await userEvent.selectOptions(await within(dialog).findByTestId('root-admin-season-provider-id-providerLeagueId'), 'Other Feed · NFL');
    await userEvent.type(within(dialog).getByTestId('root-admin-season-provider-id-providerSeasonId'), '2026');
    await userEvent.click(within(dialog).getByTestId('root-admin-season-provider-id-save'));

    expect(await within(dialog).findByText('Another Season already has that provider season id.')).toBeInTheDocument();
    expect(within(dialog).getByTestId('root-admin-season-provider-id-providerSeasonId')).toHaveValue('2026');
  });
});
