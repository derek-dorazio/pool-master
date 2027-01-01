import { zRegisterRequest } from '@poolmaster/contract/sdk/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { buildCurrentUser } from '@/features/leagues/test/fixtures';
import { requestMaxLength } from '@/features/shared/ui';
import { AUTH_ME_READ } from './auth-session-cache';
import { SignUpForm } from './sign-up-form';
import { getUserQueryKey } from '@/lib/api';

const { mockLogger, registerUserMock, registerWithTeamOwnerInvitationMock } = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockImplementation(() => logger);
  return { mockLogger: logger, registerUserMock: vi.fn(), registerWithTeamOwnerInvitationMock: vi.fn() };
});

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

bindApiMocks({
  registerUser: registerUserMock,
  registerWithTeamOwnerInvitation: registerWithTeamOwnerInvitationMock,
});

function renderForm(props: Partial<Parameters<typeof SignUpForm>[0]> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onRegistered = vi.fn();
  render(
    <QueryClientProvider client={queryClient}>
      <SignUpForm onRegistered={onRegistered} {...props} />
    </QueryClientProvider>,
  );
  return { onRegistered, queryClient };
}

function fillAccount({ email = 'jordan@example.com', confirm = 'correct-horse-1' }: { email?: string | null; confirm?: string } = {}) {
  fireEvent.change(screen.getByTestId('sign-up-first-name'), { target: { value: ' Jordan ' } });
  fireEvent.change(screen.getByTestId('sign-up-last-name'), { target: { value: ' Rivers ' } });
  if (email === null) {
    fireEvent.change(screen.getByTestId('sign-up-username'), { target: { value: 'jrivers' } });
  } else {
    fireEvent.change(screen.getByTestId('sign-up-email'), { target: { value: email } });
  }
  fireEvent.change(screen.getByTestId('sign-up-password'), { target: { value: 'correct-horse-1' } });
  fireEvent.change(screen.getByTestId('sign-up-confirm-password'), { target: { value: confirm } });
}

afterEach(() => {
  registerUserMock.mockReset();
  registerWithTeamOwnerInvitationMock.mockReset();
});

