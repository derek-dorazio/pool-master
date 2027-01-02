import { ManageShellNavigation } from '@/test/manage-shell';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminOverrideResponse, ProviderSyncFindingDto } from '@/lib/api';
import { dateTimeLocalValueToIso } from '@/features/shared/ui';
import { homeAwayMatchFixture } from '@/features/contests/test/match-fixtures';
import { bindApiMocks } from '@/test/msw-api';
import { RootAdminMapFindingParticipantPage } from './root-admin-map-finding-participant-page';
import { RootAdminSyncFindingsPage } from './root-admin-sync-findings-page';
import { participantFixture } from './sport-test-fixtures';
import { buildLeagueNeedsActionFindingsPath, buildLeagueOpenFindingsPath, SYNC_FINDINGS_GRID_KEY } from './sync-findings-links';

// /manage/findings (#1999, #3308): Findings' Open tab, the root admin's start page. Every sync
// finding in one grid, open ones that need an action by default (as the API marks them), each
// row carrying the actions the API offers and opening its dialog with Details and the same
// actions; an unmapped participant's Map participant opens its own page, which maps and resolves it.

const mocks = vi.hoisted(() => ({
  listProviderSyncFindings: vi.fn(),
  countProviderSyncFindings: vi.fn(),
  getProviderSyncFinding: vi.fn(),
  changeProviderSyncFindingStatus: vi.fn(),
  mapProviderSyncFindingParticipant: vi.fn(),
  listSportLeagueParticipants: vi.fn(),
  listProviderSyncFindingSlotChoices: vi.fn(),
  linkProviderSyncFindingSlot: vi.fn(),
  rerunProviderSyncFindingRatings: vi.fn(),
  writeSportLeagueProviderIdentityMappings: vi.fn(),
  previewEventSlotResettle: vi.fn(),
  resettleEventSlot: vi.fn(),
  getAdminOverride: vi.fn(),
  keepAdminOverride: vi.fn(),
  putBackAdminOverrideValue: vi.fn(),
  acknowledgeAdminOverrideReplaced: vi.fn(),
  enterGameKickoff: vi.fn(),
}));

bindApiMocks(mocks);

const DIALOG = 'root-admin-sync-finding-dialog';
const MAP_PATH = '/manage/findings/finding-1/map-participant';
/** The Open tab showing everything, the information-only findings too. */
const SHOW_ALL = '/manage/findings?show=all';

function finding(overrides: Partial<ProviderSyncFindingDto> = {}): ProviderSyncFindingDto {
  return {
    id: 'finding-1',
    kind: 'UNMAPPED_PARTICIPANT',
    severity: 'WARNING',
    status: 'OPEN',
    sportLeague: { id: 'pga', name: 'PGA TOUR', sport: 'GOLF', sportUrlSegment: 'golf' },
    sportEvent: null, sportLeagueSeason: null, match: null,
    provider: { id: 'provider-1', name: 'BALLDONTLIE' },
    providerValue: 'golfer-77',
    providerValueName: 'Ludvig Aberg',
    providerSeasonPlace: null,
    syncKind: null,
    participant: null,
    seasonSlot: null,
    cup: null,
    competition: null,
    adminOverride: null,
    reason: null,
    reasonCount: null,
    waiveNote: null,
    firstSeenAt: '2026-11-20T12:00:00.000Z',
    lastSeenAt: '2026-11-23T12:00:00.000Z',
    seenCount: 4,
    statusChangedAt: '2026-11-20T12:00:00.000Z',
    statusChangedBy: null,
    needsAction: true,
    actions: ['MAP_PARTICIPANT', 'RESOLVE', 'WAIVE'],
    kickoffGame: null,
    slotStart: null, resettleQueuedAt: null,
    ...overrides,
  };
}

const WEBHOOK = finding({
  id: 'finding-2', kind: 'WEBHOOK_SECRET_MISSING', severity: 'ERROR', sportLeague: { id: 'nfl', name: 'NFL', sport: 'FOOTBALL', sportUrlSegment: 'football' },
  providerValue: null, providerValueName: null, actions: ['RESOLVE', 'WAIVE'],
});
const NAMESAKE = finding({
  id: 'finding-4', kind: 'WEBHOOK_SECRET_MISSING', severity: 'ERROR', sportLeague: { id: 'nfl-2', name: 'NFL', sport: 'FOOTBALL', sportUrlSegment: 'football' },
  providerValue: null, providerValueName: null, actions: ['RESOLVE', 'WAIVE'],
});
const UNMATCHED_NAME = finding({
  id: 'finding-5', kind: 'SLOT_NAME_UNMATCHED', severity: 'INFO', needsAction: false, providerValue: 'the new open', providerValueName: 'The 2027 New Open',
  actions: ['LINK_SLOT', 'RESOLVE', 'WAIVE'],
});
const SLOT_CHOICES = [
  { slotDefinitionId: 'slot-masters', key: 'MASTERS', slotKind: 'TOURNAMENT', weekNumber: null, name: 'Masters Tournament', patterns: ['masters tournament'] },
  { slotDefinitionId: 'slot-memorial', key: 'MEMORIAL_TOURNAMENT', slotKind: 'TOURNAMENT', weekNumber: null, name: 'the Memorial Tournament', patterns: ['the memorial tournament'] },
] as const;
const RATING_HISTORY = finding({
  id: 'finding-6', kind: 'PLAYER_RATING_HISTORY_MISSING', sportLeague: { id: 'nfl', name: 'NFL', sport: 'FOOTBALL', sportUrlSegment: 'football' },
  provider: null, providerValue: null, providerValueName: null, participant: { id: 'team-chiefs', name: 'Kansas City Chiefs' }, actions: ['RERUN_RATINGS', 'RESOLVE', 'WAIVE'],
});
const SLOT_VALUE_UNMAPPED = finding({
  id: 'finding-9', kind: 'SLOT_VALUE_UNMAPPED', sportLeague: { id: 'tour', name: 'Harbor Tour', sport: 'GOLF', sportUrlSegment: 'golf' },
  providerValue: 'major-three', providerValueName: null, actions: ['WRITE_IDENTITY_MAPPINGS', 'RESOLVE', 'WAIVE'],
});
const RESULT_CHANGED = finding({
  id: 'finding-7', kind: 'RESULT_CHANGED_AFTER_SETTLEMENT', sportLeague: { id: 'nfl', name: 'NFL', sport: 'FOOTBALL', sportUrlSegment: 'football' },
  sportEvent: { id: 'event-1', name: 'NFL Week 3', weekName: null }, provider: null, providerValue: null, providerValueName: null,
  seasonSlot: { id: 'slot-3', name: null, slotKind: 'WEEK', weekNumber: 3 }, actions: ['RESETTLE', 'RESOLVE', 'WAIVE'],
});
/** What a Re-settle of week 3 does, in the API's counts: the contests settled again. */
function resettlePreview(resettles: number, canResettle = true) {
  const reach = (contests: number) => ({ contests, leagues: contests === 0 ? 0 : 1 });
  return { seasonSlotId: 'slot-3', canResettle, consequence: { resettles: reach(resettles), undoable: false } };
}
const KICKOFF_MISSING = finding({
  id: 'finding-8', kind: 'GAME_KICKOFF_MISSING', sportLeague: { id: 'nfl', name: 'NFL', sport: 'FOOTBALL', sportUrlSegment: 'football' },
  sportEvent: { id: 'event-1', name: 'NFL Week 3', weekName: null }, providerValue: 'feed-game-9', providerValueName: null,
  actions: ['ENTER_KICKOFF', 'RESOLVE', 'WAIVE'],
  kickoffGame: { id: 'game-9', sportEventId: 'event-1', kickoff: '2026-12-11T00:00:00.000Z', kickoffPrecision: 'DATE', kickoffOverrideId: null },
});
const WAIVED = finding({
  id: 'finding-3', status: 'WAIVED', needsAction: false, providerValue: 'golfer-88', providerValueName: 'An Amateur', waiveNote: 'Plays once a year',
  statusChangedBy: { id: 'admin-1', displayName: 'Root Admin' }, actions: ['REOPEN'],
});

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderPage(entry = '/manage/findings') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <ManageShellNavigation />
        <Routes>
          <Route element={<><RootAdminSyncFindingsPage /><LocationProbe /></>} path="/manage/findings" />
          <Route element={<><RootAdminMapFindingParticipantPage /><LocationProbe /></>} path="/manage/findings/:findingId/map-participant" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openFinding(id: string) {
  fireEvent.click(within(await screen.findByTestId(`root-admin-sync-finding-${id}`)).getByRole('button', { name: 'Open details' }));
  return screen.findByTestId(DIALOG);
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [finding(), WEBHOOK, WAIVED, UNMATCHED_NAME] } });
  mocks.countProviderSyncFindings.mockResolvedValue({ data: { needsAction: 2, sportLeagues: [], withoutSportLeague: 0 } });
  mocks.listProviderSyncFindingSlotChoices.mockResolvedValue({ data: { slots: SLOT_CHOICES } });
  mocks.getProviderSyncFinding.mockResolvedValue({ data: { finding: finding() } });
  mocks.listSportLeagueParticipants.mockResolvedValue({
    data: {
      participants: [
        participantFixture({ id: 'participant-1', name: 'Ludvig Åberg', nationality: 'SWE', sportLeagueId: 'pga' }),
        participantFixture({ id: 'participant-2', name: 'Tom Kim', sportLeagueId: 'pga' }),
      ],
    },
  });
});

