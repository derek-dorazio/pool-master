import { coverageOfEvents } from '@/features/contests/test/covered-slots';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlanFeature, Sport, LeagueStatus } from '@poolmaster/contract';
import { bindApiMocks } from '@/test/msw-api';
import { Toaster } from '@/features/shared/ui';
import { sportPlay } from '@/test/sport-play';
import { AuthProvider } from '@/features/auth/auth-provider';
import { LeagueHomePage } from './league-home-page';
import { isOpenedFromSetupGuide } from './league-routing';
import {
  apiSuccess,
  buildCurrentUser,
  buildLeague,
  buildLeagueMembership,
  buildLeagueSquad,
  buildLeagueSquadMember,
  getLeagueByCodeData,
  getLeagueSquadFrom,
} from './test/fixtures';
import type { ContestDetailDto, ContestResultSummaryDto, CupDto, LeagueSetupGuideDto, MyContestEntrySummaryDto } from '@/lib/api';
import { buildContestResult, buildRunningCup } from '@/features/championships/test/fixtures';
import { buildPlanEntitlements } from '@/features/plans/test/fixtures';
import { myContestEntriesData } from '@/features/contests/test/contest-admin-fixtures';

const getCurrentUserMock = vi.fn();
const getContestLeaderboardMock = vi.fn();
const getLeagueByCodeMock = vi.fn();
const listMyContestEntriesMock = vi.fn();
const listCurrentContestsMock = vi.fn();
const listCupsMock = vi.fn();
const getCurrentChampionshipYearMock = vi.fn();
const listRecentlyFinalContestsMock = vi.fn();
const getEventScheduleMock = vi.fn();
const getLeagueSquadMock = vi.fn();
const refreshTokenMock = vi.fn();
const getPickEmLeaderboardMock = vi.fn();
const getSurvivorLeaderboardMock = vi.fn();
const getLeagueSetupGuideMock = vi.fn();
const dismissLeagueSetupGuideMock = vi.fn();

bindApiMocks({
  getUser: getCurrentUserMock,
  getContestLeaderboard: getContestLeaderboardMock,
  getLeagueByCode: getLeagueByCodeMock,
  listMyContestEntries: listMyContestEntriesMock,
  listCurrentContests: listCurrentContestsMock,
  listCups: listCupsMock,
  getCurrentChampionshipYear: getCurrentChampionshipYearMock,
  listRecentlyFinalContests: listRecentlyFinalContestsMock,
  getEventSchedule: getEventScheduleMock,
  getLeagueSquad: getLeagueSquadMock,
  refreshToken: refreshTokenMock,
  getPickEmLeaderboard: getPickEmLeaderboardMock,
  getSurvivorLeaderboard: getSurvivorLeaderboardMock,
  getLeagueSetupGuide: getLeagueSetupGuideMock,
  dismissLeagueSetupGuide: dismissLeagueSetupGuideMock,
});

const NOW = new Date('2026-04-10T12:00:00.000Z');


/** Stands in for Championship settings, and says where it was told to return to. */
function ChampionshipSettingsDestination() {
  const location = useLocation();
  return <div data-testid="championship-settings-destination">{isOpenedFromSetupGuide(location.state) ? 'returns to the guide' : 'returns to League settings'}</div>;
}

function renderLeagueHome(initialEntry = '/league/BIGDAWGS') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <Routes>
            <Route
              element={<LeagueHomePage />}
              path="/league/:leagueCode"
            />
            <Route element={<ChampionshipSettingsDestination />} path="/league/:leagueCode/admin/championships/edit" />
          </Routes>
          <Toaster />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

type ContestStatus = 'DRAFT' | 'OPEN' | 'ACTIVE' | 'COMPLETED';

function contest(id: string, name: string, status: ContestStatus, sportEventId = `event-${id}`, entryCount = 4) {
  const sportEvents = [{ sportEventId, name: `Event ${sportEventId}`, startDate: '2026-05-01T12:00:00.000Z', status: 'SCHEDULED', endDate: null, ...sportPlay(Sport.GOLF) }] as ContestDetailDto['sportEvents'];
  return {
    ...coverageOfEvents({ sportEvents }),
    id,
    name,
    status,
    contestFormat: 'ROSTER',
    contestType: 'TIERED',
    membersPick: true,
    picksPlayers: false,
    leagueId: 'league-1',
    sportEvents,
    sport: 'GOLF',
    entryCount,
    entriesPerContest: null as number | null,
    isFull: false,
    entryRefusal: status === 'OPEN' ? null : 'ENTRIES_CLOSED',
    entriesOpen: status === 'OPEN',
  };
}

function entry(contestId: string, squadId: string, status: 'DRAFT' | 'SUBMITTED' = 'SUBMITTED') {
  return {
    id: `${contestId}-${squadId}`,
    contestId,
    squadId,
    squadName: squadId,
    entryNumber: 1,
    name: `${squadId} entry`,
    slots: [{ contestSeasonSlotId: `contest-slot-event-${contestId}`, status }],
    picksCount: 6,
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
  };
}


/** A to-par total as the API states it. */
const toParText = (score: number): string => (score === 0 ? 'E' : score > 0 ? `+${score}` : String(score));

function standing(position: number, squadId: string, entryName: string, totalScore: number) {
  return {
    id: `entry-${squadId}`,
    name: entryName,
    squad: { id: squadId, name: `${entryName}'s team` },
    position,
    tied: false,
    displayPosition: String(position),
    totalText: toParText(totalScore),
    standing: { kind: 'ROSTER' },
  };
}

