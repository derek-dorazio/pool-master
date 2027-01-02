import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmailMessageStatus, EmailSkipReason, InvitationState, InviteType, LeagueStatus } from '@poolmaster/contract';
import { AuthProvider } from '@/features/auth/auth-provider';
import { Toaster } from '@/features/shared/ui';
import { buildCurrentUser, buildGeneratedInviteLink, buildLeague, buildLeagueMembership, getLeagueByCodeData } from '@/features/leagues/test/fixtures';
import { getLeagueSetupGuideQueryKey, type LeagueInvitationDto } from '@/lib/api';
import { dismissAllToasts } from '@/lib/toast-store';
import { bindApiMocks } from '@/test/msw-api';
import { InvitesPage } from './invites-page';

const generateInviteLinkMock = vi.fn();
const getCurrentUserMock = vi.fn();
const getLeagueByCodeMock = vi.fn();
const getLeagueSetupGuideMock = vi.fn();
const listLeagueInvitationsMock = vi.fn();
const listLeagueMembersMock = vi.fn();
const resendLeagueInvitationMock = vi.fn();
const revokeInviteLinkMock = vi.fn();
const sendLeagueInvitationsMock = vi.fn();
bindApiMocks({
  generateInviteLink: generateInviteLinkMock,
  getLeagueByCode: getLeagueByCodeMock,
  getLeagueSetupGuide: getLeagueSetupGuideMock,
  getUser: getCurrentUserMock,
  listLeagueInvitations: listLeagueInvitationsMock,
  listLeagueMembers: listLeagueMembersMock,
  resendLeagueInvitation: resendLeagueInvitationMock,
  revokeInviteLink: revokeInviteLinkMock,
  sendLeagueInvitations: sendLeagueInvitationsMock,
});

const IN_A_WEEK = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
const INACTIVE = 'This league is inactive, so it takes no changes until a commissioner activates it again.';
const settledElsewhere = { error: { error: { code: 'INVITATION_NOT_CANCELLABLE', kind: 'CONFLICT', message: 'For the log.' } }, status: 409 };

function emailInvite(overrides: Partial<LeagueInvitationDto> = {}): LeagueInvitationDto {
  return {
    ...buildGeneratedInviteLink(),
    id: 'email-1',
    inviteCode: 'email-code',
    inviteType: InviteType.EMAIL,
    status: InvitationState.PENDING,
    canResend: true,
    email: 'friend@example.com',
    expiresAt: IN_A_WEEK,
    emailStatus: EmailMessageStatus.QUEUED,
    ...overrides,
  };
}
/** An email invite past its expiry, as the API answers one: it can be sent again or cancelled. */
const expiredInvite = (overrides: Partial<LeagueInvitationDto> = {}) =>
  emailInvite({ id: 'late', email: 'late@example.com', status: InvitationState.EXPIRED, canAccept: false, expiresAt: '2026-01-01T00:00:00.000Z', ...overrides });
const joinLink = (overrides: Partial<LeagueInvitationDto> = {}): LeagueInvitationDto =>
  ({ ...buildGeneratedInviteLink(), id: 'link-1', inviteCode: 'link-code', currentUses: 2, ...overrides });
const listed = (invitations: LeagueInvitationDto[], joinLinkId: string | null = null, sendRefusal: string | null = null) => ({ data: { joinLinkId, invitations, sendRefusal } });
const linkTo = (code: string) => `${window.location.origin}/invite/${code}`;

function renderInvites({ address = '/league/BIGDAWGS/admin/invites', isInactive = false } = {}) {
  const league = buildLeague({ id: 'league-1', leagueCode: 'BIGDAWGS', status: isInactive ? LeagueStatus.INACTIVE : LeagueStatus.ACTIVE });
  getLeagueByCodeMock.mockResolvedValue({ data: getLeagueByCodeData(league, { membership: buildLeagueMembership({ leagueId: league.id, role: 'COMMISSIONER' }) }) });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={[address]}>
          <Routes><Route element={<InvitesPage />} path="/league/:leagueCode/admin/invites" /></Routes>
          <Toaster />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { queryClient };
}

