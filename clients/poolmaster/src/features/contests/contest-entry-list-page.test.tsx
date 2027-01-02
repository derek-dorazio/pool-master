import { DisplayPreferencesContext, Toaster } from '@/features/shared/ui';
import { withCoverage } from './test/covered-slots';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getShownToasts } from '@/lib/toast-store';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type LineupValue, type ContestEntryRefusal } from '@poolmaster/contract';
import type { ContestDetailDto, ContestEntryDetailDto, ContestEntrySummaryDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { buildPlanEntitlements } from '@/features/plans/test/fixtures';
import { ContestPage } from './contest-page';
import { FIXTURE_BOARD, FIXTURE_ENTRY_METHOD } from './test/contest-admin-fixtures';
import { squaresBoardFixture } from './test/squares-fixtures';

const {
  enterContestMock,
  sendContestEntryReminderMock,
  getContestMock,
  getContestStatusMock,
  getEventMock,
  getEventScheduleMock,
  getGamePicksMock,
  withdrawContestEntryMock,
  getContestEntryMock,
  listContestEntriesMock,
  getLeagueMock,
  getSquaresBoardMock,
  listEventFieldTeamsMock,
  listEventSlotParticipantsMock,
  listEventSlotTiersMock,
  mockLogger,
  updateContestEntryMock,
} = vi.hoisted(() => {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn(),
  };

  logger.child.mockImplementation(() => logger);

  return {
    enterContestMock: vi.fn(),
    sendContestEntryReminderMock: vi.fn(),
    getContestMock: vi.fn(),
    getContestStatusMock: vi.fn(),
    getEventMock: vi.fn(),
    getEventScheduleMock: vi.fn(),
    getGamePicksMock: vi.fn(),
    getLeagueMock: vi.fn(),
    getSquaresBoardMock: vi.fn(),
    withdrawContestEntryMock: vi.fn(),
    getContestEntryMock: vi.fn(),
    listContestEntriesMock: vi.fn(),
    listEventFieldTeamsMock: vi.fn(),
    listEventSlotParticipantsMock: vi.fn(),
    listEventSlotTiersMock: vi.fn(),
    mockLogger: logger,
    updateContestEntryMock: vi.fn(),
  };
});

bindApiMocks({
  enterContest: enterContestMock,
  sendContestEntryReminder: sendContestEntryReminderMock,
  getContest: getContestMock,
  getContestStatus: getContestStatusMock,
  getContestEntry: getContestEntryMock,
  getEvent: getEventMock,
  // #1751 — the viewer's pick'em entry opens to the week's games and its picks on them.
  getEventSchedule: getEventScheduleMock,
  getGamePicks: getGamePicksMock,
  // #202 — the contest board reads the league BY ID for the viewer's own squad membership. It
  // used to list every squad in the league and scan each one's members for the signed-in user.
  getLeague: getLeagueMock,
  // #1758 — a squares contest's page is its board, read whole.
  getSquaresBoard: getSquaresBoardMock,
  // A member withdraws their entry until the entry cutoff.
  withdrawContestEntry: withdrawContestEntryMock,
  listContestEntries: listContestEntriesMock,
  // #1740 — a lineup pick's tier or price is its field row's: the event's field and tiers.
  listEventFieldTeams: listEventFieldTeamsMock,
  listEventSlotParticipants: listEventSlotParticipantsMock,
  listEventSlotTiers: listEventSlotTiersMock,
  updateContestEntry: updateContestEntryMock,
});

const VIEWER_USER = {
  id: 'user-1',
  email: 'member@example.com',
  username: 'member@example.com',
  firstName: 'Morgan',
  lastName: 'Member',
  isActive: true,
  isRootAdmin: false,
  createdAt: '2026-04-15T00:00:00.000Z',
} as const;

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    isLoading: false,
    isRootAdmin: false,
    user: {
      id: 'user-1',
      email: 'member@example.com',
      username: 'member@example.com',
      firstName: 'Morgan',
      lastName: 'Member',
      isActive: true,
      isRootAdmin: false,
      createdAt: '2026-04-15T00:00:00.000Z',
    },
    clearSession: vi.fn(),
  }),
}));

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

/** The page's address and how it last moved, so a test can tell a replace from a push. */
function AddressProbe() {
  const location = useLocation();
  return <div data-testid="address">{`${location.search}|${useNavigationType()}`}</div>;
}

function renderContestBoard(search = '') {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        // As the app's own client: looking at the tab again reads nothing by itself but the status check.
        refetchOnWindowFocus: false,
        retry: false,
      },
    },
  });

  // A member in US Eastern writing en-US, as the API answers one with no zone or locale set.
  return render(
    <DisplayPreferencesContext.Provider value={{ timeZone: 'America/New_York', locale: 'en-US', hour12: undefined }}>
    <QueryClientProvider client={queryClient}>
      <MemoryRouter
        initialEntries={[{ pathname: '/league/BIGDAWGS/contests/contest-1', search }]}
      >
        <Routes>
          <Route element={<><ContestPage /><AddressProbe /></>} path="/league/:leagueCode/contests/:contestId" />
          <Route
            element={<div data-testid="contest-entry-page" />}
            path="/league/:leagueCode/contests/:contestId/entries/:entryId"
          />
          <Route element={<div data-testid="league-page" />} path="/league/:leagueCode" />
        </Routes>
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>
    </DisplayPreferencesContext.Provider>,
  );
}

