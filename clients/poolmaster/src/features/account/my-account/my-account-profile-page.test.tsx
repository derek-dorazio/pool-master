import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AccountLimit, AuthProvider, UserStatus } from '@poolmaster/contract';
import { type AuthSessionEntry, AUTH_ME_READ } from '@/features/auth/auth-session-cache';
import { getUserQueryKey } from '@/lib/api';
import { mockApi } from '@/test/msw-api';
import { buildCurrentUser, buildEmailPreferences, primeMyAccount, primeMyAccountThenRefetches, renderMyAccount } from '@/test/my-account-harness';

const box = (field: string) => screen.getByTestId(`my-account-profile-${field}`);
const type = (field: string, value: string) => fireEvent.change(box(field), { target: { value } });
const save = () => screen.getByTestId('my-account-profile-save');

async function openProfile() {
  const utils = renderMyAccount('/my-account');
  await screen.findByTestId('my-account-profile-firstName');
  return utils;
}

describe('My account › Profile', () => {
  it('starts on the member\'s name, email and username with Save off, and turns Save on at the first change', async () => {
    primeMyAccount();
    await openProfile();

    expect(box('firstName')).toHaveValue('Derek');
    expect(box('lastName')).toHaveValue('Dorazio');
    expect(box('email')).toHaveValue('derek@example.com');
    expect(box('username')).toHaveValue('ddorazio');
    expect(save()).toBeDisabled();

    type('firstName', 'Del');

    expect(save()).toBeEnabled();
  });

  it('leaves the username out of the save when it did not change, and fills the session and the form from the answer without reading the member again', async () => {
    const updated = buildCurrentUser({ email: 'updated@example.com', firstName: 'Updated' });
    primeMyAccountThenRefetches(updated);
    mockApi.updateUserProfile.mockResolvedValue({ data: { user: updated } });
    const { queryClient } = await openProfile();

    const readsBefore = mockApi.getUser.mock.calls.length;
    type('firstName', 'Updated');
    type('email', 'Updated@Example.com');
    fireEvent.click(save());

    expect(await screen.findByText('Profile saved')).toBeVisible();
    expect(mockApi.updateUserProfile).toHaveBeenCalledTimes(1);
    expect(mockApi.updateUserProfile).toHaveBeenCalledWith(expect.objectContaining({
      path: { userId: 'me' },
      body: { email: 'Updated@Example.com', firstName: 'Updated', lastName: 'Dorazio' },
    }));
    expect(queryClient.getQueryData<AuthSessionEntry>(getUserQueryKey(AUTH_ME_READ))?.user).toMatchObject({ email: 'updated@example.com', firstName: 'Updated' });
    await waitFor(() => expect(box('email')).toHaveValue('updated@example.com'));
    expect(save()).toBeDisabled();
    expect(mockApi.getUser).toHaveBeenCalledTimes(readsBefore);
  });

  it('sends a changed username with the name and email in the one request', async () => {
    const renamed = buildCurrentUser({ username: 'derekd' });
    const user = primeMyAccountThenRefetches(renamed);
    mockApi.updateUserProfile.mockResolvedValue({ data: { user: renamed } });
    await openProfile();

    type('username', 'derekd');
    fireEvent.click(save());

    expect(await screen.findByText('Profile saved')).toBeVisible();
    expect(mockApi.updateUserProfile.mock.calls[0]?.[0]).toMatchObject({
      body: { email: user.email, firstName: user.firstName, lastName: user.lastName, username: 'derekd' },
    });
  });

  it.each([
    ['username', 'ACCOUNT_USERNAME_TAKEN', 'taken', 'Username is already in use.'],
    ['email', 'ACCOUNT_EMAIL_TAKEN', 'taken@example.com', 'Email is already in use.'],
  ])('shows a refused %s on its own field and keeps what was typed', async (field, code, typed, words) => {
    primeMyAccount();
    mockApi.updateUserProfile.mockResolvedValue({ error: { error: { code, kind: 'CONFLICT', message: 'Refused.', details: { field } } } });
    await openProfile();

    type(field, typed);
    fireEvent.click(save());

    await waitFor(() => expect(box(field)).toBeInvalid());
    expect(box(field)).toHaveAccessibleDescription(words);
    expect(box(field)).toHaveValue(typed);
    expect(screen.queryByText('Profile saved')).not.toBeInTheDocument();
  });

  it('says a username can\'t contain spaces, in words, and sends nothing', async () => {
    primeMyAccount();
    await openProfile();

    type('username', 'big dawg');
    fireEvent.click(save());

    expect(await screen.findByText("Username can't contain spaces.")).toBeVisible();
    expect(mockApi.updateUserProfile).not.toHaveBeenCalled();
  });

  it('says an emptied username is required, and sends nothing', async () => {
    primeMyAccount();
    await openProfile();

    type('username', '');
    fireEvent.click(save());

    expect(await screen.findByText('Username is required.')).toBeVisible();
    expect(mockApi.updateUserProfile).not.toHaveBeenCalled();
  });

  it('takes the "We can\'t email you" notice away once a new address is saved that email does reach', async () => {
    const updated = buildCurrentUser({ email: 'works@example.com' });
    primeMyAccountThenRefetches(updated);
    mockApi.updateUserProfile.mockResolvedValue({ data: { user: updated } });
    mockApi.getUserEmailPreferences.mockImplementation(() => Promise.resolve({
      data: buildEmailPreferences({ emailSuppression: mockApi.updateUserProfile.mock.calls.length > 0 ? null : 'BOUNCE' }),
    }));
    await openProfile();
    expect(await screen.findByTestId('email-suppression-notice')).toBeVisible();

    type('email', 'works@example.com');
    fireEvent.click(save());

    await waitFor(() => expect(screen.queryByTestId('email-suppression-notice')).not.toBeInTheDocument());
  });
});

