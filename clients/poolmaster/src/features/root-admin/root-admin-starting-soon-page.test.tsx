import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dateTimeLocalValueToIso, Toaster } from '@/features/shared/ui';
import type { AdminOverrideResponse, SportLeagueSeasonDto, UpcomingStartsResponse } from '@/lib/api';
import { homeAwayMatchFixture } from '@/features/contests/test/match-fixtures';
import { bindApiMocks } from '@/test/msw-api';
import { RootAdminStartingSoonPage } from './root-admin-starting-soon-page';
import { sportLeagueFixture } from './sport-test-fixtures';
import { upcomingGame, upcomingSlot } from './test/upcoming-starts-fixtures';

// /manage/findings/starting-soon (#3067, #3308): Findings' Starting soon tab, once Upcoming starts.
// Every synced slot and Game starting soon, each slot with its Games under it, the red lines
// pinned first, counts above the grid, the next 2 or 7 days as the API reads them, and each
// line's ⋯ offering exactly the actions the API lists, each wired to its route or dialog.

const mocks = vi.hoisted(() => ({
  listUpcomingStarts: vi.fn(),
  countProviderSyncFindings: vi.fn(),
  submitEventSync: vi.fn(),
  syncLeagueEvents: vi.fn(),
  enterGameKickoff: vi.fn(),
  changeProviderSyncFindingStatus: vi.fn(),
  listSportLeagueSeasons: vi.fn(),
  getSportLeague: vi.fn(),
  getSeasonSlotGames: vi.fn(),
  getAdminOverride: vi.fn(),
  removeAdminOverride: vi.fn(),
}));

bindApiMocks(mocks);

/** A slot whose Game is still scheduled 52 minutes after kickoff: the alarm. */
const LATE_GAME = upcomingGame({
  id: 'game-late', watchState: 'NOT_LIVE_AFTER_START', minutesToStart: -52,
  openFindings: [{ id: 'finding-late', kind: 'GAME_NOT_STARTED_AT_KICKOFF', status: 'OPEN' }], actions: ['SYNC_SCORES', 'WAIVE_FINDING'],
});
const LIVE_GAME = upcomingGame({ id: 'game-live', watchState: 'LIVE', status: 'IN_PROGRESS', minutesToStart: -52 });
const LATE_SLOT = upcomingSlot({
  seasonSlotId: 'slot-late', sportLeague: { id: 'nba', name: 'NBA', sport: 'BASKETBALL', sportUrlSegment: 'basketball' },
  name: 'Dec 10 slate', status: 'IN_PROGRESS', watchState: 'LIVE', minutesToStart: -52, actions: ['SYNC_SCORES', 'OPEN_EVENT'],
  event: { id: 'event-nba', name: 'NBA 2026-27', weekName: null, status: 'IN_PROGRESS' }, games: [LATE_GAME, LIVE_GAME],
});
/** A Game the feed sent its day for, no time. */
const DAY_ONLY = upcomingGame({
  id: 'game-day', kickoff: '2026-12-11T00:00:00.000Z', kickoffPrecision: 'DATE', watchState: 'START_MISSING',
  openFindings: [{ id: 'finding-day', kind: 'GAME_KICKOFF_MISSING', status: 'OPEN' }], actions: ['SYNC_SCHEDULE', 'ENTER_KICKOFF', 'WAIVE_FINDING', 'OPEN_EVENT'],
});
/** A Game with a kickoff a root admin entered. */
const ENTERED = upcomingGame({ id: 'game-entered', kickoffOverrideId: 'override-entered', actions: ['SYNC_SCHEDULE', 'ENTER_KICKOFF', 'ADJUST_LOCK', 'OPEN_EVENT'] });
const SOON_SLOT = upcomingSlot({ seasonSlotId: 'slot-soon', watchState: 'STARTS_WITHIN_HOUR', minutesToStart: 39 });
const BOWL = upcomingSlot({
  seasonSlotId: 'slot-bowl', name: 'Gator Bowl', slotKind: 'FINAL', weekNumber: null, startsAt: null, minutesToStart: null,
  watchState: 'START_MISSING', openFindings: [{ id: 'finding-bowl', kind: 'START_TIME_MISSING', status: 'OPEN' }],
  actions: ['SYNC_SCHEDULE', 'SET_SLOT_WINDOW', 'CONFIRM_SLOT_GAMES', 'WAIVE_FINDING', 'OPEN_EVENT'],
  games: [DAY_ONLY, ENTERED],
});
const FINAL_SLOT = upcomingSlot({ seasonSlotId: 'slot-final', watchState: 'FINAL', status: 'COMPLETED', covered: false, minutesToStart: -300 });

