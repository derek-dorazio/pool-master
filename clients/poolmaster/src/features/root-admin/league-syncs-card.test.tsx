import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Toaster } from '@/features/shared/ui';
import { countProviderSyncFindingsQueryKey, type SportLeagueSyncDto, type SportLeagueSyncListResponse, type SyncProviderChangeDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { LeagueSyncsCard } from './league-syncs-card';
import { activityReads } from './use-activity';

// The League page's Syncs card: what each sync says, the actions the API offers for it, and the forms they open.

const mocks = vi.hoisted(() => ({
  listSportLeagueSyncs: vi.fn(),
  listSyncableProviderLeagues: vi.fn(),
  previewSyncProviderChange: vi.fn(),
  queueProviderRemap: vi.fn(),
  selectSyncProviders: vi.fn(),
  syncLeagueEvents: vi.fn(),
  updateProviderLeague: vi.fn(),
  writeSportLeagueProviderIdentityMappings: vi.fn(),
}));
bindApiMocks(mocks);

function sync(kind: SportLeagueSyncDto['kind'], overrides: Partial<SportLeagueSyncDto> = {}): SportLeagueSyncDto {
  return { kind, health: 'OK', mode: 'SCHEDULE', offReason: null, providerName: 'BALLDONTLIE', action: kind === 'EVENTS' ? 'SYNC_NOW' : null, expectedGapMinutes: null, documentDownloads: [], lastRun: null, ...overrides };
}

const SYNCED: SportLeagueSyncListResponse = {
  provider: { providerId: 'provider-1', providerLeagueId: 'provider-league-1', name: 'BALLDONTLIE', loadExpectations: [], offersIdentityMappings: false },
  syncs: [sync('EVENTS'), sync('FIELD'), sync('SCORES')],
};
const OFF_ROW = { health: 'OFF', offReason: 'NO_PROVIDER', providerName: null, action: null } as const;
const NOT_SYNCED: SportLeagueSyncListResponse = { provider: null, syncs: [sync('EVENTS', OFF_ROW), sync('FIELD', OFF_ROW), sync('SCORES', OFF_ROW)] };
const ON_LOAD = { mode: 'ON_LOAD', providerName: 'Poolmaster', action: 'LOAD_DOCUMENT' } as const;
const LOADED: SportLeagueSyncListResponse = {
  provider: { providerId: 'provider-2', providerLeagueId: 'provider-league-2', name: 'Poolmaster', loadExpectations: [{ syncKind: 'EVENTS', expectedGapMinutes: 30 }, { syncKind: 'ROSTER', expectedGapMinutes: 1440 }], offersIdentityMappings: true },
  syncs: [sync('EVENTS', { ...ON_LOAD, expectedGapMinutes: 30, documentDownloads: ['LAST_LOADED'] }), sync('FIELD', ON_LOAD), sync('SCORES', ON_LOAD)],
};

const OTHER_FEED = { providerLeagueId: '00000000-0000-4000-8000-0000000000d1', providerLeagueName: 'NBA', providerName: 'Other Feed', remapTarget: true };

/** The API's preview of a provider change, ready unless a test says otherwise. */
function preview(overrides: Partial<SyncProviderChangeDto> = {}) {
  const data: SyncProviderChangeDto = {
    state: 'READY', syncKinds: ['SCORES'], switching: ['SCORES'], covered: ['EVENTS', 'FIELD', 'SCORES'], uncovered: ['ROSTER', 'BOX_SCORES'],
    blockers: [], openErrorFindings: 0, strandedRankedContests: [], strandedClutchCards: [], strandedClutchCardTotal: 0, remapOffered: false, overrides: [], ...overrides,
  };
  mocks.previewSyncProviderChange.mockResolvedValue({ data });
}

const refusal = (code: string) => ({ error: { error: { code, kind: 'CONFLICT', message: 'Refused.' } } });

function renderCard(syncs: SportLeagueSyncListResponse = SYNCED, queryClient = newClient()) {
  mocks.listSportLeagueSyncs.mockResolvedValue({ data: syncs });
  mocks.listSyncableProviderLeagues.mockResolvedValue({ data: { providerLeagues: [OTHER_FEED] } });
  return render(<QueryClientProvider client={queryClient}><MemoryRouter><LeagueSyncsCard sportLeagueId="nba" /><Toaster /></MemoryRouter></QueryClientProvider>);
}

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

const row = (kind: string) => screen.findByTestId(`root-admin-league-sync-${kind}`);

/** Opens a row's "⋯" and presses one of its actions. */
async function pressFolded(kind: string, action: string) {
  await userEvent.click(within(await row(kind)).getByTestId(`root-admin-league-sync-${kind}-actions-more`));
  await userEvent.click(await screen.findByTestId(`root-admin-league-sync-${action}-${kind}`));
}

/** Chooses another provider for the scores sync and presses Save, which opens the question. */
async function askToChangeScores() {
  await userEvent.click(within(await row('SCORES')).getByTestId('root-admin-league-sync-provider-SCORES'));
  const dialog = await screen.findByTestId('root-admin-league-sync-provider-dialog');
  await userEvent.selectOptions(await within(dialog).findByTestId('root-admin-league-sync-provider-providerLeagueId'), 'Other Feed · NBA');
  await userEvent.click(within(dialog).getByTestId('root-admin-league-sync-provider-save'));
  return screen.findByTestId('root-admin-league-sync-provider-question-dialog');
}

afterEach(() => vi.clearAllMocks());

describe('The Syncs card', () => {
  it('shows each sync by name with its provider, what runs it and its last run, and never run for one with none', async () => {
    renderCard({ ...SYNCED, syncs: [
      sync('EVENTS', { lastRun: { id: 'run-1', status: 'COMPLETED', createdAt: '2026-05-01T09:00:00.000Z', startedAt: '2026-05-01T09:00:00.000Z', outcomeCode: null, errorMessage: null, changedCount: 4 } }),
      sync('FIELD'),
    ] });

    const events = await row('EVENTS');
    expect(events).toHaveTextContent('Event list');
    expect(events).toHaveTextContent('BALLDONTLIE · Runs on the ingestion schedule');
    expect(events).toHaveTextContent('Last run');
    expect(events).toHaveTextContent('done · 4 changed');
    expect(await row('FIELD')).toHaveTextContent('Never run');
  });

  it('queues the event list on Sync now, shows the button busy until the API answers, and says it is queued', async () => {
    let answer: (value: unknown) => void = () => undefined;
    mocks.syncLeagueEvents.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    renderCard();

    const button = await screen.findByTestId('root-admin-league-sync-now-EVENTS');
    await userEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'));
    expect(mocks.syncLeagueEvents).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' } }));
    answer({ data: { job: { id: 'job-1' } } });

    expect(await screen.findByText('Event list sync queued')).toBeInTheDocument();
  });

  it('offers neither Sync now nor a load on a row the API sends no action for, and no Turn off or Re-map on one with no provider', async () => {
    renderCard(NOT_SYNCED);

    const events = await row('EVENTS');
    expect(within(events).getAllByRole('button')).toHaveLength(1);
    expect(within(events).getByTestId('root-admin-league-sync-provider-EVENTS')).toHaveTextContent('Choose provider');
    expect(events).toHaveTextContent('Off: no provider');
  });

  it('leads to the load screen for the sync of a provider that takes documents, naming the download only where the API offers one', async () => {
    renderCard(LOADED);

    const events = await row('EVENTS');
    expect(events).toHaveTextContent('Expected every 30 min while an event is in play');
    expect(within(events).queryByTestId('root-admin-league-sync-now-EVENTS')).not.toBeInTheDocument();
    expect(within(events).getByTestId('root-admin-league-sync-load-document-EVENTS')).toHaveAttribute('href', '/manage/providers/load-document?sportLeagueId=nba&kind=EVENTS&download=LAST_LOADED');
    expect(within(await row('FIELD')).getByTestId('root-admin-league-sync-load-document-FIELD')).toHaveAttribute('href', '/manage/providers/load-document');
  });

  it('adds the missing mappings from the title bar where the provider\'s documents name our keys, says how many of each, and offers it nowhere else', async () => {
    mocks.writeSportLeagueProviderIdentityMappings.mockResolvedValue({ data: { added: { slots: 3, positions: 0, conferences: 2, divisions: 0, seedGroups: 0, events: 4, participants: 30, games: 0, seasons: 1 } } });
    const queryClient = newClient();
    const readAgain = vi.spyOn(queryClient, 'invalidateQueries');
    const { unmount } = renderCard(LOADED, queryClient);

    await userEvent.click(await screen.findByTestId('root-admin-league-syncs-add-mappings'));
    await waitFor(() => expect(mocks.writeSportLeagueProviderIdentityMappings).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' } })));
    expect(await screen.findByText(/Slots 3, positions 0, conferences 2, .*participants 30, games 0\./)).toBeInTheDocument();
    // Mapping what was missing resolves findings, so the menu's count is read again.
    expect(readAgain).toHaveBeenCalledWith({ queryKey: countProviderSyncFindingsQueryKey() });
    unmount();

    renderCard();
    await row('EVENTS');
    expect(screen.queryByTestId('root-admin-league-syncs-add-mappings')).not.toBeInTheDocument();
  });
});

describe('A sync\'s expected loads', () => {
  const GAP = 'root-admin-league-sync-expected-expectedGapMinutes';
  const SAVE = 'root-admin-league-sync-expected-save';

  it('opens on the saved gap with Save off, and a save sends the provider league\'s whole set with that kind changed', async () => {
    mocks.updateProviderLeague.mockResolvedValue({ data: { league: {} } });
    renderCard(LOADED);

    await pressFolded('EVENTS', 'expected');
    const gap = await screen.findByTestId(GAP);
    expect(gap).toHaveValue('30');
    expect(screen.getByTestId(SAVE)).toBeDisabled();
    await userEvent.clear(gap);
    await userEvent.type(gap, '45');
    await userEvent.click(screen.getByTestId(SAVE));

    await waitFor(() => expect(mocks.updateProviderLeague).toHaveBeenCalledWith(expect.objectContaining({
      path: { providerId: 'provider-2', providerLeagueId: 'provider-league-2' },
      body: { loadExpectations: [{ syncKind: 'ROSTER', expectedGapMinutes: 1440 }, { syncKind: 'EVENTS', expectedGapMinutes: 45 }] },
    })));
    // The row is read again, so it shows the gap just saved.
    await waitFor(() => expect(mocks.listSportLeagueSyncs).toHaveBeenCalledTimes(2));
  });

  it('leaves the kind out of the set when its gap is emptied', async () => {
    mocks.updateProviderLeague.mockResolvedValue({ data: { league: {} } });
    renderCard(LOADED);

    await pressFolded('EVENTS', 'expected');
    await userEvent.clear(await screen.findByTestId(GAP));
    await userEvent.click(screen.getByTestId(SAVE));

    await waitFor(() => expect(mocks.updateProviderLeague).toHaveBeenCalledWith(expect.objectContaining({ body: { loadExpectations: [{ syncKind: 'ROSTER', expectedGapMinutes: 1440 }] } })));
  });

  it('sends nothing for a gap longer than the API takes, and says so under the field', async () => {
    renderCard(LOADED);

    await pressFolded('EVENTS', 'expected');
    const gap = await screen.findByTestId(GAP);
    await userEvent.clear(gap);
    await userEvent.type(gap, '43201');
    await userEvent.click(screen.getByTestId(SAVE));

    await waitFor(() => expect(gap).toHaveAttribute('aria-invalid', 'true'));
    expect(mocks.updateProviderLeague).not.toHaveBeenCalled();
  });

  it('is not offered for a sync whose provider is called', async () => {
    renderCard();

    await userEvent.click(within(await row('EVENTS')).getByTestId('root-admin-league-sync-EVENTS-actions-more'));
    expect(await screen.findByTestId('root-admin-league-sync-remap-EVENTS')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-league-sync-expected-EVENTS')).not.toBeInTheDocument();
  });
});

describe('A change of provider', () => {
  it('asks with what the API says the change covers and what the first sync does to each admin entry, then sends that one kind', async () => {
    const sportLeagueSeason = { id: '00000000-0000-4000-8000-0000000000f1', name: '2027' };
    const slot = (name: string | null, slotKind: 'TOURNAMENT' | 'WEEK', weekNumber: number | null) => ({ subject: 'SEASON_SLOT' as const, sportLeagueSeason, seasonSlot: { id: '00000000-0000-4000-8000-0000000000f4', name, slotKind, weekNumber } });
    const sportEvent = (name: string) => ({ id: '00000000-0000-4000-8000-0000000000e2', name, weekName: null });
    const gameId = '00000000-0000-4000-8000-0000000000e3';
    const entry = (last: string) => ({ adminOverrideId: `00000000-0000-4000-8000-0000000000${last}`, outcome: 'FILL_GIVES_WAY_TO_FULL_FEED_VALUE' as const, newProviderValue: 'NOT_READ' as const });
    preview({ overrides: [
      { ...entry('a1'), fact: 'GAME_PERIOD_SCORES', where: { subject: 'GAME_SIDE', sportEvent: sportEvent('Opening Night'), gameId, sideNumber: 1 }, outcome: 'CORRECTION_HOLDS_OUT_DIFFERING_FEED_VALUE' },
      { ...entry('a2'), fact: 'GAME_KICKOFF', where: { subject: 'GAME', sportEvent: sportEvent('Christmas Day'), gameId }, newProviderValue: 'DIFFERS' },
      { ...entry('a3'), fact: 'SEASON_SCHEDULE_STATE', where: { subject: 'SEASON', sportLeagueSeason } },
      { ...entry('a4'), fact: 'SEASON_SLOT_START', where: slot('The Masters', 'TOURNAMENT', null) },
      { ...entry('a5'), fact: 'SEASON_SLOT_START', where: slot(null, 'WEEK', 3) },
    ] });
    mocks.selectSyncProviders.mockResolvedValue({ data: { covered: ['EVENTS', 'FIELD', 'SCORES'], uncovered: ['ROSTER', 'BOX_SCORES'] } });
    renderCard();

    const question = await askToChangeScores();
    expect(question).toHaveTextContent('Change the provider of Live scores and results?');
    await waitFor(() => expect(question).toHaveTextContent('Not synced: Rosters, Box scores.'));
    const lines = within(question).getAllByRole('listitem').map((item) => item.textContent);
    expect(lines).toHaveLength(5);
    expect(lines[0]).toMatch(/^Opening Night, side 1, .*Kept; a differing value from the new provider is held out for you\. The new provider sends: Not read yet\.$/);
    expect(lines[1]).toMatch(/^Christmas Day, .*The new provider sends: Different from yours\.$/);
    expect(lines[2]).toMatch(/^2027, /);
    expect(lines[3]).toMatch(/^2027, The Masters, /);
    expect(lines[4]).toMatch(/^2027, Week 3, /);
    // The MSW harness reads a lone repeated parameter back as a string.
    expect(mocks.previewSyncProviderChange).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' }, query: { providerLeagueId: OTHER_FEED.providerLeagueId, syncKinds: 'SCORES' } }));
    expect(mocks.selectSyncProviders).not.toHaveBeenCalled();

    await userEvent.click(within(question).getByTestId('root-admin-league-sync-provider-question-confirm'));
    await waitFor(() => expect(mocks.selectSyncProviders).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' }, body: { syncKinds: ['SCORES'], providerLeagueId: OTHER_FEED.providerLeagueId } })));
    await waitFor(() => expect(screen.queryByTestId('root-admin-league-sync-provider-dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Provider changed')).toBeInTheDocument();
    await waitFor(() => expect(mocks.listSportLeagueSyncs).toHaveBeenCalledTimes(2));
  });

  it('cannot be confirmed while the API says it is blocked, and lists each blocker and the contests it would strand, with how many more', async () => {
    preview({
      state: 'BLOCKED', blockers: ['REMAP_NOT_FINISHED', 'CLUTCH_CARD_RUNNING'],
      strandedRankedContests: [{ contestId: '00000000-0000-4000-8000-0000000000f1', name: 'Top 25 Saturdays', rankedTopN: 25 }],
      strandedClutchCards: [{ contestId: '00000000-0000-4000-8000-0000000000f2', name: 'Masters Clutch Card', sportLeagueId: '00000000-0000-4000-8000-0000000000a2', sportLeagueName: 'PGA Tour' }], strandedClutchCardTotal: 4,
    });
    renderCard();

    const question = await askToChangeScores();
    await waitFor(() => expect(question).toHaveTextContent('This change cannot be made yet.'));
    expect(within(question).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Run re-mapping onto the new provider and let it finish.',
      expect.stringContaining('A Clutch Card not yet final'),
      'Top 25 Saturdays (top 25)',
      'Masters Clutch Card',
      'and 3 more Clutch Cards',
    ]);
    expect(within(question).getByTestId('root-admin-league-sync-provider-question-confirm')).toBeDisabled();
  });

  it('cannot be confirmed while its re-mapping is still running, and says so', async () => {
    preview({ state: 'CHECKING' });
    renderCard();

    const question = await askToChangeScores();
    await waitFor(() => expect(question).toHaveTextContent('The re-mapping onto this provider is still running.'));
    expect(within(question).getByTestId('root-admin-league-sync-provider-question-confirm')).toBeDisabled();
  });

  it('keeps the form open and says why when the API refuses the change', async () => {
    preview();
    mocks.selectSyncProviders.mockResolvedValue(refusal('PROVIDER_SWITCH_NOT_READY'));
    renderCard();

    const question = await askToChangeScores();
    const confirm = within(question).getByTestId('root-admin-league-sync-provider-question-confirm');
    await waitFor(() => expect(confirm).toBeEnabled());
    await userEvent.click(confirm);

    expect(await screen.findByTestId('root-admin-league-sync-provider-message')).toHaveTextContent('Run re-mapping onto the new provider league and let it finish');
  });

  it.each([['the provider form', 'provider'], ['the re-mapping form', 'remap']])('opens %s and says so, with Try again, when the provider leagues cannot be read', async (_form, action) => {
    renderCard();
    mocks.listSyncableProviderLeagues.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Broken.' } } });

    await (action === 'provider'
      ? userEvent.click(within(await row('SCORES')).getByTestId('root-admin-league-sync-provider-SCORES'))
      : pressFolded('EVENTS', action));
    const dialog = await screen.findByTestId(`root-admin-league-sync-${action}-dialog`);
    const again = await within(dialog).findByRole('button', { name: 'Try again' });
    mocks.listSyncableProviderLeagues.mockResolvedValue({ data: { providerLeagues: [OTHER_FEED] } });
    await userEvent.click(again);

    expect(await within(dialog).findByRole('option', { name: 'Other Feed · NBA' })).toBeInTheDocument();
  });

  it('opens with no provider chosen and Save off, so nothing is changed by opening it', async () => {
    renderCard();

    await userEvent.click(within(await row('SCORES')).getByTestId('root-admin-league-sync-provider-SCORES'));
    expect(await screen.findByTestId('root-admin-league-sync-provider-save')).toBeDisabled();
    expect(mocks.previewSyncProviderChange).not.toHaveBeenCalled();
  });

  it('chooses one provider for every sync it offers from the title bar of a league no provider syncs, sending no kinds', async () => {
    preview({ syncKinds: ['EVENTS', 'FIELD', 'SCORES'], switching: [] });
    mocks.selectSyncProviders.mockResolvedValue({ data: { covered: ['EVENTS', 'FIELD', 'SCORES'], uncovered: ['ROSTER', 'BOX_SCORES'] } });
    renderCard(NOT_SYNCED);

    await userEvent.click(await screen.findByTestId('root-admin-league-syncs-choose-provider'));
    await userEvent.selectOptions(await screen.findByTestId('root-admin-league-syncs-provider-providerLeagueId'), 'Other Feed · NBA');
    await userEvent.click(screen.getByTestId('root-admin-league-syncs-provider-save'));
    const confirm = await screen.findByTestId('root-admin-league-syncs-provider-question-confirm');
    await waitFor(() => expect(confirm).toBeEnabled());
    await userEvent.click(confirm);

    await waitFor(() => expect(mocks.selectSyncProviders).toHaveBeenCalledWith(expect.objectContaining({ body: { providerLeagueId: OTHER_FEED.providerLeagueId } })));
    expect(mocks.previewSyncProviderChange).toHaveBeenCalledWith(expect.objectContaining({ query: { providerLeagueId: OTHER_FEED.providerLeagueId } }));
  });

  it('turns one sync off after asking with the API\'s preview for no provider', async () => {
    preview({ covered: [], uncovered: ['EVENTS'] });
    mocks.selectSyncProviders.mockResolvedValue({ data: { covered: [], uncovered: ['EVENTS'] } });
    renderCard();

    await pressFolded('EVENTS', 'off');
    const question = await screen.findByTestId('root-admin-league-sync-off-EVENTS-dialog');
    await waitFor(() => expect(question).toHaveTextContent('Synced after this: none. Not synced: Event list.'));
    expect(mocks.previewSyncProviderChange).toHaveBeenCalledWith(expect.objectContaining({ query: { syncKinds: 'EVENTS' } }));
    await userEvent.click(within(question).getByTestId('root-admin-league-sync-off-EVENTS-confirm'));

    await waitFor(() => expect(mocks.selectSyncProviders).toHaveBeenCalledWith(expect.objectContaining({ body: { syncKinds: ['EVENTS'], providerLeagueId: null } })));
    await waitFor(() => expect(mocks.listSportLeagueSyncs).toHaveBeenCalledTimes(2));
  });
});

describe('A re-mapping', () => {
  async function runRemap() {
    await pressFolded('EVENTS', 'remap');
    await userEvent.selectOptions(await screen.findByTestId('root-admin-league-sync-remap-syncProviderLeagueId'), 'Other Feed · NBA');
    await userEvent.click(screen.getByTestId('root-admin-league-sync-remap-save'));
  }

  it('queues the re-mapping of that one sync onto the provider league chosen, and says what it cannot match shows in Findings', async () => {
    mocks.queueProviderRemap.mockResolvedValue({ data: { job: { id: 'job-remap' } } });
    const queryClient = newClient();
    const readAgain = vi.spyOn(queryClient, 'invalidateQueries');
    renderCard(SYNCED, queryClient);
    await runRemap();

    await waitFor(() => expect(mocks.queueProviderRemap).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' }, body: { syncProviderLeagueId: OTHER_FEED.providerLeagueId, syncKinds: ['EVENTS'] } })));
    expect(await screen.findByText('What it cannot match shows in Findings.')).toBeInTheDocument();
    for (const queryKey of activityReads()) expect(readAgain).toHaveBeenCalledWith({ queryKey });
  });

  it('stays open and says why when the API refuses the provider league chosen', async () => {
    mocks.queueProviderRemap.mockResolvedValue(refusal('PROVIDER_REMAP_NOT_A_SWITCH'));
    renderCard();
    await runRemap();

    expect(await screen.findByTestId('root-admin-league-sync-remap-message')).toHaveTextContent('This league already syncs from that provider league');
  });
});