describe('SignUpForm', () => {
  it("lets the browser fill the member's name, email and username and offer a new password in both password fields", () => {
    renderForm();

    expect(screen.getByTestId('sign-up-first-name')).toHaveAttribute('autocomplete', 'given-name');
    expect(screen.getByTestId('sign-up-last-name')).toHaveAttribute('autocomplete', 'family-name');
    expect(screen.getByTestId('sign-up-email')).toHaveAttribute('autocomplete', 'email');
    expect(screen.getByTestId('sign-up-username')).toHaveAttribute('autocomplete', 'username');
    expect(screen.getByTestId('sign-up-password')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByTestId('sign-up-confirm-password')).toHaveAttribute('autocomplete', 'new-password');
  });

  it('names every empty required field and sends nothing', async () => {
    renderForm();

    fireEvent.click(screen.getByTestId('sign-up-submit'));

    expect(await screen.findByText('First name is required')).toBeInTheDocument();
    expect(screen.getByText('Last name is required')).toBeInTheDocument();
    expect(registerUserMock).not.toHaveBeenCalled();
  });

  it('refuses two passwords that differ', async () => {
    renderForm();
    fillAccount({ confirm: 'something-else-1' });

    fireEvent.click(screen.getByTestId('sign-up-submit'));

    expect(await screen.findByText('Passwords must match')).toBeInTheDocument();
    expect(registerUserMock).not.toHaveBeenCalled();
  });

  it("sends first and last names as long as the API's sign-up takes, and refuses one character more", async () => {
    const longest = requestMaxLength(zRegisterRequest.shape.firstName);
    const user = buildCurrentUser({ id: 'user-long-name' });
    registerUserMock.mockResolvedValue({ data: { user } });
    const { onRegistered } = renderForm();
    fillAccount();
    fireEvent.change(screen.getByTestId('sign-up-first-name'), { target: { value: 'F'.repeat(longest + 1) } });
    fireEvent.change(screen.getByTestId('sign-up-last-name'), { target: { value: 'L'.repeat(longest + 1) } });

    fireEvent.click(screen.getByTestId('sign-up-submit'));

    expect(await screen.findByText('First name is too long')).toBeInTheDocument();
    expect(screen.getByText('Last name is too long')).toBeInTheDocument();
    expect(registerUserMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('sign-up-first-name'), { target: { value: 'F'.repeat(longest) } });
    fireEvent.change(screen.getByTestId('sign-up-last-name'), { target: { value: 'L'.repeat(longest) } });
    fireEvent.click(screen.getByTestId('sign-up-submit'));

    await waitFor(() => expect(onRegistered).toHaveBeenCalledWith(user));
    expect(registerUserMock).toHaveBeenCalledWith(expect.objectContaining({
      body: expect.objectContaining({ firstName: 'F'.repeat(longest), lastName: 'L'.repeat(longest) }) as unknown,
    }));
  });

  it('fills the username from the email as typed until the member types one of their own', () => {
    renderForm();

    fireEvent.change(screen.getByTestId('sign-up-email'), { target: { value: 'Jordan@Example.com' } });
    expect(screen.getByTestId('sign-up-username')).toHaveValue('Jordan@Example.com');

    fireEvent.change(screen.getByTestId('sign-up-username'), { target: { value: 'jrivers' } });
    fireEvent.change(screen.getByTestId('sign-up-email'), { target: { value: 'other@example.com' } });
    expect(screen.getByTestId('sign-up-username')).toHaveValue('jrivers');
  });

  it('creates the account with trimmed names, caches its session and hands the new user to the page', async () => {
    const user = buildCurrentUser({ id: 'user-new' });
    registerUserMock.mockResolvedValue({ data: { user } });
    const { onRegistered, queryClient } = renderForm();
    fillAccount();

    fireEvent.click(screen.getByTestId('sign-up-submit'));

    await waitFor(() => expect(onRegistered).toHaveBeenCalledWith(user));
    expect(registerUserMock).toHaveBeenCalledWith(expect.objectContaining({
      body: expect.objectContaining({ email: 'jordan@example.com', username: 'jordan@example.com', firstName: 'Jordan', lastName: 'Rivers' }) as unknown,
    }));
    expect(queryClient.getQueryData(getUserQueryKey(AUTH_ME_READ))).toEqual({ user });
  });

  it('tells the member to wait a minute when this address has signed up too often, and leaves them on the form', async () => {
    registerUserMock.mockResolvedValue({ error: { error: { code: 'SIGN_UP_RATE_LIMITED', kind: 'RATE_LIMIT', message: 'Rate limited' } }, status: 429 });
    const { onRegistered } = renderForm();
    fillAccount();

    fireEvent.click(screen.getByTestId('sign-up-submit'));

    expect(await screen.findByTestId('sign-up-error')).toHaveTextContent('Too many new accounts from here. Wait a minute and try again.');
    expect(onRegistered).not.toHaveBeenCalled();
  });

  it("shows the server's refusal and leaves the member on the form", async () => {
    registerUserMock.mockResolvedValue({ error: { error: { code: 'ACCOUNT_EMAIL_TAKEN', kind: 'CONFLICT', message: 'Email is already in use.' } } });
    const { onRegistered } = renderForm();
    fillAccount();

    fireEvent.click(screen.getByTestId('sign-up-submit'));

    expect(await screen.findByTestId('sign-up-error')).toHaveTextContent('Email is already in use.');
    expect(onRegistered).not.toHaveBeenCalled();
  });

  it("words an already-accepted invitation by its display string, telling the person to sign in", async () => {
    registerWithTeamOwnerInvitationMock.mockResolvedValue({
      error: { error: { code: 'SQUAD_OWNER_INVITATION_ALREADY_ACCEPTED', kind: 'INVALID_LINK', message: 'accepted' } },
    });
    renderForm({ mode: { kind: 'teamInvite', inviteCode: 'TEAM123' } });
    fillAccount({ email: null });

    fireEvent.click(screen.getByTestId('sign-up-submit'));

    expect(await screen.findByTestId('sign-up-error')).toHaveTextContent('This invitation has already been accepted. Sign in to reach the league.');
  });

  it('on a co-owner invitation asks no email and signs up against the invitation', async () => {
    const user = buildCurrentUser({ id: 'user-invited' });
    registerWithTeamOwnerInvitationMock.mockResolvedValue({ data: { user } });
    const { onRegistered } = renderForm({ submitLabel: 'Create account and join', mode: { kind: 'teamInvite', inviteCode: 'TEAM123' } });

    expect(screen.queryByTestId('sign-up-email')).not.toBeInTheDocument();
    fillAccount({ email: null });
    fireEvent.change(screen.getByTestId('sign-up-username'), { target: { value: '  JRivers ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account and join' }));

    await waitFor(() => expect(onRegistered).toHaveBeenCalledWith(user));
    expect(registerUserMock).not.toHaveBeenCalled();
    expect(registerWithTeamOwnerInvitationMock).toHaveBeenCalledWith(expect.objectContaining({
      body: expect.not.objectContaining({ email: expect.anything() as unknown }) as unknown,
    }));
    expect(registerWithTeamOwnerInvitationMock).toHaveBeenCalledWith(expect.objectContaining({
      body: expect.objectContaining({ inviteCode: 'TEAM123', username: 'JRivers' }) as unknown,
    }));
  });

  it('labels its fields with no sample names, asks Password then Confirm password, and submits with Create account', () => {
    renderForm();

    for (const testId of ['sign-up-first-name', 'sign-up-last-name', 'sign-up-username']) {
      expect(screen.getByTestId(testId)).not.toHaveAttribute('placeholder');
    }
    expect(screen.getByLabelText('Password')).toBe(screen.getByTestId('sign-up-password'));
    expect(screen.getByLabelText('Confirm password')).toBe(screen.getByTestId('sign-up-confirm-password'));
    expect(screen.queryByText('Create password')).not.toBeInTheDocument();
    expect(screen.getByTestId('sign-up-submit')).toHaveTextContent(/^Create account$/);
    expect(screen.queryByText('Register and continue')).not.toBeInTheDocument();
  });

  it('keeps the time zone help behind a (?) rather than a sentence under the field', () => {
    renderForm();

    expect(screen.getByTestId('sign-up-time-zone-help')).toBeInTheDocument();
    expect(screen.queryByText('Dates and times are shown in this zone. You can change it later in your account.')).not.toBeInTheDocument();
  });

  it('says Creating account... on the button while the account is being made', async () => {
    registerUserMock.mockReturnValue(new Promise(() => undefined));
    renderForm();
    fillAccount();

    fireEvent.click(screen.getByTestId('sign-up-submit'));

    expect(await screen.findByRole('button', { name: 'Creating account...' })).toBeDisabled();
  });
});