const STARTS: UpcomingStartsResponse = {
  asOf: '2026-12-11T00:52:00.000Z',
  horizon: 'NEXT_2_DAYS',
  window: { from: '2026-12-10T12:52:00.000Z', to: '2026-12-13T00:52:00.000Z' },
  slots: [SOON_SLOT, LATE_SLOT, FINAL_SLOT, BOWL],
};

const BOWL_SEASON: SportLeagueSeasonDto = {
  id: 's2027', name: '2026-27', championshipYear: 2027, startsAt: '2026-08-01T00:00:00.000Z', endsAt: '2027-01-31T00:00:00.000Z',
  isCurrent: true, providerMappings: [], slotsNeedingDates: 1, scheduleState: null,
  phases: [{
    id: 'p-post', phase: 'POSTSEASON', isSynced: true, status: 'IN_PROGRESS', competitions: [{
      id: 'sc-bowls', sportLeagueCompetitionId: 'c-bowls', code: 'BOWLS', orderIndex: 1, status: 'IN_PROGRESS', championParticipantId: null, championName: null, slotsNeedingDates: 1,
      slots: [{
        id: 'slot-bowl', slotDefinitionId: 'def-gator', key: 'GATOR', slotKind: 'FINAL', weekNumber: null, name: 'Gator Bowl',
        startsAt: null, endsAt: null, status: 'SCHEDULED', statusSetAt: null, allowedStatusMoves: [],
        seriesFormat: 'SINGLE_GAME', seriesGames: 1, pairing: 'FIXED', isTestData: false, label: null,
        window: { startsAt: '2026-12-26T00:00:00.000Z', endsAt: '2026-12-28T00:00:00.000Z', status: 'TENTATIVE' },
        sportEventId: 'event-1', placedByWindow: true, placedByConfirmedGames: false, needsDates: true, bracketSeatCount: 0,
        event: { id: 'event-1', name: 'Gator Bowl', weekName: null, status: 'SCHEDULED', autoReleaseOutcome: null, contestCount: 0, openFindingCount: 0 }, openFindingCount: 0,
      }],
    }],
  }],
};

/** The kickoff a root admin entered for `game-entered`, as its override reads: a standing fill that offers its removal. */
const ENTERED_OVERRIDE: AdminOverrideResponse = {
  adminOverride: {
    id: 'override-entered', fact: 'GAME_KICKOFF', kind: 'FILL', status: 'OPEN', where: { subject: 'GAME', sportEventId: 'event-1', gameId: 'game-entered' },
    note: 'The league published it.', enteredBy: { id: 'admin-1', displayName: 'Ada Admin' }, enteredAt: '2026-12-09T15:00:00.000Z',
    value: { fact: 'GAME_KICKOFF', kickoff: '2026-12-11T18:00:00.000Z', precision: 'DATE_TIME' },
    heldFeedValue: null, heldFeedValueAt: null, periodsDifferingFromFeed: [], keptAgainstFeedValue: null, closeReason: null, closedValue: null,
    actions: [{ action: 'REMOVE_OVERRIDE', removal: 'CLEARS_VALUE' as const, contestCount: null, automaticResettle: null }],
    yearClosed: false,
  },
};

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function renderPage(entry = '/manage/findings/starting-soon') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<RootAdminStartingSoonPage />} path="/manage/findings/starting-soon" />
          <Route element={<LocationProbe />} path="/manage/sports/:sport/events/:eventId" />
        </Routes>
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const row = (id: string) => screen.getByTestId(`root-admin-upcoming-start-${id}`);