describe('RootAdminSyncFindingsPage', () => {
  it('lists the findings that need an action by default with their severity, kind, league and what they are about, hiding the waived and the information-only ones', async () => {
    renderPage();

    const row = await screen.findByTestId('root-admin-sync-finding-finding-1');
    expect(row).toHaveTextContent('Warning');
    expect(row).toHaveTextContent('Unmapped participant');
    expect(row).toHaveTextContent('PGA TOUR');
    expect(row).toHaveTextContent('Ludvig Aberg (golfer-77)');
    expect(screen.getByTestId('root-admin-sync-finding-finding-2')).toHaveTextContent('Error');
    expect(screen.queryByTestId('root-admin-sync-finding-finding-3')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-sync-finding-finding-5')).not.toBeInTheDocument();
  });

  it('lists the rows in the API\'s order, errors first, without sorting them itself', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [WEBHOOK, finding()] } });
    renderPage();

    await screen.findByTestId('root-admin-sync-finding-finding-2');
    const order = within(screen.getByTestId('root-admin-sync-findings-table')).getAllByRole('row')
      .map((tableRow) => tableRow.getAttribute('data-row-id')).filter((id) => id !== null);
    expect(order).toEqual(['finding-2', 'finding-1']);
  });

  it('shows the API\'s count on the Open tab and the grid\'s own rows over it, and shows the information-only finding once everything is shown, keeping it in the link', async () => {
    renderPage();

    await waitFor(() => expect(screen.getByTestId('root-admin-findings-tab-open')).toHaveTextContent('2'));
    expect(screen.getByTestId('root-admin-sync-findings-view-needs-action')).toHaveAccessibleName('Needs action, 2 findings');
    expect(await screen.findByTestId('root-admin-sync-findings-table-row-count')).toHaveTextContent(/^2 findings$/);
    expect(screen.getByTestId('root-admin-findings-tab-open')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('root-admin-findings-tab-starting-soon')).toHaveAttribute('href', '/manage/findings/starting-soon');
    fireEvent.click(screen.getByTestId('root-admin-sync-findings-view-all'));

    expect(await screen.findByTestId('root-admin-sync-finding-finding-5')).toHaveTextContent('Info');
    expect(screen.getByTestId('location')).toHaveTextContent('show=all');
  });

  it('says nothing needs an action when every finding is information only, and the sync has found nothing when shown everything with none', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [UNMATCHED_NAME] } });
    renderPage();

    expect(await screen.findByText('Nothing needs an action now.')).toBeInTheDocument();
  });

  it('says the sync has found nothing when there are no findings and everything is shown', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [] } });
    renderPage(SHOW_ALL);

    expect(await screen.findByText('The sync has found nothing that needs a look.')).toBeInTheDocument();
  });

  it('carries the actions the API offers in each row, in its order, Map participant linking to its page', async () => {
    renderPage();

    const row = within(await screen.findByTestId('root-admin-sync-finding-finding-1'));
    expect(row.getByTestId('root-admin-sync-finding-finding-1-action-MAP_PARTICIPANT')).toHaveAttribute('href', MAP_PATH);
    expect(row.getAllByRole('button').map((button) => button.textContent.trim()).filter((name) => name !== '')).toEqual(['Resolve', 'Waive']);
    expect(within(screen.getByTestId('root-admin-sync-finding-finding-2')).queryByTestId('root-admin-sync-finding-finding-2-action-MAP_PARTICIPANT')).not.toBeInTheDocument();
  });

  it('enters a missing kickoff from its finding\'s row for the Game the API names, with a note, and reads the findings again', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [KICKOFF_MISSING] } });
    mocks.enterGameKickoff.mockResolvedValue({ data: { match: homeAwayMatchFixture() } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sync-finding-finding-8-action-ENTER_KICKOFF'));
    const box = await screen.findByTestId('root-admin-upcoming-start-kickoff-value');
    await userEvent.clear(box);
    await userEvent.type(box, '2026-12-11T19:30');
    const enter = within(screen.getByTestId('root-admin-upcoming-start-kickoff')).getByRole('button', { name: 'Enter kickoff' });
    expect(enter).toBeDisabled();
    await userEvent.type(screen.getByTestId('root-admin-upcoming-start-kickoff-note'), 'The league published it.');
    await userEvent.click(enter);

    await waitFor(() => expect(mocks.enterGameKickoff).toHaveBeenCalledWith(expect.objectContaining({
      path: { eventId: 'event-1', gameId: 'game-9' },
      body: { kickoff: dateTimeLocalValueToIso('2026-12-11T19:30', Intl.DateTimeFormat().resolvedOptions().timeZone), note: 'The league published it.' },
    })));
    await waitFor(() => expect(mocks.listProviderSyncFindings).toHaveBeenCalledTimes(2));
    expect(mocks.getAdminOverride).not.toHaveBeenCalled();
  });

  it('offers no Enter kickoff button on a start finding the API names no Game for', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [finding({ ...KICKOFF_MISSING, actions: ['RESOLVE', 'WAIVE'], kickoffGame: null, slotStart: null })] } });
    renderPage();

    const row = within(await screen.findByTestId('root-admin-sync-finding-finding-8'));
    expect(row.queryByTestId('root-admin-sync-finding-finding-8-action-ENTER_KICKOFF')).not.toBeInTheDocument();
  });

  it('resolves a finding from its row with one click, and reads the findings and the count again', async () => {
    mocks.changeProviderSyncFindingStatus.mockResolvedValue({ data: { finding: finding({ status: 'RESOLVED', needsAction: false, actions: ['REOPEN'] }) } });
    renderPage();

    fireEvent.click(await screen.findByTestId('root-admin-sync-finding-finding-1-action-RESOLVE'));

    await waitFor(() => expect(mocks.changeProviderSyncFindingStatus).toHaveBeenCalledWith(expect.objectContaining({
      path: { findingId: 'finding-1' }, body: { action: 'RESOLVE', seenStatus: 'OPEN' },
    })));
    await waitFor(() => expect(mocks.listProviderSyncFindings).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mocks.countProviderSyncFindings.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(screen.queryByTestId(DIALOG)).not.toBeInTheDocument();
  });

  it('waives a finding from its row through the same note confirm its dialog uses', async () => {
    mocks.changeProviderSyncFindingStatus.mockResolvedValue({ data: { finding: finding({ status: 'WAIVED', waiveNote: 'An amateur', needsAction: false, actions: ['REOPEN'] }) } });
    renderPage();

    fireEvent.click(await screen.findByTestId('root-admin-sync-finding-finding-1-action-WAIVE'));
    const confirm = await screen.findByTestId('root-admin-sync-finding-finding-1-action-waive-confirm');
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByTestId('root-admin-sync-finding-finding-1-action-waive-note'), { target: { value: 'An amateur' } });
    fireEvent.click(confirm);

    await waitFor(() => expect(mocks.changeProviderSyncFindingStatus).toHaveBeenCalledWith(expect.objectContaining({
      path: { findingId: 'finding-1' }, body: { action: 'WAIVE', seenStatus: 'OPEN', waiveNote: 'An amateur' },
    })));
  });

  it('shows in the row why a resolve from the row was refused', async () => {
    mocks.changeProviderSyncFindingStatus.mockResolvedValue({
      error: { error: { code: 'SYNC_FINDING_ACTION_NOT_OFFERED', kind: 'CONFLICT', message: 'A RESOLVED finding does not offer RESOLVE.' } },
      response: { status: 409 },
    });
    renderPage();

    fireEvent.click(await screen.findByTestId('root-admin-sync-finding-finding-1-action-RESOLVE'));

    expect(await screen.findByTestId('root-admin-sync-finding-finding-1-action-error')).toHaveTextContent('That can’t be done to this finding now.');
  });

  it('tells the admin to reload when the finding changed since they opened it, as the API answers SYNC_FINDING_STATUS_CHANGED', async () => {
    mocks.changeProviderSyncFindingStatus.mockResolvedValue({
      error: { error: { code: 'SYNC_FINDING_STATUS_CHANGED', kind: 'CONFLICT', message: 'Sync finding finding-1 is RESOLVED now; reload it to see what changed.' } },
      response: { status: 409 },
    });
    renderPage();

    fireEvent.click(await screen.findByTestId('root-admin-sync-finding-finding-1-action-RESOLVE'));

    expect(await screen.findByTestId('root-admin-sync-finding-finding-1-action-error')).toHaveTextContent('This finding changed since you opened it. Reload to see it now.');
  });

  it('opens a finding in view mode with its Details and the actions the API offers, Map participant linking to its page', async () => {
    renderPage();

    const dialog = within(await openFinding('finding-1'));

    expect(dialog.getByTestId(`${DIALOG}-league`)).toHaveTextContent('PGA TOUR');
    expect(dialog.getByTestId(`${DIALOG}-value`)).toHaveTextContent('golfer-77');
    expect(dialog.getByTestId(`${DIALOG}-last-seen`)).toHaveTextContent('4 times');
    expect(dialog.getByTestId(`${DIALOG}-changed`)).toHaveTextContent('By the sync');
    expect(dialog.getByTestId(`${DIALOG}-MAP_PARTICIPANT`)).toHaveAttribute('href', MAP_PATH);
    expect(dialog.getByTestId(`${DIALOG}-RESOLVE`)).toBeEnabled();
    expect(dialog.getByTestId(`${DIALOG}-WAIVE`)).toBeEnabled();
    expect(dialog.queryByTestId(`${DIALOG}-REOPEN`)).not.toBeInTheDocument();
  });

  it('offers Complete slot on a postponed game with no new date, linking to its event\'s Slots tab', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [finding({
      id: 'finding-6', kind: 'GAME_POSTPONED_NO_DATE', sportLeague: { id: 'nfl', name: 'NFL', sport: 'FOOTBALL', sportUrlSegment: 'football' },
      sportEvent: { id: 'event-9', name: 'Week 9', weekName: null }, providerValue: null, providerValueName: null, actions: ['COMPLETE_SLOT', 'RESOLVE', 'WAIVE'],
    })] } });
    renderPage();

    const dialog = within(await openFinding('finding-6'));

    expect(dialog.getByTestId(`${DIALOG}-COMPLETE_SLOT`)).toHaveAttribute('href', '/manage/sports/football/events/event-9/slots');
  });

  it('names the sync a failed-sync finding is about in its Details', async () => {
    const failed = finding({ id: 'finding-1', kind: 'SYNC_FAILED', severity: 'ERROR', providerValue: null, providerValueName: null, syncKind: 'SCORES', actions: ['RESOLVE', 'WAIVE'] });
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [failed, WEBHOOK] } });
    mocks.getProviderSyncFinding.mockResolvedValue({ data: { finding: failed } });
    renderPage();

    const dialog = within(await openFinding('finding-1'));

    expect(dialog.getByTestId(`${DIALOG}-sync`)).toHaveTextContent('Live scores and results');
    expect(dialog.queryByTestId(`${DIALOG}-MAP_PARTICIPANT`)).not.toBeInTheDocument();
  });

  it('names the cup a cup finding is about, by its year, its name and its league, and shows no Cup line otherwise', async () => {
    const waiting = finding({
      id: 'finding-1', kind: 'CUP_WAITING_ON_CONTEST', providerValue: null, providerValueName: null, provider: null, actions: ['RESOLVE', 'WAIVE'],
      cup: { id: 'cup-1', leagueName: 'Office Golfers', championshipYear: 2026, nameKind: 'MAJORS', properName: null },
    });
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [waiting, WEBHOOK] } });
    mocks.getProviderSyncFinding.mockResolvedValue({ data: { finding: waiting } });
    renderPage();

    const cupLine = within(await openFinding('finding-1')).getByTestId(`${DIALOG}-cup`);

    expect(cupLine).toHaveTextContent('2026 Majors Cup');
    expect(cupLine).toHaveTextContent('Office Golfers');
  });

  it('names the competition an unmapped seed group finding is filed under by its name', async () => {
    const named = finding({ id: 'finding-1', kind: 'SEED_GROUP_UNMAPPED', providerValue: 'Q', competition: { id: 'competition-1', code: 'EAST_CUP', name: 'East Cup' } });
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [named, WEBHOOK] } });
    mocks.getProviderSyncFinding.mockResolvedValue({ data: { finding: named } });
    renderPage();

    expect(within(await openFinding('finding-1')).getByTestId(`${DIALOG}-competition`)).toHaveTextContent('East Cup');
  });

  it('names an unnamed competition by its code', async () => {
    const unnamed = finding({ id: 'finding-1', kind: 'SEED_GROUP_UNMAPPED', providerValue: 'Q', competition: { id: 'competition-2', code: 'WEST_CUP', name: null } });
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [unnamed, WEBHOOK] } });
    mocks.getProviderSyncFinding.mockResolvedValue({ data: { finding: unnamed } });
    renderPage();

    expect(within(await openFinding('finding-1')).getByTestId(`${DIALOG}-competition`)).toHaveTextContent('WEST_CUP');
  });

  it('shows a re-map finding\'s reason as its code and words beside the feed value, with no feed name of ours', async () => {
    const unmatched = finding({
      id: 'finding-1', kind: 'REMAP_GAME_UNMATCHED', severity: 'ERROR', providerValue: 'game-9', providerValueName: null,
      reason: 'GAME_AMBIGUOUS_ON_DAY', reasonCount: 2, actions: ['RESOLVE', 'WAIVE'],
    });
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [unmatched, WEBHOOK] } });
    mocks.getProviderSyncFinding.mockResolvedValue({ data: { finding: unmatched } });
    renderPage();

    const dialog = within(await openFinding('finding-1'));

    expect(dialog.getByTestId(`${DIALOG}-value`)).toHaveTextContent('game-9');
    expect(dialog.getByTestId(`${DIALOG}-reason`)).toHaveTextContent('GAME_AMBIGUOUS_ON_DAY: More than one game of its two teams on its day (2)');
  });

  it('shows no Reason line for a finding raised with no reason', async () => {
    renderPage();

    expect(within(await openFinding('finding-1')).queryByTestId(`${DIALOG}-reason`)).not.toBeInTheDocument();
  });

  it('shows no Sync, Cup or Competition line for a finding about neither a failed sync, a cup nor a competition', async () => {
    renderPage();

    const dialog = within(await openFinding('finding-1'));

    expect(dialog.queryByTestId(`${DIALOG}-sync`)).not.toBeInTheDocument();
    expect(dialog.queryByTestId(`${DIALOG}-cup`)).not.toBeInTheDocument();
    expect(dialog.queryByTestId(`${DIALOG}-competition`)).not.toBeInTheDocument();
  });

  it('offers no Map participant for a finding whose kind has no fix in the app', async () => {
    renderPage();

    const dialog = within(await openFinding('finding-2'));

    expect(dialog.queryByTestId(`${DIALOG}-MAP_PARTICIPANT`)).not.toBeInTheDocument();
    expect(dialog.getByTestId(`${DIALOG}-RESOLVE`)).toBeInTheDocument();
  });

  it('re-runs a league\'s ratings from a missing rating history finding with one click, leaving the finding for the run to resolve', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [RATING_HISTORY] } });
    mocks.rerunProviderSyncFindingRatings.mockResolvedValue({ data: { finding: RATING_HISTORY } });
    renderPage();

    await openFinding('finding-6');
    fireEvent.click(screen.getByTestId(`${DIALOG}-RERUN_RATINGS`));

    await waitFor(() => expect(mocks.rerunProviderSyncFindingRatings).toHaveBeenCalledWith(expect.objectContaining({ path: { findingId: 'finding-6' } })));
    expect(screen.queryByTestId(`${DIALOG}-error`)).not.toBeInTheDocument();
  });

  it('maps a league\'s definitions from an unmapped value finding with one click, by the finding\'s sports league', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [SLOT_VALUE_UNMAPPED] } });
    mocks.writeSportLeagueProviderIdentityMappings.mockResolvedValue({ data: { added: { slots: 1, positions: 0, conferences: 0, divisions: 0, seedGroups: 0 } } });
    renderPage();

    await openFinding('finding-9');
    fireEvent.click(screen.getByTestId(`${DIALOG}-WRITE_IDENTITY_MAPPINGS`));

    await waitFor(() => expect(mocks.writeSportLeagueProviderIdentityMappings).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'tour' } })));
    expect(screen.queryByTestId(`${DIALOG}-error`)).not.toBeInTheDocument();
  });

  it('shows why when mapping a league\'s definitions is refused, keeping the finding open', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [SLOT_VALUE_UNMAPPED] } });
    mocks.writeSportLeagueProviderIdentityMappings.mockResolvedValue({
      error: { error: { code: 'PROVIDER_NAMES_ITS_OWN_VALUES', kind: 'VALIDATION', message: 'Harbor Tour syncs from a provider whose values are its own.' } },
      response: { status: 422 },
    });
    renderPage();

    await openFinding('finding-9');
    fireEvent.click(screen.getByTestId(`${DIALOG}-WRITE_IDENTITY_MAPPINGS`));

    expect(await screen.findByTestId(`${DIALOG}-error`)).toBeInTheDocument();
    expect(screen.getByTestId(DIALOG)).toBeInTheDocument();
  });

  it('shows why when a re-run of the ratings is refused, keeping the finding open', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [RATING_HISTORY] } });
    mocks.rerunProviderSyncFindingRatings.mockResolvedValue({
      error: { error: { code: 'SYNC_FINDING_ACTION_NOT_OFFERED', kind: 'CONFLICT', message: 'A RESOLVED finding does not offer RERUN_RATINGS.' } },
      response: { status: 409 },
    });
    renderPage();

    await openFinding('finding-6');
    fireEvent.click(screen.getByTestId(`${DIALOG}-RERUN_RATINGS`));

    expect(await screen.findByTestId(`${DIALOG}-error`)).toBeInTheDocument();
    expect(screen.getByTestId(DIALOG)).toBeInTheDocument();
  });

  it('reads what a Re-settle will do only once its confirm opens, says it in the API\'s counts, and queues it on confirm', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [RESULT_CHANGED] } });
    const preview = resettlePreview(2);
    mocks.previewEventSlotResettle.mockResolvedValue({ data: preview });
    mocks.resettleEventSlot.mockResolvedValue({ data: { seasonSlotId: 'slot-3', consequence: preview.consequence } });
    renderPage();

    await openFinding('finding-7');
    expect(mocks.previewEventSlotResettle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId(`${DIALOG}-RESETTLE`));

    expect(screen.getByTestId(`${DIALOG}-resettle-confirm`)).toBeDisabled();
    await waitFor(() => expect(screen.getByTestId(`${DIALOG}-resettle-consequence`)).toHaveTextContent(
      'Re-settling settles 2 contests in 1 league again from the results stored now: where a result changed, standings, totals and finishes are rewritten and each league\'s commissioners are told. This cannot be undone.',
    ));
    expect(screen.getByTestId(`${DIALOG}-resettle-confirm`)).toBeEnabled();
    expect(mocks.previewEventSlotResettle).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'event-1', seasonSlotId: 'slot-3' } }));
    fireEvent.click(screen.getByTestId(`${DIALOG}-resettle-confirm`));

    await waitFor(() => expect(mocks.resettleEventSlot).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'event-1', seasonSlotId: 'slot-3' } })));
    await waitFor(() => expect(screen.queryByTestId(`${DIALOG}-resettle`)).not.toBeInTheDocument());
    await waitFor(() => expect(mocks.listProviderSyncFindings).toHaveBeenCalledTimes(2));
  });

  it('says when the slot\'s waiting Re-settle is due, as the API gives it, in the list, the finding and its Re-settle confirm', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [{ ...RESULT_CHANGED, resettleQueuedAt: '2099-05-01T17:30:00.000Z' }] } });
    mocks.previewEventSlotResettle.mockResolvedValue({ data: resettlePreview(2) });
    renderPage();

    expect(await screen.findByTestId('sync-finding-finding-7-resettle-queued')).toHaveTextContent(/^Re-settle queued at .*2099/);
    await openFinding('finding-7');
    expect(screen.getByTestId(`${DIALOG}-resettle-queued`)).toHaveTextContent(/^Re-settle queued at .*2099/);
    fireEvent.click(screen.getByTestId(`${DIALOG}-RESETTLE`));

    expect(await screen.findByTestId(`${DIALOG}-resettle-due`)).toHaveTextContent(/^Re-settle queued at .*2099/);
  });

  it('says nothing of a queued Re-settle on a finding whose slot has none waiting', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [RESULT_CHANGED] } });
    renderPage();

    await openFinding('finding-7');
    expect(screen.queryByText(/Re-settle queued at/)).not.toBeInTheDocument();
  });

  it('says a slot no contest covers settles no contest again, and still lets it be confirmed', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [RESULT_CHANGED] } });
    const preview = resettlePreview(0);
    mocks.previewEventSlotResettle.mockResolvedValue({ data: preview });
    renderPage();

    await openFinding('finding-7');
    fireEvent.click(screen.getByTestId(`${DIALOG}-RESETTLE`));

    await waitFor(() => expect(screen.getByTestId(`${DIALOG}-resettle-consequence`)).toHaveTextContent('Re-settling settles no contest again. This cannot be undone.'));
    expect(screen.getByTestId(`${DIALOG}-resettle-confirm`)).toBeEnabled();

    mocks.resettleEventSlot.mockResolvedValue({ data: { seasonSlotId: 'slot-3', consequence: preview.consequence } });
    fireEvent.click(screen.getByTestId(`${DIALOG}-resettle-confirm`));
    await waitFor(() => expect(mocks.resettleEventSlot).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId(`${DIALOG}-resettle`)).not.toBeInTheDocument());
  });

  it('says what it will do could not be read, and offers nothing to confirm, when the Re-settle preview fails', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [RESULT_CHANGED] } });
    mocks.previewEventSlotResettle.mockResolvedValue({
      error: { error: { code: 'SEASON_SLOT_NOT_FOUND', kind: 'NOT_FOUND', message: 'Sport event event-1 covers no Season slot slot-3.' } },
      response: { status: 404 },
    });
    renderPage();

    await openFinding('finding-7');
    fireEvent.click(screen.getByTestId(`${DIALOG}-RESETTLE`));

    await waitFor(() => expect(screen.getByTestId(`${DIALOG}-resettle-consequence`)).toHaveTextContent('Slot not found.'));
    expect(screen.getByTestId(`${DIALOG}-resettle-confirm`)).toBeDisabled();
  });

  it('closes the Re-settle confirm on Cancel without queueing anything', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [RESULT_CHANGED] } });
    mocks.previewEventSlotResettle.mockResolvedValue({ data: resettlePreview(1) });
    renderPage();

    await openFinding('finding-7');
    fireEvent.click(screen.getByTestId(`${DIALOG}-RESETTLE`));
    await waitFor(() => expect(screen.getByTestId(`${DIALOG}-resettle-confirm`)).toBeEnabled());
    fireEvent.click(within(screen.getByTestId(`${DIALOG}-resettle`)).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByTestId(`${DIALOG}-resettle`)).not.toBeInTheDocument());
    expect(mocks.resettleEventSlot).not.toHaveBeenCalled();
  });

  it('keeps Re-settle off, and says why, when its championship year is over', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [RESULT_CHANGED] } });
    mocks.previewEventSlotResettle.mockResolvedValue({ data: resettlePreview(0, false) });
    renderPage();

    await openFinding('finding-7');
    fireEvent.click(screen.getByTestId(`${DIALOG}-RESETTLE`));

    expect(await screen.findByTestId(`${DIALOG}-resettle-cannot`)).toBeInTheDocument();
    expect(screen.getByTestId(`${DIALOG}-resettle-confirm`)).toBeDisabled();
  });

  it('keeps the Re-settle confirm open with the server\'s reason when the slot is refused', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [RESULT_CHANGED] } });
    mocks.previewEventSlotResettle.mockResolvedValue({ data: resettlePreview(1) });
    mocks.resettleEventSlot.mockResolvedValue({
      error: { error: { code: 'SEASON_SLOT_NOT_COMPLETED', kind: 'CONFLICT', message: 'Season slot slot-3 is IN_PROGRESS, not COMPLETED.' } },
      response: { status: 409 },
    });
    renderPage();

    await openFinding('finding-7');
    fireEvent.click(screen.getByTestId(`${DIALOG}-RESETTLE`));
    await waitFor(() => expect(screen.getByTestId(`${DIALOG}-resettle-confirm`)).toBeEnabled());
    fireEvent.click(screen.getByTestId(`${DIALOG}-resettle-confirm`));

    expect(await screen.findByTestId(`${DIALOG}-resettle-error`)).toBeInTheDocument();
    expect(screen.getByTestId(`${DIALOG}-resettle`)).toBeInTheDocument();
  });

  it('offers no Re-settle button when the finding names no slot', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [{ ...RESULT_CHANGED, seasonSlot: null }] } });
    renderPage();

    await openFinding('finding-7');

    expect(screen.queryByTestId(`${DIALOG}-RESETTLE`)).not.toBeInTheDocument();
  });

  describe('a finding about a root admin\'s override', () => {
    const quarters = (...scores: number[]) => ({ fact: 'GAME_PERIOD_SCORES' as const, periods: scores.map((score, index) => ({ kind: 'REGULAR' as const, periodNumber: index + 1, score })) });
    const override = (overrides: Partial<AdminOverrideResponse['adminOverride']>): AdminOverrideResponse => ({
      adminOverride: {
        id: 'override-1', fact: 'GAME_PERIOD_SCORES', kind: 'CORRECTION', status: 'OPEN', where: { subject: 'GAME_SIDE', sportEventId: 'event-1', gameId: 'game-1', sideNumber: 1 },
        note: 'Late safety not in the feed', enteredBy: { id: 'admin-1', displayName: 'Ada Admin' }, enteredAt: '2026-11-22T23:40:00.000Z',
        value: quarters(7, 3, 14), heldFeedValue: quarters(7, 3, 12), heldFeedValueAt: '2026-11-23T00:10:00.000Z', periodsDifferingFromFeed: [{ kind: 'REGULAR', periodNumber: 3 }],
        keptAgainstFeedValue: null, closeReason: null, closedValue: null, actions: [], yearClosed: false,
        ...overrides,
      },
    });
    const DISAGREES = finding({
      id: 'finding-9', kind: 'FEED_DISAGREES_WITH_OVERRIDE', providerValue: null, providerValueName: null,
      adminOverride: { id: 'override-1', fact: 'GAME_PERIOD_SCORES' }, actions: ['REMOVE_OVERRIDE', 'KEEP_OVERRIDE'],
    });
    const REPLACED = finding({
      id: 'finding-10', kind: 'ADMIN_FILL_REPLACED', providerValue: null, providerValueName: null,
      adminOverride: { id: 'override-1', fact: 'GAME_PERIOD_SCORES' }, actions: ['PUT_VALUE_BACK', 'ACKNOWLEDGE_REPLACED_FILL'],
    });
    const CONFIRM = (action: string) => `${DIALOG}-override-${action}`;

    it('offers only the override\'s own actions, and keeps a correction only after the confirm shows the feed value it is kept over and a reason is typed', async () => {
      const keep = { action: 'KEEP_OVERRIDE' as const, keptAgainst: quarters(7, 3, 12) };
      mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [DISAGREES] } });
      mocks.getAdminOverride.mockResolvedValue({ data: override({ actions: [{ action: 'REMOVE_OVERRIDE', removal: 'SYNCS_FEED' as const, feedValue: quarters(7, 3, 12), automaticResettle: { seasonSlotId: 'slot-1', resettles: { contests: 1, leagues: 1 } } }, keep] }) });
      mocks.keepAdminOverride.mockResolvedValue({ data: { adminOverrideId: 'override-1', where: { subject: 'GAME_SIDE', sportEventId: 'event-1', gameId: 'game-1', sideNumber: 1 }, consequence: keep, resettleQueued: null } });
      renderPage();

      const dialog = await openFinding('finding-9');
      expect(within(dialog).getByTestId(`${DIALOG}-override`)).toHaveTextContent('Period scores');
      expect(within(dialog).queryByTestId(`${DIALOG}-RESOLVE`)).not.toBeInTheDocument();
      expect(mocks.getAdminOverride).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId(`${DIALOG}-KEEP_OVERRIDE`));

      expect(await screen.findByTestId(`${CONFIRM('KEEP_OVERRIDE')}-consequence`)).toHaveTextContent('Your value stays over the feed\'s 7 · 3 · 12.');
      expect(screen.getByTestId(`${CONFIRM('KEEP_OVERRIDE')}-who`)).toHaveTextContent('Ada Admin');
      expect(screen.getByTestId(`${CONFIRM('KEEP_OVERRIDE')}-confirm`)).toBeDisabled();
      fireEvent.change(screen.getByTestId(`${CONFIRM('KEEP_OVERRIDE')}-note`), { target: { value: 'The league confirmed the safety.' } });
      fireEvent.click(screen.getByTestId(`${CONFIRM('KEEP_OVERRIDE')}-confirm`));

      await waitFor(() => expect(mocks.keepAdminOverride).toHaveBeenCalledWith(expect.objectContaining({ path: { overrideId: 'override-1' }, body: { note: 'The league confirmed the safety.' } })));
      await waitFor(() => expect(mocks.listProviderSyncFindings).toHaveBeenCalledTimes(2));
    });

    it('says a removal of a correction asks the feed now and settles the slot again, as the API answered', async () => {
      mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [DISAGREES] } });
      mocks.getAdminOverride.mockResolvedValue({ data: override({ actions: [{ action: 'REMOVE_OVERRIDE', removal: 'SYNCS_FEED' as const, feedValue: quarters(7, 3, 12), automaticResettle: { seasonSlotId: 'slot-1', resettles: { contests: 1, leagues: 1 } } }] }) });
      renderPage();

      await openFinding('finding-9');
      fireEvent.click(screen.getByTestId(`${DIALOG}-REMOVE_OVERRIDE`));

      const consequence = await screen.findByTestId(`${CONFIRM('REMOVE_OVERRIDE')}-consequence`);
      expect(consequence).toHaveTextContent('Your correction is closed and the feed is asked for this event now.');
      expect(consequence).toHaveTextContent('which last sent 7 · 3 · 12');
      expect(consequence).toHaveTextContent('its slot settles again by itself after the change, reaching 1 contest in 1 league.');
    });

    it('puts a replaced fill\'s value back with a note, showing both values first, and acknowledges one with no note', async () => {
      const putBack = { action: 'PUT_VALUE_BACK' as const, valueBecomes: quarters(7, 3, 14), replaces: quarters(3), automaticResettle: null };
      const acknowledge = { action: 'ACKNOWLEDGE_REPLACED_FILL' as const };
      mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [REPLACED] } });
      mocks.getAdminOverride.mockResolvedValue({ data: override({ kind: 'FILL', status: 'CLOSED', closeReason: 'FEED_STATED', closedValue: quarters(7, 3, 14), value: quarters(3), heldFeedValue: null, heldFeedValueAt: null, periodsDifferingFromFeed: [], actions: [putBack, acknowledge] }) });
      mocks.putBackAdminOverrideValue.mockResolvedValue({ data: { adminOverrideId: 'override-1', where: { subject: 'GAME_SIDE', sportEventId: 'event-1', gameId: 'game-1', sideNumber: 1 }, consequence: putBack, resettleQueued: null } });
      mocks.acknowledgeAdminOverrideReplaced.mockResolvedValue({ data: { adminOverrideId: 'override-1', where: { subject: 'GAME_SIDE', sportEventId: 'event-1', gameId: 'game-1', sideNumber: 1 }, consequence: acknowledge, resettleQueued: null } });
      renderPage();

      await openFinding('finding-10');
      fireEvent.click(screen.getByTestId(`${DIALOG}-PUT_VALUE_BACK`));
      expect(await screen.findByTestId(`${CONFIRM('PUT_VALUE_BACK')}-consequence`)).toHaveTextContent('Your value 7 · 3 · 14 is written back over the feed\'s 3 as a correction');
      fireEvent.change(screen.getByTestId(`${CONFIRM('PUT_VALUE_BACK')}-note`), { target: { value: 'The feed has one quarter.' } });
      fireEvent.click(screen.getByTestId(`${CONFIRM('PUT_VALUE_BACK')}-confirm`));
      await waitFor(() => expect(mocks.putBackAdminOverrideValue).toHaveBeenCalledWith(expect.objectContaining({ path: { overrideId: 'override-1' }, body: { note: 'The feed has one quarter.' } })));

      fireEvent.click(screen.getByTestId(`${DIALOG}-ACKNOWLEDGE_REPLACED_FILL`));
      expect(await screen.findByTestId(`${CONFIRM('ACKNOWLEDGE_REPLACED_FILL')}-consequence`)).toHaveTextContent('The feed\'s value stays in use and this finding is closed.');
      expect(screen.queryByTestId(`${CONFIRM('ACKNOWLEDGE_REPLACED_FILL')}-note`)).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId(`${CONFIRM('ACKNOWLEDGE_REPLACED_FILL')}-confirm`));
      await waitFor(() => expect(mocks.acknowledgeAdminOverrideReplaced).toHaveBeenCalledWith(expect.objectContaining({ path: { overrideId: 'override-1' } })));
    });

    it('offers no Yes, and says so, when the override no longer offers the action, and keeps the confirm open with the server\'s reason when it is refused', async () => {
      const keep = { action: 'KEEP_OVERRIDE' as const, keptAgainst: quarters(7, 3, 12) };
      mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [DISAGREES] } });
      mocks.getAdminOverride.mockResolvedValue({ data: override({ status: 'CLOSED', closeReason: 'FEED_AGREED', actions: [] }) });
      renderPage();

      await openFinding('finding-9');
      fireEvent.click(screen.getByTestId(`${DIALOG}-REMOVE_OVERRIDE`));
      expect(await screen.findByTestId(`${CONFIRM('REMOVE_OVERRIDE')}-not-offered`)).toBeInTheDocument();
      expect(screen.getByTestId(`${CONFIRM('REMOVE_OVERRIDE')}-confirm`)).toBeDisabled();
      fireEvent.click(within(screen.getByTestId(CONFIRM('REMOVE_OVERRIDE'))).getByRole('button', { name: 'Cancel' }));

      mocks.getAdminOverride.mockResolvedValue({ data: override({ actions: [keep] }) });
      mocks.keepAdminOverride.mockResolvedValue({ error: { error: { code: 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED', kind: 'CONFLICT', message: 'Not offered' } } });
      fireEvent.click(screen.getByTestId(`${DIALOG}-KEEP_OVERRIDE`));
      fireEvent.change(await screen.findByTestId(`${CONFIRM('KEEP_OVERRIDE')}-note`), { target: { value: 'Mine.' } });
      fireEvent.click(screen.getByTestId(`${CONFIRM('KEEP_OVERRIDE')}-confirm`));

      expect(await screen.findByText('That is no longer possible for this entry. Reload to see where it stands.')).toBeInTheDocument();
      expect(screen.getByTestId(CONFIRM('KEEP_OVERRIDE'))).toBeInTheDocument();
    });
  });

  it('resolves a finding with one click and reloads the findings', async () => {
    mocks.changeProviderSyncFindingStatus.mockResolvedValue({ data: { finding: finding({ status: 'RESOLVED', actions: ['REOPEN'] }) } });
    renderPage();

    await openFinding('finding-1');
    fireEvent.click(screen.getByTestId(`${DIALOG}-RESOLVE`));

    await waitFor(() => expect(mocks.changeProviderSyncFindingStatus).toHaveBeenCalledWith(expect.objectContaining({
      path: { findingId: 'finding-1' }, body: { action: 'RESOLVE', seenStatus: 'OPEN' },
    })));
    await waitFor(() => expect(mocks.listProviderSyncFindings).toHaveBeenCalledTimes(2));
  });

  it('waives a finding only with a note, sent with the waive', async () => {
    mocks.changeProviderSyncFindingStatus.mockResolvedValue({ data: { finding: finding({ status: 'WAIVED', waiveNote: 'An amateur', actions: ['REOPEN'] }) } });
    renderPage();

    await openFinding('finding-1');
    fireEvent.click(screen.getByTestId(`${DIALOG}-WAIVE`));
    const confirm = await screen.findByTestId(`${DIALOG}-waive-confirm`);
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByTestId(`${DIALOG}-waive-note`), { target: { value: 'An amateur' } });
    fireEvent.click(confirm);

    await waitFor(() => expect(mocks.changeProviderSyncFindingStatus).toHaveBeenCalledWith(expect.objectContaining({
      path: { findingId: 'finding-1' }, body: { action: 'WAIVE', seenStatus: 'OPEN', waiveNote: 'An amateur' },
    })));
    await waitFor(() => expect(screen.queryByTestId(`${DIALOG}-waive`)).not.toBeInTheDocument());
  });

  it('keeps the waive confirm open with the server\'s reason when the waive is refused', async () => {
    mocks.changeProviderSyncFindingStatus.mockResolvedValue({
      error: { error: { code: 'SYNC_FINDING_ACTION_NOT_OFFERED', kind: 'CONFLICT', message: 'A RESOLVED finding does not offer WAIVE.' } },
      response: { status: 409 },
    });
    renderPage();

    await openFinding('finding-1');
    fireEvent.click(screen.getByTestId(`${DIALOG}-WAIVE`));
    fireEvent.change(await screen.findByTestId(`${DIALOG}-waive-note`), { target: { value: 'An amateur' } });
    fireEvent.click(screen.getByTestId(`${DIALOG}-waive-confirm`));

    expect(await screen.findByTestId(`${DIALOG}-waive-error`)).toBeInTheDocument();
    expect(screen.getByTestId(`${DIALOG}-waive`)).toBeInTheDocument();
  });

  it('shows a waived finding\'s note and who waived it, and offers only Reopen', async () => {
    renderPage(buildLeagueOpenFindingsPath('pga', 'WARNING').replace('OPEN', 'WAIVED'));

    const dialog = within(await openFinding('finding-3'));

    expect(dialog.getByTestId(`${DIALOG}-note`)).toHaveTextContent('Plays once a year');
    expect(dialog.getByTestId(`${DIALOG}-changed`)).toHaveTextContent('By Root Admin');
    expect(dialog.getByTestId(`${DIALOG}-REOPEN`)).toBeEnabled();
    expect(dialog.queryByTestId(`${DIALOG}-WAIVE`)).not.toBeInTheDocument();
  });
});