describe('The header on every My account page', () => {
  it.each([
    ['/my-account', 'my-account-page'],
    ['/my-account/preferences', 'my-account-preferences-page'],
    ['/my-account/sign-in', 'my-account-sign-in-page'],
    ['/my-account/emails', 'my-account-emails-page'],
    ['/my-account/payments', 'my-account-payments-page'],
    ['/my-account/account', 'my-account-account-page'],
  ])('at %s says My account, since when and how the member signs in, and the limit on the account', async (address, page) => {
    primeMyAccount({ status: UserStatus.INACTIVE, authProvider: AuthProvider.GOOGLE });
    renderMyAccount(address);

    expect(await screen.findByTestId(`${page}-header-name`)).toHaveTextContent('My account');
    expect(screen.getByTestId(`${page}-header-meta`)).toHaveTextContent('Member since Apr 2026');
    expect(screen.getByTestId(`${page}-header-meta`)).toHaveTextContent('Signs in with Google');
    expect(screen.getByTestId(`${page}-header-status`)).toHaveTextContent('Hidden from leagues');
    expect(screen.getByTestId('my-account-limit-notice')).toHaveTextContent(/reactivate/i);
  });

  it('leaves "Member since" out when the API sends no date the account was made', async () => {
    primeMyAccount({ createdAt: undefined });
    await openProfile();

    expect(screen.getByTestId('my-account-page-header-meta')).toHaveTextContent(/^Signs in with/);
    expect(screen.queryByText(/Member since/)).not.toBeInTheDocument();
  });

  it.each(Object.values(AccountLimit))('marks an account limited by %s with a badge and says what it means', async (accountLimit) => {
    primeMyAccount({ accountLimit });
    await openProfile();

    expect(screen.getByTestId('my-account-page-header-status')).not.toBeEmptyDOMElement();
    expect(screen.getByTestId('my-account-limit-notice')).not.toBeEmptyDOMElement();
  });

  it('shows no badge and no notice on an account with no limit, whatever its status', async () => {
    primeMyAccount({ status: UserStatus.INACTIVE, accountLimit: null });
    await openProfile();

    expect(screen.queryByTestId('my-account-page-header-status')).not.toBeInTheDocument();
    expect(screen.queryByTestId('my-account-limit-notice')).not.toBeInTheDocument();
  });

  it.each([
    ['BOUNCE' as const, /bounced/],
    ['COMPLAINT' as const, /marked as spam/],
  ])('warns the member that no email reaches them when their address is suppressed for %s', async (reason, text) => {
    primeMyAccount();
    mockApi.getUserEmailPreferences.mockResolvedValue({ data: buildEmailPreferences({ emailSuppression: reason }) });
    await openProfile();

    const notice = await screen.findByTestId('email-suppression-notice');
    expect(notice).toHaveTextContent("We can't email you");
    expect(notice).toHaveTextContent(text);
  });
});
