import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TeamIconKey } from '@poolmaster/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes, useNavigate } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listLeagueSquadsQueryKey } from '@/lib/api';
import { getTeamIconOption } from '@/features/teams/team-icon-catalog';
import { bindApiMocks } from '@/test/msw-api';
import { DataMemoryRouter } from '@/test/data-memory-router';
import { AuthProvider } from '@/features/auth/auth-provider';
import { Toaster } from '@/features/shared/ui';
import { JoinLeaguePage } from './join-league-page';
import {
  acceptInvitationData,
  apiSuccess,
  buildAcceptedLeagueMembership,
  buildCurrentUser,
  buildInvitationPreview,
  getInvitationPreviewData,
} from './test/fixtures';

const {
  acceptInvitationMock,
  getCurrentUserMock,
  getInvitationPreviewMock,
  getLeagueMock,
  getLeagueSquadMock,
  listLeagueSquadsMock,
  logoutUserMock,
  mockLogger,
  refreshTokenMock,
  updateLeagueSquadMock,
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
    acceptInvitationMock: vi.fn(),
    getCurrentUserMock: vi.fn(),
    getInvitationPreviewMock: vi.fn(),
    getLeagueMock: vi.fn(),
    getLeagueSquadMock: vi.fn(),
    listLeagueSquadsMock: vi.fn(),
    logoutUserMock: vi.fn(),
    mockLogger: logger,
    refreshTokenMock: vi.fn(),
    updateLeagueSquadMock: vi.fn(),
  };
});

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

bindApiMocks({
  acceptInvitation: acceptInvitationMock,
  getUser: getCurrentUserMock,
  getInvitationPreview: getInvitationPreviewMock,
  getLeague: getLeagueMock,
  getLeagueSquad: getLeagueSquadMock,
  listLeagueSquads: listLeagueSquadsMock,
  logoutUser: logoutUserMock,
  refreshToken: refreshTokenMock,
  updateLeagueSquad: updateLeagueSquadMock,
});

/** Stands in for League Home. */
function LeagueDestination() {
  return <div data-testid="league-destination" />;
}

/** The join is one request (#3131): the page reads no league or team and saves no team after it. */
function expectNoCallBesideTheJoin() {
  expect(getLeagueMock).not.toHaveBeenCalled();
  expect(getLeagueSquadMock).not.toHaveBeenCalled();
  expect(listLeagueSquadsMock).not.toHaveBeenCalled();
  expect(updateLeagueSquadMock).not.toHaveBeenCalled();
}

/** Stands in for a second invite link followed while the join page is open. */
function FollowOtherInvite() {
  const navigate = useNavigate();
  return <button data-testid="follow-other-invite" onClick={() => void navigate('/invite/OTHER456')} type="button">Other invite</button>;
}

function renderJoinLeaguePage(initialEntry = '/invite/LEAGUE123') {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  const view = render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <DataMemoryRouter initialEntries={[initialEntry]}>
          <FollowOtherInvite />
          <Routes>
            <Route element={<JoinLeaguePage />} path="/invite/:inviteCode" />
            <Route element={<LeagueDestination />} path="/league/:leagueCode" />
          </Routes>
          <Toaster />
        </DataMemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}

