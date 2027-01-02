import { coverageOfEvents, entrySlotIdOf } from './test/covered-slots';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { DataMemoryRouter } from '@/test/data-memory-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ApiMockAnswer, bindApiMocks } from '@/test/msw-api';
import { PicksSubmitRefusal, Sport } from '@poolmaster/contract';
import { sportPlay } from '@/test/sport-play';
import { ContestEntryPage } from './contest-entry-page';
import { ContestEntryLeagueRedirect } from './contest-entry-league-redirect';
import { dismissAllToasts, getShownToasts } from '@/lib/toast-store';
import { getContestQueryKey, getSelectionStateQueryKey } from '@/lib/api';

type SelectionGroup = {
  groupId: string;
  groupName: string;
  groupNumber: number;
  picksFromGroup: number;
  selectedParticipantIds: string[];
  participants: Array<{
    sportEventParticipantId: string;
    participantId: string;
    participantName: string;
    status: string;
    price: number | null;
    ranking: number | null;
    orderIndex: number;
    isAvailable: boolean;
    pickRefusal: null;
    isSelected: boolean;
  }>;
};

const {
  getContestMock,
  getSelectionStateMock,
  getEventMock,
  getLeagueMock,
  getContestEntryMock,
  mockLogger,
  submitContestEntryMock,
  selectContestPickMock,
  unselectContestPickMock,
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
    getContestMock: vi.fn(),
    getSelectionStateMock: vi.fn<ApiMockAnswer>(),
    getEventMock: vi.fn(),
    getLeagueMock: vi.fn(),
    getContestEntryMock: vi.fn(),
    mockLogger: logger,
    submitContestEntryMock: vi.fn(),
    selectContestPickMock: vi.fn(),
    unselectContestPickMock: vi.fn(),
    updateContestEntryMock: vi.fn(),
  };
});

bindApiMocks({
  getContest: getContestMock,
  getSelectionState: getSelectionStateMock,
  getEvent: getEventMock,
  getLeague: getLeagueMock,
  getContestEntry: getContestEntryMock,
  submitContestEntry: submitContestEntryMock,
  selectContestPick: selectContestPickMock,
  unselectContestPick: unselectContestPickMock,
  updateContestEntry: updateContestEntryMock,
});

// #202 — the league-context hook reads `isRootAdmin` from the cached session user, so this
// page now touches auth. In the app it always renders inside `AuthProvider`; this test renders
// the page bare, so the hook is given a session directly.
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

/** Taps the status icon beside the entry's name and answers the callout it opens. */
async function openStatusCallout() {
  fireEvent.click(await screen.findByTestId('contest-entry-status'));
  return screen.getByTestId('contest-entry-status-callout');
}

function renderContestEntryPage() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  const view = render(
    <QueryClientProvider client={queryClient}>
      <DataMemoryRouter
        initialEntries={['/league/BIGDAWGS/contests/contest-1/entries/entry-1']}
      >
        <Routes>
          <Route element={<ContestEntryPage />} path="/league/:leagueCode/contests/:contestId/entries/:entryId" />
          <Route
            element={<div data-testid="contest-page" />}
            path="/league/:leagueCode/contests/:contestId"
          />
          <Route element={<div data-testid="league-page" />} path="/league/:leagueCode" />
          <Route element={<div data-testid="team-page" />} path="/league/:leagueCode/team" />
        </Routes>
      </DataMemoryRouter>
    </QueryClientProvider>,
  );

  return {
    ...view,
    queryClient,
  };
}

/** Opens every tier still folded (a budget lineup has none). */
function openTiers() {
  for (const toggle of screen.queryAllByRole('button', { expanded: false })) {
    if (toggle.getAttribute('data-testid')?.startsWith('contest-entry-group-')) fireEvent.click(toggle);
  }
}

/** Finds an element of the lineup, opening every tier as it is drawn. */
function inOpenTiers(testId: string) {
  return waitFor(() => { openTiers(); return screen.getByTestId(testId); });
}

/** Finds words in the lineup, opening every tier as it is drawn. */
function textInOpenTiers(text: string) {
  return waitFor(() => { openTiers(); return screen.getByText(text); });
}

/** Far enough ahead that "has not started" holds whatever day the suite runs. */
const FUTURE_START = '2099-04-09T12:40:00.000Z';

/** One event of the contest, as the contest read names it (#713). */
function contestEventFixture(overrides: Record<string, unknown> = {}) {
  return {
    sportEventId: 'event-1',
    name: 'The Masters',
    startDate: FUTURE_START,
    status: 'SCHEDULED',
    ...overrides,
  };
}

/** The contest read: a one-event golf contest unless `overrides` says otherwise. */
function contestFixture(overrides: Record<string, unknown> = {}) {
  const sport = (overrides['sport'] ?? Sport.GOLF) as Sport;
  const sportEvents = (overrides['sportEvents'] ?? [contestEventFixture()]) as Record<string, unknown>[];
  // Each event carries its league's play, as the contest read does.
  const events = sportEvents.map((event) => ({ ...sportPlay(sport), ...event }) as Parameters<typeof coverageOfEvents>[0]['sportEvents'][number]);
  return {
    ...coverageOfEvents({ sportEvents: events }),
    // The contest's computed start (#2015): its first event's, as the API answers for an event with no scheduled games.
    startsAt: events.at(0)?.startDate ?? null,
    id: 'contest-1',
    leagueId: 'league-1',
    sport,
    name: 'Bohler Masters Tiered',
    // A tiered contest's, as the API answers for its contest type.
    membersPick: true,
    status: 'OPEN',
    contestType: 'TIERED',
    entryMethod: 'LINEUP',
    myEntryIds: ['entry-1'],
    // The API's answer (#2881): an Open, undrawn contest whose start is still ahead takes entries.
    entriesOpen: (overrides['status'] ?? 'OPEN') === 'OPEN' && !overrides['drawnAt'] && Date.now() < new Date(String(events.at(0)?.startDate)).getTime(),
    ...overrides,
    sportEvents: events,
  };
}

/** A listed entry's status in each contest event: a draft in the one event unless told otherwise. */
/** The entry's row on the event's entry slot (#2016). */
function entryEvents(status: 'DRAFT' | 'SUBMITTED' = 'DRAFT', sportEventId = 'event-1') {
  return [{ contestSeasonSlotId: entrySlotIdOf(sportEventId), status, editRefusal: null }];
}

function primeCommonMocks(overrides?: {
  contestStatus?: 'OPEN' | 'ACTIVE' | 'COMPLETED';
  /** The contest event's scheduled start; in the future unless given. */
  eventStartDate?: string;
}) {
  getContestMock.mockResolvedValue({
    data: {
      contest: contestFixture({
        status: overrides?.contestStatus ?? 'OPEN',
        sportEvents: [contestEventFixture(overrides?.eventStartDate ? { startDate: overrides.eventStartDate } : {})],
      }),
    },
  });

  // #202 — `getLeague` returns the league CONTEXT now, the same shape as `getLeagueByCode`.
  // This page reads it for the league code its back link needs.
  getLeagueMock.mockResolvedValue({
    data: {
      league: {
        id: 'league-1',
        leagueCode: 'BIGDAWGS',
        name: 'Big Dawgs',
        isActive: true,
        iconKey: 'TROPHY',
        createdAt: '2026-04-15T00:00:00.000Z',
      },
      membership: null,
      squadMembership: null,
    },
  });

  getContestEntryMock.mockResolvedValue({
    data: {
      contestId: 'contest-1',
      entry: {
        id: 'entry-1',
        contestId: 'contest-1',
        squad: { id: 'squad-1', name: 'Birdie Hunters' },
        name: 'Birdie Hunters Entry 1',
        slots: entryEvents('DRAFT'),
        shownSlotId: entrySlotIdOf('event-1'),
        tiebreakerValue: 271,
        createdAt: '2026-04-15T00:00:00.000Z',
        updatedAt: '2026-04-16T00:00:00.000Z',
      },
    },
  });
}

function buildSelectionState(selectionGroups: SelectionGroup[]) {
  const totalPicks = selectionGroups.reduce((sum, group) => sum + group.picksFromGroup, 0);
  const selectedPicks = selectionGroups.reduce(
    (sum, group) => sum + group.selectedParticipantIds.length,
    0,
  );

  return {
    contestId: 'contest-1',
    contestName: 'Bohler Masters Tiered',
    sportEventId: 'event-1',
    acceptsPicks: true,
    askedEntryHidden: false,
    contestType: 'TIERED',
    rosterSize: totalPicks,
    status: 'LIVE',
    myEntryId: 'entry-1',
    entries: [
      { id: 'entry-1', userId: 'user-1', name: 'Birdie Hunters Entry 1', status: 'DRAFT' },
    ],
    selectedEntryId: 'entry-1',
    selectedEntryName: 'Birdie Hunters Entry 1',
    tiebreakerValue: null,
    tiebreaker: { kind: 'WINNING_SCORE_TO_PAR', min: -30, max: 10 },
    selectionGroups,
    pickHistories: [],
    submitRefusal: selectedPicks < totalPicks ? PicksSubmitRefusal.PICKS_INCOMPLETE : null,
    isComplete: selectedPicks >= totalPicks,
  };
}

function buildGolfParticipant(id: string, name: string, orderIndex: number, isSelected: boolean) {
  return {
    sportEventParticipantId: id,
    participantId: `participant-${id}`,
    participantName: name,
    status: 'ACTIVE',
    price: null,
    ranking: orderIndex,
    seedNumber: null,
    orderIndex,
    isAvailable: true,
    pickRefusal: null,
    isSelected,
  };
}

type PickPath = { path: { contestId: string; entryId: string; sportEventParticipantId: string } };

/** The path of a pick change on entry-1 of contest-1 (#1259). */
function pickPath(sportEventParticipantId: string): PickPath {
  return { path: { contestId: 'contest-1', entryId: 'entry-1', sportEventParticipantId } };
}

/**
 * The server's answer to one pick change (#1259): only entry-1's picks after it, oldest first,
 * its status in the event and its lineup summary, never the whole room.
 */
