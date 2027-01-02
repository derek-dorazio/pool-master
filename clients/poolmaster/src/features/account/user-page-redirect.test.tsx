import { screen } from '@testing-library/react';
import { primeMyAccount, renderMyAccount } from '@/test/my-account-harness';
import { describe, expect, it } from 'vitest';

describe('A user page address', () => {
  it('sends a member who opens their own /users page to My account', async () => {
    primeMyAccount();

    renderMyAccount('/users/user-1');

    expect(await screen.findByTestId('my-account-page')).toBeVisible();
  });

  it('sends a member who opens another member\'s page to their own My account', async () => {
    primeMyAccount();

    renderMyAccount('/users/user-2');

    expect(await screen.findByTestId('my-account-page')).toBeVisible();
    expect(screen.getByTestId('my-account-profile-firstName')).toHaveValue('Derek');
  });

  it('sends a root admin who opens another user\'s page to that user in Manage', async () => {
    primeMyAccount({ id: 'admin-1', isRootAdmin: true });

    renderMyAccount('/users/user-2');

    expect(await screen.findByTestId('manage-user-route')).toBeInTheDocument();
  });

  it('sends a root admin who opens their own /users page to My account, not Manage', async () => {
    primeMyAccount({ id: 'admin-1', isRootAdmin: true });

    renderMyAccount('/users/admin-1');

    expect(await screen.findByTestId('my-account-page')).toBeVisible();
  });
});