describe('Link to existing on a tournament name finding', () => {
  it('reads the slots only once it is opened, sends the chosen slot, and closes when the finding is resolved', async () => {
    mocks.linkProviderSyncFindingSlot.mockResolvedValue({ data: { finding: { ...UNMATCHED_NAME, status: 'RESOLVED', actions: ['REOPEN'] } } });
    renderPage(SHOW_ALL);

    const dialog = within(await openFinding('finding-5'));
    expect(dialog.getByTestId(`${DIALOG}-value`)).toHaveTextContent('the new open');
    expect(dialog.queryByTestId(`${DIALOG}-MAP_PARTICIPANT`)).not.toBeInTheDocument();
    expect(mocks.listProviderSyncFindingSlotChoices).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByTestId(`${DIALOG}-LINK_SLOT`));

    const confirm = await screen.findByTestId(`${DIALOG}-link-confirm`);
    expect(confirm).toBeDisabled();
    const picker = await screen.findByTestId(`${DIALOG}-link-slot`);
    await waitFor(() => expect(picker).toHaveTextContent('Masters Tournament'));
    expect(mocks.listProviderSyncFindingSlotChoices).toHaveBeenCalledWith(expect.objectContaining({ path: { findingId: 'finding-5' } }));
    fireEvent.change(picker, { target: { value: 'slot-memorial' } });
    fireEvent.click(confirm);

    await waitFor(() => expect(mocks.linkProviderSyncFindingSlot).toHaveBeenCalledWith(expect.objectContaining({
      path: { findingId: 'finding-5' }, body: { slotDefinitionId: 'slot-memorial' },
    })));
    await waitFor(() => expect(screen.queryByTestId(`${DIALOG}-link`)).not.toBeInTheDocument());
    await waitFor(() => expect(mocks.listProviderSyncFindings).toHaveBeenCalledTimes(2));
  });

  it('keeps the link confirm open with the server\'s reason when the name already places a tournament', async () => {
    mocks.linkProviderSyncFindingSlot.mockResolvedValue({
      error: { error: { code: 'SLOT_NAME_PATTERN_TAKEN', kind: 'CONFLICT', message: '"the new open" already places a tournament on a slot of PGA TOUR.' } },
      response: { status: 409 },
    });
    renderPage(SHOW_ALL);

    fireEvent.click(within(await openFinding('finding-5')).getByTestId(`${DIALOG}-LINK_SLOT`));
    const picker = await screen.findByTestId(`${DIALOG}-link-slot`);
    await waitFor(() => expect(picker).toHaveTextContent('Masters Tournament'));
    fireEvent.change(picker, { target: { value: 'slot-masters' } });
    fireEvent.click(screen.getByTestId(`${DIALOG}-link-confirm`));

    expect(await screen.findByTestId(`${DIALOG}-link-error`)).toBeInTheDocument();
    expect(screen.getByTestId(`${DIALOG}-link`)).toBeInTheDocument();
  });

  it('says why, with a retry, when the slots cannot be read, and offers no slot to confirm', async () => {
    mocks.listProviderSyncFindingSlotChoices.mockResolvedValue({
      error: { error: { code: 'SYNC_FINDING_ACTION_NOT_OFFERED', kind: 'CONFLICT', message: 'A RESOLVED SLOT_NAME_UNMATCHED finding does not offer LINK_SLOT.' } },
      response: { status: 409 },
    });
    renderPage(SHOW_ALL);

    fireEvent.click(within(await openFinding('finding-5')).getByTestId(`${DIALOG}-LINK_SLOT`));

    expect(await screen.findByTestId(`${DIALOG}-link-slots-error`)).toBeInTheDocument();
    expect(screen.queryByTestId(`${DIALOG}-link-slot`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`${DIALOG}-link-confirm`)).toBeDisabled();
  });
});