function pickAnswer(
  pickedIds: string[],
  overrides: { entryStatus?: 'DRAFT' | 'SUBMITTED'; lineupSummary?: Record<string, unknown> | null; submitRefusal?: PicksSubmitRefusal | null } = {},
) {
  return {
    data: {
      contestId: 'contest-1',
      entryId: 'entry-1',
      sportEventId: 'event-1',
      entryStatus: overrides.entryStatus ?? 'DRAFT',
      picks: pickedIds.map((id, index) => ({
        pickNumber: index + 1,
        round: index + 1,
        pickInRound: 1,
        entryId: 'entry-1',
        entryName: 'Birdie Hunters Entry 1',
        participantId: id,
        participantName: id,
        autoPicked: false,
        pickedAt: `2026-04-15T1${index}:00:00.000Z`,
      })),
      submitRefusal: overrides.submitRefusal ?? null,
      lineupSummary: overrides.lineupSummary ?? null,
    },
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });

  return { promise, resolve, reject };
}

describe('ContestEntryPage', () => {
  afterEach(() => {
    dismissAllToasts();
    getContestMock.mockReset();
    getSelectionStateMock.mockReset();
    getEventMock.mockReset();
    getLeagueMock.mockReset();
    getContestEntryMock.mockReset();
    submitContestEntryMock.mockReset();
    selectContestPickMock.mockReset();
    unselectContestPickMock.mockReset();
    updateContestEntryMock.mockReset();
    mockLogger.debug.mockReset();
    mockLogger.info.mockReset();
    mockLogger.warn.mockReset();
    mockLogger.error.mockReset();
  });

  // pool-master-08k — guided entry selection advances through tiers and submits the completed lineup.
  it('draws every tier folded behind its name and progress, opens one on its press, saves each pick on its press, and submits the completed entry with its name and tiebreaker in one request', async () => {
    primeCommonMocks();
    const selectedParticipantIdsByTier = new Map<string, string[]>([
      ['tier-1', []],
      ['tier-2', []],
    ]);
    getSelectionStateMock.mockImplementation(() => Promise.resolve({
      data: {
        contestId: 'contest-1',
        contestName: 'Bohler Masters Tiered',
        sportEventId: 'event-1',
        acceptsPicks: true,
        contestType: 'TIERED',
        rosterSize: 2,
        status: 'LIVE',
        myEntryId: 'entry-1',
        entries: [
          { id: 'entry-1', userId: 'user-1', name: 'Birdie Hunters Entry 1', status: 'DRAFT' },
        ],
        selectedEntryId: 'entry-1',
        selectedEntryName: 'Birdie Hunters Entry 1',
        tiebreakerValue: null,
        tiebreaker: { kind: 'WINNING_SCORE_TO_PAR', min: -30, max: 10 },
        selectionGroups: [
          {
            groupId: 'tier-1',
            groupName: 'Tier 1',
            groupNumber: 1,
            picksFromGroup: 1,
            selectedParticipantIds: selectedParticipantIdsByTier.get('tier-1') ?? [],
            participants: [
              {
                sportEventParticipantId: 'sep-1',
                participantId: 'participant-1',
                participantName: 'Scottie Scheffler',
                status: 'ACTIVE',
                price: null,
                ranking: 1,
                seedNumber: null,
                orderIndex: 1,
                isAvailable: true,
                pickRefusal: null,
                isSelected: selectedParticipantIdsByTier.get('tier-1')?.includes('sep-1') ?? false,
              },
            ],
          },
          {
            groupId: 'tier-2',
            groupName: 'Tier 2',
            groupNumber: 2,
            picksFromGroup: 1,
            selectedParticipantIds: selectedParticipantIdsByTier.get('tier-2') ?? [],
            participants: [
              {
                sportEventParticipantId: 'sep-2',
                participantId: 'participant-2',
                participantName: 'Rory McIlroy',
                status: 'ACTIVE',
                price: null,
                ranking: 2,
                seedNumber: null,
                orderIndex: 2,
                isAvailable: true,
                pickRefusal: null,
                isSelected: selectedParticipantIdsByTier.get('tier-2')?.includes('sep-2') ?? false,
              },
            ],
          },
        ],
        pickHistories: [],
        submitRefusal: Array.from(selectedParticipantIdsByTier.values()).every((ids) => ids.length > 0) ? null : PicksSubmitRefusal.PICKS_INCOMPLETE,
        isComplete: Array.from(selectedParticipantIdsByTier.values()).every((ids) => ids.length > 0),
      },
    }));
    updateContestEntryMock.mockResolvedValue({
      data: {
        contestId: 'contest-1',
        entry: {
          id: 'entry-1',
          contestId: 'contest-1',
          squad: { id: 'squad-1', name: 'Birdie Hunters' },
          name: 'Sunday Charge',
          slots: entryEvents('DRAFT'),
          shownSlotId: entrySlotIdOf('event-1'),
          tiebreakerValue: -12,
          createdAt: '2026-04-15T00:00:00.000Z',
          updatedAt: '2026-04-16T00:00:00.000Z',
        },
      },
    });
    selectContestPickMock.mockImplementation(({ path }: PickPath) => {
      if (path.sportEventParticipantId === 'sep-1') {
        selectedParticipantIdsByTier.set('tier-1', ['sep-1']);
      }
      if (path.sportEventParticipantId === 'sep-2') {
        selectedParticipantIdsByTier.set('tier-2', ['sep-2']);
      }
      return Promise.resolve(pickAnswer(Array.from(selectedParticipantIdsByTier.values()).flat()));
    });
    submitContestEntryMock.mockImplementation(() => getSelectionStateMock({}));

    renderContestEntryPage();

    expect(await screen.findByText('Build your lineup')).toBeInTheDocument();
    expect(screen.queryByText('Selection progress')).not.toBeInTheDocument();
    // Each tier starts folded behind its name and how far along it is, and opens on its own press.
    expect(screen.getByTestId('contest-entry-group-tier-1-row')).toHaveTextContent('Tier 1 · 0/1 saved');
    expect(screen.getByTestId('contest-entry-group-tier-2-row')).toHaveTextContent('Tier 2 · 0/1 saved');
    expect(screen.getByRole('button', { name: 'Tier 1' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Rory McIlroy')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tier 2' }));
    expect(screen.getByText('Rory McIlroy')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-entry-participant-sep-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-menu-entries')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-entry-view-team-link')).not.toBeInTheDocument();
    // The tiebreaker waits in the Name and submit section from the start, and the held Submit says the API's reason.
    expect(within(screen.getByTestId('contest-entry-finish-section')).getByTestId('contest-entry-finish-tiebreakerValue')).toBeInTheDocument();
    expect(screen.getByTestId('contest-entry-finish-save')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('contest-entry-finish-save')).toHaveAccessibleDescription('Make every pick before you submit.');

    const scottieButton = await inOpenTiers('contest-entry-participant-sep-1');
    expect(scottieButton).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(scottieButton);

    await waitFor(() =>
      expect(selectContestPickMock).toHaveBeenCalledWith(expect.objectContaining(pickPath('sep-1'))),
    );
    await waitFor(() => expect(screen.getByTestId('contest-entry-group-tier-1-row')).toHaveTextContent('Tier 1 · 1/1 saved'));
    expect(screen.getByTestId('contest-entry-participant-sep-2')).toHaveTextContent('Rank 2');

    fireEvent.click(screen.getByTestId('contest-entry-participant-sep-2'));
    await waitFor(() => expect(screen.getByTestId('contest-entry-finish-save')).not.toHaveAttribute('aria-disabled'));

    fireEvent.change(screen.getByTestId('contest-entry-finish-entryName'), {
      target: { value: 'Sunday Charge' },
    });
    fireEvent.change(screen.getByTestId('contest-entry-finish-tiebreakerValue'), {
      target: { value: '-12' },
    });
    fireEvent.click(screen.getByTestId('contest-entry-finish-save'));

    await waitFor(() =>
      expect(submitContestEntryMock).toHaveBeenCalledWith({
        path: { contestId: 'contest-1', entryId: 'entry-1', contestSeasonSlotId: 'contest-slot-event-1' },
        body: { entryName: 'Sunday Charge', tiebreakerValue: -12 },
      }),
    );
    expect(submitContestEntryMock).toHaveBeenCalledTimes(1);
    expect(updateContestEntryMock).not.toHaveBeenCalled();
    expect(await screen.findByTestId('contest-page')).toBeInTheDocument();
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'room.pick.select.succeeded',
      }),
      expect.any(String),
    );
  });

  it('submits a complete entry with no tiebreaker to choose when its contest has no tiebreaker', async () => {
    primeCommonMocks();
    getContestMock.mockResolvedValue({
      data: {
        contest: contestFixture({ sport: 'HORSE_RACING', name: 'Derby Pick 3' }),
      },
    });
    getSelectionStateMock.mockResolvedValue({
      data: {
        ...buildSelectionState([
          {
            groupId: 'tier-1',
            groupName: 'Tier 1',
            groupNumber: 1,
            picksFromGroup: 1,
            selectedParticipantIds: ['sep-1'],
            participants: [buildGolfParticipant('sep-1', 'Sovereignty', 1, true)],
          },
        ]),
        tiebreaker: null,
      },
    });
    submitContestEntryMock.mockImplementation(() => getSelectionStateMock({}));

    renderContestEntryPage();

    expect(await screen.findByTestId('contest-entry-finish-save')).toBeEnabled();
    expect(screen.queryByTestId('contest-entry-finish-tiebreakerValue')).not.toBeInTheDocument();
    expect(screen.getByTestId('roster-entry-page-header-meta')).toHaveTextContent(/^Not submitted · submit by /);

    fireEvent.click(screen.getByTestId('contest-entry-finish-save'));

    await waitFor(() =>
      expect(submitContestEntryMock).toHaveBeenCalledWith({
        path: { contestId: 'contest-1', entryId: 'entry-1', contestSeasonSlotId: 'contest-slot-event-1' },
        body: {},
      }),
    );
    expect(updateContestEntryMock).not.toHaveBeenCalled();
  });

  it('lands a submit from an entry reached by its unscoped link on the contest page, not Not found', async () => {
    primeCommonMocks();
    getSelectionStateMock.mockResolvedValue({
      data: {
        ...buildSelectionState([
          {
            groupId: 'tier-1',
            groupName: 'Tier 1',
            groupNumber: 1,
            picksFromGroup: 1,
            selectedParticipantIds: ['sep-1'],
            participants: [buildGolfParticipant('sep-1', 'Sovereignty', 1, true)],
          },
        ]),
        tiebreaker: null,
      },
    });
    getContestMock.mockResolvedValue({ data: { contest: contestFixture({ sport: 'HORSE_RACING', name: 'Derby Pick 3' }) } });
    submitContestEntryMock.mockImplementation(() => getSelectionStateMock({}));

    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <DataMemoryRouter initialEntries={['/contests/contest-1/entries/entry-1']}>
          <Routes>
            {/* The app's routes for an entry page, as routes/index.tsx declares them. */}
            <Route element={<ContestEntryLeagueRedirect />} path="/contests/:contestId/entries/:entryId" />
            <Route element={<ContestEntryPage />} path="/league/:leagueCode/contests/:contestId/entries/:entryId" />
            <Route element={<div data-testid="contest-page" />} path="/league/:leagueCode/contests/:contestId" />
            <Route element={<div data-testid="not-found" />} path="*" />
          </Routes>
        </DataMemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByTestId('contest-entry-finish-save'));

    expect(await screen.findByTestId('contest-page')).toBeInTheDocument();
    expect(screen.queryByTestId('not-found')).not.toBeInTheDocument();
  });

  it('pool-master-rop.20 preserves unsaved entry details across selection-state query refetches', async () => {
    primeCommonMocks();
    const selectionGroups = [
      {
        groupId: 'tier-1',
        groupName: 'Tier A',
        groupNumber: 1,
        picksFromGroup: 1,
        selectedParticipantIds: ['sep-1'],
        participants: [
          buildGolfParticipant('sep-1', 'Scottie Scheffler', 1, true),
        ],
      },
    ];
    getSelectionStateMock.mockResolvedValue({
      data: {
        ...buildSelectionState(selectionGroups),
        tiebreakerValue: -8,
      },
    });

    const { queryClient } = renderContestEntryPage();

    await screen.findByTestId('contest-entry-finish-entryName');
    fireEvent.change(screen.getByTestId('contest-entry-finish-entryName'), {
      target: { value: 'Unsaved Sunday Charge' },
    });
    fireEvent.change(screen.getByTestId('contest-entry-finish-tiebreakerValue'), {
      target: { value: '-12' },
    });
    getSelectionStateMock.mockResolvedValueOnce({
      data: {
        ...buildSelectionState(selectionGroups),
        selectedEntryName: 'Server Snapshot Entry',
        tiebreakerValue: -3,
      },
    });

    await act(async () => {
      await queryClient.refetchQueries({ queryKey: getSelectionStateQueryKey({ path: { contestId: 'contest-1' }, query: { entryId: 'entry-1' } }) });
    });

    await waitFor(() =>
      expect(queryClient.getQueryData(getSelectionStateQueryKey({ path: { contestId: 'contest-1' }, query: { entryId: 'entry-1' } }))).toMatchObject({
        selectedEntryName: 'Server Snapshot Entry',
        tiebreakerValue: -3,
      }),
    );

    expect(screen.getByTestId('contest-entry-finish-entryName')).toHaveValue('Unsaved Sunday Charge');
    expect(screen.getByTestId('contest-entry-finish-tiebreakerValue')).toHaveValue('-12');
  });


  // The old page-only wording for a live contest was "Scoring live"; it must be gone.
  it('labels an ACTIVE contest "Live" in the entry status callout, as on every contest page', async () => {
    primeCommonMocks({ contestStatus: 'ACTIVE' });
    getSelectionStateMock.mockResolvedValue({ data: { ...buildSelectionState([]), acceptsPicks: false } });

    renderContestEntryPage();

    const callout = within(await openStatusCallout());
    expect(callout.getByTestId('contest-entry-status-card-subtitle')).toHaveTextContent('Live');
    expect(screen.queryByText('Scoring live')).not.toBeInTheDocument();
  });

  // The API stops taking picks once the covered slot's lock passes, even while the contest
  // still reads OPEN because the In Progress update is late; the room follows `acceptsPicks`.
  it('shows a read-only saved lineup once the API stops taking picks, though the contest still reads OPEN', async () => {
    const startedAt = new Date(Date.now() - 60 * 60_000).toISOString();
    primeCommonMocks({ eventStartDate: startedAt });
    getSelectionStateMock.mockResolvedValue({
      data: { ...buildSelectionState([
        {
          groupId: 'tier-1',
          groupName: 'Tier 1',
          groupNumber: 1,
          picksFromGroup: 1,
          selectedParticipantIds: ['sep-1'],
          participants: [buildGolfParticipant('sep-1', 'Scottie Scheffler', 1, true)],
        },
      ]), acceptsPicks: false },
    });

    renderContestEntryPage();

    await waitFor(() =>
      expect(screen.getByTestId('contest-entry-builder-heading')).toHaveTextContent('Saved lineup detail'),
    );
    expect(screen.queryByTestId('contest-entry-finish-entryName')).not.toBeInTheDocument();
    expect(screen.queryByText('Editable until entries close')).not.toBeInTheDocument();
  });

  it('shows the entry load failure state when the selection-state query fails', async () => {
    primeCommonMocks();
    getSelectionStateMock.mockRejectedValue(new Error('Selection state unavailable'));

    renderContestEntryPage();

    expect(await screen.findByText("We couldn't load this contest entry.")).toBeInTheDocument();
  });

  // pool-master-mab — completed tiered entry groups must allow replacing and unselecting saved golfers.
  it('allows saved participants to be unselected and full tier selections to be replaced', async () => {
    primeCommonMocks();
    let selectedParticipantIds = ['sep-1', 'sep-2'];
    const buildSelectionGroups = () => [
      {
        groupId: 'tier-1',
        groupName: 'Tier A',
        groupNumber: 1,
        picksFromGroup: 2,
        selectedParticipantIds,
        participants: [
          buildGolfParticipant('sep-1', 'Scottie Scheffler', 1, selectedParticipantIds.includes('sep-1')),
          buildGolfParticipant('sep-2', 'Rory McIlroy', 2, selectedParticipantIds.includes('sep-2')),
          buildGolfParticipant('sep-3', 'Jordan Spieth', 3, selectedParticipantIds.includes('sep-3')),
        ],
      },
    ];

    getSelectionStateMock.mockImplementation(() =>
      Promise.resolve({ data: buildSelectionState(buildSelectionGroups()) }),
    );
    selectContestPickMock.mockImplementation(({ path }: PickPath) => {
      selectedParticipantIds = selectedParticipantIds.length >= 2
        ? [selectedParticipantIds[0], path.sportEventParticipantId]
        : [...selectedParticipantIds, path.sportEventParticipantId];
      return Promise.resolve(pickAnswer(selectedParticipantIds));
    });
    unselectContestPickMock.mockImplementation(({ path }: PickPath) => {
      selectedParticipantIds = selectedParticipantIds.filter((id) => id !== path.sportEventParticipantId);
      return Promise.resolve(pickAnswer(selectedParticipantIds));
    });

    renderContestEntryPage();

    const jordanButton = await inOpenTiers('contest-entry-participant-sep-3');
    expect(jordanButton).not.toHaveAttribute('aria-disabled');

    fireEvent.click(jordanButton);

    await waitFor(() =>
      expect(selectContestPickMock).toHaveBeenCalledWith(expect.objectContaining(pickPath('sep-3'))),
    );
    await waitFor(() => expect(screen.getByTestId('contest-entry-participant-sep-3')).toHaveAttribute('aria-pressed', 'true'));
    await waitFor(() => expect(screen.getByTestId('contest-entry-participant-sep-2')).toHaveAttribute('aria-pressed', 'false'));

    const scottieButton = screen.getByTestId('contest-entry-participant-sep-1');
    expect(scottieButton).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(scottieButton);

    await waitFor(() =>
      expect(unselectContestPickMock).toHaveBeenCalledWith(expect.objectContaining(pickPath('sep-1'))),
    );
    expect(selectContestPickMock).not.toHaveBeenCalledWith(expect.objectContaining(pickPath('sep-1')));
    await waitFor(() => expect(screen.getByTestId('contest-entry-group-tier-1-row')).toHaveTextContent('Tier A · 1/2 saved'));
    expect(screen.getByTestId('contest-entry-participant-sep-1')).toHaveAttribute('aria-pressed', 'false');
  });

  // pool-master-nt3 — entry selection must give immediate visual feedback while the save is in flight.
  it('shows a pressed golfer as picked at once, holds Submit while the pick saves, and counts the pick once the API has answered', async () => {
    primeCommonMocks();
    let selectedParticipantIds: string[] = [];
    const buildSelectionGroups = () => [
      {
        groupId: 'tier-1',
        groupName: 'Tier A',
        groupNumber: 1,
        picksFromGroup: 1,
        selectedParticipantIds,
        participants: [
          buildGolfParticipant('sep-1', 'Scottie Scheffler', 1, selectedParticipantIds.includes('sep-1')),
        ],
      },
    ];
    const deferredSelection = createDeferred<ReturnType<typeof pickAnswer>>();

    getSelectionStateMock.mockImplementation(() =>
      Promise.resolve({ data: buildSelectionState(buildSelectionGroups()) }),
    );
    selectContestPickMock.mockImplementation(() => deferredSelection.promise);

    renderContestEntryPage();

    fireEvent.click(await inOpenTiers('contest-entry-participant-sep-1'));

    // The row shows where it is going before the server answers; the tier's count is still the server's.
    await waitFor(() => expect(screen.getByTestId('contest-entry-participant-sep-1')).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.getByTestId('contest-entry-participant-sep-1')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('contest-entry-group-tier-1-row')).toHaveTextContent('Tier A · 0/1 saved');
    expect(screen.getByTestId('contest-entry-finish-save')).toHaveAttribute('aria-disabled', 'true');

    selectedParticipantIds = ['sep-1'];
    await act(async () => {
      deferredSelection.resolve(pickAnswer(['sep-1']));
      await deferredSelection.promise;
    });

    // The answer fills the tier: its list counts the pick, and the row stays where it was.
    await waitFor(() => expect(screen.getByTestId('contest-entry-group-tier-1-row')).toHaveTextContent('Tier A · 1/1 saved'));
    expect(screen.getByTestId('contest-entry-participant-sep-1')).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps the member on the entry page with the refusal shown once when the submit refuses the finished entry\'s tiebreaker', async () => {
    primeCommonMocks();
    getSelectionStateMock.mockResolvedValue({
      data: buildSelectionState([
        {
          groupId: 'tier-1',
          groupName: 'Tier 1',
          groupNumber: 1,
          picksFromGroup: 1,
          selectedParticipantIds: ['sep-1'],
          participants: [buildGolfParticipant('sep-1', 'Scottie Scheffler', 1, true)],
        },
      ]),
    });
    submitContestEntryMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_ENTRY_LOCKED', kind: 'CONFLICT', message: 'Entries for this contest are closed.' } },
      status: 409,
    });

    renderContestEntryPage();

    fireEvent.change(await screen.findByTestId('contest-entry-finish-tiebreakerValue'), {
      target: { value: '-12' },
    });
    fireEvent.click(screen.getByTestId('contest-entry-finish-save'));

    expect(await screen.findByText('Contest entries can only be changed before the contest starts.')).toBeInTheDocument();
    expect(updateContestEntryMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('contest-page')).not.toBeInTheDocument();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'room.submit.failed' }),
      expect.any(String),
    );
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  it('puts a refused pick back and names the golfer and the reason in the page\'s message, logged as a rejection rather than a crash', async () => {
    primeCommonMocks();
    getSelectionStateMock.mockResolvedValue({
      data: buildSelectionState([
        {
          groupId: 'tier-1',
          groupName: 'Tier 1',
          groupNumber: 1,
          picksFromGroup: 1,
          selectedParticipantIds: [],
          participants: [buildGolfParticipant('sep-1', 'Scottie Scheffler', 1, false)],
        },
      ]),
    });
    selectContestPickMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_ENTRY_LOCKED', kind: 'CONFLICT', message: 'Entries for this contest are closed.' } },
      status: 409,
    });

    renderContestEntryPage();

    const scottie = await inOpenTiers('contest-entry-participant-sep-1');
    fireEvent.click(scottie);

    await waitFor(() => expect(getShownToasts()).toEqual([
      expect.objectContaining({ title: 'Scottie Scheffler', description: 'Contest entries can only be changed before the contest starts.' }),
    ]));
    expect(screen.getByTestId('contest-entry-participant-sep-1')).toHaveAttribute('aria-pressed', 'false');
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'room.pick.select.failed' }),
      expect.any(String),
    );
    expect(mockLogger.error).not.toHaveBeenCalled();
  });
});

