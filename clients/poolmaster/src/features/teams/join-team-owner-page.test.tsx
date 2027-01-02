import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes, useLocation } from 'react-router';
import { DataMemoryRouter } from '@/test/data-memory-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { useAuth } from '@/features/auth/auth-context';
import { AuthProvider } from '@/features/auth/auth-provider';
import { leagueListReads } from '@/features/leagues/use-leagues-query';
import { Toaster } from '@/features/shared/ui';
import { JoinTeamOwnerPage } from './join-team-owner-page';

const {
  acceptTeamOwnerInvitationMock,
  getCurrentUserMock,
  getTeamOwnerInvitationPreviewMock,
  logoutUserMock,
  mockLogger,
  refreshTokenMock,
  registerWithTeamOwnerInvitationMock,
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
    acceptTeamOwnerInvitationMock: vi.fn(),
    getCurrentUserMock: vi.fn(),
    registerWithTeamOwnerInvitationMock: vi.fn(),
    getTeamOwnerInvitationPreviewMock: vi.fn(),
    logoutUserMock: vi.fn(),
    mockLogger: logger,
    refreshTokenMock: vi.fn(),
  };
});

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

bindApiMocks({
  acceptTeamOwnerInvitation: acceptTeamOwnerInvitationMock,
  getUser: getCurrentUserMock,
  getTeamOwnerInvitationPreview: getTeamOwnerInvitationPreviewMock,
  logoutUser: logoutUserMock,
  refreshToken: refreshTokenMock,
  registerWithTeamOwnerInvitation: registerWithTeamOwnerInvitationMock,
});

/** Where joining leads, saying who the app then takes the person to be. */
function TeamDestination() {
  const { user } = useAuth();
  return <div data-testid="team-destination">{user?.username}</div>;
}

/** The sign-in page's stand-in, saying where signing in would go back to. */
function SignInDestination() {
  const { state } = useLocation() as { state: { from?: string } | null };
  return <div data-testid="sign-in-destination">{state?.from}</div>;
}