describe('buildLeagueOpenFindingsPath', () => {
  it('opens Findings filtered to one league\'s OPEN findings of one severity, by the league\'s id, so another league of the same name stays out', async () => {
    const path = buildLeagueOpenFindingsPath('nfl', 'ERROR');
    expect(path.startsWith('/manage/findings?')).toBe(true);
    expect(new URLSearchParams(path.split('?')[1]).get('show')).toBe('all');
    expect(new URLSearchParams(path.split('?')[1]).get(SYNC_FINDINGS_GRID_KEY)).not.toBeNull();

    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [finding(), WEBHOOK, NAMESAKE, WAIVED] } });
    renderPage(path);
    expect(await screen.findByTestId('root-admin-sync-finding-finding-2')).toHaveTextContent('NFL');
    expect(screen.queryByTestId('root-admin-sync-finding-finding-4')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-sync-finding-finding-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-sync-finding-finding-3')).not.toBeInTheDocument();
  });
});

describe('buildLeagueNeedsActionFindingsPath', () => {
  it('opens Findings on one league\'s findings that need an action, by the league\'s id', async () => {
    mocks.listProviderSyncFindings.mockResolvedValue({ data: { findings: [finding(), WEBHOOK, NAMESAKE, { ...WEBHOOK, id: 'finding-info', needsAction: false }] } });
    renderPage(buildLeagueNeedsActionFindingsPath('nfl'));

    expect(await screen.findByTestId('root-admin-sync-finding-finding-2')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-sync-finding-finding-info')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-sync-finding-finding-4')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-sync-finding-finding-1')).not.toBeInTheDocument();
  });
});

