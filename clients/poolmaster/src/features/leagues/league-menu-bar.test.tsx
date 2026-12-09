import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { AuthProvider } from '@/features/auth/auth-provider';
import { LeagueMenuBar } from './league-menu-bar';
import { buildLeagueMenuItems } from './league-menu-items';
import {
  apiSuccess,
  buildCurrentUser,
  buildLeague,
  buildLeagueMembership,
  buildLeagueSquadMember,
  getLeagueByCodeData,
} from './test/fixtures';

const getCurrentUserMock = vi.fn();
const getLeagueByCodeMock = vi.fn();
const listLeagueSquadsMock = vi.fn();
const refreshTokenMock = vi.fn();

bindApiMocks({
  getUser: getCurrentUserMock,
  getLeagueByCode: getLeagueByCodeMock,
  listLeagueSquads: listLeagueSquadsMock,
  refreshToken: refreshTokenMock,
});

function renderMenu({
  hasSquad = true,
  isRootAdmin = false,
  leagueRole = 'MEMBER',
  managesLeague = isRootAdmin || leagueRole === 'COMMISSIONER',
  path = '/league/BIGDAWGS',
}: {
  hasSquad?: boolean;
  isRootAdmin?: boolean;
  leagueRole?: 'COMMISSIONER' | 'MEMBER';
  /** What the API answers; as the role and the user say unless given. */
  managesLeague?: boolean;
  path?: string;
} = {}) {
  getCurrentUserMock.mockResolvedValue(apiSuccess({ user: buildCurrentUser({ isRootAdmin }) }));
  refreshTokenMock.mockResolvedValue({ data: null });
  getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(
    buildLeague(),
    {
      membership: buildLeagueMembership({ role: leagueRole }),
      managesLeague,
      squadMembership: hasSquad ? buildLeagueSquadMember({ squadId: 'team-1' }) : null,
      squadName: "Derek's Great Golf Guys",
    },
  )));
  listLeagueSquadsMock.mockResolvedValue(apiSuccess({ squads: [] }));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={[path]}>
          <LeagueMenuBar leagueCode="BIGDAWGS" />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

