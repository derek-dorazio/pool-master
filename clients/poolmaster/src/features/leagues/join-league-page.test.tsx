import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SquadMembershipStatus, TeamIconKey } from '@poolmaster/shared/domain';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { AuthProvider } from '@/features/auth/auth-provider';
import { parseRouteState } from '@/routes/route-state';
import { JoinLeaguePage } from './join-league-page';
import {
  acceptInvitationData,
  apiSuccess,
  buildAcceptedLeagueMembership,
  buildCurrentUser,
  buildInvitationPreview,
  buildLeague,
  buildLeagueSquad,
  buildLeagueSquadMember,
  buildMemberUser,
  getInvitationPreviewData,
  getLeagueByCodeData,
  getLeagueSquadFrom,
  updateLeagueSquadData,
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

/** The viewer has joined: the league context names their new team, and that team reads by id. */
function viewerJoinedWith(squads: ReturnType<typeof buildLeagueSquad>[]) {
  getLeagueMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(buildLeague(), {
    squadMembership: buildLeagueSquadMember(),
    squadName: 'Derek Dorazio',
  })));
  getLeagueSquadMock.mockImplementation(getLeagueSquadFrom(squads));
}

/** Stands in for League Home and shows whether the join page asked it to report a failed team setup. */
function LeagueDestination() {
  const { teamSetupFailed = false } = parseRouteState(useLocation().state);
  return <div data-team-setup-failed={String(teamSetupFailed)} data-testid="league-destination" />;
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

  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <FollowOtherInvite />
          <Routes>
            <Route element={<JoinLeaguePage />} path="/invite/:inviteCode" />
            <Route element={<LeagueDestination />} path="/league/:leagueCode" />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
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

  it('offers the icons as the shared palette, which wraps to the card width, and marks only the chosen icon as pressed', async () => {
    getCurrentUserMock.mockResolvedValue(apiSuccess({
      user: buildCurrentUser({ firstName: 'Derek', lastName: 'Dorazio' }),
    }));
    refreshTokenMock.mockResolvedValue({ data: null });
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(
      buildInvitationPreview(),
    )));

    renderJoinLeaguePage();

    const palette = await screen.findByTestId('join-league-icon-palette');
    expect(palette).toHaveAttribute('role', 'group');
    const chosen = screen.getByTestId(`join-league-team-icon-${TeamIconKey.TURBO_TURTLE_MIDNIGHT}`);
    expect(chosen).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(chosen);

    expect(chosen).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId(`join-league-team-icon-${TeamIconKey.CAPTAIN_SMILE_FIELD}`)).toHaveAttribute('aria-pressed', 'false');
  });

  it('starts another invite with a blank team name and the default icon, not the choices made on the one before', async () => {
    getCurrentUserMock.mockResolvedValue(apiSuccess({
      user: buildCurrentUser({ firstName: 'Derek', lastName: 'Dorazio' }),
    }));
    refreshTokenMock.mockResolvedValue({ data: null });
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(
      buildInvitationPreview(),
    )));
    renderJoinLeaguePage();

    const nameInput = await screen.findByTestId('join-league-team-name');
    fireEvent.change(nameInput, { target: { value: 'Typed For The First League' } });
    fireEvent.click(screen.getByTestId(`join-league-team-icon-${TeamIconKey.TURBO_TURTLE_MIDNIGHT}`));

    fireEvent.click(screen.getByTestId('follow-other-invite'));

    await waitFor(() => expect(screen.getByTestId('join-league-team-name')).toHaveValue(''));
    expect(screen.getByTestId(`join-league-team-icon-${TeamIconKey.CAPTAIN_SMILE_FIELD}`)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId(`join-league-team-icon-${TeamIconKey.TURBO_TURTLE_MIDNIGHT}`)).toHaveAttribute('aria-pressed', 'false');
  });

  it('pool-master-rop.23: lets an authenticated member set team name and icon during join', async () => {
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
    viewerJoinedWith([
      buildLeagueSquad({
        name: "Derek Dorazio",
        createdAt: '2026-04-16T00:00:00.000Z',
        updatedAt: '2026-04-16T00:00:00.000Z',
        members: [
          buildLeagueSquadMember({
            user: buildMemberUser({ name: 'Derek Dorazio' }),
            joinedAt: '2026-04-16T00:00:00.000Z',
            createdAt: '2026-04-16T00:00:00.000Z',
            updatedAt: '2026-04-16T00:00:00.000Z',
          }),
        ],
      }),
    ]);
    updateLeagueSquadMock.mockResolvedValue(apiSuccess(updateLeagueSquadData(buildLeagueSquad({
      name: 'Beer Bellies',
      iconKey: TeamIconKey.TURBO_TURTLE_MIDNIGHT,
      createdAt: '2026-04-16T00:00:00.000Z',
      updatedAt: '2026-04-16T00:00:00.000Z',
      members: [],
    }))));

    renderJoinLeaguePage();

    await screen.findByTestId('join-league-page');
    fireEvent.change(screen.getByTestId('join-league-team-name'), {
      target: { value: 'Beer Bellies' },
    });
    fireEvent.click(screen.getByTestId(`join-league-team-icon-${TeamIconKey.TURBO_TURTLE_MIDNIGHT}`));
    fireEvent.click(screen.getByTestId('invite-accept'));

    await waitFor(() =>
      expect(updateLeagueSquadMock).toHaveBeenCalledWith({
        path: { id: 'league-1', squadId: 'team-1' },
        body: { name: 'Beer Bellies', iconKey: TeamIconKey.TURBO_TURTLE_MIDNIGHT },
      }),
    );
    await screen.findByTestId('league-destination');
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'leagueInvite.accept.succeeded',
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- Vitest asymmetric-matcher sentinel, typed any by design.
        data: expect.objectContaining({
          leagueCode: 'BIGDAWGS',
        }),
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
          message: 'This invitation has already been accepted.',
        },
      },
    });

    renderJoinLeaguePage();

    await screen.findByTestId('join-league-page');
    fireEvent.click(screen.getByTestId('invite-accept'));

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

  function viewersNewTeam(overrides: Parameters<typeof buildLeagueSquad>[0] = {}) {
    return buildLeagueSquad({
      name: "Derek Dorazio",
      iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
      members: [buildLeagueSquadMember()],
      ...overrides,
    });
  }

  it('asks a signed-out visitor to sign in or create an account, returning them to this invite, with no join button', async () => {
    getCurrentUserMock.mockResolvedValue({ error: { error: { code: 'AUTH_SESSION_REQUIRED', message: 'Sign in.' } } });
    refreshTokenMock.mockResolvedValue({ error: { error: { code: 'AUTH_SESSION_REQUIRED', message: 'Sign in.' } } });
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
    getInvitationPreviewMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Not found.' } }, status: 404 });

    renderJoinLeaguePage();

    await screen.findByTestId('join-league-page');
    expect(await screen.findByText('We could not load this invitation.')).toBeInTheDocument();
    expect(screen.getByTestId('join-league-invitation-error')).toContainElement(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.queryByRole('button', { name: 'Join league' })).not.toBeInTheDocument();
  });

  it.each([
    ['EXPIRED', 'This invitation has expired', 'Ask the commissioner for a new one.'],
    ['REVOKED', 'This invitation was withdrawn', 'Ask the commissioner for a new one.'],
    ['ACCEPTED', 'This invitation was already used', 'Open your leagues to reach it.'],
  ] as const)('shows a dead-link page for a %s invitation and offers no join button', async (status, title, body) => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview({ status }))));

    renderJoinLeaguePage();

    expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument();
    expect(screen.getByText(body)).toBeInTheDocument();
    expect(screen.getByTestId('invitation-status-page')).toHaveAttribute('data-kind', 'expired');
    expect(screen.queryByRole('button', { name: 'Join league' })).not.toBeInTheDocument();
    expect(acceptInvitationMock).not.toHaveBeenCalled();
  });

  it('shows the not-found dead-link page for an invite code the server does not know, instead of a Retry', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue({ error: { error: { code: 'LEAGUE_INVITATION_NOT_FOUND', message: 'Not found.' } }, status: 404 });

    renderJoinLeaguePage();

    expect(await screen.findByRole('heading', { name: "This invitation link doesn't work" })).toBeInTheDocument();
    expect(screen.getByTestId('invitation-status-page')).toHaveAttribute('data-kind', 'notFound');
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('puts the team name and icon in a titled Your team section, with how teams work behind its (?), not in a hand-drawn box', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));

    renderJoinLeaguePage();

    const section = await screen.findByRole('region', { name: 'Your team' });
    expect(section).toHaveClass('rounded-lg');
    expect(screen.getByTestId('join-league-your-team-help')).toBeInTheDocument();
    expect(screen.queryByText(/Every member plays in the league as a team/)).not.toBeInTheDocument();
    expect(screen.getByTestId('join-league-selected-icon')).toHaveClass('rounded-lg');
    expect(screen.getByTestId('invitation-context-card')).toHaveClass('rounded-lg');
  });

  it('joins with a blank name, keeping the name the API gave the new team rather than one the page made up', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));
    acceptInvitationMock.mockResolvedValue(apiSuccess(acceptInvitationData(buildAcceptedLeagueMembership())));
    viewerJoinedWith([viewersNewTeam()]);

    renderJoinLeaguePage();

    fireEvent.change(await screen.findByRole('textbox', { name: /^Your team name/ }), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join league' }));

    expect(await screen.findByTestId('league-destination')).toBeInTheDocument();
    expect(updateLeagueSquadMock).not.toHaveBeenCalled();
  });

  it('joins without renaming the new team when the viewer leaves its name blank and keeps the default icon', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));
    acceptInvitationMock.mockResolvedValue(apiSuccess(acceptInvitationData(buildAcceptedLeagueMembership())));
    viewerJoinedWith([viewersNewTeam()]);

    renderJoinLeaguePage();

    await waitFor(() => expect(screen.getByRole('textbox', { name: /^Your team name/ })).toHaveValue(''));
    fireEvent.click(screen.getByRole('button', { name: 'Join league' }));

    expect(await screen.findByTestId('league-destination')).toBeInTheDocument();
    expect(acceptInvitationMock).toHaveBeenCalledWith({ body: { inviteCode: 'LEAGUE123' } });
    expect(updateLeagueSquadMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('league-destination')).toHaveAttribute('data-team-setup-failed', 'false');
  });

  it('still takes the viewer into the league they joined when saving their chosen team name fails afterwards', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));
    acceptInvitationMock.mockResolvedValue(apiSuccess(acceptInvitationData(buildAcceptedLeagueMembership())));
    viewerJoinedWith([viewersNewTeam()]);
    updateLeagueSquadMock.mockResolvedValue({
      error: { error: { code: 'SQUAD_NAME_TAKEN', message: 'That team name is already taken in this league.' } },
    });

    renderJoinLeaguePage();

    fireEvent.change(await screen.findByRole('textbox', { name: /^Your team name/ }), { target: { value: 'Taken Name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join league' }));

    expect(await screen.findByTestId('league-destination')).toBeInTheDocument();
    expect(acceptInvitationMock).toHaveBeenCalledTimes(1);
  });

  it('tells League Home the chosen team name and icon did not save, so it can say so', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));
    acceptInvitationMock.mockResolvedValue(apiSuccess(acceptInvitationData(buildAcceptedLeagueMembership())));
    viewerJoinedWith([viewersNewTeam()]);
    updateLeagueSquadMock.mockResolvedValue({
      error: { code: 'SQUAD_NAME_TAKEN', message: 'That team name is already taken in this league.' },
    });

    renderJoinLeaguePage();

    fireEvent.change(await screen.findByRole('textbox', { name: /^Your team name/ }), { target: { value: 'Taken Name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join league' }));

    expect(await screen.findByTestId('league-destination')).toHaveAttribute('data-team-setup-failed', 'true');
  });

  it('tells League Home the chosen team name and icon did not save when the joined league cannot be read', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));
    acceptInvitationMock.mockResolvedValue(apiSuccess(acceptInvitationData(buildAcceptedLeagueMembership())));
    getLeagueMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Try again.' } }, status: 500 });

    renderJoinLeaguePage();

    fireEvent.change(await screen.findByRole('textbox', { name: /^Your team name/ }), { target: { value: 'Fresh Name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join league' }));

    expect(await screen.findByTestId('league-destination')).toHaveAttribute('data-team-setup-failed', 'true');
    expect(updateLeagueSquadMock).not.toHaveBeenCalled();
  });

  it('tells League Home the chosen team name and icon did not save when the viewer\'s new team is not found by id', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));
    acceptInvitationMock.mockResolvedValue(apiSuccess(acceptInvitationData(buildAcceptedLeagueMembership())));
    viewerJoinedWith([]);

    renderJoinLeaguePage();

    fireEvent.change(await screen.findByRole('textbox', { name: /^Your team name/ }), { target: { value: 'Fresh Name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join league' }));

    expect(await screen.findByTestId('league-destination')).toHaveAttribute('data-team-setup-failed', 'true');
  });

  it('tells League Home the chosen team name and icon did not save when the joined league names no active team for the viewer', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));
    acceptInvitationMock.mockResolvedValue(apiSuccess(acceptInvitationData(buildAcceptedLeagueMembership())));
    getLeagueMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(buildLeague(), {
      squadMembership: buildLeagueSquadMember({ status: SquadMembershipStatus.INACTIVE }),
    })));

    renderJoinLeaguePage();

    fireEvent.change(await screen.findByRole('textbox', { name: /^Your team name/ }), { target: { value: 'Fresh Name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join league' }));

    expect(await screen.findByTestId('league-destination')).toHaveAttribute('data-team-setup-failed', 'true');
    expect(getLeagueSquadMock).not.toHaveBeenCalled();
    expect(updateLeagueSquadMock).not.toHaveBeenCalled();
  });

  it('finds the viewer\'s new team from their own team in the joined league and reads that one team, never the league\'s team list', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));
    acceptInvitationMock.mockResolvedValue(apiSuccess(acceptInvitationData(buildAcceptedLeagueMembership())));
    const team = viewersNewTeam();
    viewerJoinedWith([team]);
    updateLeagueSquadMock.mockResolvedValue(apiSuccess(updateLeagueSquadData({ ...team, name: 'Fresh Name' })));

    renderJoinLeaguePage();

    fireEvent.change(await screen.findByRole('textbox', { name: /^Your team name/ }), { target: { value: 'Fresh Name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join league' }));

    expect(await screen.findByTestId('league-destination')).toHaveAttribute('data-team-setup-failed', 'false');
    expect(getLeagueMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
    expect(getLeagueSquadMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-1' } }));
    expect(listLeagueSquadsMock).not.toHaveBeenCalled();
  });

  it('does not report a failed team setup when the chosen team name and icon save', async () => {
    signIn();
    getInvitationPreviewMock.mockResolvedValue(apiSuccess(getInvitationPreviewData(buildInvitationPreview())));
    acceptInvitationMock.mockResolvedValue(apiSuccess(acceptInvitationData(buildAcceptedLeagueMembership())));
    const team = viewersNewTeam();
    viewerJoinedWith([team]);
    updateLeagueSquadMock.mockResolvedValue(apiSuccess(updateLeagueSquadData({ ...team, name: 'Fresh Name' })));

    renderJoinLeaguePage();

    fireEvent.change(await screen.findByRole('textbox', { name: /^Your team name/ }), { target: { value: 'Fresh Name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join league' }));

    expect(await screen.findByTestId('league-destination')).toHaveAttribute('data-team-setup-failed', 'false');
    expect(updateLeagueSquadMock).toHaveBeenCalledTimes(1);
  });
});