describe('ContestEntryPage — selection rules the server enforces', () => {
  afterEach(() => {
    dismissAllToasts();
    getContestMock.mockReset();
    getSelectionStateMock.mockReset();
    getEventMock.mockReset();
    getLeagueMock.mockReset();
    getContestEntryMock.mockReset();
    selectContestPickMock.mockReset();
    unselectContestPickMock.mockReset();
    updateContestEntryMock.mockReset();
  });

  function twoPickTier(selectedParticipantIds: string[]) {
    return {
      groupId: 'tier-1',
      groupName: 'Tier A',
      groupNumber: 1,
      picksFromGroup: 2,
      selectedParticipantIds,
      participants: [
        buildGolfParticipant('sep-1', 'Scottie Scheffler', 1, selectedParticipantIds.includes('sep-1')),
        buildGolfParticipant('sep-2', 'Rory McIlroy', 2, selectedParticipantIds.includes('sep-2')),
        buildGolfParticipant('sep-3', 'Jordan Spieth', 3, selectedParticipantIds.includes('sep-3')),
      ],
    };
  }

  function historyRow(sportEventParticipantId: string, participantName: string, pickedAt: string) {
    return {
      pickNumber: 1,
      round: 1,
      pickInRound: 1,
      entryId: 'entry-1',
      entryName: 'Birdie Hunters Entry 1',
      participantId: sportEventParticipantId,
      participantName,
      isAutoPicked: false,
      pickedAt,
    };
  }

  // The server swaps out the tier's most recently picked golfer; the page guesses nothing meanwhile.
  it('while a swap in a full tier is saving, shows the pressed golfer as picked and keeps the others as the server last said', async () => {
    primeCommonMocks();
    // Listed in tier order Scottie then Rory, but Rory was picked first and Scottie second.
    const selectionState = {
      ...buildSelectionState([twoPickTier(['sep-1', 'sep-2'])]),
      pickHistories: [
        historyRow('sep-2', 'Rory McIlroy', '2026-04-15T10:00:00.000Z'),
        historyRow('sep-1', 'Scottie Scheffler', '2026-04-15T11:00:00.000Z'),
      ],
    };
    getSelectionStateMock.mockResolvedValue({ data: selectionState });
    const deferred = createDeferred<ReturnType<typeof pickAnswer>>();
    selectContestPickMock.mockImplementation(() => deferred.promise);

    renderContestEntryPage();

    fireEvent.click(await inOpenTiers('contest-entry-participant-sep-3'));

    await waitFor(() => expect(screen.getByTestId('contest-entry-participant-sep-3')).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.getByTestId('contest-entry-participant-sep-1')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('contest-entry-participant-sep-2')).toHaveAttribute('aria-pressed', 'true');

    await act(async () => {
      deferred.resolve(pickAnswer(['sep-2', 'sep-3']));
      await deferred.promise;
    });

    // The answer names the lineup the server kept: Scottie, picked last, went out.
    await waitFor(() => expect(screen.getByTestId('contest-entry-participant-sep-1')).toHaveAttribute('aria-pressed', 'false'));
    expect(screen.getByTestId('contest-entry-participant-sep-2')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('contest-entry-participant-sep-3')).toHaveAttribute('aria-pressed', 'true');
  });

  it('puts the selection back and says why when the server refuses a pick', async () => {
    primeCommonMocks();
    getSelectionStateMock.mockResolvedValue({ data: buildSelectionState([twoPickTier(['sep-1'])]) });
    selectContestPickMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_ENTRY_LOCKED', kind: 'CONFLICT', message: 'Picks can no longer be changed.' } },
      response: { status: 409 },
    });

    renderContestEntryPage();

    // An unfinished tier opens on its own.
    fireEvent.click(await inOpenTiers('contest-entry-participant-sep-2'));

    await waitFor(() => expect(getShownToasts()).toEqual([
      expect.objectContaining({ title: 'Rory McIlroy', description: 'Contest entries can only be changed before the contest starts.' }),
    ]));
    expect(screen.getByTestId('contest-entry-participant-sep-2')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('contest-entry-participant-sep-1')).toHaveAttribute('aria-pressed', 'true');
  });

  // #1259: a pick is one small call, and the page takes its answer without reading anything again.
  it('after a pick is saved, shows the server\'s lineup without reading the room, the contest or the entry again', async () => {
    primeCommonMocks();
    getSelectionStateMock.mockResolvedValue({ data: buildSelectionState([twoPickTier(['sep-1'])]) });
    selectContestPickMock.mockResolvedValue(pickAnswer(['sep-1', 'sep-2']));

    renderContestEntryPage();

    const rory = await inOpenTiers('contest-entry-participant-sep-2');
    const readsBefore = [getSelectionStateMock, getContestMock, getContestEntryMock].map((mock) => mock.mock.calls.length);
    fireEvent.click(rory);

    await waitFor(() => expect(mockLogger.info).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'room.pick.select.succeeded' }),
      expect.any(String),
    ));
    await waitFor(() => expect(screen.getByTestId('contest-entry-participant-sep-2')).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.getByTestId('contest-entry-group-tier-1-row')).toHaveTextContent('Tier A · 2/2 saved');
    // The landed pick says so once, beside the lineup's title, with no toast.
    expect(screen.getByTestId('contest-entry-picks-saved')).toHaveTextContent('Saved');
    expect(getShownToasts()).toHaveLength(0);
    expect(selectContestPickMock).toHaveBeenCalledTimes(1);
    expect([getSelectionStateMock, getContestMock, getContestEntryMock].map((mock) => mock.mock.calls.length))
      .toEqual(readsBefore);
  });

  it('settles on the golfers the server kept after a swap in a full tier', async () => {
    primeCommonMocks();
    getSelectionStateMock.mockResolvedValue({ data: buildSelectionState([twoPickTier(['sep-1', 'sep-2'])]) });
    // The server kept Scottie and dropped Rory.
    selectContestPickMock.mockResolvedValue(pickAnswer(['sep-1', 'sep-3']));

    renderContestEntryPage();

    fireEvent.click(await inOpenTiers('contest-entry-participant-sep-3'));

    await waitFor(() => expect(screen.getByTestId('contest-entry-participant-sep-2')).toHaveAttribute('aria-pressed', 'false'));
    expect(screen.getByTestId('contest-entry-participant-sep-1')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('contest-entry-participant-sep-3')).toHaveAttribute('aria-pressed', 'true');
  });

  it('puts the pick back and keeps the tier\'s count when the server refuses the pick that would have filled it', async () => {
    primeCommonMocks();
    getSelectionStateMock.mockResolvedValue({ data: buildSelectionState([twoPickTier(['sep-1'])]) });
    selectContestPickMock.mockResolvedValue({
      error: { error: { code: 'PARTICIPANT_UNAVAILABLE', kind: 'CONFLICT', message: 'Rory McIlroy has withdrawn.' } },
      response: { status: 400 },
    });

    renderContestEntryPage();

    fireEvent.click(await inOpenTiers('contest-entry-participant-sep-2'));

    await waitFor(() => expect(getShownToasts()).toEqual([
      expect.objectContaining({ title: 'Rory McIlroy', description: 'They are no longer available to pick.' }),
    ]));
    expect(await inOpenTiers('contest-entry-participant-sep-2')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('contest-entry-group-tier-1-row')).toHaveTextContent('Tier A · 1/2 saved');
  });

  it('still says why when the second of two quick taps in a tier is refused after the first landed', async () => {
    primeCommonMocks();
    // A refusal asks the room again, and by then the server holds the first tap's pick.
    getSelectionStateMock
      .mockResolvedValueOnce({ data: buildSelectionState([twoPickTier(['sep-1'])]) })
      .mockResolvedValue({ data: buildSelectionState([twoPickTier(['sep-1', 'sep-2'])]) });
    selectContestPickMock
      .mockResolvedValueOnce(pickAnswer(['sep-1', 'sep-2']))
      .mockResolvedValue({
        error: { error: { code: 'PARTICIPANT_UNAVAILABLE', kind: 'CONFLICT', message: 'Jordan Spieth has withdrawn.' } },
        response: { status: 400 },
      });

    renderContestEntryPage();

    // Both taps land before the first save answers: the second waits its turn, then is refused.
    fireEvent.click(await inOpenTiers('contest-entry-participant-sep-2'));
    fireEvent.click(screen.getByTestId('contest-entry-participant-sep-3'));

    await waitFor(() => expect(selectContestPickMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(getShownToasts()).toEqual([
      expect.objectContaining({ title: 'Jordan Spieth', description: 'They are no longer available to pick.' }),
    ]));
    // The first pick stays saved; only the refused one went back.
    await waitFor(() => expect(screen.getByTestId('contest-entry-group-tier-1-row')).toHaveTextContent('Tier A · 2/2 saved'));
  });

  /** Two one-pick tiers, the first holding Scottie Scheffler and the second Rory McIlroy. */
  function twoOnePickTiers(tier1: string[], tier2: string[]) {
    return [
      {
        groupId: 'tier-1',
        groupName: 'Tier 1',
        groupNumber: 1,
        picksFromGroup: 1,
        selectedParticipantIds: tier1,
        participants: [buildGolfParticipant('sep-1', 'Scottie Scheffler', 1, tier1.includes('sep-1'))],
      },
      {
        groupId: 'tier-2',
        groupName: 'Tier 2',
        groupNumber: 2,
        picksFromGroup: 1,
        selectedParticipantIds: tier2,
        participants: [buildGolfParticipant('sep-2', 'Rory McIlroy', 2, tier2.includes('sep-2'))],
      },
    ];
  }

  it('keeps a typed entry name when the room is read again before it is saved', async () => {
    primeCommonMocks();
    getSelectionStateMock.mockResolvedValue({ data: buildSelectionState(twoOnePickTiers([], [])) });
    const { queryClient } = renderContestEntryPage();

    const nameInput = await screen.findByTestId('contest-entry-finish-entryName');
    expect(nameInput).toHaveValue('Birdie Hunters Entry 1');
    fireEvent.change(nameInput, { target: { value: 'Sunday Charge' } });

    getSelectionStateMock.mockResolvedValue({
      data: { ...buildSelectionState(twoOnePickTiers([], [])), selectedEntryName: 'Renamed Elsewhere' },
    });
    await queryClient.refetchQueries({ queryKey: getSelectionStateQueryKey({ path: { contestId: 'contest-1' }, query: { entryId: 'entry-1' } }) });

    expect(getSelectionStateMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('contest-entry-finish-entryName')).toHaveValue('Sunday Charge');
  });

  it('closes editing when the API says the event no longer takes picks, even while the contest still says open', async () => {
    primeCommonMocks({ eventStartDate: '2020-04-10T12:00:00.000Z' });
    getSelectionStateMock.mockResolvedValue({ data: { ...buildSelectionState([twoPickTier(['sep-1'])]), acceptsPicks: false } });

    renderContestEntryPage();

    await waitFor(() =>
      expect(screen.getByTestId('contest-entry-builder-heading')).toHaveTextContent('Saved lineup detail'),
    );
    expect(screen.queryByTestId('contest-entry-participant-sep-2')).not.toBeInTheDocument();
  });

  it('keeps editing open before the event\'s start time', async () => {
    primeCommonMocks({ eventStartDate: '2099-04-10T12:00:00.000Z' });
    getEventMock.mockResolvedValue({
      data: { event: { id: 'event-1', startDate: '2099-04-10T12:00:00.000Z', endDate: null } },
    });
    getSelectionStateMock.mockResolvedValue({ data: buildSelectionState([twoPickTier(['sep-1'])]) });

    renderContestEntryPage();

    expect(await screen.findByTestId('contest-entry-builder-heading')).toHaveTextContent('Build your lineup');
  });

  // #3129: a contest covering a later slot of an event locks at that slot's start, not the
  // event's first. The API's `acceptsPicks` already answers it, so the room trusts it alone.
  it('keeps editing open while the API takes picks, though the event\'s first slot has already started', async () => {
    primeCommonMocks({ eventStartDate: new Date(Date.now() - 60 * 60_000).toISOString() });
    getSelectionStateMock.mockResolvedValue({ data: buildSelectionState([twoPickTier(['sep-1'])]) });

    renderContestEntryPage();

    expect(await screen.findByTestId('contest-entry-builder-heading')).toHaveTextContent('Build your lineup');
    expect(await inOpenTiers('contest-entry-participant-sep-2')).toBeInTheDocument();
  });

  it('shows a live contest\'s lineup locked: only the picks it holds, none to press', async () => {
    primeCommonMocks({ contestStatus: 'ACTIVE' });
    getSelectionStateMock.mockResolvedValue({
      data: { ...buildSelectionState([twoPickTier(['sep-1', 'sep-2'])]), acceptsPicks: false, tiebreakerValue: -6 },
    });

    renderContestEntryPage();

    expect(await screen.findByTestId('contest-entry-builder-heading')).toHaveTextContent('Saved lineup detail');
    expect(screen.getByTestId('contest-entry-locked-participant-tier-1-sep-1')).toHaveTextContent('Scottie Scheffler');
    expect(screen.queryByTestId('contest-entry-participant-sep-3')).not.toBeInTheDocument();
  });
  describe('submitting an entry', () => {
    const completeGroups = () => [
      {
        groupId: 'tier-1',
        groupName: 'Tier 1',
        groupNumber: 1,
        picksFromGroup: 1,
        selectedParticipantIds: ['sep-1'],
        participants: [buildGolfParticipant('sep-1', 'Scottie Scheffler', 1, true)],
      },
    ];

    function selectionStateWithStatus(status: 'DRAFT' | 'SUBMITTED', groups = completeGroups()) {
      return {
        ...buildSelectionState(groups),
        entries: [{ id: 'entry-1', userId: 'user-1', name: 'Birdie Hunters Entry 1', status }],
      };
    }

    it('marks a complete but unsubmitted entry Not submitted under its name, with when to submit by, and offers Submit', async () => {
      primeCommonMocks();
      getSelectionStateMock.mockResolvedValue({ data: selectionStateWithStatus('DRAFT') });

      renderContestEntryPage();

      expect(await screen.findByTestId('contest-entry-status')).toHaveAccessibleName('Entry status: Not submitted');
      expect(screen.getByTestId('roster-entry-page-header-meta')).toHaveTextContent(/^Not submitted · submit by /);
      expect(screen.getByTestId('contest-entry-finish-save')).toHaveTextContent('Submit');
      expect(screen.getByTestId('contest-entry-finish-save')).not.toHaveAttribute('aria-disabled');
    });

    it('marks a submitted entry Submitted, with a Save that waits for its name or tiebreaker to change and then saves only what changed', async () => {
      primeCommonMocks();
      getSelectionStateMock.mockResolvedValue({ data: { ...selectionStateWithStatus('SUBMITTED'), tiebreakerValue: -4 } });
      updateContestEntryMock.mockResolvedValue({ data: { entry: { id: 'entry-1', name: 'Sunday Charge', tiebreakerValue: -4 } } });

      renderContestEntryPage();

      expect(await screen.findByTestId('contest-entry-status')).toHaveAccessibleName('Entry status: Submitted');
      expect(screen.getByTestId('contest-entry-finish-save')).toHaveTextContent('Save');
      expect(screen.getByTestId('contest-entry-finish-save')).toBeDisabled();

      fireEvent.change(screen.getByTestId('contest-entry-finish-entryName'), { target: { value: 'Sunday Charge' } });
      fireEvent.click(screen.getByTestId('contest-entry-finish-save'));

      await waitFor(() => expect(updateContestEntryMock).toHaveBeenCalledWith(expect.objectContaining({ path: { contestId: 'contest-1', entryId: 'entry-1' }, body: { name: 'Sunday Charge' } })));
      expect(submitContestEntryMock).not.toHaveBeenCalled();
    });

    it('holds Submit on a full lineup while a swap is still saving, sends nothing on a press of it, and frees it once the pick has answered', async () => {
      primeCommonMocks();
      const swapGroups = (held: string) => [{
        groupId: 'tier-1',
        groupName: 'Tier 1',
        groupNumber: 1,
        picksFromGroup: 1,
        selectedParticipantIds: [held],
        participants: [buildGolfParticipant('sep-1', 'Scottie Scheffler', 1, held === 'sep-1'), buildGolfParticipant('sep-2', 'Rory McIlroy', 2, held === 'sep-2')],
      }];
      getSelectionStateMock.mockResolvedValue({ data: selectionStateWithStatus('DRAFT', swapGroups('sep-1')) });
      const swap = createDeferred<ReturnType<typeof pickAnswer>>();
      selectContestPickMock.mockImplementation(() => swap.promise);

      renderContestEntryPage();

      // A full lineup: Submit is free until a pick is on its way.
      expect(await screen.findByTestId('contest-entry-finish-save')).not.toHaveAttribute('aria-disabled');
      fireEvent.click(await inOpenTiers('contest-entry-participant-sep-2'));
      await waitFor(() => expect(screen.getByTestId('contest-entry-finish-save')).toHaveAttribute('aria-disabled', 'true'));
      fireEvent.click(screen.getByTestId('contest-entry-finish-save'));
      expect(submitContestEntryMock).not.toHaveBeenCalled();

      await act(async () => {
        swap.resolve(pickAnswer(['sep-2']));
        await swap.promise;
      });
      await waitFor(() => expect(screen.getByTestId('contest-entry-finish-save')).not.toHaveAttribute('aria-disabled'));
      expect(submitContestEntryMock).not.toHaveBeenCalled();
      selectContestPickMock.mockReset();
    });

    it('holds a submitted entry\'s Save, with a name typed, while a pick is still saving', async () => {
      primeCommonMocks();
      getSelectionStateMock.mockResolvedValue({ data: { ...selectionStateWithStatus('SUBMITTED'), tiebreakerValue: -4 } });
      const giveBack = createDeferred<ReturnType<typeof pickAnswer>>();
      unselectContestPickMock.mockImplementation(() => giveBack.promise);

      renderContestEntryPage();

      fireEvent.change(await screen.findByTestId('contest-entry-finish-entryName'), { target: { value: 'Sunday Charge' } });
      expect(screen.getByTestId('contest-entry-finish-save')).toBeEnabled();
      fireEvent.click(await inOpenTiers('contest-entry-participant-sep-1'));
      await waitFor(() => expect(screen.getByTestId('contest-entry-participant-sep-1')).toHaveAttribute('aria-busy', 'true'));
      fireEvent.click(screen.getByTestId('contest-entry-finish-save'));
      expect(updateContestEntryMock).not.toHaveBeenCalled();

      await act(async () => {
        giveBack.resolve(pickAnswer(['sep-1'], { entryStatus: 'SUBMITTED' }));
        await giveBack.promise;
      });
      unselectContestPickMock.mockReset();
      // Once the pick has answered, the same press saves the name.
      fireEvent.click(screen.getByTestId('contest-entry-finish-save'));
      await waitFor(() => expect(updateContestEntryMock).toHaveBeenCalledTimes(1));
    });

    it('reads the entry\'s room again after a saved name, so the room held is the one sent after the save', async () => {
      primeCommonMocks();
      getSelectionStateMock.mockResolvedValue({ data: { ...selectionStateWithStatus('SUBMITTED'), tiebreakerValue: -4 } });
      updateContestEntryMock.mockResolvedValue({ data: { entry: { id: 'entry-1', name: 'Sunday Charge', tiebreakerValue: -4 } } });

      const { queryClient } = renderContestEntryPage();

      fireEvent.change(await screen.findByTestId('contest-entry-finish-entryName'), { target: { value: 'Sunday Charge' } });
      const readsBefore = getSelectionStateMock.mock.calls.length;
      getSelectionStateMock.mockResolvedValue({ data: { ...selectionStateWithStatus('SUBMITTED'), tiebreakerValue: -4, selectedEntryName: 'Sunday Charge (room)' } });
      fireEvent.click(screen.getByTestId('contest-entry-finish-save'));

      await waitFor(() => expect(getSelectionStateMock.mock.calls.length).toBeGreaterThan(readsBefore));
      await waitFor(() => expect(queryClient.getQueryData(getSelectionStateQueryKey({ path: { contestId: 'contest-1' }, query: { entryId: 'entry-1' } }))).toMatchObject({ selectedEntryName: 'Sunday Charge (room)' }));
      expect(screen.getByTestId('contest-entry-finish-entryName')).toHaveValue('Sunday Charge');
    });

    it('puts the picks first, then the entry name, the tiebreaker and one Submit for the whole entry outside the tiebreaker', async () => {
      primeCommonMocks();
      getSelectionStateMock.mockResolvedValue({ data: selectionStateWithStatus('DRAFT') });

      renderContestEntryPage();

      const submit = await screen.findByTestId('contest-entry-finish-save');
      const picks = screen.getByTestId('contest-entry-builder-heading');
      const name = screen.getByTestId('contest-entry-finish-entryName');
      const tiebreaker = screen.getByTestId('contest-entry-finish-tiebreakerValue');
      const follows = (earlier: Element, later: Element) =>
        Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);
      expect(follows(picks, name)).toBe(true);
      expect(follows(name, tiebreaker)).toBe(true);
      expect(follows(tiebreaker, submit)).toBe(true);
      expect(within(screen.getByTestId('contest-entry-finish-section')).getByTestId('contest-entry-finish-save')).toBe(submit);
      expect(screen.getAllByTestId('contest-entry-finish-save')).toHaveLength(1);
    });

    it('keeps the status, phase and dates in a callout beside the entry name, with entries closing at the lock, opened and closed by tapping its icon', async () => {
      primeCommonMocks();
      // The lock the API gives (#3079), which the Entries fact shows rather than the event's start (#3440).
      getContestMock.mockResolvedValue({ data: { contest: contestFixture({ locksAt: '2099-04-08T16:00:00.000Z' }) } });
      getSelectionStateMock.mockResolvedValue({ data: selectionStateWithStatus('DRAFT') });

      renderContestEntryPage();

      expect(await screen.findByTestId('roster-entry-page-header-name')).toHaveTextContent('Birdie Hunters Entry 1');
      expect(screen.queryByText('Contest phase')).not.toBeInTheDocument();

      const callout = within(await openStatusCallout());
      expect(callout.getByTestId('contest-entry-status-card-title')).toHaveTextContent('Not submitted');
      expect(callout.getByTestId('contest-entry-status-card-subtitle')).toHaveTextContent('Editable until entries close');
      expect(callout.getByTestId('contest-entry-status-entries-close')).toHaveTextContent('Close 4/8/2099, 4:00 PM UTC');
      expect(callout.getByTestId('contest-entry-status-entries-close')).not.toHaveTextContent('event starts');
      // Labels stay one short word, so the dates beside them keep to one line on a phone.
      expect(callout.getByText('Entries')).toBeInTheDocument();
      expect(callout.getByText('Created')).toBeInTheDocument();
      expect(callout.getByText('Updated')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('contest-entry-status'));
      expect(screen.queryByTestId('contest-entry-status-callout')).not.toBeInTheDocument();
    });

    it('shows the entry back as Not submitted when unselecting a golfer leaves a submitted lineup short', async () => {
      primeCommonMocks();
      getSelectionStateMock.mockResolvedValue({ data: selectionStateWithStatus('SUBMITTED') });
      unselectContestPickMock.mockResolvedValue(pickAnswer([], { entryStatus: 'DRAFT', submitRefusal: PicksSubmitRefusal.PICKS_INCOMPLETE }));

      renderContestEntryPage();

      expect(await screen.findByTestId('contest-entry-status')).toHaveAccessibleName('Entry status: Submitted');
      fireEvent.click(await inOpenTiers('contest-entry-participant-sep-1'));

      await waitFor(() =>
        expect(screen.getByTestId('contest-entry-status')).toHaveAccessibleName('Entry status: Not submitted'));
      expect(screen.getByTestId('roster-entry-page-header-meta')).toHaveTextContent(/^Not submitted · submit by /);
      expect(screen.getByTestId('contest-entry-finish-save')).toHaveTextContent('Submit');
      expect(screen.getByTestId('contest-entry-finish-save')).toHaveAccessibleDescription('Make every pick before you submit.');
    });

    it('keeps Submit off with the server\'s reason though every tier on screen is filled, as the page judges no lineup itself', async () => {
      primeCommonMocks();
      getSelectionStateMock.mockResolvedValue({ data: { ...selectionStateWithStatus('DRAFT'), submitRefusal: PicksSubmitRefusal.PICKS_INCOMPLETE } });

      renderContestEntryPage();
      fireEvent.change(await screen.findByTestId('contest-entry-finish-tiebreakerValue'), { target: { value: '-12' } });

      expect(screen.getByTestId('contest-entry-finish-save')).toHaveAccessibleDescription('Make every pick before you submit.');
      expect(screen.getByTestId('contest-entry-finish-save')).not.toHaveAccessibleDescription(/\bgames?\b/);
      expect(screen.getByTestId('contest-entry-finish-save')).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(screen.getByTestId('contest-entry-finish-save'));
      expect(submitContestEntryMock).not.toHaveBeenCalled();
    });

    it('stays on the page and shows the server\'s reason when a submit is refused, logged as a rejection', async () => {
      primeCommonMocks();
      getSelectionStateMock.mockResolvedValue({ data: selectionStateWithStatus('DRAFT') });
      submitContestEntryMock.mockResolvedValue({
        error: {
          error: {
            code: 'ENTRY_LINEUP_INCOMPLETE',
            kind: 'CONFLICT', message: 'Entry entry-1 cannot be submitted until every tier is filled: Tier 2 still need picks',
          },
        },
        status: 409,
      });

      renderContestEntryPage();

      fireEvent.change(await screen.findByTestId('contest-entry-finish-tiebreakerValue'), {
        target: { value: '-12' },
      });
      fireEvent.click(screen.getByTestId('contest-entry-finish-save'));

      expect(await screen.findByText('Fill every spot before you submit.')).toBeInTheDocument();
      expect(screen.queryByTestId('contest-page')).not.toBeInTheDocument();
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'room.submit.failed' }),
        expect.any(String),
      );
      expect(mockLogger.error).not.toHaveBeenCalled();
    });
  });
});

