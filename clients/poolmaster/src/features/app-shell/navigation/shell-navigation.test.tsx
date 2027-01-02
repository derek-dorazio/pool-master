import { PRODUCT_NAME } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/features/auth/auth-provider';
import {
  apiSuccess,
  buildCurrentUser,
  buildLeague,
  buildLeagueMembership,
  buildLeagueSquadMember,
  getLeagueByCodeData,
} from '@/features/leagues/test/fixtures';
import { bindApiMocks } from '@/test/msw-api';
import { ManageShellNavigation } from '@/test/manage-shell';
import { ShellNavigation } from './shell-navigation';

/** The title the built page came with, before the app writes any. */
const BUILT_TITLE = 'Built page title';
document.title = BUILT_TITLE;

const getCurrentUserMock = vi.fn();
const getLeagueByCodeMock = vi.fn();
const getContestMock = vi.fn();
const getCurrentChampionshipYearMock = vi.fn();
const refreshTokenMock = vi.fn();
const countFindingsMock = vi.fn();
const getEventMock = vi.fn();

bindApiMocks({
  getUser: getCurrentUserMock,
  getLeagueByCode: getLeagueByCodeMock,
  getContest: getContestMock,
  getCurrentChampionshipYear: getCurrentChampionshipYearMock,
  refreshToken: refreshTokenMock,
  countProviderSyncFindings: countFindingsMock,
  getEvent: getEventMock,
});

function showShellAt(path: string, { hasSquad = true, managesLeague = false, signedOut = false }: { hasSquad?: boolean; managesLeague?: boolean; signedOut?: boolean } = {}) {
  getCurrentUserMock.mockResolvedValue(signedOut ? { error: { error: { code: 'AUTH_SESSION_REQUIRED', message: 'Sign in' } } } : apiSuccess({ user: buildCurrentUser() }));
  refreshTokenMock.mockResolvedValue({ data: null });
  getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(buildLeague(), {
    membership: buildLeagueMembership({ role: managesLeague ? 'COMMISSIONER' : 'MEMBER' }),
    managesLeague,
    squadMembership: hasSquad ? buildLeagueSquadMember({ squadId: 'team-1' }) : null,
    squadName: "Derek's Great Golf Guys",
  })));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={[path]}>
          <ShellNavigation />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