describe('RootAdminMapFindingParticipantPage', () => {
  it('maps the feed\'s id to the chosen participant of the finding\'s league, then returns to Findings', async () => {
    mocks.mapProviderSyncFindingParticipant.mockResolvedValue({ data: { finding: finding({ status: 'RESOLVED', actions: ['REOPEN'] }) } });
    renderPage(MAP_PATH);

    expect(await screen.findByTestId('root-admin-map-finding-participant-page')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-map-finding-participant-save')).toBeDisabled();
    // The name box starts from the feed's spelling and narrows the league's roster.
    expect(screen.getByTestId('root-admin-map-finding-participant-search')).toHaveValue('Ludvig Aberg');
    fireEvent.change(screen.getByTestId('root-admin-map-finding-participant-search'), { target: { value: 'Ludvig' } });
    const picker = screen.getByTestId('root-admin-map-finding-participant-participant');
    await waitFor(() => expect(picker).toBeEnabled());
    expect(mocks.listSportLeagueParticipants).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'pga' } }));
    expect(picker).toHaveTextContent('Ludvig Åberg (SWE)');
    expect(picker).not.toHaveTextContent('Tom Kim');
    fireEvent.change(picker, { target: { value: 'participant-1' } });
    fireEvent.click(screen.getByTestId('root-admin-map-finding-participant-save'));

    await waitFor(() => expect(mocks.mapProviderSyncFindingParticipant).toHaveBeenCalledWith(expect.objectContaining({
      path: { findingId: 'finding-1' }, body: { participantId: 'participant-1' },
    })));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/manage\/findings$/));
  });

  it('keeps the page open with the server\'s reason when the mapping is refused', async () => {
    mocks.mapProviderSyncFindingParticipant.mockResolvedValue({
      error: { error: { code: 'SYNC_FINDING_PARTICIPANT_OTHER_LEAGUE', kind: 'VALIDATION', message: 'Tom Kim is not in PGA TOUR.' } },
      response: { status: 422 },
    });
    renderPage(MAP_PATH);

    fireEvent.change(await screen.findByTestId('root-admin-map-finding-participant-search'), { target: { value: '' } });
    const picker = screen.getByTestId('root-admin-map-finding-participant-participant');
    await waitFor(() => expect(picker).toBeEnabled());
    fireEvent.change(picker, { target: { value: 'participant-2' } });
    fireEvent.click(screen.getByTestId('root-admin-map-finding-participant-save'));

    await waitFor(() => expect(mocks.mapProviderSyncFindingParticipant).toHaveBeenCalled());
    expect(screen.getByTestId('root-admin-map-finding-participant-page')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(MAP_PATH);
  });

  it('starts with an empty name box and names the league when the feed sent no name and the finding names no Provider', async () => {
    mocks.getProviderSyncFinding.mockResolvedValue({ data: { finding: finding({ providerValueName: null, provider: null }) } });
    renderPage(MAP_PATH);

    expect(await screen.findByTestId('root-admin-map-finding-participant-search')).toHaveValue('');
    const picker = screen.getByTestId('root-admin-map-finding-participant-participant');
    await waitFor(() => expect(picker).toHaveTextContent('Tom Kim'));
    expect(picker).toHaveTextContent('Ludvig Åberg (SWE)');
  });

  it('says no participant matches a name the roster does not have, and keeps Map participant off', async () => {
    renderPage(MAP_PATH);

    fireEvent.change(await screen.findByTestId('root-admin-map-finding-participant-search'), { target: { value: 'Nobody Here' } });

    await waitFor(() => expect(screen.getByTestId('root-admin-map-finding-participant-participant')).toHaveTextContent('No matching participants'));
    expect(screen.getByTestId('root-admin-map-finding-participant-participant')).toBeDisabled();
    expect(screen.getByTestId('root-admin-map-finding-participant-save')).toBeDisabled();
  });

  it('says it could not load the participants, and offers a retry, when the roster read fails', async () => {
    mocks.listSportLeagueParticipants.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down for a moment.' } },
      response: { status: 500 },
    });
    renderPage(MAP_PATH);

    expect(await screen.findByTestId('root-admin-map-finding-participant-error')).toBeInTheDocument();
  });

  it('says there is nothing to map when the finding no longer offers Map participant', async () => {
    mocks.getProviderSyncFinding.mockResolvedValue({ data: { finding: WAIVED } });
    renderPage(MAP_PATH);

    expect(await screen.findByText('Nothing to map: this finding is no longer open.')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-map-finding-participant-save')).not.toBeInTheDocument();
  });
});