function buildEntry(overrides: Partial<{
  id: string;
  squadId: string;
  squadName: string;
  name: string;
  picksCount: number;
  status: 'DRAFT' | 'SUBMITTED';
  lineups: ContestEntryDetailDto['lineups'];
  lineupValue: LineupValue | null;
  currentPick: ContestEntrySummaryDto['currentPick'];
}> = {}) {
  return {
    id: overrides.id ?? 'entry-1',
    contestId: 'contest-1',
    squad: { id: overrides.squadId ?? 'squad-1', name: overrides.squadName ?? 'Birdie Hunters' },
    name: overrides.name ?? 'Birdie Hunters Entry 1',
    currentPick: overrides.currentPick ?? null,
    // A one-event contest: the entry's status on its event's entry slot (#713, #2016).
    slots: [{
      contestSeasonSlotId: 'contest-slot-event-1',
      status: overrides.status ?? 'SUBMITTED',
    }],
    tiebreakerValue: null,
    picksCount: overrides.picksCount ?? 0,
    createdAt: '2026-04-15T00:00:00.000Z',
    updatedAt: '2026-04-15T00:00:00.000Z',
    lineupValue: overrides.lineupValue ?? null,
    lineups: overrides.lineups ?? [],
  };
}

/** The ids `getContestEntry` was asked for since the mocks were primed. */
const entriesReadWhole: string[] = [];

function primeMocks(opts?: {
  contestStatus?: 'DRAFT' | 'OPEN' | 'ACTIVE' | 'COMPLETED';
  entries?: ReturnType<typeof buildEntry>[];
  myTeamId?: string;
  role?: 'MEMBER' | 'COMMISSIONER';
  /** The contest event's scheduled start; far in the future unless given. */
  eventStartDate?: string;
  /** The contest event's scheduled end, as the contest read carries it; none unless given. */
  eventEndDate?: string;
  endsAt?: string;
  /** The contest's own entry cap, from its plan and any expansion; no limit unless given. */
  entriesPerContest?: number;
  /** The league plan's entries per contest; the contest's own cap unless given. */
  planEntriesPerContest?: number;
  contestType?: 'TIERED' | 'BUDGET_PICK' | 'RANDOM_DRAW' | 'PICK_EM' | 'BRACKET' | 'SQUARES' | 'SURVIVOR';
  /** The entry list's two numbers; one team entered per listed team, of 30, unless given. */
  enteredTeamCount?: number;
  leagueTeamCount?: number;
  /** The API's isFull answer: every team's drafts count, so the listed rows do not decide it; room unless given. */
  isFull?: boolean;
  /** Whether the API says entries are open; while the contest is open and its event's start is ahead unless given. */
  entriesOpen?: boolean;
  /** Why the API says the viewer cannot start an entry; unless given, none while the contest is open and has room. */
  entryRefusal?: ContestEntryRefusal | null;
  /** Whether the API says the viewer can withdraw or rename their entries; while the contest is open and the team holds one unless given. */
  canWithdraw?: boolean;
  /** Whether the API says the viewer manages the contest; as their league role says unless given. */
  canManage?: boolean;
  /** The API's offer of the entry reminder to a commissioner; none, as for a member, unless given. */
  entryReminder?: ContestDetailDto['entryReminder'];
  /** What the contest's one covered slot is called by; its event's name unless given. */
  slot?: Pick<ContestDetailDto['coveredSlots'][number], 'name' | 'slotKind' | 'weekNumber'>;
}) {
  const contestStatus = opts?.contestStatus ?? 'OPEN';
    const entries = opts?.entries ?? [];
  const myTeamId = opts?.myTeamId ?? 'squad-1';
  const myEntries = entries.filter((entry) => entry.squad.id === myTeamId);

  const contest = withCoverage({
        id: 'contest-1',
        name: 'Masters Pick 6',
        status: contestStatus,
        contestFormat: opts?.contestType === 'PICK_EM' || opts?.contestType === 'BRACKET' || opts?.contestType === 'SURVIVOR' ? 'PREDICTION' : 'ROSTER',
        contestType: opts?.contestType ?? 'TIERED',
        board: FIXTURE_BOARD[opts?.contestType ?? 'TIERED'],
        entryMethod: FIXTURE_ENTRY_METHOD[opts?.contestType ?? 'TIERED'],
        membersPick: opts?.contestType !== 'RANDOM_DRAW',
        picksPlayers: false,
        leagueId: 'league-1',
        sport: 'GOLF',
        sportUrlSegment: 'golf',
        entriesPerContest: opts?.entriesPerContest ?? null,
        // The API's answer (#3133): the cap reached by every team's entries, drafts included.
        isFull: opts?.isFull ?? false,
        entryRefusal: opts?.entryRefusal !== undefined ? opts.entryRefusal
          : contestStatus !== 'OPEN' ? 'ENTRIES_CLOSED'
            : opts?.isFull === true ? 'CONTEST_FULL' : null,
        canWithdraw: opts?.canWithdraw ?? (contestStatus === 'OPEN' && myEntries.length > 0),
        // The API's answer (#2881): an Open contest whose start is still ahead takes entries.
        entriesOpen: opts?.entriesOpen ?? (contestStatus === 'OPEN' && Date.now() < new Date(opts?.eventStartDate ?? '2099-04-09T12:40:00.000Z').getTime()),
        canManage: opts?.canManage ?? opts?.role === 'COMMISSIONER',
        isBeingSetUp: contestStatus === 'DRAFT',
        entryReminder: opts?.entryReminder ?? null,
        sportEvents: [{
          sportEventId: 'event-1',
          // The slot whose tier set the contest picks from on the event (#2044).
          tierSetSeasonSlotId: 'slot-1',
          name: 'The Masters', weekName: null,
          startDate: opts?.eventStartDate ?? '2099-04-09T12:40:00.000Z',
          endDate: opts?.eventEndDate ?? null,
          status: 'SCHEDULED',
          participantType: 'INDIVIDUAL',
          scoringFamily: 'STROKE_PLAY',
        }],
        myEntryIds: myEntries.map((entry) => entry.id),
        // The contest's first start, its event's, and its lock five minutes before (#3079), as the API answers them.
        startsAt: opts?.eventStartDate ?? '2099-04-09T12:40:00.000Z',
        locksAt: new Date(Date.parse(opts?.eventStartDate ?? '2099-04-09T12:40:00.000Z') - 5 * 60_000).toISOString(),
        ...(opts?.endsAt ? { endsAt: opts.endsAt } : {}),
  });
  getContestMock.mockResolvedValue({
    data: { contest: { ...contest, coveredSlots: contest.coveredSlots.map((slot) => ({ ...slot, ...opts?.slot })) } },
  });

  // The page reads nothing of the event's field, tiers or pricing for a lineup (#3140): the entries carry it.
  listEventFieldTeamsMock.mockResolvedValue({ data: { teams: [] } });
  listEventSlotParticipantsMock.mockResolvedValue({ data: { participants: [] } });
  listEventSlotTiersMock.mockResolvedValue({ data: { tiers: [] } });
  getEventMock.mockResolvedValue({ data: { event: { id: 'event-1', name: 'The Masters', salaryCap: null } } });

  // The list answers names alone (#4084); one entry whole is its own read, by id.
  listContestEntriesMock.mockResolvedValue({
    data: {
      entries: entries.map(({ id, name, squad, currentPick, slots }) => ({ id, name, squad, currentPick, currentSlotStatus: squad.id === myTeamId ? slots[0].status : null })),
      enteredTeamCount: opts?.enteredTeamCount ?? new Set(entries.map((entry) => entry.squad.id)).size,
      leagueTeamCount: opts?.leagueTeamCount ?? 30,
    },
  });
  entriesReadWhole.length = 0;
  getContestEntryMock.mockImplementation(({ path }: { path: { entryId: string } }) => {
    entriesReadWhole.push(path.entryId);
    const entry = entries.find((each) => each.id === path.entryId);
    return Promise.resolve(entry ? { data: { contestId: 'contest-1', entry } } : { error: { error: { code: 'CONTEST_ENTRY_NOT_FOUND', kind: 'NOT_FOUND', message: 'No such entry.' } }, status: 404 });
  });

  // #202 (A8) — the league context: the league plus the viewer's own edges in it, once. Which
  // squad is the viewer's is their `squadMembership`, not a flag on a squad row.
  getLeagueMock.mockResolvedValue({
    data: {
      league: {
        id: 'league-1',
        leagueCode: 'BIGDAWGS',
        name: 'Big Dawgs',
        isActive: true,
        iconKey: 'TROPHY',
        createdAt: '2026-04-15T00:00:00.000Z',
        planEntitlements: buildPlanEntitlements({
          caps: { ENTRIES_PER_CONTEST: opts?.planEntriesPerContest ?? opts?.entriesPerContest ?? null, SPORTS_LEAGUES_PER_YEAR: null },
        }),
      },
      membership: {
        id: 'league-membership-1',
        leagueId: 'league-1',
        userId: 'user-1',
        user: VIEWER_USER,
        role: opts?.role ?? 'MEMBER',
        status: 'ACTIVE',
        joinedAt: '2026-04-15T00:00:00.000Z',
        createdAt: '2026-04-15T00:00:00.000Z',
        updatedAt: '2026-04-15T00:00:00.000Z',
      },
      managesLeague: opts?.role === 'COMMISSIONER',
      squadMembership: {
        id: 'squad-membership-1',
        squadId: myTeamId,
        leagueId: 'league-1',
        userId: 'user-1',
        user: VIEWER_USER,
        status: 'ACTIVE',
        joinedAt: '2026-04-15T00:00:00.000Z',
        createdAt: '2026-04-15T00:00:00.000Z',
        updatedAt: '2026-04-15T00:00:00.000Z',
      },
    },
  });
}