describe('pool-master-rop.23: JoinLeaguePage generated DTO fixtures', () => {
  afterEach(() => {
    acceptInvitationMock.mockReset();
    getCurrentUserMock.mockReset();
    getInvitationPreviewMock.mockReset();
    getLeagueMock.mockReset();
    getLeagueSquadMock.mockReset();
    listLeagueSquadsMock.mockReset();
    logoutUserMock.mockReset();
    refreshTokenMock.mockReset();
    updateLeagueSquadMock.mockReset();
    mockLogger.debug.mockReset();
    mockLogger.info.mockReset();
    mockLogger.warn.mockReset();
    mockLogger.error.mockReset();
  });

  it('asks before dropping what was typed for another invite, which then starts with a blank team name and the default icon', async () => {
    getCurrentUserMock.mockResolvedValue(apiSuccess({
      user: buildCurrentUser({ firstName: 'Derek', lastName: 'Dorazio' }),
    }));
    refreshTokenMock.mockResolvedValue({ data: null });
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(
      buildInvitationPreview(),
    )));
    renderJoinLeaguePage();

    const nameInput = await screen.findByTestId('join-league-team-teamName');
    fireEvent.change(nameInput, { target: { value: 'Typed For The First League' } });
    fireEvent.click(screen.getByTestId('join-league-team-teamIconKey-toggle'));
    fireEvent.click(screen.getByTestId(`join-league-team-teamIconKey-${TeamIconKey.TURBO_TURTLE_MIDNIGHT}`));

    fireEvent.click(screen.getByTestId('follow-other-invite'));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));

    await waitFor(() => expect(screen.getByTestId('join-league-team-teamName')).toHaveValue(''));
    expect(screen.getByTestId('join-league-team-teamIconKey-chosen')).toHaveTextContent(getTeamIconOption(TeamIconKey.CAPTAIN_SMILE_FIELD).label);
  });

  it('sends the chosen team name and icon with the join in one request, and saves nothing after it', async () => {
    getCurrentUserMock.mockResolvedValue(apiSuccess({
      user: buildCurrentUser({
        email: 'derek@example.com',
        username: 'derek@example.com',
        firstName: 'Derek',
        lastName: 'Dorazio',
        createdAt: '2026-04-16T00:00:00.000Z',
      }),
    }));
    refreshTokenMock.mockResolvedValue({ data: null });
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(
      buildInvitationPreview(),
    )));
    acceptInvitationMock.mockResolvedValue(apiSuccess(acceptInvitationData(
      buildAcceptedLeagueMembership(),
    )));

    renderJoinLeaguePage();

    await screen.findByTestId('join-league-team-form');
    fireEvent.change(screen.getByTestId('join-league-team-teamName'), {
      target: { value: 'Beer Bellies' },
    });
    fireEvent.click(screen.getByTestId('join-league-team-teamIconKey-toggle'));
    fireEvent.click(screen.getByTestId(`join-league-team-teamIconKey-${TeamIconKey.TURBO_TURTLE_MIDNIGHT}`));
    fireEvent.click(screen.getByTestId('join-league-team-save'));

    await screen.findByTestId('league-destination');
    expect(screen.getByTestId('app-toast')).toHaveTextContent('You joined Big Dawgs');
    expect(acceptInvitationMock).toHaveBeenCalledWith({
      body: { inviteCode: 'LEAGUE123', teamName: 'Beer Bellies', teamIconKey: TeamIconKey.TURBO_TURTLE_MIDNIGHT },
    });
    expectNoCallBesideTheJoin();
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.objectContaining<Record<string, unknown>>({
        action: 'leagueInvite.accept.succeeded',
      }),
      expect.any(String),
    );
  });

  it('pool-master-rop.23: shows the rejection message when accepting the invitation fails with an expected error payload', async () => {
    getCurrentUserMock.mockResolvedValue(apiSuccess({
      user: buildCurrentUser({
        email: 'derek@example.com',
        username: 'derek@example.com',
        firstName: 'Derek',
        lastName: 'Dorazio',
        createdAt: '2026-04-16T00:00:00.000Z',
      }),
    }));
    refreshTokenMock.mockResolvedValue({ data: null });
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(
      buildInvitationPreview(),
    )));
    acceptInvitationMock.mockResolvedValue({
      error: {
        error: {
          code: 'LEAGUE_INVITATION_ALREADY_ACCEPTED',
          kind: 'INVALID_LINK', message: 'This invitation has already been accepted.',
        },
      },
    });

    renderJoinLeaguePage();

    await screen.findByTestId('join-league-team-form');
    fireEvent.click(screen.getByTestId('join-league-team-save'));

    await screen.findByText('This invitation has already been accepted.');
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'leagueInvite.accept.failed',
      }),
      expect.any(String),
    );
  });
});

