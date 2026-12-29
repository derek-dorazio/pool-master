import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { BracketStandingPage } from './bracket-standing-page';
import { bracketContestFixture, bracketLeagueContextFixture, bracketStandingFixture } from './test/bracket-fixtures';

const { getContestEntryStandingMock, getContestMock, getGamePicksMock, getLeagueMock } = vi.hoisted(() => ({
  getContestEntryStandingMock: vi.fn(),
  getContestMock: vi.fn(),
  getGamePicksMock: vi.fn(),
  getLeagueMock: vi.fn(),
}));

bindApiMocks({
  getContest: getContestMock,
  getContestEntryStanding: getContestEntryStandingMock,
  getGamePicks: getGamePicksMock,
  getLeague: getLeagueMock,
});

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, isRootAdmin: false, user: { id: 'user-1' }, clearSession: vi.fn() }),
}));

function ContestDestination() {
  const { pathname, search } = useLocation();
  return <div data-testid="contest-destination">{`${pathname}${search}`}</div>;
}

function renderPage(entryId = 'entry-2') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/league/BIGDAWGS/contests/contest-1/leaderboard/${entryId}`]}>
        <Routes>
          <Route element={<BracketStandingPage />} path="/league/:leagueCode/contests/:contestId/leaderboard/:entryId" />
          <Route element={<ContestDestination />} path="/league/:leagueCode/contests/:contestId" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('A bracket opened from the leaderboard', () => {
  beforeEach(() => {
    getContestMock.mockResolvedValue({ data: { contest: bracketContestFixture({ status: 'ACTIVE' }) } });
    getContestEntryStandingMock.mockResolvedValue({ data: bracketStandingFixture() });
    getLeagueMock.mockResolvedValue({ data: bracketLeagueContextFixture() });
  });

  it('shows whose bracket it is, where it stands and every pick read-only, from the one read of that entry and no pick sheet', async () => {
    renderPage();

    expect(await screen.findByTestId('bracket-standing-place')).toHaveTextContent('1st');
    expect(screen.getByRole('heading', { name: 'Chalk All The Way' })).toBeInTheDocument();
    expect(screen.getByTestId('bracket-standing-team')).toHaveTextContent('Derek’s Great Golf Guys');
    expect(screen.getByTestId('bracket-standing-points')).toHaveTextContent('12');
    expect(screen.getByTestId('bracket-standing-max')).toHaveTextContent('20');
    expect(screen.getByTestId('bracket-standing-champion')).toHaveTextContent('Duke');
    const board = screen.getByTestId('bracket-board');
    expect(within(board).queryByRole('button', { pressed: false })).not.toBeInTheDocument();
    // Radix tabs switch on the press, as a tap does.
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'National Championship' }));
    expect(screen.getByTestId('bracket-champion')).toHaveTextContent('Duke');
    expect(screen.getByTestId('bracket-view-tiebreaker')).toHaveTextContent('Tiebreaker: 141 total points in the final.');
    expect(screen.queryByText('Yours')).not.toBeInTheDocument();

    expect(getContestEntryStandingMock).toHaveBeenCalledTimes(1);
    expect(getContestEntryStandingMock.mock.calls[0]?.[0]).toMatchObject({ path: { contestId: 'contest-1', entryId: 'entry-2' }, query: { contestSeasonSlotId: 'contest-slot-event-1' } });
    expect(getGamePicksMock).not.toHaveBeenCalled();
  });

  it("marks the viewer's own bracket as theirs, a shared place with a T, and a champion who is out as wrong", async () => {
    const standing = bracketStandingFixture();
    if (standing.standing.kind !== 'BRACKET' || standing.standing.champion === null) throw new Error('expected a bracket with a champion');
    getContestEntryStandingMock.mockResolvedValue({
      data: { ...standing, id: 'entry-1', name: 'Derek’s Bracket', squad: { id: 'squad-1', name: 'Morgan’s Madness' }, position: 2, tied: true, standing: { ...standing.standing, champion: { ...standing.standing.champion, outcome: 'BUSTED' } } },
    });
    renderPage('entry-1');

    expect(await screen.findByText('Yours')).toBeInTheDocument();
    expect(screen.getByTestId('bracket-standing-place')).toHaveTextContent('T2');
    expect(screen.getByTestId('bracket-standing-champion')).toHaveAttribute('data-mark', 'wrong');
  });

  it('shows a dash for a place, points and champion the entry does not have yet', async () => {
    getContestEntryStandingMock.mockResolvedValue({
      data: bracketStandingFixture({ position: null, displayPosition: null, totalText: null, standing: { kind: 'BRACKET', maxPossiblePoints: 0, champion: null } }),
    });
    renderPage();

    expect(await screen.findByTestId('bracket-standing-place')).toHaveTextContent('—');
    expect(screen.getByTestId('bracket-standing-points')).toHaveTextContent('—');
    expect(screen.queryByTestId('bracket-standing-champion')).not.toBeInTheDocument();
  });

  it('offers the way back and no retry for an entry the contest does not have', async () => {
    getContestEntryStandingMock.mockResolvedValueOnce({ error: { error: { code: 'CONTEST_ENTRY_NOT_FOUND', message: 'No such entry.' } }, status: 404 });
    renderPage('entry-9');

    const missing = await screen.findByTestId('bracket-standing-error');
    expect(within(missing).getByRole('link', { name: 'Back to the leaderboard' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-1');
    expect(within(missing).queryByRole('button')).not.toBeInTheDocument();
  });

  it('says picks are not revealed yet, with the way back and no retry, when the bracket is opened before then', async () => {
    getContestEntryStandingMock.mockResolvedValueOnce({ error: { error: { code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN', message: 'Picks are hidden.' } }, status: 400 });
    renderPage();

    const hidden = await screen.findByTestId('bracket-standing-error');
    expect(hidden).toHaveTextContent('Scores appear once picks are revealed.');
    expect(within(hidden).getByRole('link', { name: 'Back to the leaderboard' })).toBeInTheDocument();
    expect(within(hidden).queryByRole('button')).not.toBeInTheDocument();
  });

  it('reads the bracket again from Try again when the read failed', async () => {
    getContestEntryStandingMock.mockResolvedValueOnce({ error: { error: { code: 'INTERNAL', message: 'Boom.' } }, status: 500 });
    renderPage();

    fireEvent.click(within(await screen.findByTestId('bracket-standing-error')).getByRole('button'));
    expect(await screen.findByTestId('bracket-standing-place')).toHaveTextContent('1st');
  });

  it("goes to the contest's own page, the entry opened there, for a contest that is not a bracket, asking for no bracket", async () => {
    getContestMock.mockResolvedValue({ data: { contest: bracketContestFixture({ status: 'ACTIVE', contestType: 'PICK_EM' }) } });
    renderPage();

    expect(await screen.findByTestId('contest-destination')).toHaveTextContent('/league/BIGDAWGS/contests/contest-1?entry=entry-2');
    expect(getContestEntryStandingMock).not.toHaveBeenCalled();
  });

  it('says the contest cannot be found when its read says so', async () => {
    getContestMock.mockResolvedValue({ error: { error: { code: 'CONTEST_NOT_FOUND', message: 'No such contest.' } }, status: 404 });
    renderPage();

    expect(await screen.findByTestId('contest-page-not-found')).toBeInTheDocument();
  });
});