describe('ContestEntryPage — a budget entry (#93)', () => {
  afterEach(() => {
    dismissAllToasts();
    getContestMock.mockReset();
    getSelectionStateMock.mockReset();
    getEventMock.mockReset();
    getLeagueMock.mockReset();
    getContestEntryMock.mockReset();
    submitContestEntryMock.mockReset();
    selectContestPickMock.mockReset();
    unselectContestPickMock.mockReset();
    updateContestEntryMock.mockReset();
  });

  // Two golfers under a $15,000 cap. Scheffler $9,000, McIlroy $7,000, Spieth $4,000.
  const PRICES: Record<string, number> = { 'sep-1': 9000, 'sep-2': 7000, 'sep-3': 4000 };
  const NAMES: Record<string, string> = { 'sep-1': 'Scottie Scheffler', 'sep-2': 'Rory McIlroy', 'sep-3': 'Jordan Spieth' };

  function budgetState(selectedParticipantIds: string[], summary: Record<string, unknown> = {}) {
    const field = {
      groupId: 'field',
      groupName: 'Field',
      groupNumber: 1,
      picksFromGroup: 2,
      selectedParticipantIds,
      participants: Object.keys(PRICES).map((id, index) => ({
        ...buildGolfParticipant(id, NAMES[id] ?? id, index + 1, selectedParticipantIds.includes(id)),
        price: PRICES[id] ?? null,
      })),
    };
    const spent = selectedParticipantIds.reduce((sum, id) => sum + (PRICES[id] ?? 0), 0);
    return {
      ...buildSelectionState([field]),
      contestType: 'BUDGET_PICK',
      lineupSummary: {
        contestType: 'BUDGET_PICK',
        salaryCap: 15000,
        spent,
        remaining: 15000 - spent,
        isOverBudget: spent > 15000,
        openSlots: 2 - selectedParticipantIds.length,
        cheapestFill: selectedParticipantIds.length === 2 ? 0 : 4000,
        ...summary,
      },
    };
  }

  function primeBudgetMocks(selectedParticipantIds: string[], summary?: Record<string, unknown>) {
    primeCommonMocks();
    getContestMock.mockResolvedValue({
      data: {
        contest: contestFixture({ name: 'Bohler Masters Budget', contestType: 'BUDGET_PICK' }),
      },
    });
    getSelectionStateMock.mockResolvedValue({ data: budgetState(selectedParticipantIds, summary) });
  }

  it('lists the field with each price and shows the API\'s spend, cap, what is left and the places to fill', async () => {
    primeBudgetMocks(['sep-2']);

    renderContestEntryPage();

    expect(await screen.findByTestId('contest-entry-spent')).toHaveTextContent('$7,000');
    expect(screen.getByTestId('contest-entry-salary-cap')).toHaveTextContent('$15,000');
    expect(screen.getByTestId('contest-entry-budget-remaining')).toHaveTextContent('$8,000');
    expect(screen.getByTestId('contest-entry-open-places')).toHaveTextContent('1');
    expect(screen.getByTestId('contest-entry-group-list-field-heading')).toHaveTextContent('Field · 1/2 saved');
    expect(screen.getByTestId('contest-entry-participant-sep-1')).toHaveTextContent('$9,000');
    expect(screen.getByTestId('contest-entry-participant-sep-2')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('This contest can\'t be entered here.')).not.toBeInTheDocument();
  });

  it('adds a golfer that takes the entry over the cap through the pick write, keeps the server\'s spend until it answers, then shows the new spend and holds Submit with the API\'s reason', async () => {
    primeBudgetMocks(['sep-2']);
    const deferred = createDeferred<unknown>();
    selectContestPickMock.mockReturnValue(deferred.promise);
    renderContestEntryPage();
    fireEvent.click(await inOpenTiers('contest-entry-participant-sep-1'));
    // Before the server answers, the spend is still the server's last summary: the web does not re-count it.
    await waitFor(() => expect(selectContestPickMock).toHaveBeenCalledWith(expect.objectContaining(pickPath('sep-1'))));
    expect(screen.getByTestId('contest-entry-spent')).toHaveTextContent('$7,000');
    await act(async () => {
      deferred.resolve(pickAnswer(['sep-2', 'sep-1'], { lineupSummary: budgetState(['sep-2', 'sep-1']).lineupSummary, submitRefusal: PicksSubmitRefusal.OVER_BUDGET }));
      await deferred.promise;
    });
    await waitFor(() => expect(screen.getByTestId('contest-entry-spent')).toHaveTextContent('$16,000'));
    expect(screen.getByTestId('contest-entry-budget-remaining')).toHaveTextContent('-$1,000');
    expect(screen.getByTestId('contest-entry-open-places')).toHaveTextContent('0');
    expect(screen.getByTestId('contest-entry-finish-save')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('contest-entry-finish-save')).toHaveAccessibleDescription('Your picks cost more than the salary cap. Remove one before you submit.');
  });


  it('gives a picked golfer back when their row is pressed again, and shows the spend the API answers', async () => {
    primeBudgetMocks(['sep-1', 'sep-2']);
    unselectContestPickMock.mockResolvedValue(pickAnswer(['sep-1'], { lineupSummary: budgetState(['sep-1']).lineupSummary }));
    renderContestEntryPage();
    fireEvent.click(await inOpenTiers('contest-entry-participant-sep-2'));
    await waitFor(() => expect(unselectContestPickMock).toHaveBeenCalledWith(expect.objectContaining(pickPath('sep-2'))));
    await waitFor(() => expect(screen.getByTestId('contest-entry-participant-sep-2')).toHaveAttribute('aria-pressed', 'false'));
    expect(screen.getByTestId('contest-entry-spent')).toHaveTextContent('$9,000');
    expect(selectContestPickMock).not.toHaveBeenCalled();
  });


  it('says in plain words when the server refuses to submit an entry over the cap', async () => {
    primeBudgetMocks(['sep-2', 'sep-3']);
    updateContestEntryMock.mockResolvedValue({ data: { entry: { id: 'entry-1' } } });
    submitContestEntryMock.mockResolvedValue({
      error: { error: { code: 'ENTRY_OVER_BUDGET', kind: 'CONFLICT', message: 'server sentence' } },
      status: 409,
    });
    renderContestEntryPage();
    fireEvent.change(await screen.findByTestId('contest-entry-finish-tiebreakerValue'), { target: { value: '-12' } });
    fireEvent.click(screen.getByTestId('contest-entry-finish-save'));
    expect(await screen.findByText('Your picks cost more than the salary cap. Remove one to get under it, then submit.')).toBeInTheDocument();
  });

});