function liveLeaderboard(contestId: string, entries: ReturnType<typeof standing>[]) {
  return {
    contestId,
    contestStatus: 'ACTIVE',
    sportEventId: `event-${contestId}`,
    events: [],
    standsLevel: false,
    countingRule: { type: 'BEST_N', count: 4, pickCount: 6 },
    currentRound: null,
    answeredAt: '2026-04-11T18:00:00.000Z',
    checkAgainAt: null,
    entries,
  };
}

function primeMocks({
  contests = [] as ReturnType<typeof contest>[],
  checkAgainAt = null,
  entriesByContest = {},
  cups = [] as CupDto[],
  eventStarts = {},
  locks = {},
  isActive = true,
  hasTeam = true,
  role = 'MEMBER',
  features = Object.values(PlanFeature),
  description = null,
  finals = [],
  setupGuide = { isShown: false, steps: [] },
}: {
  checkAgainAt?: string | null;
  /** The league's setup guide as the API answers it to a commissioner (#2705). */
  setupGuide?: LeagueSetupGuideDto;
  description?: string | null;
  /** The championship year's finished contests, as the results read lists them. */
  finals?: ContestResultSummaryDto[];
  features?: PlanFeature[];
  contests?: ReturnType<typeof contest>[];
  cups?: CupDto[];
  /** The team's entries by contest, each with what the API's my-entries row adds for it. */
  entriesByContest?: Record<string, (ReturnType<typeof entry> & Partial<Pick<MyContestEntrySummaryDto, 'canAddEntry' | 'openPickSlot'>>)[]>;
  eventStarts?: Record<string, string>;
  /** Each contest's lock, by contest id, as the API sends it (#3079); its event's start unless given. */
  locks?: Record<string, string>;
  isActive?: boolean;
  hasTeam?: boolean;
  role?: 'MEMBER' | 'COMMISSIONER';
} = {}) {
  getCurrentUserMock.mockResolvedValue(apiSuccess({ user: buildCurrentUser() }));
  refreshTokenMock.mockResolvedValue({ data: null });
  getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(
    buildLeague({ description, status: isActive ? LeagueStatus.ACTIVE : LeagueStatus.INACTIVE, planEntitlements: buildPlanEntitlements({ features }) }),
    {
      membership: buildLeagueMembership({ role }),
      squadMembership: hasTeam ? buildLeagueSquadMember() : null,
    },
  )));
  // The contest list carries each contest's first start, its event's, and its lock (#3079): the start unless given.
  listCurrentContestsMock.mockResolvedValue(apiSuccess({
    answeredAt: NOW.toISOString(),
    checkAgainAt,
    contests: contests.map((listed) => {
      const sportEvents = listed.sportEvents.map((sportEvent) => ({
        ...sportEvent,
        startDate: eventStarts[sportEvent.sportEventId] ?? sportEvent.startDate,
      }));
      return { ...listed, sportEvents, startsAt: sportEvents.at(0)?.startDate ?? null, locksAt: listed.id in locks ? locks[listed.id] : sportEvents.at(0)?.startDate ?? null };
    }),
  }));
  getLeagueSquadMock.mockImplementation(getLeagueSquadFrom(
    hasTeam ? [buildLeagueSquad({ members: [buildLeagueSquadMember()] })] : [],
  ));
  listCupsMock.mockResolvedValue(apiSuccess({ cups }));
  getCurrentChampionshipYearMock.mockResolvedValue(apiSuccess({ currentYear: 2026 }));
  // The API's own list of recent finals (#3135): its window, years and order.
  listRecentlyFinalContestsMock.mockResolvedValue(apiSuccess({ contests: finals }));
  // The viewer's team's entries across the league's current contests, in one read (#1197).
  listMyContestEntriesMock.mockResolvedValue(apiSuccess({ ...myContestEntriesData(Object.values(entriesByContest).flat()), answeredAt: NOW.toISOString(), checkAgainAt }));
  getLeagueSetupGuideMock.mockResolvedValue(apiSuccess({ guide: setupGuide }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  for (const mock of [
    getCurrentUserMock, getContestLeaderboardMock, getLeagueByCodeMock,
    listMyContestEntriesMock, listCurrentContestsMock, listCupsMock, getLeagueSquadMock, refreshTokenMock,
    listRecentlyFinalContestsMock, getEventScheduleMock, getCurrentChampionshipYearMock, getLeagueSetupGuideMock, dismissLeagueSetupGuideMock,
  ]) {
    mock.mockReset();
  }
});