const row = (id: string) => screen.findByTestId(`league-waiting-invites-row-${id}`);
const menuOf = async (name: string) => {
  await userEvent.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
  return screen.findByRole('menu');
};
async function choose(name: string, action: string) {
  await userEvent.click(within(await menuOf(name)).getByRole('menuitem', { name: action }));
}
async function offeredFor(name: string) {
  const offered = within(await menuOf(name)).getAllByRole('menuitem').map((item) => item.textContent);
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  return offered;
}
const toast = () => screen.findByTestId('app-toast');
function clipboard(write: () => Promise<void>) {
  const writeText = vi.fn(write);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return writeText;
}

beforeEach(() => {
  getCurrentUserMock.mockResolvedValue({ data: { user: buildCurrentUser() } });
  listLeagueInvitationsMock.mockResolvedValue(listed([]));
});
afterEach(() => {
  dismissAllToasts();
  for (const mock of [generateInviteLinkMock, getLeagueByCodeMock, listLeagueInvitationsMock, listLeagueMembersMock, resendLeagueInvitationMock, revokeInviteLinkMock, sendLeagueInvitationsMock]) mock.mockReset();
});

describe('Invites: the join link', () => {
  it('shows the link the API names to share, in full with its code and how many have joined, not an older working link', async () => {
    const older = joinLink({ id: 'link-older', inviteCode: 'older-code', currentUses: 9 });
    listLeagueInvitationsMock.mockResolvedValue(listed([older, joinLink()], 'link-1'));

    renderInvites();

    expect(await screen.findByTestId('league-join-url-link')).toHaveAttribute('href', linkTo('link-code'));
    expect(screen.getByTestId('league-join-code')).toHaveTextContent('link-code');
    expect(screen.getByTestId('league-join-count')).toHaveTextContent('2');
  });

  it('says there is none yet, then shows the one just made and copies it in full', async () => {
    listLeagueInvitationsMock.mockResolvedValueOnce(listed([])).mockResolvedValue(listed([joinLink({ inviteCode: 'new-code' })], 'link-1'));
    generateInviteLinkMock.mockResolvedValue({ data: { invitation: joinLink({ inviteCode: 'new-code' }) }, status: 201 });
    const copied = clipboard(() => Promise.resolve());
    renderInvites();
    expect(await screen.findByText('No join link yet. Make one to share it in a group chat.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'New join link' }));

    expect(await toast()).toHaveTextContent('Join link created');
    expect(await screen.findByTestId('league-join-url-link')).toHaveAttribute('href', linkTo('new-code'));
    expect(generateInviteLinkMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
    await userEvent.click(screen.getByTestId('league-join-url-copy'));
    expect(copied).toHaveBeenCalledWith(linkTo('new-code'));
  });

  it('says why a new link was refused and keeps the one there is', async () => {
    listLeagueInvitationsMock.mockResolvedValue(listed([joinLink()], 'link-1'));
    generateInviteLinkMock.mockResolvedValue({ error: { error: { code: 'LEAGUE_INACTIVE', kind: 'CONFLICT', message: 'For the log.' } }, status: 409 });
    renderInvites();
    await screen.findByTestId('league-join-url-link');

    await userEvent.click(screen.getByRole('button', { name: 'New join link' }));

    expect(await toast()).toHaveTextContent('This league is inactive.');
    expect(screen.getByTestId('league-join-url-link')).toHaveAttribute('href', linkTo('link-code'));
  });
});

describe('Invites: waiting on an answer', () => {
  it('lists each pending invite with its status, who sent it and when, and when it expires, and offers Resend only on an email invite', async () => {
    listLeagueInvitationsMock.mockResolvedValue(listed([emailInvite({ createdAt: '2026-12-20T12:00:00.000Z' }), joinLink()]));

    renderInvites();

    const email = await row('email-1');
    expect(email).toHaveTextContent('friend@example.com');
    expect(email).toHaveTextContent('Pending');
    expect(email).toHaveTextContent('Casey Commissioner');
    expect(email).toHaveTextContent('Dec 20, 2026');
    const link = await row('link-1');
    expect(link).toHaveTextContent('Join link');
    expect(link).toHaveTextContent('2 joined');
    // A working link waits on no one's answer.
    expect(link).toHaveTextContent('Active');
    expect(link).toHaveTextContent('Never');
    expect(await offeredFor('friend@example.com')).toEqual(['Copy link', 'Resend', 'Cancel invite']);
    expect(await offeredFor('Join link')).toEqual(['Copy link', 'Cancel invite']);
  });

  it('offers Cancel invite only when the API says the invite can be cancelled', async () => {
    listLeagueInvitationsMock.mockResolvedValue(listed([emailInvite({ canRevoke: false })]));

    renderInvites();

    expect(await offeredFor('friend@example.com')).toEqual(['Copy link', 'Resend']);
  });

  it('names a sender who has left the league, and calls one whose account is gone a former member, without reading the league\'s members', async () => {
    listLeagueInvitationsMock.mockResolvedValue(listed([emailInvite({ sentBy: null }), joinLink({ sentBy: { id: 'user-9', name: 'Robin Left' } })]));

    renderInvites();

    expect(await row('email-1')).toHaveTextContent('A former member');
    expect(await row('link-1')).toHaveTextContent('Robin Left');
    expect(listLeagueMembersMock).not.toHaveBeenCalled();
  });

  it.each([
    [EmailMessageStatus.QUEUED, null, false, 'Sending email'],
    [EmailMessageStatus.DELIVERED, null, false, 'Email delivered'],
    [EmailMessageStatus.BOUNCED, null, true, 'Email bounced. Check the address, or copy the link to share it.'],
    [EmailMessageStatus.SKIPPED, EmailSkipReason.EMAIL_DISABLED, false, 'Email not sent. Copy the link to share it.'],
    // The suppression list is platform-wide, so it never says the address bounced: that may have been another league's email.
    [EmailMessageStatus.SKIPPED, EmailSkipReason.SUPPRESSED, true, "We can't email this address. Copy the link to share it."],
  ])('says where an invite\'s email stands when it is %s (skipped for %s), and marks it a problem when the API does: %s', async (emailStatus, emailSkipReason, hasEmailProblem, words) => {
    listLeagueInvitationsMock.mockResolvedValue(listed([emailInvite({ emailStatus, emailSkipReason, hasEmailProblem })]));

    renderInvites();

    const line = within(await row('email-1')).getByText(words);
    expect(line.matches('[data-problem]')).toBe(hasEmailProblem);
  });

  it('says nothing about an email the API no longer keeps', async () => {
    listLeagueInvitationsMock.mockResolvedValue(listed([emailInvite({ emailStatus: null })]));

    renderInvites();

    expect(await row('email-1')).not.toHaveTextContent(/email (sent|delivered|not sent)|sending email/i);
  });

  it('keeps an invite that can no longer be accepted out of Pending and lists it under Expired, to send again but not to copy', async () => {
    listLeagueInvitationsMock.mockResolvedValue(listed([expiredInvite(), emailInvite()]));
    renderInvites();
    await row('email-1');
    expect(screen.queryByText('late@example.com')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('league-invites-expired'));

    expect(await row('late')).toHaveTextContent('Expired');
    expect(screen.queryByText('friend@example.com')).not.toBeInTheDocument();
    expect(await offeredFor('late@example.com')).toEqual(['Resend', 'Cancel invite']);
  });

  it('opens on Expired when the address says so, and says each view\'s own words when it is empty', async () => {
    renderInvites({ address: '/league/BIGDAWGS/admin/invites?show=expired' });
    expect(await screen.findByText('No expired invites.')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('league-invites-pending'));

    expect(await screen.findByText('No pending invites.')).toBeInTheDocument();
  });

  it('finds an invite by its email and hides the rest', async () => {
    listLeagueInvitationsMock.mockResolvedValue(listed([emailInvite(), emailInvite({ id: 'email-2', email: 'pat@example.com' })]));
    renderInvites();
    await row('email-1');

    await userEvent.type(screen.getByRole('searchbox', { name: 'Find an email' }), 'pat');

    await waitFor(() => expect(screen.queryByText('friend@example.com')).not.toBeInTheDocument());
    expect(screen.getByText('pat@example.com')).toBeInTheDocument();
  });

  it('says the invites could not load, and reads them again on Try again', async () => {
    listLeagueInvitationsMock.mockResolvedValue({ error: {}, status: 500 });
    renderInvites();
    const section = await screen.findByTestId('league-waiting-invites');
    expect(await within(section).findByText("We couldn't load pending invites right now.")).toBeInTheDocument();
    listLeagueInvitationsMock.mockResolvedValue(listed([emailInvite()]));

    await userEvent.click(within(section).getByRole('button', { name: 'Try again' }));

    expect(await row('email-1')).toBeInTheDocument();
  });
});

describe('Invites: a row\'s quick actions', () => {
  it('copies the invite\'s link, or says the link to copy by hand when the browser refuses', async () => {
    listLeagueInvitationsMock.mockResolvedValue(listed([emailInvite()]));
    const copied = clipboard(() => Promise.resolve());
    renderInvites();

    await choose('friend@example.com', 'Copy link');
    expect(await toast()).toHaveTextContent('Invite link copied');
    expect(copied).toHaveBeenCalledWith(linkTo('email-code'));

    dismissAllToasts();
    clipboard(() => Promise.reject(new Error('Clipboard blocked')));
    await choose('friend@example.com', 'Copy link');
    expect(await screen.findByText(linkTo('email-code'))).toBeInTheDocument();
  });

  it('sends an invite again, says its old link stopped working, and then copies the new one', async () => {
    listLeagueInvitationsMock.mockReset();
    listLeagueInvitationsMock.mockResolvedValue(listed([emailInvite()]));
    resendLeagueInvitationMock.mockImplementation(() => {
      listLeagueInvitationsMock.mockResolvedValue(listed([emailInvite({ inviteCode: 'fresh-code' })]));
      return Promise.resolve({ data: { invitation: emailInvite({ inviteCode: 'fresh-code' }) } });
    });
    const copied = clipboard(() => Promise.resolve());
    renderInvites();

    await choose('friend@example.com', 'Resend');

    expect(await toast()).toHaveTextContent('Invite resent to friend@example.com with a new linkThe old link no longer works.');
    expect(resendLeagueInvitationMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', invitationId: 'email-1' } }));
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    await choose('friend@example.com', 'Copy link');
    expect(copied).toHaveBeenCalledWith(linkTo('fresh-code'));
  });

  it('asks before cancelling, cancels by the invite\'s code, says so and drops the row', async () => {
    listLeagueInvitationsMock.mockResolvedValue(listed([emailInvite()]));
    revokeInviteLinkMock.mockImplementation(() => {
      listLeagueInvitationsMock.mockResolvedValue(listed([]));
      return Promise.resolve({ data: { success: true } });
    });
    renderInvites();

    await choose('friend@example.com', 'Cancel invite');
    const question = await screen.findByRole('dialog', { name: 'Cancel this invite?' });
    expect(question).toHaveTextContent('The link sent to friend@example.com will stop working.');
    expect(revokeInviteLinkMock).not.toHaveBeenCalled();
    await userEvent.click(within(question).getByRole('button', { name: 'Cancel invite' }));

    expect(await toast()).toHaveTextContent('Invite for friend@example.com cancelled');
    expect(revokeInviteLinkMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', code: 'email-code' } }));
    expect(await screen.findByText('No pending invites.')).toBeInTheDocument();
  });

  it('keeps the invite, and the keyboard on its menu, when the commissioner backs out of cancelling a join link', async () => {
    listLeagueInvitationsMock.mockResolvedValue(listed([joinLink()]));
    renderInvites();
    await choose('Join link', 'Cancel invite');
    const question = await screen.findByRole('dialog', { name: 'Cancel this invite?' });
    expect(question).toHaveTextContent('The join link will stop working. Anyone who already joined with it stays in the league.');

    await userEvent.click(within(question).getByRole('button', { name: 'Keep it' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Actions for Join link' })).toHaveFocus());
    expect(revokeInviteLinkMock).not.toHaveBeenCalled();
    expect(await row('link-1')).toBeInTheDocument();
  });

  it.each([
    ['Resend', resendLeagueInvitationMock],
    ['Cancel invite', revokeInviteLinkMock],
  ])('keeps the reason on screen after a refused %s, when reading the list again takes the settled invite away', async (action, mock) => {
    listLeagueInvitationsMock.mockResolvedValue(listed([emailInvite()]));
    mock.mockImplementation(() => {
      listLeagueInvitationsMock.mockResolvedValue(listed([]));
      return Promise.resolve(settledElsewhere);
    });
    renderInvites();

    await choose('friend@example.com', action);
    const confirm = screen.queryByRole('dialog');
    if (confirm) await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel invite' }));

    expect(await screen.findByText('No pending invites.')).toBeInTheDocument();
    expect(await toast()).toHaveAttribute('data-tone', 'danger');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('Invites: invite people', () => {
  async function invite(...emails: string[]) {
    await userEvent.click(await screen.findByRole('button', { name: 'Invite people' }));
    await userEvent.click(await screen.findByRole('textbox', { name: /Email address/ }));
    await userEvent.paste(emails.join('\n'));
    await userEvent.click(screen.getByRole('button', { name: 'Send invites' }));
  }

  it('sends a pasted list in one request, closes, counts the invites sent and lists them', async () => {
    const sent = [emailInvite(), emailInvite({ id: 'email-2', email: 'pat@example.com' })];
    sendLeagueInvitationsMock.mockImplementation(() => {
      listLeagueInvitationsMock.mockResolvedValue(listed(sent));
      return Promise.resolve({ data: { sent, skippedMembers: [], skippedDuplicates: [] }, status: 201 });
    });
    renderInvites();

    await invite('friend@example.com', 'pat@example.com');

    expect(await toast()).toHaveTextContent('Invitations sent to 2 people');
    expect(sendLeagueInvitationsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' }, body: { emails: ['friend@example.com', 'pat@example.com'] } }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await row('email-2')).toBeInTheDocument();
  });

  it.each([
    ['sending invites', () => invite('friend@example.com')],
    ['making a join link', async () => userEvent.click(await screen.findByRole('button', { name: 'New join link' }))],
  ])('has the league\'s setup guide read again after %s, so its invite step is ticked', async (_what, act) => {
    sendLeagueInvitationsMock.mockResolvedValue({ data: { sent: [emailInvite()], skippedMembers: [], skippedDuplicates: [] }, status: 201 });
    generateInviteLinkMock.mockResolvedValue({ data: { invitation: joinLink() }, status: 201 });
    const { queryClient } = renderInvites();
    const guide = getLeagueSetupGuideQueryKey({ path: { id: 'league-1' } });
    queryClient.setQueryData(guide, { isShown: true, steps: [] });

    await act();

    await toast();
    expect(queryClient.getQueryState(guide)?.isInvalidated).toBe(true);
  });

  it('names the one person invited', async () => {
    sendLeagueInvitationsMock.mockResolvedValue({ data: { sent: [emailInvite()], skippedMembers: [], skippedDuplicates: [] }, status: 201 });
    renderInvites();

    await invite('friend@example.com');

    expect(await toast()).toHaveTextContent('Invitation sent to friend@example.com');
  });

  it('calls nobody invited when no email went out, and the invite\'s own row says to share its link', async () => {
    const made = emailInvite({ emailStatus: EmailMessageStatus.SKIPPED, emailSkipReason: EmailSkipReason.EMAIL_DISABLED });
    sendLeagueInvitationsMock.mockImplementation(() => {
      listLeagueInvitationsMock.mockResolvedValue(listed([made]));
      return Promise.resolve({ data: { sent: [made], skippedMembers: [], skippedDuplicates: [] }, status: 201 });
    });
    renderInvites();

    await invite('friend@example.com');

    expect(await toast()).toHaveTextContent('No invitations were emailed');
    expect(await row('email-1')).toHaveTextContent('Email not sent. Copy the link to share it.');
  });

  it('keeps on the page who was not invited and why, until the next send', async () => {
    sendLeagueInvitationsMock.mockResolvedValueOnce({ data: { sent: [], skippedMembers: ['ann@example.com', 'bob@example.com'], skippedDuplicates: ['cat@example.com'] }, status: 201 });
    renderInvites();
    await invite('ann@example.com', 'bob@example.com', 'cat@example.com');

    expect(await screen.findByText('ann@example.com and bob@example.com are already members of this league.')).toBeInTheDocument();
    expect(screen.getByText('cat@example.com already has a pending invitation.')).toBeInTheDocument();

    sendLeagueInvitationsMock.mockResolvedValue({ data: { sent: [emailInvite()], skippedMembers: [], skippedDuplicates: [] }, status: 201 });
    await invite('friend@example.com');
    await waitFor(() => expect(screen.queryByTestId('league-invite-skipped-members')).not.toBeInTheDocument());
    expect(screen.queryByTestId('league-invite-skipped-duplicates')).not.toBeInTheDocument();
  });

  it('asks for an address before sending, and keeps the typed list with the reason when the API refuses it', async () => {
    sendLeagueInvitationsMock.mockResolvedValue({ error: { error: { code: 'LEAGUE_INACTIVE', kind: 'CONFLICT', message: 'For the log.' } }, status: 409 });
    renderInvites();
    await userEvent.click(await screen.findByRole('button', { name: 'Invite people' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Send invites' }));
    expect(await screen.findByText('Email address is required.')).toBeInTheDocument();
    expect(sendLeagueInvitationsMock).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('textbox', { name: /Email address/ }));
    await userEvent.paste('friend@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send invites' }));

    expect(await screen.findByTestId('league-invite-message')).toHaveTextContent('This league is inactive.');
    expect(screen.getByRole('textbox', { name: /Email address/ })).toHaveValue('friend@example.com');
  });

  it('says only that it could not send when the refusal does not say how many are left', async () => {
    sendLeagueInvitationsMock.mockResolvedValue({ error: { error: { code: 'LEAGUE_INVITATION_DAILY_LIMIT_REACHED', kind: 'CONFLICT', message: 'For the log.' } }, status: 409 });
    renderInvites();

    await invite('friend@example.com');

    expect(await screen.findByTestId('league-invite-message')).toHaveTextContent('We could not send that invitation.');
  });

  it('says how many invitation emails are left today when a pasted list is more, keeping the list', async () => {
    sendLeagueInvitationsMock.mockResolvedValue({ error: { error: { code: 'LEAGUE_INVITATION_DAILY_LIMIT_REACHED', kind: 'CONFLICT', message: 'For the log.', details: { leftToday: 1 } } }, status: 409 });
    renderInvites();

    await invite('friend@example.com', 'pat@example.com');

    expect(await screen.findByTestId('league-invite-message')).toHaveTextContent('Invitation emails left today: 1. Send fewer, or try again tomorrow.');
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('friend@example.com')).toBeVisible();
    expect(dialog.getByText('pat@example.com')).toBeVisible();
  });
});

it('holds inviting and Resend with the reason once the league has sent the day\'s invitation emails, and still offers a new link, Copy link and Cancel invite', async () => {
  listLeagueInvitationsMock.mockResolvedValue(listed([emailInvite()], null, 'DAILY_LIMIT_REACHED'));
  renderInvites();
  await row('email-1');

  expect(screen.getByRole('button', { name: 'Invite people' })).toHaveAccessibleDescription('This league has sent all the invitation emails it can today. Try again tomorrow.');
  expect(screen.getByRole('button', { name: 'New join link' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'New join link' })).not.toHaveAttribute('aria-disabled');
  const menu = await menuOf('friend@example.com');
  expect(within(menu).getByRole('menuitem', { name: /Resend/ })).toHaveAttribute('aria-disabled', 'true');
  expect(within(menu).getByRole('menuitem', { name: 'Copy link' })).not.toHaveAttribute('aria-disabled');
  expect(within(menu).getByRole('menuitem', { name: 'Cancel invite' })).not.toHaveAttribute('aria-disabled');
});

it('holds inviting, a new link and Resend while the league is inactive, in the API\'s words, and still lets a commissioner copy and cancel', async () => {
  listLeagueInvitationsMock.mockResolvedValue(listed([emailInvite()]));
  renderInvites({ isInactive: true });
  await row('email-1');

  expect(screen.getByRole('button', { name: 'Invite people' })).toHaveAccessibleDescription(INACTIVE);
  expect(screen.getByRole('button', { name: 'New join link' })).toHaveAccessibleDescription(INACTIVE);
  const menu = await menuOf('friend@example.com');
  expect(within(menu).getByRole('menuitem', { name: /Resend/ })).toHaveAttribute('aria-disabled', 'true');
  expect(within(menu).getByRole('menuitem', { name: 'Copy link' })).not.toHaveAttribute('aria-disabled');
  expect(within(menu).getByRole('menuitem', { name: 'Cancel invite' })).not.toHaveAttribute('aria-disabled');
});