function renderJoinTeamOwnerPage(
  initialEntry = '/team-invite/TEAM123',
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <DataMemoryRouter initialEntries={[initialEntry]}>
          <Routes>
            <Route element={<JoinTeamOwnerPage />} path="/team-invite/:inviteCode" />
            <Route element={<SignInDestination />} path="/" />
            <Route element={<TeamDestination />} path="/league/:leagueCode/team" />
          </Routes>
          <Toaster />
        </DataMemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

describe('JoinTeamOwnerPage', () => {
  afterEach(() => {
    acceptTeamOwnerInvitationMock.mockReset();
    registerWithTeamOwnerInvitationMock.mockReset();
    getCurrentUserMock.mockReset();
    getTeamOwnerInvitationPreviewMock.mockReset();
    logoutUserMock.mockReset();
    refreshTokenMock.mockReset();
    mockLogger.debug.mockReset();
    mockLogger.info.mockReset();
    mockLogger.warn.mockReset();
    mockLogger.error.mockReset();
  });

  // #217 — was "sends unauthenticated users back through sign-in and registration". That bounce
  // was a dead end: `acceptTeamOwnerInvitation` needs a session, so an invited stranger had no way
  // through. The page registers them inline now.
  it('offers an unauthenticated invitee the registration form, headed with the squad they will co-own, rather than sending them away', async () => {
    getCurrentUserMock.mockRejectedValue(new Error('Not authenticated'));
    refreshTokenMock.mockResolvedValue({ data: null });
    getTeamOwnerInvitationPreviewMock.mockResolvedValue({
      data: {
        invitation: {
          inviteCode: 'TEAM123',
          status: 'PENDING',
          canAccept: true,
          league: {
            id: 'league-1',
            leagueCode: 'BIGDAWGS',
            name: 'Big Dawgs',
          },
          team: {
            id: 'team-1',
            name: 'Beer Bellies',
            iconKey: 'CAPTAIN_SMILE_FIELD',
          },
          roleAfterAccept: 'MEMBER',
        },
      },
    });

    renderJoinTeamOwnerPage();

    expect(await screen.findByTestId('team-invite-register-form')).toBeVisible();
    expect(screen.getByRole('heading', { level: 1, name: 'Join Beer Bellies in Big Dawgs' })).toBeInTheDocument();
    // No level is skipped between the page's title and its sections.
    expect(screen.getByRole('heading', { level: 2, name: 'Invitation' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Create your account' })).toBeInTheDocument();
    expect(screen.getByTestId('team-invite-register-save')).toBeVisible();
    // Signing in stays available for somebody who already has an account; what is gone is the
    // "create an account and come back" round trip.
    expect(screen.getByTestId('team-invite-register-other-way')).toHaveAttribute('href', '/');
    // The registration form and the team being joined are titled sections, not hand-drawn boxes,
    // and the note about the invited email sits behind the section's (?).
    expect(screen.getByRole('region', { name: 'Create your account' })).toHaveAttribute('data-testid', 'team-invite-register-section');
    expect(screen.getByTestId('team-invite-register-section-help')).toBeInTheDocument();
    expect(screen.queryByText(/uses the email this invitation was sent to/)).not.toBeInTheDocument();
    expect(screen.getByTestId('invitation-card-team')).toHaveTextContent('Beer Bellies');
    expect(screen.getByTestId('invitation-card-role')).toHaveTextContent('A co-owner');
    expect(screen.queryByText(/Create your account to join as a co-owner|This invitation adds you/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('team-invite-create-account')).not.toBeInTheDocument();
    // No email field: the account uses the invited address, which the server reads off the
    // invitation. That is the security property, so its absence is asserted.
    expect(screen.queryByRole('textbox', { name: /email/i })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(getTeamOwnerInvitationPreviewMock).toHaveBeenCalledWith({
        path: { inviteCode: 'TEAM123' },
      }),
    );
  });

  it('registers an invited stranger and lands them on their team', async () => {
    getCurrentUserMock.mockRejectedValue(new Error('Not authenticated'));
    refreshTokenMock.mockResolvedValue({ data: null });
    getTeamOwnerInvitationPreviewMock.mockResolvedValue({
      data: {
        invitation: {
          inviteCode: 'TEAM123',
          status: 'PENDING',
          canAccept: true,
          league: { id: 'league-1', leagueCode: 'BIGDAWGS', name: 'Big Dawgs' },
          team: { id: 'team-1', name: 'Beer Bellies', iconKey: 'CAPTAIN_SMILE_FIELD' },
          roleAfterAccept: 'MEMBER',
        },
      },
    });
    registerWithTeamOwnerInvitationMock.mockResolvedValue({
      data: {
        user: {
          id: 'user-9',
          email: 'stranger@example.com',
          username: 'stranger',
          firstName: 'Sam',
          lastName: 'Stranger',
          isActive: true,
          isRootAdmin: false,
        },
        tokens: { accessToken: 'access' },
      },
    });

    renderJoinTeamOwnerPage();

    await screen.findByTestId('team-invite-register-form');
    fireEvent.change(screen.getByTestId('team-invite-register-firstName'), {
      target: { value: 'Sam' },
    });
    fireEvent.change(screen.getByTestId('team-invite-register-lastName'), {
      target: { value: 'Stranger' },
    });
    fireEvent.change(screen.getByTestId('team-invite-register-username'), {
      target: { value: 'Stranger' },
    });
    fireEvent.change(screen.getByTestId('team-invite-register-password'), {
      target: { value: 'stranger-pass-1' },
    });
    fireEvent.change(screen.getByTestId('team-invite-register-password-again'), {
      target: { value: 'stranger-pass-1' },
    });
    // Nobody is signed in: read once, and once more after the refresh.
    await waitFor(() => expect(getCurrentUserMock).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByTestId('team-invite-register-save'));

    await waitFor(() =>
      expect(registerWithTeamOwnerInvitationMock).toHaveBeenCalledWith({
        body: {
          inviteCode: 'TEAM123',
          // As typed (the API lower-cases it), and NO email — the account uses the invited
          // address, which only the server knows.
          username: 'Stranger',
          password: 'stranger-pass-1',
          firstName: 'Sam',
          lastName: 'Stranger',
          // The browser's own, which the form starts from.
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          locale: Intl.DateTimeFormat().resolvedOptions().locale,
        },
      }),
    );

    // One step: registered, joined, and taken to the team rather than back to sign-in.
    expect(await screen.findByTestId('team-destination')).toBeInTheDocument();
    expect(screen.getByTestId('app-toast')).toHaveTextContent('Account created. You joined the team.');
    // The answer signed them in, so who they are is not asked again.
    expect(getCurrentUserMock).toHaveBeenCalledTimes(2);
  });

  it('accepts a team-owner invitation for an authenticated user, opens the team and says which team they joined', async () => {
    getCurrentUserMock.mockResolvedValue({
      data: {
        user: {
          id: 'user-1',
          email: 'derek@example.com',
          firstName: 'Derek',
          lastName: 'Dorazio',
          isActive: true,
          isRootAdmin: false,
          createdAt: '2026-04-16T00:00:00.000Z',
        },
      },
    });
    refreshTokenMock.mockResolvedValue({ data: null });
    getTeamOwnerInvitationPreviewMock.mockResolvedValue({
      data: {
        invitation: {
          inviteCode: 'TEAM123',
          status: 'PENDING',
          canAccept: true,
          league: {
            id: 'league-1',
            leagueCode: 'BIGDAWGS',
            name: 'Big Dawgs',
          },
          team: {
            id: 'team-1',
            name: 'Beer Bellies',
            iconKey: 'CAPTAIN_SMILE_FIELD',
          },
          roleAfterAccept: 'MEMBER',
        },
      },
    });
    acceptTeamOwnerInvitationMock.mockResolvedValue({
      data: {
        invitation: {
          id: 'invitation-1',
          leagueId: 'league-1',
          squadId: 'team-1',
          email: 'derek@example.com',
          inviteCode: 'TEAM123',
          status: 'ACCEPTED',
          canRevoke: false,
          invitedBy: 'user-2',
          createdAt: '2026-04-16T00:00:00.000Z',
          updatedAt: '2026-04-16T00:00:00.000Z',
          team: {
            id: 'team-1',
            name: 'Beer Bellies',
            iconKey: 'CAPTAIN_SMILE_FIELD',
          },
        },
      },
    });

    renderJoinTeamOwnerPage();

    await screen.findByTestId('join-team');
    fireEvent.click(await screen.findByTestId('team-invite-accept'));

    await waitFor(() =>
      expect(acceptTeamOwnerInvitationMock).toHaveBeenCalledWith({
        body: { inviteCode: 'TEAM123' },
      }),
    );
    await screen.findByTestId('team-destination');
    expect(screen.getByTestId('app-toast')).toHaveTextContent('You joined Beer Bellies');
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'teamInvite.accept.succeeded',
      }),
      expect.any(String),
    );
  });

  it('shows the rejection message when team-owner invitation acceptance fails with an expected error payload', async () => {
    getCurrentUserMock.mockResolvedValue({
      data: {
        user: {
          id: 'user-1',
          email: 'derek@example.com',
          firstName: 'Derek',
          lastName: 'Dorazio',
          isActive: true,
          isRootAdmin: false,
          createdAt: '2026-04-16T00:00:00.000Z',
        },
      },
    });
    refreshTokenMock.mockResolvedValue({ data: null });
    getTeamOwnerInvitationPreviewMock.mockResolvedValue({
      data: {
        invitation: {
          inviteCode: 'TEAM123',
          status: 'PENDING',
          canAccept: true,
          league: {
            id: 'league-1',
            leagueCode: 'BIGDAWGS',
            name: 'Big Dawgs',
          },
          team: {
            id: 'team-1',
            name: 'Beer Bellies',
            iconKey: 'CAPTAIN_SMILE_FIELD',
          },
          roleAfterAccept: 'MEMBER',
        },
      },
    });
    acceptTeamOwnerInvitationMock.mockResolvedValue({
      error: {
        error: {
          code: 'SQUAD_OWNER_INVITATION_REVOKED',
          kind: 'INVALID_LINK', message: 'This team invitation is no longer active.',
        },
      },
    });

    renderJoinTeamOwnerPage();

    await screen.findByTestId('join-team');
    fireEvent.click(await screen.findByTestId('team-invite-accept'));

    await screen.findByText('This invitation was cancelled.');
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'teamInvite.accept.failed',
      }),
      expect.any(String),
    );
  });

  describe('other outcomes', () => {
    const preview = {
      data: {
        invitation: {
          inviteCode: 'TEAM123',
          status: 'PENDING',
          canAccept: true,
          league: { id: 'league-1', leagueCode: 'BIGDAWGS', name: 'Big Dawgs' },
          team: { id: 'team-1', name: 'Beer Bellies', iconKey: 'CAPTAIN_SMILE_FIELD' },
          roleAfterAccept: 'MEMBER',
        },
      },
    };

    function signedOut() {
      getCurrentUserMock.mockRejectedValue(new Error('Not authenticated'));
      refreshTokenMock.mockResolvedValue({ data: null });
    }

    function signedIn() {
      getCurrentUserMock.mockResolvedValue({
        data: {
          user: {
            id: 'user-1',
            email: 'derek@example.com',
            firstName: 'Derek',
            lastName: 'Dorazio',
            isActive: true,
            isRootAdmin: false,
            createdAt: '2026-04-16T00:00:00.000Z',
          },
        },
      });
      refreshTokenMock.mockResolvedValue({ data: null });
    }

    function fillRegistration() {
      fireEvent.change(screen.getByTestId('team-invite-register-firstName'), { target: { value: 'Sam' } });
      fireEvent.change(screen.getByTestId('team-invite-register-lastName'), { target: { value: 'Stranger' } });
      fireEvent.change(screen.getByTestId('team-invite-register-username'), { target: { value: 'stranger' } });
      fireEvent.change(screen.getByTestId('team-invite-register-password'), { target: { value: 'stranger-pass-1' } });
      fireEvent.change(screen.getByTestId('team-invite-register-password-again'), { target: { value: 'stranger-pass-1' } });
    }

    afterEach(() => {
      vi.restoreAllMocks();
      mockLogger.child.mockImplementation(() => mockLogger);
    });

    it('shows a signed-out visitor no registration form for a link the server does not know, only the way to sign in', async () => {
      signedOut();
      getTeamOwnerInvitationPreviewMock.mockResolvedValue({
        error: { error: { code: 'SQUAD_OWNER_INVITATION_NOT_FOUND', kind: 'NOT_FOUND', message: 'Co-owner invitation not found' } },
        status: 404,
      });

      renderJoinTeamOwnerPage();

      expect(await screen.findByRole('heading', { name: "This invitation link doesn't work" })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/');
      expect(screen.queryByTestId('team-invite-register-form')).not.toBeInTheDocument();
    });

    it('tells an invitee whose email already has an account to sign in instead of registering again', async () => {
      signedOut();
      getTeamOwnerInvitationPreviewMock.mockResolvedValue(preview);
      registerWithTeamOwnerInvitationMock.mockResolvedValue({
        error: { error: { code: 'SQUAD_OWNER_INVITATION_ACCOUNT_EXISTS', kind: 'CONFLICT', message: 'Account exists' } },
      });

      renderJoinTeamOwnerPage();
      await screen.findByTestId('team-invite-register-form');
      fillRegistration();
      fireEvent.click(screen.getByTestId('team-invite-register-save'));

      await waitFor(() => expect(screen.getByTestId('team-invite-register-message')).toHaveTextContent('An account already exists for the email this invitation was sent to. Sign in to accept it.'));
      expect(screen.queryByTestId('team-destination')).not.toBeInTheDocument();
    });

    it('tells an invitee whose invitation was accepted meanwhile to sign in', async () => {
      signedOut();
      getTeamOwnerInvitationPreviewMock.mockResolvedValue(preview);
      registerWithTeamOwnerInvitationMock.mockResolvedValue({
        error: { error: { code: 'SQUAD_OWNER_INVITATION_ALREADY_ACCEPTED', kind: 'INVALID_LINK', message: 'accepted' } },
      });

      renderJoinTeamOwnerPage();
      await screen.findByTestId('team-invite-register-form');
      fillRegistration();
      fireEvent.click(screen.getByTestId('team-invite-register-save'));

      await waitFor(() => expect(screen.getByTestId('team-invite-register-message')).toHaveTextContent('This invitation has already been accepted. Sign in to reach the league.'));
    });

    it('registers again without the time zone and locale when the server does not know the browser\'s zone', async () => {
      signedOut();
      getTeamOwnerInvitationPreviewMock.mockResolvedValue(preview);
      registerWithTeamOwnerInvitationMock.mockResolvedValueOnce({
        error: { error: { code: 'TIME_ZONE_UNKNOWN', kind: 'VALIDATION', message: 'unknown', details: { field: 'timezone' } } },
      }).mockResolvedValueOnce({ data: { user: { id: 'user-9', firstName: 'Sam', lastName: 'Stranger', isActive: true } } });

      renderJoinTeamOwnerPage();
      await screen.findByTestId('team-invite-register-form');
      fillRegistration();
      fireEvent.click(screen.getByTestId('team-invite-register-save'));

      expect(await screen.findByTestId('team-destination')).toBeInTheDocument();
      expect(registerWithTeamOwnerInvitationMock).toHaveBeenLastCalledWith({
        body: { inviteCode: 'TEAM123', firstName: 'Sam', lastName: 'Stranger', username: 'stranger', password: 'stranger-pass-1' },
      });
    });

    it('takes the person who registered as signed in, and marks a leagues list read before as out of date', async () => {
      signedOut();
      getTeamOwnerInvitationPreviewMock.mockResolvedValue(preview);
      registerWithTeamOwnerInvitationMock.mockResolvedValue({
        data: { user: { id: 'user-9', username: 'stranger', firstName: 'Sam', lastName: 'Stranger', isActive: true } },
      });
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const [leagues] = leagueListReads();
      queryClient.setQueryData(leagues, { leagues: [] });

      renderJoinTeamOwnerPage(undefined, queryClient);
      await screen.findByTestId('team-invite-register-form');
      fillRegistration();
      expect(queryClient.getQueryState(leagues)?.isInvalidated).toBe(false);
      fireEvent.click(screen.getByTestId('team-invite-register-save'));

      await waitFor(() => expect(screen.getByTestId('team-destination')).toHaveTextContent('stranger'));
      expect(queryClient.getQueryState(leagues)?.isInvalidated).toBe(true);
    });

    it('takes someone who already has an account to sign in, and keeps the invitation to come back to', async () => {
      signedOut();
      getTeamOwnerInvitationPreviewMock.mockResolvedValue(preview);

      renderJoinTeamOwnerPage();
      fireEvent.click(await screen.findByTestId('team-invite-register-other-way'));

      expect(await screen.findByTestId('sign-in-destination')).toHaveTextContent('/team-invite/TEAM123');
    });

    it('starts the time zone on the browser\'s own, and sends that one when it is left alone', async () => {
      const browser = Intl.DateTimeFormat().resolvedOptions();
      vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...browser, timeZone: 'America/Denver' });
      signedOut();
      getTeamOwnerInvitationPreviewMock.mockResolvedValue(preview);
      registerWithTeamOwnerInvitationMock.mockResolvedValue({
        data: { user: { id: 'user-9', username: 'stranger', firstName: 'Sam', lastName: 'Stranger', isActive: true } },
      });

      renderJoinTeamOwnerPage();
      await screen.findByTestId('team-invite-register-form');
      expect(screen.getByTestId('team-invite-register-timezone')).toHaveValue('America/Denver');
      fillRegistration();
      fireEvent.click(screen.getByTestId('team-invite-register-save'));

      await screen.findByTestId('team-destination');
      expect(registerWithTeamOwnerInvitationMock).toHaveBeenCalledWith({
        body: expect.objectContaining({ timezone: 'America/Denver' }) as unknown,
      });
    });

    it('sends nothing while the two passwords differ', async () => {
      signedOut();
      getTeamOwnerInvitationPreviewMock.mockResolvedValue(preview);

      renderJoinTeamOwnerPage();
      await screen.findByTestId('team-invite-register-form');
      fillRegistration();
      fireEvent.change(screen.getByTestId('team-invite-register-password-again'), { target: { value: 'stranger-pass-2' } });
      fireEvent.click(screen.getByTestId('team-invite-register-save'));

      await waitFor(() => expect(screen.getByTestId('team-invite-register-password-again')).toHaveAttribute('aria-invalid', 'true'));
      expect(registerWithTeamOwnerInvitationMock).not.toHaveBeenCalled();
    });

    it('does not submit the registration form while required fields are empty', async () => {
      signedOut();
      getTeamOwnerInvitationPreviewMock.mockResolvedValue(preview);

      renderJoinTeamOwnerPage();
      await screen.findByTestId('team-invite-register-form');
      fireEvent.click(screen.getByTestId('team-invite-register-save'));

      await waitFor(() => expect(screen.getByTestId('team-invite-register-username')).toHaveAttribute('aria-invalid', 'true'));
      expect(registerWithTeamOwnerInvitationMock).not.toHaveBeenCalled();
    });

    it('tells a signed-in visitor the invitation could not be loaded and offers no join button', async () => {
      signedIn();
      getTeamOwnerInvitationPreviewMock.mockResolvedValue({
        // A failure other than an unknown code, which has its own dead-link page.
        error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Something broke' } },
        status: 500,
      });

      renderJoinTeamOwnerPage();

      expect(await screen.findByText('We could not load this co-owner invitation.')).toBeInTheDocument();
      expect(screen.getByTestId('join-team-error')).toContainElement(screen.getByRole('button', { name: 'Try again' }));
      expect(screen.queryByTestId('team-invite-accept')).not.toBeInTheDocument();
    });
  });
});