async function chooseAction(id: string, name: string) {
  await userEvent.click(within(row(id)).getByRole('button', { name: /^Actions for / }));
  await userEvent.click(await screen.findByRole('menuitem', { name }));
}

async function menuItems(id: string): Promise<string[]> {
  await userEvent.click(within(row(id)).getByRole('button', { name: /^Actions for / }));
  const items = (await screen.findAllByRole('menuitem')).map((item) => item.textContent.trim());
  await userEvent.keyboard('{Escape}');
  return items;
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.listUpcomingStarts.mockResolvedValue({ data: STARTS });
  mocks.countProviderSyncFindings.mockResolvedValue({ data: { needsAction: 4, sportLeagues: [], withoutSportLeague: 0 } });
  mocks.submitEventSync.mockResolvedValue({ data: { syncRuns: [] } });
  mocks.syncLeagueEvents.mockResolvedValue({ data: { job: { id: 'job-1' } } });
  mocks.enterGameKickoff.mockResolvedValue({ data: { match: homeAwayMatchFixture() } });
  mocks.getAdminOverride.mockResolvedValue({ data: ENTERED_OVERRIDE });
  mocks.removeAdminOverride.mockResolvedValue({ data: { adminOverrideId: 'override-entered', where: { subject: 'GAME', sportEventId: 'event-1', gameId: 'game-entered' }, consequence: ENTERED_OVERRIDE.adminOverride.actions[0], resettleQueued: null } });
  mocks.listSportLeagueSeasons.mockResolvedValue({ data: { seasons: [BOWL_SEASON] } });
  mocks.getSeasonSlotGames.mockResolvedValue({
    data: { slot: { seasonSlotId: 'slot-bowl', confirmable: true, editable: true, windowStartsAt: null, windowEndsAt: null, games: [], findings: [] } },
  });
  mocks.getSportLeague.mockResolvedValue({ data: { sportLeague: sportLeagueFixture({ id: 'nfl', timeZone: 'America/New_York' }) } });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('RootAdminStartingSoonPage', () => {
  it('sits on Findings as its Starting soon tab, titled for it, beside Open with the API\'s count of findings that need an action', async () => {
    renderPage();

    expect(await screen.findByRole('heading', { level: 1, name: 'Starting soon' })).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-findings-tab-starting-soon')).toHaveAttribute('aria-current', 'page');
    await waitFor(() => expect(screen.getByTestId('root-admin-findings-tab-open')).toHaveTextContent('4'));
  });

  it('reads the next 2 days by default, and the next 7 days once chosen, asking the API for that horizon and keeping it in the link', async () => {
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-slot-late');
    expect(mocks.listUpcomingStarts).toHaveBeenLastCalledWith(expect.objectContaining({ query: { horizon: 'NEXT_2_DAYS' } }));
    await userEvent.click(screen.getByTestId('root-admin-starting-soon-horizon-NEXT_7_DAYS'));

    await waitFor(() => expect(mocks.listUpcomingStarts).toHaveBeenLastCalledWith(expect.objectContaining({ query: { horizon: 'NEXT_7_DAYS' } })));
  });

  it('opens on the next 7 days when its link names them', async () => {
    renderPage('/manage/findings/starting-soon?within=NEXT_7_DAYS');

    await waitFor(() => expect(mocks.listUpcomingStarts).toHaveBeenCalledWith(expect.objectContaining({ query: { horizon: 'NEXT_7_DAYS' } })));
    expect(mocks.listUpcomingStarts).not.toHaveBeenCalledWith(expect.objectContaining({ query: { horizon: 'NEXT_2_DAYS' } }));
  });

  it('leads its grid with the line pinned, then its watch and findings', async () => {
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-slot-late');
    const headers = within(screen.getByTestId('root-admin-starting-soon-table')).getAllByRole('columnheader')
      .map((header) => header.textContent);
    expect(headers.slice(0, 3).map((text) => text.split(/\s/)[0])).toEqual(['Event', 'Watch', 'Findings']);
    expect(screen.getAllByRole('columnheader')[0]).toHaveClass('sticky', 'left-0');
  });

  it('pins the slots holding a red line to the top with their Games under them, then the rest in the API order', async () => {
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-slot-late');
    const order = within(screen.getByTestId('root-admin-starting-soon-table')).getAllByRole('row')
      .map((tableRow) => tableRow.getAttribute('data-row-id')).filter((id) => id !== null);
    expect(order).toEqual(['slot-late', 'game-late', 'game-live', 'slot-bowl', 'game-day', 'game-entered', 'slot-soon', 'slot-final']);
  });

  it('highlights each line by its watch state: red for the alarms, amber within the hour, green live, grey final', async () => {
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-game-late');
    expect(row('game-late')).toHaveAttribute('data-row-tone', 'danger');
    expect(row('game-late')).toHaveTextContent('Not live after start');
    expect(row('game-late')).toHaveTextContent('started 52 min ago');
    expect(row('slot-bowl')).toHaveAttribute('data-row-tone', 'danger');
    expect(row('slot-bowl')).toHaveTextContent('No start time');
    expect(row('slot-soon')).toHaveAttribute('data-row-tone', 'warning');
    expect(row('slot-soon')).toHaveTextContent('in 39 min');
    expect(row('game-live')).toHaveAttribute('data-row-tone', 'active');
    expect(row('slot-final')).toHaveAttribute('data-row-tone', 'muted');
    expect(row('slot-final')).toHaveTextContent('No');
  });

  it('names each line by event and slot or by its sides, and marks a day-only kickoff and an entered one', async () => {
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-slot-late');
    expect(row('slot-late')).toHaveTextContent('NBA 2026-27 · Dec 10 slate');
    expect(row('game-late')).toHaveTextContent('Falcons v Buccaneers');
    expect(row('game-late')).toHaveTextContent('Game not started at kickoff');
    expect(screen.getByTestId('upcoming-start-game-day-date-only')).toHaveTextContent('Date only');
    expect(screen.getByTestId('upcoming-start-game-entered-entered')).toHaveTextContent('Entered');
    expect(screen.queryByTestId('upcoming-start-game-late-entered')).not.toBeInTheDocument();
  });

  it('counts the lines in each alarm, within the hour and live above the grid', async () => {
    renderPage();

    expect(await screen.findByTestId('root-admin-starting-soon-chip-NOT_LIVE_AFTER_START')).toHaveTextContent('1 not live after start');
    expect(screen.getByTestId('root-admin-starting-soon-chip-START_MISSING')).toHaveTextContent('2 no start time');
    expect(screen.getByTestId('root-admin-starting-soon-chip-STARTS_WITHIN_HOUR')).toHaveTextContent('1 within the hour');
    expect(screen.getByTestId('root-admin-starting-soon-chip-LIVE')).toHaveTextContent('2 live');
  });

  it('offers on each line exactly the actions the API lists for it, in its order, and none on a line with none', async () => {
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-slot-bowl');
    expect(await menuItems('slot-bowl')).toEqual(['Sync schedule', 'Set window', 'Confirm games', 'Waive finding', 'Open event ›']);
    expect(await menuItems('game-late')).toEqual(['Sync scores', 'Waive finding']);
    expect(await menuItems('game-day')).toEqual(['Sync schedule', 'Enter kickoff', 'Waive finding', 'Open event ›']);
    expect(within(row('game-live')).queryByRole('button', { name: /^Actions for / })).not.toBeInTheDocument();
  });

  it('leaves Adjust lock out of a line\'s menu until its dialog is built, keeping the line\'s other actions in the API\'s order', async () => {
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-slot-bowl');
    expect(await menuItems('game-entered')).toEqual(['Sync schedule', 'Enter kickoff', 'Open event ›']);
  });

  it('queues the event\'s live scores sync from Sync scores, and the league\'s events sync from Sync schedule', async () => {
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-game-late');
    await chooseAction('game-late', 'Sync scores');
    await waitFor(() => expect(mocks.submitEventSync).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'event-nba' }, body: { kinds: ['SCORES'] } })));
    expect(await screen.findByText('Live scores sync queued')).toBeInTheDocument();

    await chooseAction('slot-bowl', 'Sync schedule');
    await waitFor(() => expect(mocks.syncLeagueEvents).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nfl' } })));
    expect(await screen.findByText('Event list sync queued')).toBeInTheDocument();
  });

  it('says so when a sync is refused', async () => {
    mocks.submitEventSync.mockResolvedValue({ error: { error: { code: 'EVENT_NOT_FOUND', message: 'Event not found' } } });
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-game-late');
    await chooseAction('game-late', 'Sync scores');
    expect(await screen.findByText('Event not found.')).toBeInTheDocument();
  });

  it('enters a kickoff for a day-only Game in the viewer\'s zone only once a note says why, then reads the watch again', async () => {
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-game-day');
    await chooseAction('game-day', 'Enter kickoff');
    const box = await screen.findByTestId('root-admin-upcoming-start-kickoff-value');
    await userEvent.clear(box);
    await userEvent.type(box, '2026-12-11T19:30');
    const enter = within(screen.getByTestId('root-admin-upcoming-start-kickoff')).getByRole('button', { name: 'Enter kickoff' });
    expect(enter).toBeDisabled();
    await userEvent.type(screen.getByTestId('root-admin-upcoming-start-kickoff-note'), 'The league published it.');
    await userEvent.click(enter);

    await waitFor(() => expect(mocks.enterGameKickoff).toHaveBeenCalledWith(expect.objectContaining({
      path: { eventId: 'event-1', gameId: 'game-day' },
      body: { kickoff: dateTimeLocalValueToIso('2026-12-11T19:30', Intl.DateTimeFormat().resolvedOptions().timeZone), note: 'The league published it.' },
    })));
    expect(mocks.getAdminOverride).not.toHaveBeenCalled();
    expect(await screen.findByText('Kickoff entered: Falcons v Buccaneers')).toBeInTheDocument();
    await waitFor(() => expect(mocks.listUpcomingStarts).toHaveBeenCalledTimes(2));
  });

  it('keeps the kickoff dialog open with the API\'s reason when the feed already sends a timed kickoff', async () => {
    mocks.enterGameKickoff.mockResolvedValue({ error: { error: { code: 'GAME_KICKOFF_FED', message: 'Kickoff is fed' } } });
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-game-entered');
    await chooseAction('game-entered', 'Enter kickoff');
    await userEvent.type(await screen.findByTestId('root-admin-upcoming-start-kickoff-note'), 'The league moved it.');
    await userEvent.click(within(screen.getByTestId('root-admin-upcoming-start-kickoff')).getByRole('button', { name: 'Enter kickoff' }));

    expect(await screen.findByText('The feed already sends this game\'s kickoff with its time.')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-upcoming-start-kickoff')).toBeInTheDocument();
  });

  it('shows an entered kickoff as the admin\'s fill with who entered it and why, and removes it only after the confirm shows the consequence the API gave', async () => {
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-game-entered');
    await chooseAction('game-entered', 'Enter kickoff');
    const control = await screen.findByTestId('root-admin-upcoming-start-kickoff-override');
    expect(within(control).getByTestId('root-admin-upcoming-start-kickoff-override-kind')).toHaveTextContent('Admin · Fill');
    expect(within(control).getByTestId('root-admin-upcoming-start-kickoff-override-who')).toHaveTextContent('Ada Admin');
    expect(within(control).getByTestId('root-admin-upcoming-start-kickoff-override-who')).toHaveTextContent('The league published it.');
    expect(mocks.getAdminOverride).toHaveBeenCalledWith(expect.objectContaining({ path: { overrideId: 'override-entered' } }));

    await userEvent.click(within(control).getByRole('button', { name: 'Remove my override' }));
    expect(await screen.findByTestId('root-admin-upcoming-start-kickoff-override-removal-consequence'))
      .toHaveTextContent('Your value is cleared, and the feed\'s next sync writes whatever it sends.');
    expect(mocks.removeAdminOverride).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('root-admin-upcoming-start-kickoff-override-removal-confirm'));

    await waitFor(() => expect(mocks.removeAdminOverride).toHaveBeenCalledWith(expect.objectContaining({ path: { overrideId: 'override-entered' } })));
    await waitFor(() => expect(mocks.listUpcomingStarts).toHaveBeenCalledTimes(2));
  });

  it('waives the line\'s start finding only with a note saying why', async () => {
    mocks.changeProviderSyncFindingStatus.mockResolvedValue({ data: { finding: { id: 'finding-late', kind: 'GAME_NOT_STARTED_AT_KICKOFF', status: 'WAIVED' } } });
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-game-late');
    await chooseAction('game-late', 'Waive finding');
    const dialog = await screen.findByTestId('root-admin-upcoming-start-waive');
    const waive = within(dialog).getByRole('button', { name: 'Waive' });
    expect(waive).toBeDisabled();
    await userEvent.type(within(dialog).getByTestId('root-admin-upcoming-start-waive-note'), 'Feed is slow tonight');
    await userEvent.click(waive);

    await waitFor(() => expect(mocks.changeProviderSyncFindingStatus).toHaveBeenCalledWith(expect.objectContaining({
      path: { findingId: 'finding-late' }, body: { action: 'WAIVE', seenStatus: 'OPEN', waiveNote: 'Feed is slow tonight' },
    })));
  });

  it('opens the slot\'s own dialog from Set window, read from its league\'s Seasons in the league\'s time zone', async () => {
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-slot-bowl');
    await chooseAction('slot-bowl', 'Set window');

    const dialog = await screen.findByTestId('root-admin-season-slot-dialog');
    expect(within(dialog).getByTestId('root-admin-season-slot-dialog-window')).toHaveTextContent('Tentative');
    expect(mocks.listSportLeagueSeasons).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nfl' } }));
  });

  it('opens the event\'s page from Open event', async () => {
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-slot-bowl');
    await chooseAction('slot-bowl', 'Open event ›');

    expect(await screen.findByTestId('location')).toHaveTextContent('/manage/sports/football/events/event-1');
  });

  it('opens the slot\'s feed games from Confirm games, and reads the watch again once it closes', async () => {
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-slot-bowl');
    await chooseAction('slot-bowl', 'Confirm games');

    expect(await screen.findByTestId('root-admin-season-slot-games-dialog')).toBeInTheDocument();
    expect(mocks.getSeasonSlotGames).toHaveBeenCalledWith(expect.objectContaining({ path: { seasonSlotId: 'slot-bowl' } }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-season-slot-games-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(mocks.listUpcomingStarts.mock.calls.length).toBeGreaterThan(1));
  });

  it('says so when the slot is not among its league\'s Seasons', async () => {
    mocks.listSportLeagueSeasons.mockResolvedValue({ data: { seasons: [] } });
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-slot-bowl');
    await chooseAction('slot-bowl', 'Set window');

    expect(await screen.findByTestId('root-admin-upcoming-start-slot-missing')).toBeInTheDocument();
  });

  it('says so when the league\'s Seasons cannot be read', async () => {
    mocks.listSportLeagueSeasons.mockResolvedValue({ error: { error: { code: 'EVENT_NOT_FOUND', message: 'nope' } } });
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-slot-bowl');
    await chooseAction('slot-bowl', 'Set window');

    expect(await screen.findByText('Event not found.')).toBeInTheDocument();
  });

  it('says so when the slot\'s league cannot be read for its time zone', async () => {
    mocks.getSportLeague.mockResolvedValue({ error: { error: { code: 'EVENT_NOT_FOUND', message: 'nope' } } });
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-slot-bowl');
    await chooseAction('slot-bowl', 'Set window');

    expect(await screen.findByText('Event not found.')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-season-slot-dialog')).not.toBeInTheDocument();
  });

  it('asks which finding to waive when the line holds more than one, and keeps the dialog open with the reason when refused', async () => {
    mocks.listUpcomingStarts.mockResolvedValue({
      data: { ...STARTS, slots: [{ ...BOWL, openFindings: [{ id: 'finding-a', kind: 'START_TIME_MISSING', status: 'OPEN' }, { id: 'finding-b', kind: 'SLOT_GAMES_NOT_PLACED_AT_START', status: 'OPEN' }] }] },
    });
    mocks.changeProviderSyncFindingStatus.mockResolvedValue({ error: { error: { code: 'EVENT_NOT_FOUND', message: 'nope' } } });
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-slot-bowl');
    await chooseAction('slot-bowl', 'Waive finding');
    const dialog = await screen.findByTestId('root-admin-upcoming-start-waive');
    await userEvent.selectOptions(within(dialog).getByTestId('root-admin-upcoming-start-waive-finding'), 'finding-b');
    await userEvent.type(within(dialog).getByTestId('root-admin-upcoming-start-waive-note'), 'Bowl moved');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Waive' }));

    await waitFor(() => expect(mocks.changeProviderSyncFindingStatus).toHaveBeenCalledWith(expect.objectContaining({ path: { findingId: 'finding-b' } })));
    expect(await screen.findByText('Event not found.')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-upcoming-start-waive')).not.toBeInTheDocument());
  });

  it('cannot enter an empty kickoff, and closes on Cancel or Escape without writing', async () => {
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-game-day');
    await chooseAction('game-day', 'Enter kickoff');
    const dialog = await screen.findByTestId('root-admin-upcoming-start-kickoff');
    await userEvent.clear(within(dialog).getByTestId('root-admin-upcoming-start-kickoff-value'));
    expect(within(dialog).getByRole('button', { name: 'Enter kickoff' })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('root-admin-upcoming-start-kickoff')).not.toBeInTheDocument());

    await chooseAction('game-day', 'Enter kickoff');
    await screen.findByTestId('root-admin-upcoming-start-kickoff');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-upcoming-start-kickoff')).not.toBeInTheDocument());
    expect(mocks.enterGameKickoff).not.toHaveBeenCalled();
  });

  it('reads the watch once however long the page stays open, and again when the admin comes back to it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderPage();

    await screen.findByTestId('root-admin-upcoming-start-slot-late');
    expect(mocks.listUpcomingStarts).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30 * 60_000);
    });
    expect(mocks.listUpcomingStarts).toHaveBeenCalledTimes(1);
    expect(mocks.countProviderSyncFindings).toHaveBeenCalledTimes(1);

    act(() => { window.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(mocks.listUpcomingStarts).toHaveBeenCalledTimes(2));
  });

  it('says so when nothing is on the watch', async () => {
    mocks.listUpcomingStarts.mockResolvedValue({ data: { ...STARTS, slots: [] } });
    renderPage();

    expect(await screen.findByText('Nothing synced starts soon, and no start finding is open.')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-starting-soon-chip-NOT_LIVE_AFTER_START')).toHaveTextContent('0 not live after start');
  });
});