const PICKS = [
  { pickId: 'pick-1', sportEventParticipantId: 'sep-1', sportEventId: 'event-1', participantId: 'participant-1', participantName: 'Rory McIlroy', pickedAt: '2026-04-01T00:00:00.000Z', tierNumber: null, price: null },
  { pickId: 'pick-2', sportEventParticipantId: 'sep-2', sportEventId: 'event-1', participantId: 'participant-2', participantName: 'Scottie Scheffler', pickedAt: '2026-04-01T00:00:00.000Z', tierNumber: null, price: null },
];

const MINE = buildEntry({ id: 'entry-1', squadId: 'squad-1', name: 'Birdie Hunters 1', picksCount: 2, lineups: [{ sportEventId: 'event-1', picks: PICKS, spend: null }] });
const MY_DRAFT = buildEntry({ id: 'entry-2', squadId: 'squad-1', name: 'Birdie Hunters 2', picksCount: 1, status: 'DRAFT' });
const THEIRS = buildEntry({ id: 'entry-3', squadId: 'squad-other', squadName: 'Other Team', name: 'Other Team 1', picksCount: 6 });

describe('ContestPage — a contest\'s page while entries are open', () => {
  afterEach(() => {
    enterContestMock.mockReset();
    withdrawContestEntryMock.mockReset();
    getContestMock.mockReset();
    getContestStatusMock.mockReset().mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Boom' } }, status: 500 });
    getEventMock.mockReset();
    getEventScheduleMock.mockReset();
    getGamePicksMock.mockReset();
    listContestEntriesMock.mockReset();
    listEventFieldTeamsMock.mockReset();
    listEventSlotParticipantsMock.mockReset();
    listEventSlotTiersMock.mockReset();
    getLeagueMock.mockReset();
    getSquaresBoardMock.mockReset();
    updateContestEntryMock.mockReset();
    mockLogger.warn.mockReset();
    mockLogger.child.mockClear();
  });

  it('holds a placeholder header with no tab row while the contest loads, since a contest page has no tabs', async () => {
    primeMocks();
    getContestMock.mockReturnValue(new Promise(() => {}));

    renderContestBoard();

    expect(await screen.findByTestId('contest-page-header')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByTestId('contest-page-header-tabs')).not.toBeInTheDocument();
  });

  it('names the way to play in words in the fact line, with a (?) beside it linking to How to Play on that format at its sport', async () => {
    primeMocks();

    renderContestBoard();

    expect(await screen.findByTestId('contest-board-header-meta')).toHaveTextContent('Tiered');
    expect(screen.getByTestId('contest-board-header-meta')).not.toHaveTextContent(/TIERED|STROKE_PLAY/);
    fireEvent.click(screen.getByTestId('contest-how-to-play'));
    expect(await screen.findByTestId('contest-how-to-play-link')).toHaveAttribute('href', '/how-to-play?sport=golf&format=TIERED#how-to-play-tiered');
  });

  it('has no tabs, no How to Play box, no Rename button and no "My entries only" checkbox', async () => {
    primeMocks({ entries: [MINE, THEIRS] });

    renderContestBoard();

    await screen.findByTestId('contest-board-entry-entry-1');
    expect(screen.queryByRole('navigation', { name: 'Contest pages' })).not.toBeInTheDocument();
    expect(screen.queryByText('How to play this contest')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Rename/ })).not.toBeInTheDocument();
    expect(screen.queryByText('My entries only')).not.toBeInTheDocument();
  });

  it('has no Back to league button and no trail of its own, the navigation\'s second row being the way back', async () => {
    primeMocks();

    renderContestBoard();

    await screen.findByRole('heading', { name: 'Masters Pick 6' });
    expect(screen.queryByRole('link', { name: 'Back to league' })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Contest breadcrumbs' })).not.toBeInTheDocument();
  });

  it('shows when the contest starts and ends from the events the contest read carries, reading no event', async () => {
    primeMocks({ eventStartDate: '2026-04-09T12:00:00.000Z', eventEndDate: '2026-04-12T23:00:00.000Z' });

    renderContestBoard();

    // A visitor with no saved zone sees US Eastern, named.
    expect(await screen.findByTestId('contest-board-header-meta')).toHaveTextContent('Starts Apr 9, 2026, 8:00 AM EDT');
    expect(screen.getByTestId('contest-board-header-meta')).toHaveTextContent('Ends Apr 12, 2026, 7:00 PM EDT');
    expect(getEventMock).not.toHaveBeenCalled();
  });

  it('shows the contest\'s own end once it has one, over the event\'s scheduled end', async () => {
    primeMocks({ eventStartDate: '2026-04-09T12:00:00.000Z', eventEndDate: '2026-04-12T23:00:00.000Z', endsAt: '2026-04-14T18:00:00.000Z' });

    renderContestBoard();

    expect(await screen.findByTestId('contest-board-header-meta')).toHaveTextContent('Ends Apr 14, 2026, 2:00 PM EDT');
  });

  it('lists who has entered under the header, reading none of the entries\' picks until a row is opened', async () => {
    primeMocks({ entries: [MINE, MY_DRAFT, THEIRS] });

    renderContestBoard();

    const rows = within(await screen.findByTestId('contest-board-entries')).getAllByTestId(/^contest-board-entry-entry-\d$/);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual(['contest-board-entry-entry-1', 'contest-board-entry-entry-2', 'contest-board-entry-entry-3']);
    expect(rows[0]).toHaveAttribute('data-mine', 'true');
    expect(entriesReadWhole).toEqual([]);
    // The page's frame reads the contest and the list goes by that answer, so it is asked once.
    expect(getContestMock).toHaveBeenCalledTimes(1);
  });

  it('counts down in the header to the contest\'s lock while entries are open', async () => {
    primeMocks({ entries: [] });
    // The countdown counts from when the status check answered: 2 days before the contest's lock, five minutes before its start.
    getContestStatusMock.mockResolvedValue({ data: { contestStatus: { status: 'OPEN', answeredAt: '2099-04-07T12:35:00.000Z', checkAgainAt: null } } });

    renderContestBoard();

    await waitFor(() => expect(screen.getByTestId('contest-board-header-meta')).toHaveTextContent(/Entries close in (2d 0h|1d 23h)/));
  });

  it('keeps its entry button when the lock has passed by the clock but the API still says entries are open, and only stops counting down', async () => {
    primeMocks({ entries: [] });
    getContestStatusMock.mockResolvedValue({ data: { contestStatus: { status: 'OPEN', answeredAt: '2099-04-10T12:35:00.000Z', checkAgainAt: null } } });

    renderContestBoard();

    expect(await screen.findByTestId('contest-board-create-entry')).toBeInTheDocument();
    await waitFor(() => expect(getContestStatusMock).toHaveBeenCalled());
    expect(screen.queryByText(/Entries close in/)).not.toBeInTheDocument();
  });

  it('counts down to nothing when the API says entries are closed, though the lock is still ahead', async () => {
    primeMocks({ entries: [], entriesOpen: false });
    getContestStatusMock.mockResolvedValue({ data: { contestStatus: { status: 'OPEN', answeredAt: '2099-04-07T12:35:00.000Z', checkAgainAt: null } } });

    renderContestBoard();

    await waitFor(() => expect(getContestStatusMock).toHaveBeenCalled());
    expect(await screen.findByText('No entries yet')).toBeInTheDocument();
    expect(screen.queryByText(/Entries close in/)).not.toBeInTheDocument();
  });

  it('shows a squares contest\'s board as its entry list, with no Entries section below it, since every entry is on the board by its boxes', async () => {
    primeMocks({ contestType: 'SQUARES', entries: [MINE, THEIRS] });
    getSquaresBoardMock.mockResolvedValue({ data: squaresBoardFixture() });

    renderContestBoard();

    expect(await screen.findByTestId('squares-grid')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-board-entries-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-board-entries')).not.toBeInTheDocument();
  });

  it('shades the viewer\'s own squares entry a link names (?entry=) on the board and scrolls to it', async () => {
    const scrolled: Element[] = [];
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function scrollIntoView(this: Element) {
      scrolled.push(this);
    });
    primeMocks({ contestType: 'SQUARES', entries: [MINE, THEIRS] });
    getSquaresBoardMock.mockResolvedValue({ data: squaresBoardFixture() });

    renderContestBoard('?entry=entry-1');

    const grid = await screen.findByTestId('squares-grid');
    await waitFor(() => expect(screen.getByTestId('squares-box-0-0')).toHaveAttribute('data-linked', 'true'));
    expect(scrolled).toEqual([grid]);
    scroll.mockRestore();
  });

  it('shades nothing for another team\'s squares entry a link names before lock', async () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => undefined);
    primeMocks({ contestType: 'SQUARES', entries: [MINE, buildEntry({ id: 'entry-2', squadId: 'squad-other', squadName: 'Other Team', name: 'Other Team 1' })] });
    getSquaresBoardMock.mockResolvedValue({ data: squaresBoardFixture() });

    renderContestBoard('?entry=entry-2');

    await screen.findByTestId('squares-grid');
    await screen.findByTestId('squares-box-1-1');
    expect(screen.getByTestId('squares-box-1-1')).not.toHaveAttribute('data-linked');
    expect(scroll).not.toHaveBeenCalled();
    scroll.mockRestore();
  });

  it('opens another team\'s squares entry a commissioner\'s link names, shading its boxes and claiming for it until they choose another', async () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => undefined);
    primeMocks({ role: 'COMMISSIONER', contestType: 'SQUARES', entries: [MINE, buildEntry({ id: 'entry-2', squadId: 'squad-other', squadName: 'Other Team', name: 'Other Team 1' })] });
    getSquaresBoardMock.mockResolvedValue({ data: squaresBoardFixture() });

    renderContestBoard('?entry=entry-2');

    expect(await screen.findByTestId('squares-claim-for')).toHaveValue('entry-2');
    await waitFor(() => expect(screen.getByTestId('squares-box-1-1')).toHaveAttribute('data-linked', 'true'));
    scroll.mockRestore();
  });

  it('asks the viewer to join the draw, not make picks, on an open sweepstakes, on its empty board and at its head', async () => {
    primeMocks({ entries: [], contestType: 'RANDOM_DRAW' });

    renderContestBoard();

    const empty = within(await screen.findByTestId('contest-board-no-entries'));
    expect(await empty.findByRole('button', { name: 'Join the draw' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make your picks' })).not.toBeInTheDocument();
    expect(await screen.findByTestId('contest-board-create-entry')).toHaveTextContent('Join the draw');
  });

  it('heads the page with Make your picks when the viewer has no entry, and Create another entry once they have one', async () => {
    primeMocks({ entries: [THEIRS] });
    const { unmount } = renderContestBoard();
    expect(await screen.findByTestId('contest-board-create-entry')).toHaveTextContent('Make your picks');
    unmount();

    primeMocks({ entries: [MINE] });
    renderContestBoard();
    await screen.findByTestId('contest-board-entry-entry-1');
    expect(screen.getByTestId('contest-board-create-entry')).toHaveTextContent('Create another entry');
  });

  it('starts a new entry and opens its pick screen straight away, reading the contest again for its counts', async () => {
    primeMocks({ entries: [] });
    enterContestMock.mockResolvedValue({ data: { entry: buildEntry({ id: 'entry-9' }) } });

    renderContestBoard();

    const start = await screen.findByTestId('contest-board-create-entry');
    const readsBefore = getContestMock.mock.calls.length;
    fireEvent.click(start);

    expect(await screen.findByTestId('contest-entry-page')).toBeInTheDocument();
    expect(enterContestMock).toHaveBeenCalledWith(expect.objectContaining({ path: { contestId: 'contest-1' } }));
    await waitFor(() => expect(getContestMock).toHaveBeenCalledTimes(readsBefore + 1));
  });

  it('shows why a new entry was refused and stays on the page', async () => {
    primeMocks({ entries: [] });
    enterContestMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_ENTRY_LIMIT_REACHED', kind: 'CONFLICT', message: 'Your team already has the most entries allowed.' } },
      status: 409,
    });

    renderContestBoard();

    fireEvent.click(await screen.findByTestId('contest-board-create-entry'));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toContain('You already have the most entries this contest allows.'));
    expect(screen.queryByTestId('contest-entry-page')).not.toBeInTheDocument();
  });

  it('offers no new entry and no ✎ on an OPEN contest once its event\'s scheduled start has passed', async () => {
    primeMocks({
      eventStartDate: new Date(Date.now() - 60 * 60_000).toISOString(),
      eventEndDate: new Date(Date.now() + 3 * 24 * 60 * 60_000).toISOString(),
      entries: [MINE],
      // The API says no one can enter or change picks once its entries have closed.
      entryRefusal: 'ENTRIES_CLOSED',
      canWithdraw: false,
    });

    renderContestBoard();

    expect(await screen.findByTestId('contest-board-entry-entry-1')).toHaveAttribute('data-mine', 'true');
    expect(screen.queryByTestId('contest-board-create-entry')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-board-edit-entry-entry-1')).not.toBeInTheDocument();
  });

  it('shows a commissioner a contest being set up with its Set up chip, a one-line note, Manage contest and no entry list or count', async () => {
    primeMocks({ contestStatus: 'DRAFT', role: 'COMMISSIONER' });

    renderContestBoard();

    expect(await screen.findByTestId('contest-draft-note')).toHaveTextContent(/^Only commissioners can see this contest\.$/);
    expect(within(screen.getByTestId('contest-board-header')).getByText('Set up')).toBeInTheDocument();
    expect(await screen.findByTestId('contest-board-manage')).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/contest-1');
    expect(screen.queryByTestId('contest-board-create-entry')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-board-entries-section')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-board-header-meta')).not.toHaveTextContent(/entered/);
  });

  it('offers no ✎ on the viewer\'s own entry of an open contest when the API says it can no longer be withdrawn or renamed', async () => {
    // The contest still reads Open and its start is ahead, but the API has closed its entries.
    primeMocks({ entries: [MINE, THEIRS], canWithdraw: false });

    renderContestBoard();

    const mine = await screen.findByTestId('contest-board-entry-entry-1');
    // Which entries are the viewer's comes from the contest answer (`myEntryIds`).
    await waitFor(() => expect(mine).toHaveAttribute('data-mine', 'true'));
    expect(screen.queryByTestId('contest-board-edit-entry-entry-1')).not.toBeInTheDocument();
  });

  it('offers Manage contest on a contest being set up to whoever the API says manages it, whatever their league role reads, and neither it nor the Set up note once it is open', async () => {
    primeMocks({ contestStatus: 'OPEN', role: 'COMMISSIONER' });
    const { unmount } = renderContestBoard();
    expect(await screen.findByText(/have entered/)).toBeInTheDocument();
    expect(screen.queryByTestId('contest-board-manage')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-draft-note')).not.toBeInTheDocument();
    unmount();

    // A commissioner by league role whom the API says does not manage this contest is offered nothing.
    primeMocks({ contestStatus: 'DRAFT', role: 'COMMISSIONER', canManage: false });
    const view = renderContestBoard();
    expect(await screen.findByTestId('contest-draft-note')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-board-manage')).not.toBeInTheDocument();
    view.unmount();

    // A root admin manages every league's contests without a commissioner's membership.
    primeMocks({ contestStatus: 'DRAFT', role: 'MEMBER', canManage: true });
    renderContestBoard();
    expect(await screen.findByTestId('contest-board-manage')).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/contest-1');
  });

  it('tells a commissioner a squares board appears once the contest opens', async () => {
    primeMocks({ contestStatus: 'DRAFT', role: 'COMMISSIONER', contestType: 'SQUARES' });

    renderContestBoard();

    expect(await screen.findByTestId('contest-board-squares-pending-note')).toHaveTextContent('The board appears when the contest opens.');
  });

  describe('withdrawing an entry', () => {
    it('offers Withdraw on the viewer\'s own squares entry beside the board when the API says they can withdraw, and on no other team\'s', async () => {
      primeMocks({ contestType: 'SQUARES', entries: [MINE, THEIRS], canWithdraw: true });
      getSquaresBoardMock.mockResolvedValue({ data: squaresBoardFixture() });
      withdrawContestEntryMock.mockResolvedValue({ data: { contestId: 'contest-1', deleted: true } });

      renderContestBoard();

      expect(await screen.findByTestId('squares-grid')).toBeInTheDocument();
      fireEvent.click(await screen.findByTestId('contest-board-withdraw-entry-entry-1'));
      expect(screen.queryByTestId('contest-board-withdraw-entry-entry-3')).not.toBeInTheDocument();
      fireEvent.click(await screen.findByTestId('contest-board-withdraw-entry-entry-1-confirm'));

      await waitFor(() => expect(withdrawContestEntryMock).toHaveBeenCalledWith(expect.objectContaining({ path: { contestId: 'contest-1', entryId: 'entry-1' } })));
      // The board states which entry is claimed for, so it is read again without the one withdrawn.
      await waitFor(() => expect(getSquaresBoardMock).toHaveBeenCalledTimes(2));
    });

    it('names each entry in Withdraw on a squares contest the team has two entries in, so the two are told apart', async () => {
      primeMocks({ contestType: 'SQUARES', entries: [MINE, MY_DRAFT], canWithdraw: true });
      getSquaresBoardMock.mockResolvedValue({ data: squaresBoardFixture() });

      renderContestBoard();

      await userEvent.click(await screen.findByRole('button', { name: /^More actions/ }));
      expect(await screen.findByRole('menuitem', { name: 'Withdraw Birdie Hunters 1' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: 'Withdraw Birdie Hunters 2' })).toBeInTheDocument();
    });

    it('offers no Withdraw on a squares entry once the API says the team can no longer withdraw', async () => {
      primeMocks({ contestType: 'SQUARES', entries: [MINE], canWithdraw: false });
      getSquaresBoardMock.mockResolvedValue({ data: squaresBoardFixture() });

      renderContestBoard();

      expect(await screen.findByTestId('squares-grid')).toBeInTheDocument();
      expect(screen.queryByTestId('contest-board-withdraw-entry-entry-1')).not.toBeInTheDocument();
    });

  });

  // #947 — the league's plan caps how many entries a contest takes, every squad's drafts included.
  describe('a contest at its entry limit', () => {
    it('tells a team at its own entry limit that its entries are used and offers no new entry, though the contest has room, as the API says why it cannot enter', async () => {
      primeMocks({ entries: [MINE], entriesPerContest: 50, entryRefusal: 'TEAM_ENTRIES_USED' });

      renderContestBoard();

      await screen.findByTestId('contest-board-entry-entry-1');
      expect(screen.getByTestId('contest-board-entries-used')).toHaveTextContent(/^Your team has used all its entries in this contest\.$/);
      expect(within(screen.getByTestId('contest-board-header-meta')).getByText(/^1 of 50 entered$/)).toBeInTheDocument();
      expect(screen.queryByTestId('contest-board-create-entry')).not.toBeInTheDocument();
      expect(screen.queryByTestId('contest-board-full')).not.toBeInTheDocument();
    });

    it('counts the entries it lists against the limit, and offers a new entry while there is room', async () => {
      primeMocks({ entries: [THEIRS], entriesPerContest: 2 });

      renderContestBoard();

      expect(await screen.findByTestId('contest-board-create-entry')).toBeInTheDocument();
      expect(within(screen.getByTestId('contest-board-header-meta')).getByText(/^1 of 2 entered$/)).toBeInTheDocument();
      expect(screen.queryByTestId('contest-board-entries-used')).not.toBeInTheDocument();
      expect(screen.queryByTestId('contest-board-full')).not.toBeInTheDocument();
    });

    it('tells a member the contest is full in place of the button, with no way to expand it', async () => {
      // One entry is listed; the other team's draft fills the contest without being shown.
      primeMocks({ entries: [THEIRS], entriesPerContest: 2, isFull: true });

      renderContestBoard();

      expect(await screen.findByTestId('contest-board-full')).toHaveTextContent(/^This contest is full · it takes 2 entries$/);
      expect(within(screen.getByTestId('contest-board-header-meta')).getByText(/^1 of 2 entered$/)).toBeInTheDocument();
      expect(screen.queryByTestId('contest-board-create-entry')).not.toBeInTheDocument();
      expect(screen.queryByTestId('contest-board-full-expand-link')).not.toBeInTheDocument();
    });

    it('links a commissioner to expanding the full contest on its Commissioner tools page', async () => {
      primeMocks({ entries: [THEIRS], entriesPerContest: 2, isFull: true, role: 'COMMISSIONER' });

      renderContestBoard();

      await waitFor(() => expect(screen.getByTestId('contest-board-full')).toHaveTextContent('This contest is full · it takes 2 entriesExpand contest'));
      expect(screen.getByTestId('contest-board-full-expand-link')).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/contest-1');
    });

    it('counts against the contest\'s own cap once it was expanded past its plan\'s', async () => {
      primeMocks({ entries: [THEIRS], entriesPerContest: 50, planEntriesPerContest: 2 });

      renderContestBoard();

      expect(await screen.findByTestId('contest-board-create-entry')).toBeInTheDocument();
      expect(within(screen.getByTestId('contest-board-header-meta')).getByText(/^1 of 50 entered$/)).toBeInTheDocument();
    });

    it('shows no limit on an unlimited plan', async () => {
      primeMocks({ entries: [THEIRS] });

      renderContestBoard();

      expect(await screen.findByTestId('contest-board-create-entry')).toBeInTheDocument();
      expect(within(screen.getByTestId('contest-board-header-meta')).getByText(/^1 entered$/)).toBeInTheDocument();
    });
  });

  // How many of the league's teams are in: both numbers are the entry list's own answer.
  describe('how many members have entered', () => {
    it.each(['TIERED', 'SQUARES'] as const)('says in the header of a %s contest how many of the league\'s teams have entered, as the entry list answers it and not by counting rows', async (contestType) => {
      getSquaresBoardMock.mockResolvedValue({ data: squaresBoardFixture() });
      primeMocks({ contestType, entries: [MINE, THEIRS], enteredTeamCount: 8, leagueTeamCount: 30 });

      renderContestBoard();

      expect(within(await screen.findByTestId('contest-board-header-meta')).getByText('8 of 30 teams have entered')).toBeInTheDocument();
    });

    it('leaves it out once the contest takes no more entries', async () => {
      primeMocks({ entries: [MINE], eventStartDate: '2020-04-09T12:40:00.000Z' });

      renderContestBoard();

      expect(within(await screen.findByTestId('contest-board-header-meta')).getByText(/^1 entered$/)).toBeInTheDocument();
      expect(screen.queryByText(/have entered/)).not.toBeInTheDocument();
    });

    it('gives neither number while the entry list cannot be read, rather than a zero', async () => {
      primeMocks({ entries: [MINE] });
      listContestEntriesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Boom' } }, status: 500 });

      renderContestBoard();

      expect(await screen.findByText("We couldn't load the current contest entries.")).toBeInTheDocument();
      expect(screen.queryByText(/entered/)).not.toBeInTheDocument();
    });
  });

  // A commissioner's reminder to the teams not entered (4109), offered by the contest read alone.
  describe('Send reminder', () => {
    const allowed = { block: null, availableAgainAt: null, unlockedBy: null };

    it('asks first, sends one reminder on confirm, says how many people it went to, and reads the contest again', async () => {
      primeMocks({ entries: [THEIRS], role: 'COMMISSIONER', entryReminder: allowed });
      sendContestEntryReminderMock.mockResolvedValue({ data: { id: 'send-1', consequence: { peopleCount: 22 } } });
      renderContestBoard();

      fireEvent.click(await screen.findByTestId('contest-board-send-reminder'));
      expect(await screen.findByTestId('contest-board-send-reminder-dialog')).toHaveTextContent('email everyone whose team hasn’t entered yet, once');
      expect(sendContestEntryReminderMock).not.toHaveBeenCalled();
      const readsBefore = getContestMock.mock.calls.length;
      fireEvent.click(screen.getByTestId('contest-board-send-reminder-confirm'));

      expect(await screen.findByText('Reminder on its way to 22 people.')).toBeInTheDocument();
      expect(sendContestEntryReminderMock).toHaveBeenCalledTimes(1);
      expect(sendContestEntryReminderMock.mock.calls[0]?.[0]).toMatchObject({ path: { id: 'league-1', contestId: 'contest-1' } });
      await waitFor(() => expect(getContestMock.mock.calls.length).toBeGreaterThan(readsBefore));
      expect(screen.queryByTestId('contest-board-send-reminder-dialog')).not.toBeInTheDocument();
    });

    it('keeps the dialog open with why when the API refuses, such as when nobody is left to remind', async () => {
      primeMocks({ entries: [THEIRS], role: 'COMMISSIONER', entryReminder: allowed });
      sendContestEntryReminderMock.mockResolvedValue({ error: { error: { code: 'CONTEST_ENTRY_REMINDER_NOBODY_LEFT', kind: 'CONFLICT', message: 'Nobody is left to remind' } }, status: 409 });
      renderContestBoard();

      fireEvent.click(await screen.findByTestId('contest-board-send-reminder'));
      fireEvent.click(await screen.findByTestId('contest-board-send-reminder-confirm'));

      expect(await screen.findByText('There’s nobody left to remind, so nothing was sent.')).toBeInTheDocument();
      expect(screen.getByTestId('contest-board-send-reminder-dialog')).toBeInTheDocument();
    });

    it('is held just after one was sent, with when the next may go as the API says it', async () => {
      primeMocks({ entries: [THEIRS], role: 'COMMISSIONER', entryReminder: { block: 'SENT_RECENTLY', availableAgainAt: '2099-04-02T16:00:00.000Z', unlockedBy: null } });
      renderContestBoard();

      const button = await screen.findByTestId('contest-board-send-reminder');
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription(/^Reminder sent\. You can send another from Apr 2, 2099/);
    });

    it('is held on a plan without entry reminders, with the API’s reason and the plan note beside it', async () => {
      primeMocks({ entries: [THEIRS], role: 'COMMISSIONER', entryReminder: { block: 'NOT_IN_PLAN', availableAgainAt: null, unlockedBy: 'PRO' } });
      renderContestBoard();

      const button = await screen.findByTestId('contest-board-send-reminder');
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription('Your league’s plan doesn’t include entry reminders.');
      await waitFor(() => expect(screen.getByTestId('contest-board-send-reminder-plan')).toHaveTextContent(/^Included with Pro\..*See plans/));
    });

    it('is not shown to a member, or to a commissioner once entries are closed, whom the contest read answers no reminder', async () => {
      primeMocks({ entries: [THEIRS], role: 'COMMISSIONER', entriesOpen: false, entryReminder: null });
      const { unmount } = renderContestBoard();
      await screen.findByTestId('contest-board-entry-entry-3');
      expect(screen.queryByTestId('contest-board-send-reminder')).not.toBeInTheDocument();
      unmount();

      primeMocks({ entries: [THEIRS] });
      renderContestBoard();
      expect(await screen.findByText(/have entered/)).toBeInTheDocument();
      expect(screen.queryByTestId('contest-board-send-reminder')).not.toBeInTheDocument();
    });
  });

  // A squares contest: its board reads no entry list of its own, so only the page itself can read the entries again.
  it('reads its entries again when the contest it is open on changes status, and not for a change that leaves the status', async () => {
    primeMocks({ contestStatus: 'DRAFT', role: 'COMMISSIONER', contestType: 'SQUARES' });
    getSquaresBoardMock.mockResolvedValue({ data: squaresBoardFixture() });
    const changedAt = (status: 'DRAFT' | 'OPEN', answeredAt: string) => ({ data: { contestStatus: { status, answeredAt, checkAgainAt: null, updatedAt: answeredAt, locksAt: null, startsAt: null, drawnAt: null } } });
    getContestStatusMock.mockResolvedValue(changedAt('DRAFT', '2099-04-07T12:35:00.000Z'));
    renderContestBoard();
    await screen.findByTestId('contest-draft-note');
    await waitFor(() => expect(getContestMock.mock.calls.length).toBeGreaterThan(1));
    expect(listContestEntriesMock).toHaveBeenCalledTimes(1);

    primeMocks({ contestStatus: 'OPEN', role: 'COMMISSIONER', contestType: 'SQUARES', entries: [THEIRS] });
    getSquaresBoardMock.mockResolvedValue({ data: squaresBoardFixture() });
    getContestStatusMock.mockResolvedValue(changedAt('OPEN', '2099-04-07T12:40:00.000Z'));
    window.dispatchEvent(new Event('visibilitychange'));

    expect(await screen.findByTestId('squares-grid')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('contest-board-header-meta')).toHaveTextContent('1 entered'));
    expect(screen.queryByTestId('contest-draft-note')).not.toBeInTheDocument();
  });

  it('shows an entries error, not an empty list, when the entries cannot be read', async () => {
    primeMocks();
    listContestEntriesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Boom' } }, status: 500 });

    renderContestBoard();

    expect(await screen.findByText("We couldn't load the current contest entries.")).toBeInTheDocument();
    expect(screen.queryByText('Nobody has entered yet.')).not.toBeInTheDocument();
  });
});