describe('League Home', () => {
  it('shows the league once, compactly: its name, with no count of members or contests and no league code members could not use', async () => {
    primeMocks();

    renderLeagueHome();

    const identity = within(await screen.findByTestId('league-home-identity'));
    expect(identity.getByRole('heading', { name: 'Big Dawgs' })).toBeInTheDocument();
    expect(screen.queryByText('BIGDAWGS')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy league code' })).not.toBeInTheDocument();
    expect(screen.getByTestId('league-home-identity')).toHaveTextContent(/^Big Dawgs$/);
  });

  it("shows the commissioner's league description in the header", async () => {
    primeMocks({ description: 'Saturday golf and Sunday football since 2009.' });

    renderLeagueHome();

    const identity = within(await screen.findByTestId('league-home-identity'));
    expect(identity.getByTestId('league-home-identity-description')).toHaveTextContent('Saturday golf and Sunday football since 2009.');
  });

  it('shows no description line when the league has none', async () => {
    primeMocks({ description: '   ' });

    renderLeagueHome();

    await screen.findByTestId('league-home-identity');
    expect(screen.queryByTestId('league-home-identity-description')).not.toBeInTheDocument();
  });

  it('asks the viewer to join the draw, not make picks, on an open sweepstakes hero, since its draw deals the picks', async () => {
    primeMocks({
      contests: [{ ...contest('sweeps', 'RBC Heritage Sweepstakes', 'OPEN', 'event-sweeps'), contestType: 'RANDOM_DRAW', membersPick: false }],
      eventStarts: { 'event-sweeps': '2026-04-13T02:06:00.000Z' },
    });

    renderLeagueHome();

    const hero = within(await screen.findByTestId('league-home-hero-sweeps'));
    expect(await hero.findByRole('button', { name: 'Join the draw' })).toBeInTheDocument();
    expect(hero.queryByRole('button', { name: 'Make your picks' })).not.toBeInTheDocument();
  });

  it('draws an open contest as a hero with its kind, when entries close, a countdown and Make your picks, and no count of entries', async () => {
    primeMocks({
      contests: [contest('sooner', 'RBC Heritage Tiers', 'OPEN', 'event-sooner', 11)],
      eventStarts: { 'event-sooner': '2026-04-13T02:06:00.000Z' },
    });

    renderLeagueHome();

    const hero = within(await screen.findByTestId('league-home-hero-sooner'));
    expect(hero.getByRole('heading', { name: 'RBC Heritage Tiers' })).toBeInTheDocument();
    expect(hero.getByText('Open for entries · Tiered')).toBeInTheDocument();
    expect(hero.getByRole('timer')).toHaveAccessibleName('Entries close in 2 days 14 hours 6 minutes');
    expect(await hero.findByRole('button', { name: 'Make your picks' })).toBeInTheDocument();
    // How many have entered is on the contest's own page, which lists them.
    expect(hero.queryByTestId('league-home-hero-sooner-note')).not.toBeInTheDocument();
    expect(hero.queryByText(/entries so far/)).not.toBeInTheDocument();
    // A tap anywhere else on the hero opens the contest page.
    expect(hero.getByTestId('league-home-hero-sooner-link')).toHaveAttribute('href', '/league/BIGDAWGS/contests/sooner');
    expect(hero.getByTestId('league-home-hero-sooner-link')).toHaveAccessibleName('RBC Heritage Tiers');
  });

  it('counts an open hero down to the contest\'s lock the API sends, never its first game\'s start', async () => {
    primeMocks({
      contests: [contest('sooner', 'RBC Heritage Tiers', 'OPEN', 'event-sooner', 11)],
      eventStarts: { 'event-sooner': '2026-04-13T02:06:00.000Z' },
      locks: { sooner: '2026-04-12T14:06:00.000Z' },
    });

    renderLeagueHome();

    const hero = within(await screen.findByTestId('league-home-hero-sooner'));
    expect(hero.getByRole('timer')).toHaveAccessibleName('Entries close in 2 days 2 hours 6 minutes');
  });

  it('reads the contests again when the API says to, so a hero whose entries closed shows as the API now has it, and keeps the page if that read fails', async () => {
    vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
    primeMocks({ contests: [contest('sooner', 'RBC Heritage Tiers', 'OPEN')], checkAgainAt: new Date(NOW.getTime() + 60_000).toISOString() });
    renderLeagueHome();
    expect(await screen.findByText('Open for entries · Tiered')).toBeInTheDocument();

    primeMocks({ contests: [contest('sooner', 'RBC Heritage Tiers', 'ACTIVE')], checkAgainAt: new Date(NOW.getTime() + 60_000).toISOString() });
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(await screen.findByTestId('league-home-hero-sooner-leaderboard')).toBeInTheDocument();

    listCurrentContestsMock.mockClear();
    listCurrentContestsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Boom' } } });
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(listCurrentContestsMock).toHaveBeenCalled();
    expect(screen.getByTestId('league-home-hero-sooner-leaderboard')).toBeInTheDocument();
  });

  it('keeps Edit picks for a team that is in when a later read of its entries fails', async () => {
    vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
    primeMocks({
      contests: [contest('open-1', 'RBC Heritage Tiers', 'OPEN')],
      entriesByContest: { 'open-1': [entry('open-1', 'team-1')] },
      checkAgainAt: new Date(NOW.getTime() + 60_000).toISOString(),
    });
    renderLeagueHome();
    const hero = within(await screen.findByTestId('league-home-hero-open-1'));
    await hero.findByRole('link', { name: 'Edit picks' });

    listMyContestEntriesMock.mockClear();
    listMyContestEntriesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Boom' } }, response: new Response(null, { status: 500 }) });
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(listMyContestEntriesMock.mock.calls.length).toBeGreaterThan(1);
    expect(hero.getByRole('link', { name: 'Edit picks' })).toBeInTheDocument();
  });

  it('offers Edit picks and Add entry on an open hero once the team is in with entries left, saying which entry is in', async () => {
    primeMocks({
      contests: [contest('open-1', 'RBC Heritage Tiers', 'OPEN')],
      // The API's answer that the team may add another entry rides on its entry's row.
      entriesByContest: { 'open-1': [{ ...entry('open-1', 'team-1'), canAddEntry: true }] },
    });

    renderLeagueHome();

    const hero = within(await screen.findByTestId('league-home-hero-open-1'));
    expect(await hero.findByRole('link', { name: 'Edit picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/open-1/entries/open-1-team-1');
    expect(hero.getByRole('button', { name: 'Add entry' })).toBeInTheDocument();
    expect(hero.getByTestId('league-home-hero-open-1-note')).toHaveTextContent('team-1 entry is in');
  });

  it('shows a View contest button on an open hero, before and after the team enters, so the contest page is one visible tap away', async () => {
    primeMocks({
      contests: [contest('open-1', 'RBC Heritage Tiers', 'OPEN'), contest('open-2', 'Masters Tiers', 'OPEN')],
      entriesByContest: { 'open-1': [entry('open-1', 'team-1')] },
    });

    renderLeagueHome();

    const entered = within(await screen.findByTestId('league-home-hero-open-1'));
    await entered.findByRole('link', { name: 'Edit picks' });
    expect(entered.getByRole('link', { name: 'View contest' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/open-1');
    const notEntered = within(await screen.findByTestId('league-home-hero-open-2'));
    await notEntered.findByRole('button', { name: 'Make your picks' });
    expect(notEntered.getByRole('link', { name: 'View contest' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/open-2');
  });

  it('offers to finish the picks on a hero when the team has an entry it has not submitted', async () => {
    primeMocks({
      contests: [contest('open-1', 'RBC Heritage Tiers', 'OPEN')],
      entriesByContest: { 'open-1': [entry('open-1', 'team-1', 'DRAFT')] },
    });

    renderLeagueHome();

    expect(await within(await screen.findByTestId('league-home-hero-open-1')).findByRole('link', { name: 'Finish your picks' })).toBeInTheDocument();
  });

  it('draws at most three heroes, live first then open ones in the API\'s soonest-closing order, and lists the rest under More contests', async () => {
    primeMocks({
      // In the API's order: open ones soonest closing first, then live ones.
      contests: [
        contest('open-soon', 'RBC Heritage Tiers', 'OPEN'),
        contest('open-mid', 'PGA Budget', 'OPEN'),
        contest('open-late', 'US Open Pick 6', 'OPEN'),
        contest('live-1', 'Masters Pick 6', 'ACTIVE'),
      ],
      eventStarts: { 'event-open-soon': '2026-04-12T12:00:00.000Z', 'event-open-mid': '2026-04-20T12:00:00.000Z', 'event-open-late': '2026-06-18T12:00:00.000Z' },
    });
    getContestLeaderboardMock.mockResolvedValue(apiSuccess(liveLeaderboard('live-1', [standing(1, 'team-a', 'Bogey Men', -14)])));

    renderLeagueHome();

    const heroes = await screen.findByTestId('league-home-heroes');
    expect(within(heroes).getAllByRole('heading').map((heading) => heading.textContent)).toEqual(['Masters Pick 6', 'RBC Heritage Tiers', 'PGA Budget']);
    const more = within(screen.getByTestId('league-home-more-contests'));
    expect(more.getByRole('heading', { name: 'More contests' })).toBeInTheDocument();
    expect(more.getByTestId('league-home-contest-open-late')).toHaveTextContent('US Open Pick 6');
    expect(more.queryByTestId('league-home-contest-live-1')).not.toBeInTheDocument();
  });

  it('reads the team\'s entries for every open and live contest in one league-wide request, not one per contest', async () => {
    primeMocks({
      contests: [contest('open-1', 'RBC Heritage Tiers', 'OPEN'), contest('open-2', 'US Open Pick 6', 'OPEN')],
      entriesByContest: { 'open-1': [entry('open-1', 'team-1', 'DRAFT')] },
    });

    renderLeagueHome();

    expect(await within(await screen.findByTestId('league-home-hero-open-1')).findByRole('link', { name: 'Finish your picks' })).toBeInTheDocument();
    expect(listMyContestEntriesMock).toHaveBeenCalledTimes(1);
    expect(listMyContestEntriesMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
  });

  it('does not offer to make picks while it is still checking whether the team has entered', async () => {
    primeMocks({ contests: [contest('open-1', 'RBC Heritage Tiers', 'OPEN')] });
    listMyContestEntriesMock.mockImplementation(() => new Promise(() => undefined));

    renderLeagueHome();

    const hero = within(await screen.findByTestId('league-home-hero-open-1'));
    expect(await hero.findByText('Checking your entry...')).toBeInTheDocument();
    expect(hero.queryByRole('button', { name: 'Make your picks' })).not.toBeInTheDocument();
  });

  it('says it could not check the entry, rather than offering picks, when the entries cannot be loaded', async () => {
    primeMocks({ contests: [contest('open-1', 'RBC Heritage Tiers', 'OPEN')] });
    listMyContestEntriesMock.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Entries unavailable' } },
    });

    renderLeagueHome();

    const hero = within(await screen.findByTestId('league-home-hero-open-1'));
    expect(await hero.findByText("We couldn't check your entry.")).toBeInTheDocument();
    expect(hero.queryByRole('button', { name: 'Make your picks' })).not.toBeInTheDocument();
  });

  it('makes no hero of a contest whose cutoff has passed, even while it still reads open, listing it under Contests', async () => {
    primeMocks({
      // The API says entries are closed once the cutoff has passed (#2881).
      contests: [{ ...contest('open-1', 'RBC Heritage Tiers', 'OPEN'), entriesOpen: false }],
      eventStarts: { 'event-open-1': '2026-04-10T11:00:00.000Z' },
    });

    renderLeagueHome();

    const card = within(await screen.findByTestId('league-home-more-contests'));
    expect(card.getByRole('heading', { name: 'Contests' })).toBeInTheDocument();
    expect(card.getByTestId('league-home-contest-open-1')).toHaveTextContent('RBC Heritage Tiers');
    expect(screen.queryByTestId('league-home-heroes')).not.toBeInTheDocument();
  });

  it('draws a full open contest as a hero like any other, offering Make your picks: the list does not say a contest is full', async () => {
    primeMocks({ contests: [{ ...contest('full', 'Masters Tiered', 'OPEN', 'event-full', 100), entriesPerContest: 100, isFull: true, entryRefusal: 'CONTEST_FULL' }] });

    renderLeagueHome();

    const hero = within(await screen.findByTestId('league-home-hero-full'));
    expect(await hero.findByRole('button', { name: 'Make your picks' })).toBeInTheDocument();
    expect(screen.queryByText('Full')).not.toBeInTheDocument();
  });

  it('draws a live contest the team is in as a hero: the top three plus its own row, and Leaderboard', async () => {
    primeMocks({
      contests: [contest('live-1', 'Masters Pick 6', 'ACTIVE', 'event-live-1', 7)],
      entriesByContest: { 'live-1': [{ ...entry('live-1', 'team-1'), id: 'entry-team-1' }] },
    });
    getContestLeaderboardMock.mockResolvedValue(apiSuccess(liveLeaderboard('live-1', [
      standing(1, 'team-a', 'Bogey Men', -14),
      standing(2, 'team-b', 'Sand Trappers', -11),
      standing(3, 'team-c', 'Grip It', -10),
      standing(4, 'team-d', 'Mulligans', -8),
      standing(7, 'team-1', 'Casey Crushers', -5),
    ])));

    renderLeagueHome();

    const hero = within(await screen.findByTestId('league-home-hero-live-1'));
    expect(hero.getByText('Live')).toBeInTheDocument();
    expect(await hero.findByText('1 · Bogey Men')).toBeInTheDocument();
    expect(hero.getByText('3 · Grip It')).toBeInTheDocument();
    expect(hero.queryByText(/Mulligans/)).not.toBeInTheDocument();
    expect(screen.getByTestId('league-home-hero-live-1-standing-entry-team-1')).toHaveTextContent('7 · Casey Crushers (you)');
    expect(screen.getByTestId('league-home-hero-live-1-standing-entry-team-1')).toHaveAttribute('data-mine', 'true');
    expect(hero.getByRole('link', { name: 'Leaderboard' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/live-1');
  });

  it('offers Make week 3 picks on a live weekly contest\'s hero while week 3 takes picks and the team\'s entry has none on it', async () => {
    const live = contest('live-1', 'NFL Survivor', 'ACTIVE', 'event-live-1', 7);
    const survivor = { ...live, contestType: 'SURVIVOR' };
    primeMocks({
      contests: [survivor],
      // The API names the week taking picks on the entry it asks for them.
      entriesByContest: { 'live-1': [{ ...entry('live-1', 'team-1', 'DRAFT'), id: 'entry-team-1', openPickSlot: { contestSeasonSlotId: 'contest-slot-event-live-1', weekNumber: 3, status: 'DRAFT' as const } }] },
    });
    getContestLeaderboardMock.mockResolvedValue(apiSuccess(liveLeaderboard('live-1', [standing(7, 'team-1', 'Casey Crushers', -5)])));

    renderLeagueHome();

    const hero = within(await screen.findByTestId('league-home-hero-live-1'));
    expect(await hero.findByRole('link', { name: 'Make week 3 picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/live-1/entries/entry-team-1');
    expect(hero.getByRole('link', { name: 'Leaderboard' })).toBeInTheDocument();
  });

  it('asks a team whose only survivor entry is out for no week 3 picks, and shows just its Leaderboard', async () => {
    const live = contest('live-1', 'NFL Survivor', 'ACTIVE', 'event-live-1', 7);
    const survivor = { ...live, contestType: 'SURVIVOR' };
    primeMocks({
      contests: [survivor],
      // An entry that is out is asked for no picks: the API names no open slot on it.
      entriesByContest: { 'live-1': [{ ...entry('live-1', 'team-1', 'DRAFT'), id: 'entry-team-1', openPickSlot: null }] },
    });
    getContestLeaderboardMock.mockResolvedValue(apiSuccess(liveLeaderboard('live-1', [standing(7, 'team-1', 'Casey Crushers', -5)])));

    renderLeagueHome();

    const hero = within(await screen.findByTestId('league-home-hero-live-1'));
    expect(await hero.findByRole('link', { name: 'Leaderboard' })).toBeInTheDocument();
    expect(hero.queryByRole('link', { name: 'Make week 3 picks' })).not.toBeInTheDocument();
  });

  it('draws a live contest the team is not in with the top three and Watch, and no row of its own', async () => {
    primeMocks({ contests: [contest('live-1', 'Masters Pick 6', 'ACTIVE')] });
    getContestLeaderboardMock.mockResolvedValue(apiSuccess(liveLeaderboard('live-1', [standing(1, 'team-a', 'Bogey Men', -14)])));

    renderLeagueHome();

    const hero = within(await screen.findByTestId('league-home-hero-live-1'));
    expect(await hero.findByText('1 · Bogey Men')).toBeInTheDocument();
    expect(hero.queryByText(/\(you\)/)).not.toBeInTheDocument();
    expect(hero.getByRole('link', { name: 'Watch' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/live-1');
  });

  it('draws a live pick\'em contest\'s top three from its own season board, never asking the lineup leaderboard, which refuses it', async () => {
    primeMocks({ contests: [{ ...contest('live-pe', 'NFL Pick\'em', 'ACTIVE'), contestFormat: 'PREDICTION', contestType: 'PICK_EM' }] });
    getPickEmLeaderboardMock.mockResolvedValue(apiSuccess({
      contestId: 'live-pe',
      entries: [
        { id: 'pe-1', name: 'Gridiron Gurus', squad: { id: 'team-a', name: 'team-a' }, position: 1, tied: false, displayPosition: '1', totalText: '42', standing: { kind: 'PICK_EM', correctPickCount: 42, winningInPlayPickCount: null } },
        { id: 'pe-2', name: 'Blitz', squad: { id: 'team-b', name: 'team-b' }, position: 2, tied: false, displayPosition: '2', totalText: '39', standing: { kind: 'PICK_EM', correctPickCount: 39, winningInPlayPickCount: null } },
      ],
    }));

    renderLeagueHome();

    const hero = within(await screen.findByTestId('league-home-hero-live-pe'));
    expect(await hero.findByText('1 · Gridiron Gurus')).toBeInTheDocument();
    expect(hero.getByText('42')).toBeInTheDocument();
    expect(getContestLeaderboardMock).not.toHaveBeenCalled();
    expect(hero.queryByText('We couldn\'t load the standings.')).not.toBeInTheDocument();
  });

  it('draws a live survivor contest\'s top three from its own board, by weeks survived', async () => {
    primeMocks({ contests: [{ ...contest('live-sv', 'NFL Survivor', 'ACTIVE'), contestFormat: 'PREDICTION', contestType: 'SURVIVOR' }] });
    getSurvivorLeaderboardMock.mockResolvedValue(apiSuccess({
      contestId: 'live-sv',
      weeks: [],
      entries: [
        { id: 'sv-1', name: 'Last One Standing', squad: { id: 'team-a', name: 'team-a' }, position: 1, tied: false, displayPosition: '1', totalText: '6', standing: { kind: 'SURVIVOR', alive: true, eliminatedInSlotId: null, livesLeft: 1, currentWeekPick: null } },
      ],
    }));

    renderLeagueHome();

    const hero = within(await screen.findByTestId('league-home-hero-live-sv'));
    expect(await hero.findByText('1 · Last One Standing')).toBeInTheDocument();
    expect(hero.getByText('6')).toBeInTheDocument();
    expect(getContestLeaderboardMock).not.toHaveBeenCalled();
  });

  it('draws a live squares contest with no standings block, since its grid ranks no entries, and reads no leaderboard for it', async () => {
    primeMocks({ contests: [{ ...contest('live-sq', 'Super Bowl Squares', 'ACTIVE'), contestFormat: 'SQUARES', contestType: 'SQUARES' }] });

    renderLeagueHome();

    await screen.findByTestId('league-home-hero-live-sq');
    expect(screen.queryByTestId('league-home-hero-live-sq-standings')).not.toBeInTheDocument();
    expect(getContestLeaderboardMock).not.toHaveBeenCalled();
  });

  it('makes one request each for the league, its contests, the team\'s entries and the recent finals, and one leaderboard per live hero', async () => {
    primeMocks({
      contests: [contest('open-1', 'RBC Heritage Tiers', 'OPEN'), contest('live-1', 'Masters Pick 6', 'ACTIVE'), contest('live-2', 'NBA Finals Stars', 'ACTIVE')],
      entriesByContest: { 'live-1': [entry('live-1', 'team-1')] },
    });
    getContestLeaderboardMock.mockImplementation(({ path }: { path: { contestId: string } }) => apiSuccess(liveLeaderboard(
      path.contestId,
      [standing(1, 'team-1', 'Casey Crushers', -5)],
    )));

    renderLeagueHome();

    expect(await within(await screen.findByTestId('league-home-hero-live-2')).findByText(/Casey Crushers/)).toBeInTheDocument();
    expect(getLeagueByCodeMock).toHaveBeenCalledTimes(1);
    expect(listCurrentContestsMock).toHaveBeenCalledTimes(1);
    expect(listMyContestEntriesMock).toHaveBeenCalledTimes(1);
    expect(getContestLeaderboardMock).toHaveBeenCalledTimes(2);
    // One read of the recent finals, whatever years they count in; no games read.
    expect(listRecentlyFinalContestsMock).toHaveBeenCalledTimes(1);
    expect(getEventScheduleMock).not.toHaveBeenCalled();
  });

  it('lists the recent finals the API answers in More contests, in its order, each with the team\'s finish, keeping no window of its own', async () => {
    primeMocks({
      contests: [contest('open-1', 'RBC Heritage Tiers', 'OPEN')],
      // The API's order, kept as it comes, though the second went final later than the first.
      finals: [
        buildContestResult({ completedAt: '2026-04-09T12:00:00.000Z', contestId: 'week-11', name: 'Week 11 Pick\'em', rankedEntryCount: 14, squadFinish: { tied: false, displayPlace: '5', place: 5, points: 0 } }),
        buildContestResult({ completedAt: '2026-04-09T18:00:00.000Z', contestId: 'week-10', name: 'Week 10 Pick\'em', rankedEntryCount: 9, squadFinish: null }),
      ],
    });

    renderLeagueHome();

    expect(await screen.findByTestId('league-home-final-week-11')).toHaveTextContent('Final · you were 5th of 14');
    const finals = screen.getAllByTestId(/^league-home-final-week-\d+$/).map((row) => row.getAttribute('data-testid'));
    expect(finals).toEqual(['league-home-final-week-11', 'league-home-final-week-10']);
    expect(listRecentlyFinalContestsMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1' },
      query: { finishOf: buildLeagueSquadMember().squadId },
    }));
  });

  it('shows no Up next, Live standings or Your team card any more', async () => {
    primeMocks({ contests: [contest('open-1', 'RBC Heritage Tiers', 'OPEN')] });

    renderLeagueHome();

    await screen.findByTestId('league-home-hero-open-1');
    expect(screen.queryByTestId('league-home-up-next')).not.toBeInTheDocument();
    expect(screen.queryByTestId('league-home-live-standings')).not.toBeInTheDocument();
    expect(screen.queryByTestId('league-home-your-team')).not.toBeInTheDocument();
    expect(getLeagueSquadMock).not.toHaveBeenCalled();
  });

  it('tints and scrolls to the contest a contest page\'s Home breadcrumb came from', async () => {
    primeMocks({ contests: [contest('open-1', 'RBC Heritage Tiers', 'OPEN')] });

    renderLeagueHome('/league/BIGDAWGS?focus=open-1');

    expect(await screen.findByTestId('league-home-hero-open-1')).toHaveAttribute('data-highlighted', 'true');
  });

  it('shows no cup, trophy or championship content and asks for neither the year\'s cups nor the current championship year, with cups in the plan and a cup under way', async () => {
    primeMocks({ cups: [buildRunningCup()], contests: [contest('open-1', 'RBC Heritage Tiers', 'OPEN')] });

    renderLeagueHome();

    await screen.findByTestId('league-home-hero-open-1');
    expect(screen.queryByText(/cup|trophy|championship/i)).not.toBeInTheDocument();
    expect(listCupsMock).not.toHaveBeenCalled();
    expect(getCurrentChampionshipYearMock).not.toHaveBeenCalled();
  });

  it('asks a member with no team to create their team, rather than offering picks', async () => {
    primeMocks({ hasTeam: false, contests: [contest('open-1', 'RBC Heritage Tiers', 'OPEN')] });

    renderLeagueHome();

    const hero = within(await screen.findByTestId('league-home-hero-open-1'));
    expect(hero.getByText('Create your team to enter.')).toBeInTheDocument();
    expect(hero.queryByRole('button', { name: 'Make your picks' })).not.toBeInTheDocument();
    expect(listMyContestEntriesMock).not.toHaveBeenCalled();
  });

  it('shows a set-up contest to a commissioner under Contests, and to no member', async () => {
    primeMocks({ role: 'COMMISSIONER', contests: [contest('draft', 'Super Bowl Squares', 'DRAFT')] });
    const { unmount } = renderLeagueHome();
    expect(await screen.findByTestId('league-home-contest-draft-status')).toHaveTextContent(/^Set up/);
    unmount();

    primeMocks({ contests: [contest('draft', 'Super Bowl Squares', 'DRAFT')] });
    renderLeagueHome();
    expect(await screen.findByTestId('league-home-contest-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('league-home-contest-draft')).not.toBeInTheDocument();
  });

  it('keeps a titled Contests card with one italic line when no contest is open or live, linking to no contests page', async () => {
    // The current list never holds a final contest, so a league with only finished ones lists none.
    primeMocks({ contests: [] });

    renderLeagueHome();

    const card = within(await screen.findByTestId('league-home-more-contests'));
    expect(card.getByRole('heading', { name: 'Contests' })).toBeInTheDocument();
    expect(card.getByTestId('league-home-contest-empty')).toHaveTextContent('No open or live contests.');
    expect(card.queryByRole('link', { name: /All contests/ })).not.toBeInTheDocument();
  });

  it('shows an error instead of an empty page when the contests cannot be loaded', async () => {
    primeMocks();
    listCurrentContestsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Boom' } } });

    renderLeagueHome();

    expect(await screen.findByText("We couldn't load this league's contests.")).toBeInTheDocument();
    expect(screen.queryByTestId('league-home-more-contests')).not.toBeInTheDocument();
  });

  it('explains that an inactive league is read-only', async () => {
    primeMocks({ isActive: false });

    renderLeagueHome();

    expect(await screen.findByTestId('league-inactive-banner')).toHaveTextContent('This league is not currently active.');
  });

  it('shows the load-error copy with a way back to welcome when the league cannot be loaded', async () => {
    primeMocks();
    getLeagueByCodeMock.mockResolvedValue({
      error: { error: { code: 'LEAGUE_NOT_FOUND', kind: 'NOT_FOUND', message: 'Not found' } },
      response: { status: 404 },
    });

    renderLeagueHome();

    expect(await screen.findByRole('link', { name: 'Back to welcome' })).toHaveAttribute('href', '/welcome');
  });
});

const NEW_LEAGUE_GUIDE: LeagueSetupGuideDto = {
  isShown: true,
  steps: [
    { step: 'INVITE_MEMBERS', isDone: true, doneBy: 'EMAILS_INVITED' },
    { step: 'CHOOSE_FAVORITES', isDone: false, doneBy: null },
    { step: 'CHOOSE_CHAMPIONSHIPS', isDone: false, doneBy: null },
    { step: 'REVIEW_SETTINGS', isDone: false, doneBy: null },
    { step: 'CREATE_CONTEST', isDone: false, doneBy: null },
  ],
};

describe('League Home setup guide (issue 2705)', () => {
  it('shows a new league\'s commissioner the guide in place of the empty contests line, each step as the API answers it, linking each open step to its screen', async () => {
    primeMocks({ role: 'COMMISSIONER', setupGuide: NEW_LEAGUE_GUIDE });

    renderLeagueHome();

    const guide = within(await screen.findByTestId('league-setup-guide'));
    expect(guide.getByRole('heading', { name: 'Get your league going' })).toBeInTheDocument();
    expect(guide.getByTestId('league-setup-step-INVITE_MEMBERS')).toHaveTextContent('Invite your members');
    expect(guide.getByTestId('league-setup-step-INVITE_MEMBERS')).toHaveTextContent('Invitations sent');
    expect(guide.getByTestId('league-setup-step-INVITE_MEMBERS-done')).toHaveTextContent('Done');
    expect(guide.getByTestId('league-setup-step-CHOOSE_FAVORITES-go')).toHaveAttribute('href', '/league/BIGDAWGS/admin/event-emails/edit');
    expect(guide.getByTestId('league-setup-step-CHOOSE_FAVORITES')).toHaveTextContent('Pick your favorite sports');
    expect(guide.getByTestId('league-setup-step-CHOOSE_CHAMPIONSHIPS')).toHaveTextContent('Turn on your championship and cups');
    expect(guide.getByTestId('league-setup-step-CHOOSE_CHAMPIONSHIPS-go')).toHaveAttribute('href', '/league/BIGDAWGS/admin/championships/edit');
    expect(guide.getByTestId('league-setup-step-REVIEW_SETTINGS-go')).toHaveAttribute('href', '/league/BIGDAWGS/admin');
    expect(guide.getByTestId('league-setup-step-CREATE_CONTEST-go')).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/new');
    expect(screen.queryByTestId('league-home-more-contests')).not.toBeInTheDocument();
  });

  it('opens Championship settings from the championships step, telling that page to come back here', async () => {
    primeMocks({ role: 'COMMISSIONER', setupGuide: NEW_LEAGUE_GUIDE });

    renderLeagueHome();
    fireEvent.click(await screen.findByTestId('league-setup-step-CHOOSE_CHAMPIONSHIPS-go'));

    expect(await screen.findByTestId('championship-settings-destination')).toHaveTextContent('returns to the guide');
  });

  it('never reads or shows the guide for a member, whose empty contests line stays', async () => {
    primeMocks({ setupGuide: NEW_LEAGUE_GUIDE });

    renderLeagueHome();

    expect(await screen.findByTestId('league-home-contest-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('league-setup-guide')).not.toBeInTheDocument();
    expect(getLeagueSetupGuideMock).not.toHaveBeenCalled();
  });

  it('shows nothing of the guide when the API says it is not shown', async () => {
    primeMocks({ role: 'COMMISSIONER', setupGuide: { ...NEW_LEAGUE_GUIDE, isShown: false } });

    renderLeagueHome();

    expect(await screen.findByTestId('league-home-contest-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('league-setup-guide')).not.toBeInTheDocument();
  });

  it('hides the guide for good after the commissioner confirms Hide guide, and the API answers it no longer shown', async () => {
    primeMocks({ role: 'COMMISSIONER', setupGuide: NEW_LEAGUE_GUIDE });
    dismissLeagueSetupGuideMock.mockResolvedValue(apiSuccess({ guide: { ...NEW_LEAGUE_GUIDE, isShown: false } }));

    renderLeagueHome();
    fireEvent.click(await screen.findByTestId('league-setup-guide-hide'));
    getLeagueSetupGuideMock.mockResolvedValue(apiSuccess({ guide: { ...NEW_LEAGUE_GUIDE, isShown: false } }));
    fireEvent.click(await screen.findByTestId('league-setup-guide-hide-confirm'));

    expect(await screen.findByTestId('league-home-contest-empty')).toBeInTheDocument();
    expect(dismissLeagueSetupGuideMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
    expect(screen.getByTestId('app-toast')).toHaveTextContent('Setup guide hidden');
    expect(screen.queryByTestId('league-setup-guide')).not.toBeInTheDocument();
  });
});

describe('League Home setup guide done facts and failures (issue 2705)', () => {
  it('names what made each step done as the API says: members joined, favorites chosen, championships chosen, confirmed settings and a contest set up', async () => {
    primeMocks({ role: 'COMMISSIONER', setupGuide: { isShown: true, steps: [
      { step: 'INVITE_MEMBERS', isDone: true, doneBy: 'MEMBERS_JOINED' },
      { step: 'CHOOSE_FAVORITES', isDone: true, doneBy: 'FAVORITES_CHOSEN' },
      { step: 'CHOOSE_CHAMPIONSHIPS', isDone: true, doneBy: 'CHAMPIONSHIPS_CHOSEN' },
      { step: 'REVIEW_SETTINGS', isDone: true, doneBy: 'SETTINGS_CONFIRMED' },
      { step: 'CREATE_CONTEST', isDone: true, doneBy: 'CONTEST_SET_UP' },
    ] } });

    renderLeagueHome();

    const guide = within(await screen.findByTestId('league-setup-guide'));
    expect(guide.getByTestId('league-setup-step-INVITE_MEMBERS')).toHaveTextContent('Members joined');
    expect(guide.getByTestId('league-setup-step-CHOOSE_FAVORITES')).toHaveTextContent('Favorites chosen');
    expect(guide.getByTestId('league-setup-step-CHOOSE_CHAMPIONSHIPS')).toHaveTextContent('Championship and cups chosen');
    expect(guide.getByTestId('league-setup-step-REVIEW_SETTINGS')).toHaveTextContent('Settings confirmed');
    expect(guide.getByTestId('league-setup-step-CREATE_CONTEST')).toHaveTextContent('Contest set up');
  });

  it('names a join link as what made the invite step done', async () => {
    primeMocks({ role: 'COMMISSIONER', setupGuide: { ...NEW_LEAGUE_GUIDE, steps: [
      { step: 'INVITE_MEMBERS', isDone: true, doneBy: 'JOIN_LINK_READY' },
      ...NEW_LEAGUE_GUIDE.steps.slice(1),
    ] } });

    renderLeagueHome();

    expect(await screen.findByTestId('league-setup-step-INVITE_MEMBERS')).toHaveTextContent('Join link ready');
  });

  it('shows no guide when its read fails, keeping the empty contests line', async () => {
    primeMocks({ role: 'COMMISSIONER', setupGuide: NEW_LEAGUE_GUIDE });
    getLeagueSetupGuideMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Guide is down' } } });

    renderLeagueHome();

    expect(await screen.findByTestId('league-home-contest-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('league-setup-guide')).not.toBeInTheDocument();
  });

  it('keeps the Hide guide dialog open with the reason when hiding fails', async () => {
    primeMocks({ role: 'COMMISSIONER', setupGuide: NEW_LEAGUE_GUIDE });
    dismissLeagueSetupGuideMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Could not hide' } } });

    renderLeagueHome();
    fireEvent.click(await screen.findByTestId('league-setup-guide-hide'));
    fireEvent.click(await screen.findByTestId('league-setup-guide-hide-confirm'));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByTestId('league-setup-guide-hide-confirm')).toBeInTheDocument();
    expect(screen.getByTestId('league-setup-guide')).toBeInTheDocument();
  });
});