describe('ShellNavigation', () => {
  afterEach(() => {
    getCurrentUserMock.mockReset();
    getLeagueByCodeMock.mockReset();
    getContestMock.mockReset();
    getCurrentChampionshipYearMock.mockReset();
    refreshTokenMock.mockReset();
    countFindingsMock.mockReset();
    getEventMock.mockReset();
  });

  it('draws the league bar from the map on a league page, with the page\'s item marked current', async () => {
    showShellAt('/league/BIGDAWGS/teams');

    const bar = await screen.findByRole('navigation', { name: 'League' });
    expect(bar).toHaveAttribute('data-mode', 'light');
    expect(within(bar).getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/league/BIGDAWGS');
    expect(within(bar).getByRole('link', { name: 'Members' })).toHaveAttribute('aria-current', 'page');
    expect(await within(bar).findByRole('link', { name: 'My team' })).toHaveAttribute('href', '/league/BIGDAWGS/team');
    expect(getContestMock).not.toHaveBeenCalled();
    expect(getCurrentChampionshipYearMock).not.toHaveBeenCalled();
  });

  it('draws the Championships views as the second row, with the bar item over them marked as their part', async () => {
    showShellAt('/league/BIGDAWGS/championships/2026/trophies');

    const second = await screen.findByTestId('navigation-bar-second');
    expect(within(second).getByRole('link', { name: 'Trophy case' })).toHaveAttribute('aria-current', 'page');
    expect(within(second).getByRole('link', { name: 'Points race' })).toHaveAttribute('href', '/league/BIGDAWGS/championships/2026/race');
    expect(screen.getByRole('link', { name: 'Championships' })).toHaveAttribute('aria-current', 'true');
    expect(getCurrentChampionshipYearMock).not.toHaveBeenCalled();
  });

  it('opens the year views at the league\'s current year on All years, which names no year', async () => {
    getCurrentChampionshipYearMock.mockResolvedValue(apiSuccess({ currentYear: 2026 }));

    showShellAt('/league/BIGDAWGS/history');

    expect(await screen.findByRole('link', { name: 'Trophy case' })).toHaveAttribute('href', '/league/BIGDAWGS/championships');
    await vi.waitFor(() => expect(screen.getByRole('link', { name: 'Trophy case' })).toHaveAttribute('href', '/league/BIGDAWGS/championships/2026/trophies'));
  });

  it('offers Commissioner tools at the end of the bar to a viewer the API says manages the league', async () => {
    showShellAt('/league/BIGDAWGS', { managesLeague: true });

    expect(await screen.findByRole('link', { name: 'Commissioner tools' })).toHaveAttribute('href', '/league/BIGDAWGS/admin');
  });

  it('offers a member no Commissioner tools', async () => {
    showShellAt('/league/BIGDAWGS');

    await screen.findByRole('link', { name: 'My team' });
    expect(screen.queryByRole('link', { name: 'Commissioner tools' })).not.toBeInTheDocument();
  });

  it('reads a contest for its page\'s way back, and shows none until it answers', async () => {
    getContestMock.mockResolvedValue(apiSuccess({ contest: { id: 'c1', historyYear: 2025 } }));

    showShellAt('/league/BIGDAWGS/contests/c1');

    expect(screen.queryByTestId('navigation-way-back')).not.toBeInTheDocument();
    const wayBack = await screen.findByTestId('navigation-way-back');
    expect(wayBack).toHaveAccessibleName('My team');
    expect(wayBack).toHaveAttribute('href', expect.stringMatching(/^\/league\/BIGDAWGS\/team\?/));
    expect(getContestMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the second row in place while the contest is read, then goes back to Home when the read fails', async () => {
    getContestMock.mockRejectedValue(new Error('contest read failed'));

    showShellAt('/league/BIGDAWGS/contests/c1');

    expect(await screen.findByTestId('navigation-bar-second')).toBeInTheDocument();
    const wayBack = await screen.findByTestId('navigation-way-back');
    expect(wayBack).toHaveAccessibleName('Home');
    expect(wayBack).toHaveAttribute('href', '/league/BIGDAWGS');
  });

  it('goes back from an entry\'s page to its contest, named once the contest has been read', async () => {
    getContestMock.mockResolvedValue(apiSuccess({ contest: { id: 'c1', name: 'Masters Pool', historyYear: null } }));

    showShellAt('/league/BIGDAWGS/contests/c1/entries/e1');

    expect(await screen.findByTestId('navigation-way-back')).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByTestId('navigation-way-back')).toHaveAccessibleName('Masters Pool'));
    expect(screen.getByTestId('navigation-way-back')).toHaveAttribute('href', '/league/BIGDAWGS/contests/c1');
  });

  it('draws the Commissioner tools bar on a tools page for a viewer who manages the league: the way out first, the mode named, Settings open on its pages', async () => {
    showShellAt('/league/BIGDAWGS/admin', { managesLeague: true });

    const bar = await screen.findByRole('navigation', { name: 'Commissioner tools' });
    expect(bar).toHaveAttribute('data-mode', 'tools');
    expect(within(bar).getAllByRole('link')[0]).toHaveAccessibleName('League');
    expect(screen.getByTestId('commissioner-tools-back')).toHaveAttribute('href', '/league/BIGDAWGS');
    expect(screen.getByTestId('navigation-bar-mode')).toHaveTextContent('Commissioner tools');
    expect(screen.getByTestId('commissioner-tools-menu-settings')).toHaveAttribute('aria-current', 'true');
    expect(within(screen.getByTestId('navigation-bar-second')).getByRole('link', { name: 'General' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('navigation', { name: 'League' })).not.toBeInTheDocument();
  });

  it('goes back from a managed contest to Contests without reading the contest', async () => {
    showShellAt('/league/BIGDAWGS/admin/contests/c1/edit', { managesLeague: true });

    expect(await screen.findByTestId('navigation-way-back')).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests');
    expect(screen.getByTestId('navigation-way-back')).toHaveAccessibleName('Contests');
    expect(getContestMock).not.toHaveBeenCalled();
  });

  it('draws no bar on a tools address for a member who does not manage the league, whom the route sends back', async () => {
    showShellAt('/league/BIGDAWGS/admin/invites', { managesLeague: false });

    await vi.waitFor(() => expect(getLeagueByCodeMock).toHaveBeenCalled());
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it.each(['/welcome', '/manage/findings'])('draws nothing at %s, outside a league', (path) => {
    showShellAt(path);

    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it.each([
    ['/my-account', 'Profile', 'My account'],
    ['/my-account/preferences', 'Preferences', 'Preferences'],
    ['/my-account/sign-in', 'Sign in and security', 'Sign in and security'],
    ['/my-account/emails', 'Email notifications', 'Email notifications'],
    ['/my-account/payments', 'Payments', 'Payments'],
    ['/my-account/account', 'Account', 'Account'],
  ])('draws the My account bar at %s with its row\'s %s item lit, and titles the tab', async (path, item, tabTitle) => {
    showShellAt(path);

    const bar = await screen.findByRole('navigation', { name: 'My account' });
    expect(bar).toHaveAttribute('data-mode', 'light');
    expect(within(bar).getByRole('link', { name: item, current: 'page' })).toHaveAttribute('href', path);
    expect(within(bar).queryByTestId('navigation-way-back')).not.toBeInTheDocument();
    expect(document.title).toBe(`${tabTitle} · ${PRODUCT_NAME}`);
  });

  it('draws no Manage bar for a signed-in user who is not a root admin, whom the route sends away', async () => {
    showShellAt('/manage/findings');

    await vi.waitFor(() => expect(getCurrentUserMock).toHaveBeenCalled());
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(countFindingsMock).not.toHaveBeenCalled();
  });
});

/** Manage's bar as the shell draws it for a root admin. */
function showManageAt(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <ManageShellNavigation />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('the tab title and description, written by the shell from the page\'s registry row', () => {
  afterEach(() => {
    getCurrentUserMock.mockReset();
    getLeagueByCodeMock.mockReset();
    getContestMock.mockReset();
    refreshTokenMock.mockReset();
  });

  const DESCRIPTION_TAG = '<meta name="description"';

  it('titles a page by its name, then the product', async () => {
    showShellAt('/league/BIGDAWGS/teams');

    await vi.waitFor(() => expect(document.title).toBe('Members · Primetime Commissioner'));
  });

  it('titles a page that has no navigation of its own', async () => {
    showShellAt('/welcome');

    await vi.waitFor(() => expect(document.title).toBe('Your leagues · Primetime Commissioner'));
  });

  it('titles a record\'s page by the page\'s name until the record is read, then by the record\'s own name', async () => {
    let answer: (value: unknown) => void = () => undefined;
    getContestMock.mockReturnValue(new Promise((resolve) => { answer = resolve; }));

    showShellAt('/league/BIGDAWGS/contests/c1');

    await vi.waitFor(() => expect(document.title).toBe('Contest · Primetime Commissioner'));
    await act(async () => { answer(apiSuccess({ contest: { id: 'c1', name: 'Masters Pool', historyYear: null } })); await Promise.resolve(); });
    await vi.waitFor(() => expect(document.title).toBe('Masters Pool · Primetime Commissioner'));
  });

  it('titles a signed-out visitor\'s page and writes its description, with no bar and no league read', async () => {
    showShellAt('/how-to-play', { signedOut: true });

    await vi.waitFor(() => expect(document.title).toBe('How to Play · Primetime Commissioner'));
    expect(document.head.innerHTML).toContain(`${DESCRIPTION_TAG} content="How every contest type works.">`);
    await vi.waitFor(() => expect(getCurrentUserMock).toHaveBeenCalled());
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('draws a signed-out visitor no bar at a league address, and reads no league for one', async () => {
    showShellAt('/league/BIGDAWGS/teams', { signedOut: true });

    await vi.waitFor(() => expect(getCurrentUserMock).toHaveBeenCalled());
    await vi.waitFor(() => expect(document.title).toBe('Members · Primetime Commissioner'));
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(getLeagueByCodeMock).not.toHaveBeenCalled();
  });

  it('writes a page\'s description tag while the page is open, and takes it away after', async () => {
    const { unmount } = showShellAt('/how-to-play');

    await vi.waitFor(() => expect(document.head.innerHTML).toContain(`${DESCRIPTION_TAG} content="How every contest type works.">`));
    unmount();
    expect(document.head.innerHTML).not.toContain(DESCRIPTION_TAG);
  });

  it('writes no description tag for a page whose row has none', async () => {
    showShellAt('/league/BIGDAWGS/teams');

    await vi.waitFor(() => expect(document.title).toBe('Members · Primetime Commissioner'));
    expect(document.head.innerHTML).not.toContain(DESCRIPTION_TAG);
  });

  it('leaves a public event page\'s head to its own built page: the title the document came with is put back, and no description is written', async () => {
    const { unmount } = showShellAt('/league/BIGDAWGS/teams');
    await vi.waitFor(() => expect(document.title).toBe('Members · Primetime Commissioner'));
    unmount();

    showShellAt('/play/football/nfl/championship-weekend');

    await vi.waitFor(() => expect(document.title).toBe(BUILT_TITLE));
    expect(document.head.innerHTML).not.toContain(DESCRIPTION_TAG);
  });

  it('puts the built title back at an address that is no page', async () => {
    const { unmount } = showShellAt('/league/BIGDAWGS/teams');
    await vi.waitFor(() => expect(document.title).toBe('Members · Primetime Commissioner'));
    unmount();

    showShellAt('/nowhere/at/all');

    await vi.waitFor(() => expect(document.title).toBe(BUILT_TITLE));
  });
});

describe('ShellNavigation in Manage', () => {
  afterEach(() => {
    countFindingsMock.mockReset();
    getEventMock.mockReset();
  });

  it('draws the Manage bar for a root admin: the mode named, no way out, and the API\'s count of findings on Findings and its Open page', async () => {
    countFindingsMock.mockResolvedValue(apiSuccess({ needsAction: 4, sportLeagues: [], withoutSportLeague: 0 }));

    showManageAt('/manage/findings');

    const bar = screen.getByRole('navigation', { name: 'Manage' });
    expect(bar).toHaveAttribute('data-mode', 'manage');
    expect(screen.getByTestId('navigation-bar-mode')).toHaveTextContent('Manage');
    expect(within(bar).queryByRole('link', { name: /Exit/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-manage-menu-findings')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('root-admin-findings-tab-open')).toHaveAttribute('aria-current', 'page');
    await vi.waitFor(() => expect(screen.getByTestId('root-admin-manage-menu-findings')).toHaveTextContent('Findings4'));
    expect(screen.getByTestId('root-admin-findings-tab-open')).toHaveTextContent('Open4');
    expect(countFindingsMock).toHaveBeenCalledTimes(1);
  });

  it('reads the findings count again each time a Findings page opens, so a new finding is counted beside its list', async () => {
    countFindingsMock.mockResolvedValue(apiSuccess({ needsAction: 0, sportLeagues: [], withoutSportLeague: 0 }));
    const user = userEvent.setup();
    showManageAt('/manage/providers');
    await vi.waitFor(() => expect(countFindingsMock).toHaveBeenCalledTimes(1));

    countFindingsMock.mockResolvedValue(apiSuccess({ needsAction: 1, sportLeagues: [], withoutSportLeague: 0 }));
    await user.click(screen.getByTestId('root-admin-manage-menu-findings'));
    await vi.waitFor(() => expect(screen.getByTestId('root-admin-findings-tab-open')).toHaveTextContent('Open1'));
    expect(countFindingsMock).toHaveBeenCalledTimes(2);

    await user.click(screen.getByTestId('root-admin-manage-menu-sports'));
    expect(countFindingsMock).toHaveBeenCalledTimes(2);

    countFindingsMock.mockResolvedValue(apiSuccess({ needsAction: 2, sportLeagues: [], withoutSportLeague: 0 }));
    await user.click(screen.getByTestId('root-admin-manage-menu-findings'));
    await vi.waitFor(() => expect(screen.getByTestId('root-admin-manage-menu-findings')).toHaveTextContent('Findings2'));
    expect(countFindingsMock).toHaveBeenCalledTimes(3);
  });

  it('reads the findings count once however long a Manage page stays open, and again when the admin comes back to the browser tab', async () => {
    countFindingsMock.mockResolvedValue(apiSuccess({ needsAction: 3, sportLeagues: [], withoutSportLeague: 0 }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      showManageAt('/manage/plans');
      const findings = screen.getByTestId('root-admin-manage-menu-findings');
      await within(findings).findByText('3');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30 * 60_000);
      });
      expect(countFindingsMock).toHaveBeenCalledTimes(1);

      countFindingsMock.mockResolvedValue(apiSuccess({ needsAction: 5, sportLeagues: [], withoutSportLeague: 0 }));
      act(() => { window.dispatchEvent(new Event('visibilitychange')); });
      expect(await within(findings).findByText('5')).toBeInTheDocument();
      expect(countFindingsMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens Settings on its five pages, each at its own address', () => {
    countFindingsMock.mockResolvedValue(apiSuccess({ needsAction: 0, sportLeagues: [], withoutSportLeague: 0 }));

    showManageAt('/manage/pricing');

    expect(screen.getByTestId('root-admin-manage-menu-settings')).toHaveAttribute('aria-current', 'true');
    const second = within(screen.getByTestId('navigation-bar-second'));
    expect(second.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/manage/providers', '/manage/notifications', '/manage/plans', '/manage/pricing', '/manage/activity',
    ]);
    expect(second.getByRole('link', { name: 'Pricing' })).toHaveAttribute('aria-current', 'page');
    expect(getEventMock).not.toHaveBeenCalled();
  });

  it('goes back from an event to its sport league\'s Events once the event is read, and to Sports when it cannot be read', async () => {
    countFindingsMock.mockResolvedValue(apiSuccess({ needsAction: 0, sportLeagues: [], withoutSportLeague: 0 }));
    getEventMock.mockResolvedValue(apiSuccess({ event: { id: 'e1', sportLeagueId: 'pga', sportLeagueName: 'PGA Tour' } }));

    showManageAt('/manage/sports/golf/events/e1/field');

    expect(screen.queryByTestId('navigation-way-back')).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-event-tab-field')).toHaveAttribute('aria-current', 'page');
    const wayBack = await screen.findByTestId('navigation-way-back');
    expect(wayBack).toHaveAccessibleName('PGA Tour events');
    expect(wayBack).toHaveAttribute('href', '/manage/sports/golf/leagues/pga/events');
  });

  it('goes back to Sports from an event whose read fails', async () => {
    countFindingsMock.mockResolvedValue(apiSuccess({ needsAction: 0, sportLeagues: [], withoutSportLeague: 0 }));
    getEventMock.mockRejectedValue(new Error('event read failed'));

    showManageAt('/manage/sports/golf/events/e1/field');

    expect(await screen.findByTestId('navigation-way-back')).toHaveAttribute('href', '/manage/sports');
  });
});