describe('LeagueMenuBar', () => {
  afterEach(() => {
    getCurrentUserMock.mockReset();
    getLeagueByCodeMock.mockReset();
    listLeagueSquadsMock.mockReset();
    refreshTokenMock.mockReset();
  });

  it('gives members Home, Championships, My team and Members, with no Contests item and Contest types left to Commissioner tools', async () => {
    renderMenu();

    const menu = within(await screen.findByRole('navigation', { name: 'League' }));
    expect(menu.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/league/BIGDAWGS');
    expect(menu.queryByRole('link', { name: 'Contests' })).not.toBeInTheDocument();
    expect(menu.getByRole('link', { name: 'Championships' })).toHaveAttribute('href', '/league/BIGDAWGS/championships');
    expect(menu.queryByRole('link', { name: 'Contest types' })).not.toBeInTheDocument();
    expect(await menu.findByRole('link', { name: 'My team' })).toHaveAttribute('href', '/league/BIGDAWGS/team');
    expect(menu.getByRole('link', { name: 'Members' })).toHaveAttribute('href', '/league/BIGDAWGS/teams');
    expect(menu.getAllByRole('link').map((link) => link.textContent)).toEqual(['Home', 'Championships', 'My team', 'Members']);
  });

  it('labels the viewer\'s own tab "My team", never the team\'s name, reading no team list', async () => {
    renderMenu();

    const menu = within(await screen.findByRole('navigation', { name: 'League' }));
    await menu.findByRole('link', { name: 'My team' });
    expect(menu.queryByRole('link', { name: "Derek's Great Golf Guys" })).not.toBeInTheDocument();
    expect(getLeagueByCodeMock).toHaveBeenCalledTimes(1);
    expect(listLeagueSquadsMock).not.toHaveBeenCalled();
  });

  it('labels the viewer\'s own entry "Yours" when the viewer has no squad in the league', async () => {
    renderMenu({ hasSquad: false });

    const menu = within(await screen.findByRole('navigation', { name: 'League' }));
    await vi.waitFor(() => expect(getLeagueByCodeMock).toHaveBeenCalled());
    expect(menu.getByTestId('league-menu-my-team')).toHaveTextContent('Yours');
    expect(menu.queryByRole('link', { name: 'My team' })).not.toBeInTheDocument();
  });

  it('labels the viewer\'s own entry "Yours" while the league is still loading', async () => {
    renderMenu();
    getLeagueByCodeMock.mockReturnValue(new Promise(() => undefined));

    const menu = within(await screen.findByRole('navigation', { name: 'League' }));
    await vi.waitFor(() => expect(getLeagueByCodeMock).toHaveBeenCalled());
    expect(menu.getByTestId('league-menu-my-team')).toHaveTextContent('Yours');
  });

  it('never shows a member the Commissioner tools button', async () => {
    renderMenu({ leagueRole: 'MEMBER' });

    await screen.findByRole('navigation', { name: 'League' });
    await vi.waitFor(() => expect(getLeagueByCodeMock).toHaveBeenCalled());
    expect(screen.queryByRole('link', { name: /Commissioner tools/ })).not.toBeInTheDocument();
  });

  it('shows a commissioner the Commissioner tools button', async () => {
    renderMenu({ leagueRole: 'COMMISSIONER' });

    expect(await screen.findByRole('link', { name: /Commissioner tools/ })).toHaveAttribute(
      'href',
      '/league/BIGDAWGS/admin',
    );
  });

  it('shows a root admin looking at the league the Commissioner tools button', async () => {
    renderMenu({ isRootAdmin: true, leagueRole: 'MEMBER' });

    expect(await screen.findByRole('link', { name: /Commissioner tools/ })).toBeInTheDocument();
  });

  it('offers Commissioner tools only when the API says the viewer manages the league, whatever their role reads', async () => {
    renderMenu({ leagueRole: 'COMMISSIONER', managesLeague: false });

    expect(await screen.findByRole('link', { name: /Leaderboards|Contests|Home/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Commissioner tools/ })).not.toBeInTheDocument();
  });
});

describe('buildLeagueMenuItems', () => {
  function activeLabel(pathname: string) {
    return buildLeagueMenuItems('BIGDAWGS', pathname).filter((item) => item.isActive).map((item) => item.label);
  }

  it('marks only Home on League Home', () => {
    expect(activeLabel('/league/BIGDAWGS')).toEqual(['Home']);
  });

  it('keeps Home marked on a contest\'s own pages and its entries, Home being where contests are listed', () => {
    expect(activeLabel('/league/BIGDAWGS/contests/contest-1')).toEqual(['Home']);
    expect(activeLabel('/league/BIGDAWGS/contests/contest-1/entries/entry-2')).toEqual(['Home']);
  });

  it('lists four items, neither Contests nor Contest types among them', () => {
    expect(buildLeagueMenuItems('BIGDAWGS', '/league/BIGDAWGS').map((item) => item.label)).toEqual([
      'Home', 'Championships', 'Yours', 'Members',
    ]);
  });

  it('keeps Championships marked on every page of a year, down to a squad\'s cup points', () => {
    expect(activeLabel('/league/BIGDAWGS/championships/2026/race/pga/squads/team-2')).toEqual(['Championships']);
  });

  it('marks Championships, not the viewer\'s own entry, on All years', () => {
    expect(activeLabel('/league/BIGDAWGS/history')).toEqual(['Championships']);
  });

  it('marks Members, not the viewer\'s own entry, on another squad\'s page', () => {
    expect(activeLabel('/league/BIGDAWGS/teams/team-2')).toEqual(['Members']);
  });

  it('labels the viewer\'s own entry "My team" when the viewer has a squad, and "Yours" otherwise', () => {
    const labelOf = (hasSquad?: boolean) => buildLeagueMenuItems('BIGDAWGS', '/league/BIGDAWGS', hasSquad)
      .find((item) => item.testId === 'league-menu-my-team')?.label;

    expect(labelOf(true)).toBe('My team');
    expect(labelOf(false)).toBe('Yours');
    expect(labelOf()).toBe('Yours');
  });
});