describe('Joining a team as a co-owner from an invite link', () => {
  afterEach(() => {
    for (const mock of [
      acceptTeamOwnerInvitationMock, registerWithTeamOwnerInvitationMock, getCurrentUserMock,
      getTeamOwnerInvitationPreviewMock, logoutUserMock, refreshTokenMock,
    ]) {
      mock.mockReset();
    }
  });

  function preview(status: 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED' = 'PENDING') {
    return {
      data: {
        invitation: {
          inviteCode: 'TEAM123',
          status,
          canAccept: status === 'PENDING',
          league: { id: 'league-1', leagueCode: 'BIGDAWGS', name: 'Big Dawgs' },
          team: { id: 'team-1', name: 'Beer Bellies', iconKey: 'CAPTAIN_SMILE_FIELD' },
          roleAfterAccept: 'MEMBER',
        },
      },
    };
  }

  function signIn() {
    getCurrentUserMock.mockResolvedValue({
      data: {
        user: {
          id: 'user-1', email: 'derek@example.com', firstName: 'Derek', lastName: 'Dorazio',
          isActive: true, isRootAdmin: false, createdAt: '2026-04-16T00:00:00.000Z',
        },
      },
    });
    refreshTokenMock.mockResolvedValue({ data: null });
  }

  function signOut() {
    getCurrentUserMock.mockRejectedValue(new Error('Not authenticated'));
    refreshTokenMock.mockResolvedValue({ data: null });
  }

  it.each([
    ['EXPIRED', 'This invitation has expired', 'Ask the commissioner for a new one.'],
    ['REVOKED', 'This invitation was withdrawn', 'Ask the commissioner for a new one.'],
    ['ACCEPTED', 'This invitation was already used', 'Open your leagues to reach it.'],
  ] as const)('shows a signed-in viewer a dead-link page for a %s team invite, with no join button', async (status, title, body) => {
    signIn();
    getTeamOwnerInvitationPreviewMock.mockResolvedValue(preview(status));

    renderJoinTeamOwnerPage();

    const page = await screen.findByTestId('join-team-ended');
    expect(within(page).getByRole('heading', { name: title })).toBeInTheDocument();
    expect(within(page).getByText(body)).toBeInTheDocument();
    expect(page).toHaveAttribute('data-kind', 'expired');
    await waitFor(() => expect(within(page).getByRole('link', { name: 'Go to my leagues' })).toHaveAttribute('href', '/welcome'));
    expect(screen.queryByRole('button', { name: 'Join as co-owner' })).not.toBeInTheDocument();
  });

  it('shows a signed-out visitor the dead-link page with Sign in, not the registration form, for an expired team invite', async () => {
    signOut();
    getTeamOwnerInvitationPreviewMock.mockResolvedValue(preview('EXPIRED'));

    renderJoinTeamOwnerPage();

    expect(await screen.findByRole('heading', { name: 'This invitation has expired' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('button', { name: 'Create account and join' })).not.toBeInTheDocument();
  });

  it('shows the not-found dead-link page for a co-owner invite code the server does not know', async () => {
    signIn();
    getTeamOwnerInvitationPreviewMock.mockResolvedValue({ error: { error: { code: 'SQUAD_OWNER_INVITATION_NOT_FOUND', kind: 'NOT_FOUND', message: 'Not found.' } }, status: 404 });

    renderJoinTeamOwnerPage();

    const page = await screen.findByTestId('join-team-not-found');
    expect(page).toHaveAttribute('data-kind', 'notFound');
    expect(within(page).getByRole('heading', { name: "This invitation link doesn't work" })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Join as co-owner' })).not.toBeInTheDocument();
  });

  it('says the co-owner invitation could not be loaded and offers no join button when the preview fails', async () => {
    signIn();
    getTeamOwnerInvitationPreviewMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Something broke' } }, status: 500 });

    renderJoinTeamOwnerPage();

    expect(await screen.findByText('We could not load this co-owner invitation.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Join as co-owner' })).not.toBeInTheDocument();
  });

  it('will not register a visitor whose form is incomplete, and names the missing fields', async () => {
    signOut();
    getTeamOwnerInvitationPreviewMock.mockResolvedValue(preview());

    renderJoinTeamOwnerPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Create account and join' }));

    await waitFor(() => expect(screen.getByRole('textbox', { name: 'First name' })).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.getByRole('textbox', { name: 'Username' })).toHaveAttribute('aria-invalid', 'true');
    expect(registerWithTeamOwnerInvitationMock).not.toHaveBeenCalled();
  });

  it('registers with a trimmed username in the case typed (the API lower-cases it) and the invite code, never an email', async () => {
    signOut();
    getTeamOwnerInvitationPreviewMock.mockResolvedValue(preview());
    registerWithTeamOwnerInvitationMock.mockResolvedValue({
      error: { error: { code: 'SQUAD_OWNER_INVITATION_ACCOUNT_EXISTS', kind: 'CONFLICT', message: 'exists' } },
    });

    renderJoinTeamOwnerPage();

    fireEvent.change(await screen.findByRole('textbox', { name: 'First name' }), { target: { value: ' Jordan ' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Last name' }), { target: { value: ' Rivers ' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Username' }), { target: { value: '  JRivers ' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct-horse-battery-1' } });
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'correct-horse-battery-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account and join' }));

    expect(await screen.findByText(
      'An account already exists for the email this invitation was sent to. Sign in to accept it.',
    )).toBeInTheDocument();
    expect(registerWithTeamOwnerInvitationMock).toHaveBeenCalledWith({
      body: {
        inviteCode: 'TEAM123',
        username: 'JRivers',
        password: 'correct-horse-battery-1',
        firstName: 'Jordan',
        lastName: 'Rivers',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        locale: Intl.DateTimeFormat().resolvedOptions().locale,
      },
    });
  });
});
