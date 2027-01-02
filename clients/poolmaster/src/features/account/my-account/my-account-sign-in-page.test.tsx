import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { displayString } from '@poolmaster/contract/display-strings';
import { mockApi } from '@/test/msw-api';
import { primeMyAccount, renderMyAccount } from '@/test/my-account-harness';

const box = (field: string) => screen.getByTestId(`my-account-password-${field}`);
const type = (field: string, value: string) => fireEvent.change(box(field), { target: { value } });
const save = () => screen.getByTestId('my-account-password-save');

async function openSignIn() {
  renderMyAccount('/my-account/sign-in');
  await screen.findByTestId('my-account-password-currentPassword');
}

function typePasswords(current: string, next: string, repeat = next) {
  type('currentPassword', current);
  type('newPassword', next);
  type('newPassword-again', repeat);
}

describe('My account › Sign in and security', () => {
  it('sends the current and the new password, without the repeat, then toasts and empties every box', async () => {
    primeMyAccount();
    mockApi.changeUserPassword.mockResolvedValue({ data: { success: true } });
    await openSignIn();
    expect(save()).toBeDisabled();

    typePasswords('OldPassword1', 'NewPassword1');
    fireEvent.click(save());

    expect(await screen.findByText('Password changed')).toBeVisible();
    expect(mockApi.changeUserPassword).toHaveBeenCalledWith(expect.objectContaining({
      path: { userId: 'me' },
      body: { currentPassword: 'OldPassword1', newPassword: 'NewPassword1' },
    }));
    await waitFor(() => expect(box('currentPassword')).toHaveValue(''));
    expect(box('newPassword')).toHaveValue('');
    expect(box('newPassword-again')).toHaveValue('');
  });

  it('refuses a repeat that does not match the new password, and sends nothing', async () => {
    primeMyAccount();
    await openSignIn();

    typePasswords('OldPassword1', 'NewPassword1', 'NewPassword2');
    fireEvent.click(save());

    expect(await screen.findByText(displayString('page.shared.formPasswordsDiffer'))).toBeVisible();
    expect(mockApi.changeUserPassword).not.toHaveBeenCalled();
  });

  it('says on the form why the API refused the change, and keeps the member on the page', async () => {
    primeMyAccount();
    mockApi.changeUserPassword.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'The password could not be changed.' } },
    });
    await openSignIn();

    typePasswords('WrongPassword1', 'NewPassword1');
    fireEvent.click(save());

    await waitFor(() => expect(screen.getByTestId('my-account-password-message')).toHaveTextContent('Something went wrong. Please try again.'));
    expect(screen.queryByText('Password changed')).not.toBeInTheDocument();
  });
});