describe('Joining a league from an invite link', () => {
  afterEach(() => {
    for (const mock of [
      acceptInvitationMock, getCurrentUserMock, getInvitationPreviewMock, getLeagueMock, getLeagueSquadMock, listLeagueSquadsMock,
      logoutUserMock, refreshTokenMock, updateLeagueSquadMock,
    ]) {
      mock.mockReset();
    }
  });

  function signIn() {
    getCurrentUserMock.mockResolvedValue(apiSuccess({
      user: buildCurrentUser({ firstName: 'Derek', lastName: 'Dorazio' }),
    }));
    refreshTokenMock.mockResolvedValue({ data: null });
  }

  it('asks a signed-out visitor to sign in or create an account, returning them to this invite, with no join button', async () => {
    getCurrentUserMock.mockResolvedValue({ error: { error: { code: 'AUTH_SESSION_REQUIRED', kind: 'NOT_SIGNED_IN', message: 'Sign in.' } } });
    refreshTokenMock.mockResolvedValue({ error: { error: { code: 'AUTH_SESSION_REQUIRED', kind: 'NOT_SIGNED_IN', message: 'Sign in.' } } });
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));

    renderJoinLeaguePage();

    expect(await screen.findByRole('heading', { name: 'Join Big Dawgs' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'Create account' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Join league' })).not.toBeInTheDocument();
    // The invitation card says it all: no sentence asks them to come back, and no way back sits beside the two actions.
    expect(screen.getByTestId('invitation-card-league')).toHaveTextContent('Big Dawgs');
    expect(screen.queryByText(/come back|Sign in or create an account first/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Back to home' })).not.toBeInTheDocument();
  });

  it('says the invitation could not be loaded and offers no join button when the preview fails', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Something broke' } }, status: 500 });

    renderJoinLeaguePage();

    expect(await screen.findByText('We could not load this invitation.')).toBeInTheDocument();
    expect(screen.getByTestId('join-league-error')).toContainElement(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.queryByRole('button', { name: 'Join league' })).not.toBeInTheDocument();
  });

  it.each([
    ['EXPIRED', 'This invitation has expired', 'Ask the commissioner for a new one.'],
    ['REVOKED', 'This invitation was withdrawn', 'Ask the commissioner for a new one.'],
    ['ACCEPTED', 'This invitation was already used', 'Open your leagues to reach it.'],
  ] as const)('shows a dead-link page for a %s invitation and offers no join button', async (status, title, body) => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview({ status, canAccept: false }))));

    renderJoinLeaguePage();

    expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument();
    expect(screen.getByText(body)).toBeInTheDocument();
    expect(screen.getByTestId('join-league-ended')).toHaveAttribute('data-kind', 'expired');
    expect(screen.queryByRole('button', { name: 'Join league' })).not.toBeInTheDocument();
    expect(acceptInvitationMock).not.toHaveBeenCalled();
  });

  it('shows the not-found dead-link page for an invite code the server does not know, instead of a Try again', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue({ error: { error: { code: 'LEAGUE_INVITATION_NOT_FOUND', kind: 'NOT_FOUND', message: 'Not found.' } }, status: 404 });

    renderJoinLeaguePage();

    expect(await screen.findByRole('heading', { name: "This invitation link doesn't work" })).toBeInTheDocument();
    expect(screen.getByTestId('join-league-not-found')).toHaveAttribute('data-kind', 'notFound');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('heads the page at level 1 and both of its sections at level 2, so a screen reader hears no level skipped', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));

    renderJoinLeaguePage();

    expect(await screen.findByRole('heading', { level: 1, name: 'Join Big Dawgs' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['Invitation', 'Your team']);
  });

  it('puts the team name and icon in a titled Your team section, with how teams work behind its (?), not in a hand-drawn box', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));

    renderJoinLeaguePage();

    const section = await screen.findByRole('region', { name: 'Your team' });
    expect(section).toHaveClass('rounded-lg');
    expect(screen.getByTestId('join-league-team-section-help')).toBeInTheDocument();
    expect(screen.queryByText(/Every member plays in the league as a team/)).not.toBeInTheDocument();
    expect(within(section).getByRole('button', { name: 'Change your icon' })).toBeInTheDocument();
    expect(screen.queryByTestId('team-icon-palette')).not.toBeInTheDocument();
    expect(screen.getByTestId('invitation-context-card')).toHaveClass('rounded-lg');
  });

  it('joins with a name of only spaces by leaving the name out, keeping the name the API gives the new team', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));
    acceptInvitationMock.mockResolvedValue(apiSuccess(acceptInvitationData(buildAcceptedLeagueMembership())));

    renderJoinLeaguePage();

    fireEvent.change(await screen.findByRole('textbox', { name: /^Your team name/ }), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join league' }));

    expect(await screen.findByTestId('league-destination')).toBeInTheDocument();
    expect(acceptInvitationMock).toHaveBeenCalledWith({
      body: { inviteCode: 'LEAGUE123', teamIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD },
    });
    expectNoCallBesideTheJoin();
  });

  it('re-reads the joined league\'s teams after a join, and leaves another league\'s teams as they were', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));
    acceptInvitationMock.mockResolvedValue(apiSuccess(acceptInvitationData(buildAcceptedLeagueMembership({ leagueId: 'league-joined' }))));
    const { queryClient } = renderJoinLeaguePage();
    const joinedTeams = listLeagueSquadsQueryKey({ path: { id: 'league-joined' } });
    const otherTeams = listLeagueSquadsQueryKey({ path: { id: 'league-other' } });
    queryClient.setQueryData(joinedTeams, { squads: [] });
    queryClient.setQueryData(otherTeams, { squads: [] });

    fireEvent.click(await screen.findByRole('button', { name: 'Join league' }));

    expect(await screen.findByTestId('league-destination')).toBeInTheDocument();
    await waitFor(() => expect(queryClient.getQueryState(joinedTeams)?.isInvalidated).toBe(true));
    expect(queryClient.getQueryState(otherTeams)?.isInvalidated).toBe(false);
  });

  it('joins with no team name when the viewer leaves it blank, sending only the icon shown as chosen', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));
    acceptInvitationMock.mockResolvedValue(apiSuccess(acceptInvitationData(buildAcceptedLeagueMembership())));

    renderJoinLeaguePage();

    await waitFor(() => expect(screen.getByRole('textbox', { name: /^Your team name/ })).toHaveValue(''));
    fireEvent.click(screen.getByRole('button', { name: 'Join league' }));

    expect(await screen.findByTestId('league-destination')).toBeInTheDocument();
    expect(acceptInvitationMock).toHaveBeenCalledTimes(1);
    expect(acceptInvitationMock).toHaveBeenCalledWith({
      body: { inviteCode: 'LEAGUE123', teamIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD },
    });
    expectNoCallBesideTheJoin();
  });

  it('tells a viewer already in the invite\'s league that they are a member of it, with the way to it, when the API refuses the join', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));
    acceptInvitationMock.mockResolvedValue({
      error: { error: { code: 'LEAGUE_ALREADY_MEMBER', kind: 'CONFLICT', message: 'You are already a member of this league', details: { offers: 'GO_TO_LEAGUE' } } },
    });

    renderJoinLeaguePage();

    fireEvent.click(await screen.findByRole('button', { name: 'Join league' }));

    await waitFor(() => expect(screen.getByTestId('join-league-team-message')).toHaveTextContent('You are already a member of this league.'));
    fireEvent.click(screen.getByRole('link', { name: 'Go to league' }));
    expect(await screen.findByTestId('league-destination')).toBeInTheDocument();
  });

  it('keeps the viewer on the join page with the refusal at the team name when it is taken, and joins once they change it', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));
    acceptInvitationMock.mockResolvedValueOnce({
      error: { error: { code: 'SQUAD_NAME_TAKEN', kind: 'CONFLICT', message: 'Someone in this league already uses the name "Taken Name"', details: { field: 'teamName' } } },
    });
    acceptInvitationMock.mockResolvedValueOnce(apiSuccess(acceptInvitationData(buildAcceptedLeagueMembership())));

    renderJoinLeaguePage();

    const nameInput = await screen.findByRole('textbox', { name: /^Your team name/ });
    fireEvent.change(nameInput, { target: { value: 'Taken Name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join league' }));

    await waitFor(() => expect(nameInput).toHaveAccessibleDescription(/Someone in this league already uses that name\./));
    // Join can be pressed from the phone's bar, far from the field, so the field takes focus.
    expect(nameInput).toHaveFocus();
    expect(screen.queryByTestId('league-destination')).not.toBeInTheDocument();

    fireEvent.change(nameInput, { target: { value: 'Fresh Name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join league' }));

    expect(await screen.findByTestId('league-destination')).toBeInTheDocument();
    expect(acceptInvitationMock).toHaveBeenLastCalledWith({
      body: { inviteCode: 'LEAGUE123', teamName: 'Fresh Name', teamIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD },
    });
    expectNoCallBesideTheJoin();
  });
});