describe('ContestEntryPage — a random-draw entry', () => {
  afterEach(() => {
    dismissAllToasts();
    getContestMock.mockReset();
    getSelectionStateMock.mockReset();
    getEventMock.mockReset();
    getLeagueMock.mockReset();
    getContestEntryMock.mockReset();
    submitContestEntryMock.mockReset();
    selectContestPickMock.mockReset();
    unselectContestPickMock.mockReset();
    updateContestEntryMock.mockReset();
  });

  const NAMES: Record<string, string> = { 'sep-1': 'Scottie Scheffler', 'sep-2': 'Rory McIlroy', 'sep-3': 'Jordan Spieth' };

  function undrawnState() {
    const field = {
      groupId: 'field',
      groupName: 'Field',
      groupNumber: 1,
      picksFromGroup: 2,
      selectedParticipantIds: [],
      participants: Object.keys(NAMES).map((id, index) =>
        buildGolfParticipant(id, NAMES[id] ?? id, index + 1, false)),
    };
    return {
      ...buildSelectionState([field]),
      contestType: 'RANDOM_DRAW',
      drawnAt: null,
      acceptsPicks: true,
      entries: [
        { id: 'entry-1', userId: 'user-1', name: 'Birdie Hunters Entry 1', status: 'DRAFT' },
      ],
    };
  }

  function primeDrawMocks() {
    primeCommonMocks();
    getContestMock.mockResolvedValue({
      data: {
        contest: contestFixture({ name: 'Masters Sweepstake', contestType: 'RANDOM_DRAW', membersPick: false, entriesOpen: true }),
      },
    });
    getSelectionStateMock.mockResolvedValue({ data: undrawnState() });
  }

  it('ends a draw entry with an Entry name section, there being nothing to submit, whose Save waits for the name to change', async () => {
    primeDrawMocks();
    updateContestEntryMock.mockResolvedValue({ data: { entry: { id: 'entry-1', name: 'Lucky Draw', tiebreakerValue: null } } });
    renderContestEntryPage();
    const card = await screen.findByTestId('contest-entry-finish-section');
    expect(within(card).getByRole('heading', { name: 'Entry name' })).toBeInTheDocument();
    expect(screen.getByTestId('contest-entry-finish-save')).toHaveTextContent('Save');
    expect(screen.getByTestId('contest-entry-finish-save')).toBeDisabled();
    expect(screen.queryByTestId('contest-entry-finish-tiebreakerValue')).not.toBeInTheDocument();
    expect(screen.getByTestId('roster-entry-page-header-meta')).toHaveTextContent('Waiting for the draw');
    fireEvent.change(screen.getByTestId('contest-entry-finish-entryName'), { target: { value: 'Lucky Draw' } });
    fireEvent.click(screen.getByTestId('contest-entry-finish-save'));
    await waitFor(() => expect(updateContestEntryMock).toHaveBeenCalledWith(expect.objectContaining({ body: { name: 'Lucky Draw' } })));
    expect(submitContestEntryMock).not.toHaveBeenCalled();
  });


  it('before the draw, says the commissioner\'s draw will deal the entry its golfers and offers nothing to pick or submit', async () => {
    primeDrawMocks();
    renderContestEntryPage();
    const pending = await screen.findByTestId('contest-entry-draw-pending');
    expect(pending).toHaveTextContent('There is nothing to pick in this contest.');
    expect(pending).toHaveTextContent('the commissioner runs the draw, which deals this entry 2 golfers at random and enters it.');
    expect(within(await openStatusCallout()).getByTestId('contest-entry-status-card-subtitle')).toHaveTextContent('Open until the draw');
    expect(screen.queryByText('Scottie Scheffler')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-entry-finish-save')).toHaveTextContent('Save');
    expect(screen.queryByRole('heading', { name: 'Name and submit' })).not.toBeInTheDocument();
  });

});

describe('ContestEntryPage — a contest of two events', () => {
  afterEach(() => {
    dismissAllToasts();
    getContestMock.mockReset();
    getSelectionStateMock.mockReset();
    getEventMock.mockReset();
    getLeagueMock.mockReset();
    getContestEntryMock.mockReset();
    submitContestEntryMock.mockReset();
    selectContestPickMock.mockReset();
    unselectContestPickMock.mockReset();
    updateContestEntryMock.mockReset();
  });

  const WEEK_1 = contestEventFixture({ sportEventId: 'event-1', name: 'Week 1', startDate: '2099-09-06T17:00:00.000Z' });
  const WEEK_2 = contestEventFixture({ sportEventId: 'event-2', name: 'Week 2', startDate: '2099-09-13T17:00:00.000Z' });

  /** The room for one event: its own field, each a complete one-pick lineup. */
  function eventRoom(sportEventId: string) {
    const golfer = sportEventId === 'event-2'
      ? buildGolfParticipant('sep-21', 'Xander Schauffele', 1, true)
      : buildGolfParticipant('sep-11', 'Scottie Scheffler', 1, true);
    return {
      ...buildSelectionState([{
        groupId: 'tier-1',
        groupName: 'Tier 1',
        groupNumber: 1,
        picksFromGroup: 1,
        selectedParticipantIds: [golfer.sportEventParticipantId],
        participants: [golfer],
      }]),
      sportEventId,
      entries: [{
        id: 'entry-1',
        userId: 'user-1',
        name: 'Birdie Hunters Entry 1',
        status: sportEventId === 'event-1' ? 'SUBMITTED' : 'DRAFT',
      }],
    };
  }

  function primeTwoEventMocks() {
    primeCommonMocks();
    getContestMock.mockResolvedValue({ data: { contest: contestFixture({ sportEvents: [WEEK_1, WEEK_2] }) } });
    getContestEntryMock.mockResolvedValue({
      data: {
        contestId: 'contest-1',
        entry: {
        id: 'entry-1',
        contestId: 'contest-1',
        squad: { id: 'squad-1', name: 'Birdie Hunters' },
        name: 'Birdie Hunters Entry 1',
        slots: [...entryEvents('SUBMITTED', 'event-1'), ...entryEvents('DRAFT', 'event-2')],
        shownSlotId: entrySlotIdOf('event-1'),
        tiebreakerValue: null,
        picksCount: 1,
        createdAt: '2026-04-15T00:00:00.000Z',
        updatedAt: '2026-04-16T00:00:00.000Z',
      },
      },
    });
    // With no event named the server opens on the contest's next event, week 1.
    getSelectionStateMock.mockImplementation(({ query }: { query?: { sportEventId?: string } }) =>
      Promise.resolve({ data: eventRoom(query?.sportEventId ?? 'event-1') }));
  }

  it('offers an event switcher naming each event with the entry\'s status in it, opened on the event the server shows', async () => {
    primeTwoEventMocks();
    renderContestEntryPage();
    const switcher = await screen.findByTestId('contest-entry-event-switcher');
    expect(switcher).toHaveValue('event-1');
    const options = within(switcher).getAllByRole('option').map((option) => option.textContent);
    expect(options).toHaveLength(2);
    expect(options).toEqual(['Week 1, Submitted', 'Week 2, Not submitted']);
    expect(await textInOpenTiers('Scottie Scheffler')).toBeInTheDocument();
  });


  it('still says a short lineup in the open second event is not submitted once the first event has started, with no tiebreaker to ask for', async () => {
    primeTwoEventMocks();
    const started = contestEventFixture({ sportEventId: 'event-1', name: 'Race 1', startDate: '2020-05-02T22:00:00.000Z', status: 'IN_PROGRESS' });
    const next = contestEventFixture({ sportEventId: 'event-2', name: 'Race 2', startDate: '2099-05-16T22:00:00.000Z' });
    getContestMock.mockResolvedValue({ data: { contest: contestFixture({ sport: 'HORSE_RACING', sportEvents: [started, next] }) } });
    const golfer = buildGolfParticipant('sep-21', 'Sovereignty', 1, false);
    getSelectionStateMock.mockResolvedValue({
      data: {
        ...buildSelectionState([{ groupId: 'tier-1', groupName: 'Tier 1', groupNumber: 1, picksFromGroup: 1, selectedParticipantIds: [], participants: [golfer] }]),
        sportEventId: 'event-2',
      },
    });
    renderContestEntryPage();
    expect(await screen.findByTestId('roster-entry-page-header-meta')).toHaveTextContent(/^Not submitted · submit by /);
    // The entry's name locked with the first event, so the card keeps only Submit, closed until the lineup is full.
    expect(screen.queryByTestId('contest-entry-finish-entryName')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-entry-finish-tiebreakerValue')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-entry-finish-save')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('contest-entry-finish-save')).toHaveAccessibleDescription('Make every pick before you submit.');
  });


  it('holds the header\'s place while an entry\'s room loads, in place of a page with no header', async () => {
    primeCommonMocks();
    getSelectionStateMock.mockReturnValue(new Promise(() => undefined));
    renderContestEntryPage();

    expect(await screen.findByTestId('roster-entry-page-loading')).toHaveTextContent('Loading contest entry...');
    expect(screen.getByTestId('roster-entry-page-header')).toBeInTheDocument();
  });

  it('shows no event switcher for a contest of one event', async () => {
    primeCommonMocks();
    getSelectionStateMock.mockResolvedValue({ data: buildSelectionState([]) });

    renderContestEntryPage();

    await screen.findByTestId('roster-entry-page-header-name');
    expect(screen.queryByTestId('contest-entry-event-switcher')).not.toBeInTheDocument();
  });

  it('reads the other event\'s picks when the switcher moves to it, asking for that event by id', async () => {
    primeTwoEventMocks();

    renderContestEntryPage();

    fireEvent.change(await screen.findByTestId('contest-entry-event-switcher'), { target: { value: 'event-2' } });

    await waitFor(() => expect(getSelectionStateMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { contestId: 'contest-1' },
      query: { entryId: 'entry-1', sportEventId: 'event-2' },
    })));
    expect(await textInOpenTiers('Xander Schauffele')).toBeInTheDocument();
    expect(screen.getByTestId('contest-entry-event-switcher')).toHaveValue('event-2');
    expect(screen.getByTestId('contest-entry-status')).toHaveAccessibleName('Entry status: Not submitted');
  });

  it('marks the event on screen with its room\'s own status where that differs from the entry\'s, and the other event with the entry\'s', async () => {
    primeTwoEventMocks();
    // Week 1's room has gone back to draft (a pick given back); the entry read still says Submitted.
    getSelectionStateMock.mockImplementation(({ query }: { query?: { sportEventId?: string } }) => {
      const room = eventRoom(query?.sportEventId ?? 'event-1');
      return Promise.resolve({ data: { ...room, entries: room.entries.map((entry) => ({ ...entry, status: 'DRAFT' })) } });
    });

    renderContestEntryPage();

    const switcher = await screen.findByTestId('contest-entry-event-switcher');
    expect(within(switcher).getAllByRole('option').map((option) => option.textContent)).toEqual(['Week 1, Not submitted', 'Week 2, Not submitted']);
    expect(screen.getByTestId('contest-entry-status')).toHaveAccessibleName('Entry status: Not submitted');
  });

  it('replaces only the submitted event\'s room with the submit\'s answer, leaving the other event\'s room as it was read', async () => {
    primeTwoEventMocks();
    const submitted = { ...eventRoom('event-2'), entries: [{ id: 'entry-1', userId: 'user-1', name: 'Birdie Hunters Entry 1', status: 'SUBMITTED' }] };
    submitContestEntryMock.mockResolvedValue({ data: submitted });
    const { queryClient } = renderContestEntryPage();
    const roomOf = (sportEventId?: string) => queryClient.getQueryData(getSelectionStateQueryKey({
      path: { contestId: 'contest-1' },
      query: { entryId: 'entry-1', ...(sportEventId !== undefined && { sportEventId }) },
    }));

    fireEvent.change(await screen.findByTestId('contest-entry-event-switcher'), { target: { value: 'event-2' } });
    expect(await textInOpenTiers('Xander Schauffele')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('contest-entry-finish-tiebreakerValue'), { target: { value: '-12' } });
    fireEvent.click(screen.getByTestId('contest-entry-finish-save'));
    expect(await screen.findByTestId('contest-page')).toBeInTheDocument();

    // The room first read, week 1's, is still week 1's; week 2's is the answer.
    expect(roomOf()).toMatchObject({ sportEventId: 'event-1', entries: [{ status: 'SUBMITTED' }] });
    expect(roomOf()).toMatchObject({ selectionGroups: [{ selectedParticipantIds: ['sep-11'] }] });
    expect(roomOf('event-2')).toMatchObject({ sportEventId: 'event-2', entries: [{ status: 'SUBMITTED' }], selectionGroups: [{ selectedParticipantIds: ['sep-21'] }] });
  });

  it('submits the shown event\'s picks through that event\'s submit, not the first event\'s', async () => {
    primeTwoEventMocks();
    submitContestEntryMock.mockResolvedValue({ data: { ...eventRoom('event-2'), entries: [{ id: 'entry-1', userId: 'user-1', name: 'Birdie Hunters Entry 1', status: 'SUBMITTED' }] } });

    renderContestEntryPage();

    fireEvent.change(await screen.findByTestId('contest-entry-event-switcher'), { target: { value: 'event-2' } });
    expect(await textInOpenTiers('Xander Schauffele')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('contest-entry-finish-tiebreakerValue'), { target: { value: '-12' } });
    fireEvent.click(screen.getByTestId('contest-entry-finish-save'));

    await waitFor(() => expect(submitContestEntryMock).toHaveBeenCalledWith({
      path: { contestId: 'contest-1', entryId: 'entry-1', contestSeasonSlotId: 'contest-slot-event-2' },
      body: { tiebreakerValue: -12 },
    }));
    expect(submitContestEntryMock).toHaveBeenCalledTimes(1);
  });

  it('leaves a name and tiebreaker typed before the first event started out of the second event\'s submit, so it submits though their fields have gone', async () => {
    primeTwoEventMocks();
    submitContestEntryMock.mockResolvedValue({ data: { ...eventRoom('event-2'), entries: [{ id: 'entry-1', userId: 'user-1', name: 'Birdie Hunters Entry 1', status: 'SUBMITTED' }] } });
    const { queryClient } = renderContestEntryPage();
    fireEvent.change(await screen.findByTestId('contest-entry-event-switcher'), { target: { value: 'event-2' } });
    expect(await textInOpenTiers('Xander Schauffele')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('contest-entry-finish-entryName'), { target: { value: 'Sunday Charge' } });
    fireEvent.change(screen.getByTestId('contest-entry-finish-tiebreakerValue'), { target: { value: '-12' } });

    getContestMock.mockResolvedValue({ data: { contest: contestFixture({ sportEvents: [WEEK_1, WEEK_2], entriesOpen: false }) } });
    await queryClient.refetchQueries({ queryKey: getContestQueryKey({ path: { contestId: 'contest-1' } }) });
    await waitFor(() => expect(screen.queryByTestId('contest-entry-finish-entryName')).not.toBeInTheDocument());
    fireEvent.click(screen.getByTestId('contest-entry-finish-save'));

    expect(await screen.findByTestId('contest-page')).toBeInTheDocument();
    expect(submitContestEntryMock).toHaveBeenCalledWith({
      path: { contestId: 'contest-1', entryId: 'entry-1', contestSeasonSlotId: 'contest-slot-event-2' },
      body: {},
    });
  });
});
