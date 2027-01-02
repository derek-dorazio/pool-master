import { displayString } from '@poolmaster/contract/display-strings';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { type AuthSessionEntry, AUTH_ME_READ } from '@/features/auth/auth-session-cache';
import { mockApi } from '@/test/msw-api';
import { buildCurrentUser, primeMyAccount, primeMyAccountThenRefetches, renderMyAccount } from '@/test/my-account-harness';
import { getUserQueryKey } from '@/lib/api';

const dialogOf = (action: 'lifecycle' | 'delete') => `my-account-${action}-open-dialog`;
const confirm = (action: 'lifecycle' | 'delete') => screen.getByTestId(`my-account-${action}-open-confirm`);

async function open(action: 'lifecycle' | 'delete') {
  fireEvent.click(await screen.findByTestId(`my-account-${action}-open`));
  return screen.findByTestId(dialogOf(action));
}

const typedBox = () => screen.getByTestId('my-account-delete-open-typed');

describe('My account › Account', () => {
  it('offers an active account to leave its leagues, and holds Delete with the reason it can\'t be deleted yet', async () => {
    primeMyAccount();

    renderMyAccount('/my-account/account');

    const row = await screen.findByTestId('my-account-lifecycle');
    expect(row).toHaveTextContent(displayString('page.account.accountHideMeFromLeagues'));
    expect(within(row).getByRole('button', { name: 'Inactivate' })).toBeEnabled();
    const remove = screen.getByTestId('my-account-delete-open');
    expect(remove).toHaveAccessibleDescription('Inactivate the account first.');
    fireEvent.click(remove);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('offers an inactive account to come back or be deleted', async () => {
    primeMyAccount({ status: 'INACTIVE' });

    renderMyAccount('/my-account/account');

    expect(await screen.findByRole('button', { name: 'Reactivate' })).toBeEnabled();
    expect(screen.getByTestId('my-account-delete-open')).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByRole('button', { name: 'Inactivate' })).not.toBeInTheDocument();
  });

  it('holds Delete on an inactive account that still has league records, and still lets it come back', async () => {
    primeMyAccount({ status: 'INACTIVE' });
    mockApi.getUserDeletion.mockResolvedValue({ data: { refusal: 'LEAGUE_RECORDS' } });

    renderMyAccount('/my-account/account');

    const remove = await screen.findByTestId('my-account-delete-open');
    expect(remove).toHaveAttribute('aria-disabled', 'true');
    expect(remove).toHaveAccessibleDescription(/still belongs to a league or a team/);
    expect(screen.getByRole('button', { name: 'Reactivate' })).toBeEnabled();
  });

  it('frees Delete once the account is hidden, without a reload', async () => {
    const inactive = buildCurrentUser({ status: 'INACTIVE' });
    primeMyAccountThenRefetches(inactive);
    mockApi.disableUser.mockImplementation(() => {
      mockApi.getUserDeletion.mockResolvedValue({ data: { refusal: null } });
      return Promise.resolve({ data: { user: inactive } });
    });
    renderMyAccount('/my-account/account');
    await open('lifecycle');
    expect(screen.getByTestId('my-account-delete-open')).toHaveAttribute('aria-disabled', 'true');

    fireEvent.click(confirm('lifecycle'));

    await waitFor(() => expect(screen.getByTestId('my-account-delete-open')).not.toHaveAttribute('aria-disabled'));
  });

  it('asks whether the account can be deleted only when Account is opened', async () => {
    primeMyAccount();

    renderMyAccount('/my-account');

    await screen.findByTestId('my-account-page');
    expect(mockApi.getUserDeletion).not.toHaveBeenCalled();
  });

  it('inactivates the account after the member confirms, and marks the page limited without a reload', async () => {
    const inactive = buildCurrentUser({ status: 'INACTIVE' });
    primeMyAccountThenRefetches(inactive);
    mockApi.disableUser.mockResolvedValue({ data: { user: inactive } });
    const { queryClient } = renderMyAccount('/my-account/account');

    await open('lifecycle');
    fireEvent.click(confirm('lifecycle'));

    expect(await screen.findByText('Account inactivated')).toBeVisible();
    expect(mockApi.disableUser).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('my-account-account-page-header-status')).toBeVisible();
    expect(screen.getByTestId('my-account-lifecycle')).toHaveTextContent(displayString('page.account.accountShowMeInLeagues'));
    expect(queryClient.getQueryData<AuthSessionEntry>(getUserQueryKey(AUTH_ME_READ))?.user).toMatchObject({ status: 'INACTIVE' });
  });

  it('leaves the keyboard on the row\'s button after the account is hidden', async () => {
    const inactive = buildCurrentUser({ status: 'INACTIVE' });
    primeMyAccountThenRefetches(inactive);
    mockApi.disableUser.mockResolvedValue({ data: { user: inactive } });
    renderMyAccount('/my-account/account');
    const button = await screen.findByTestId('my-account-lifecycle-open');
    button.focus();

    await open('lifecycle');
    fireEvent.click(confirm('lifecycle'));

    const after = await screen.findByRole('button', { name: 'Reactivate' });
    await waitFor(() => expect(after).toHaveFocus());
  });

  it('reactivates an inactive account after the member confirms', async () => {
    const active = buildCurrentUser();
    primeMyAccountThenRefetches(active, { status: 'INACTIVE' });
    mockApi.enableUser.mockResolvedValue({ data: { user: active } });
    renderMyAccount('/my-account/account');

    await open('lifecycle');
    fireEvent.click(confirm('lifecycle'));

    expect(await screen.findByText('Account reactivated')).toBeVisible();
    await waitFor(() => expect(screen.queryByTestId('my-account-account-page-header-status')).not.toBeInTheDocument());
  });

  it('keeps the question open with the reason, and the account active, when inactivating fails', async () => {
    primeMyAccount();
    mockApi.disableUser.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'The account could not be inactivated.' } },
    });
    renderMyAccount('/my-account/account');

    const dialog = await open('lifecycle');
    fireEvent.click(confirm('lifecycle'));

    expect(await within(dialog).findByText('Something went wrong. Please try again.')).toBeVisible();
    expect(screen.queryByTestId('my-account-account-page-header-status')).not.toBeInTheDocument();
  });

  it('deletes an inactive account once its email is typed, then signs out, returns home and toasts', async () => {
    primeMyAccount({ status: 'INACTIVE' });
    mockApi.deleteUser.mockResolvedValue({ data: { success: true } });
    mockApi.logoutUser.mockResolvedValue({ data: { success: true } });
    renderMyAccount('/my-account/account');

    const dialog = await open('delete');
    // The box says which address to type, and the action waits for it.
    expect(dialog).toHaveTextContent('Enter derek@example.com exactly to confirm.');
    expect(confirm('delete')).toBeDisabled();
    fireEvent.change(typedBox(), { target: { value: 'derek@example.com' } });
    fireEvent.click(confirm('delete'));

    expect(await screen.findByTestId('root-route')).toBeInTheDocument();
    expect(mockApi.deleteUser).toHaveBeenCalledWith(expect.objectContaining({ path: { userId: 'me' }, body: { email: 'derek@example.com' } }));
    expect(mockApi.logoutUser).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Your account was deleted')).toBeVisible();
  });

  it('says why a delete was refused, and holds Delete with the reason from then on', async () => {
    primeMyAccount({ status: 'INACTIVE' });
    mockApi.deleteUser.mockImplementation(() => {
      // A league record made since the page was read.
      mockApi.getUserDeletion.mockResolvedValue({ data: { refusal: 'LEAGUE_RECORDS' } });
      return Promise.resolve({ error: { error: { code: 'ACCOUNT_DELETE_DEPENDENCIES_EXIST', kind: 'CONFLICT', message: 'Account still owns or belongs to league-scoped data.' } } });
    });
    renderMyAccount('/my-account/account');

    await open('delete');
    fireEvent.change(typedBox(), { target: { value: 'derek@example.com' } });
    fireEvent.click(confirm('delete'));

    expect(await screen.findByText('This account still belongs to a league or a team. Remove it from them before deleting it.')).toBeVisible();
    await waitFor(() => expect(screen.getByTestId('my-account-delete-open')).toHaveAttribute('aria-disabled', 'true'));
    expect(screen.queryByText('Your account was deleted')).not.toBeInTheDocument();
  });
});
