import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustomerUserDto, UserDto } from '@/lib/api';
import { AuthProvider } from '@/features/auth/auth-provider';
import { Toaster } from '@/features/shared/ui';
import { applyEnumFilter, applyTextFilter } from '@/test/data-grid-filters';
import { bindApiMocks } from '@/test/msw-api';
import { buildManageUserPath } from './manage-navigation';
import { RootAdminCustomerUsersPage } from './root-admin-customer-users-page';

// /manage/customers/users: every user in one list, each row opening the form that changes their
// name, with what can be done to the account in the row's menu, every one asked first.

const mocks = vi.hoisted(() => ({
  listCustomerUsers: vi.fn(),
  getUser: vi.fn(),
  refreshToken: vi.fn(),
  resetUserPassword: vi.fn(),
  setUserStatus: vi.fn(),
  deleteUser: vi.fn(),
  updateUserProfile: vi.fn(),
}));

bindApiMocks(mocks);

const USERS_PATH = '/manage/customers/users';

function customer(overrides: Partial<CustomerUserDto> = {}): CustomerUserDto {
  return {
    id: 'user-2',
    email: 'target@example.com',
    username: 'target-user',
    firstName: 'Target',
    lastName: 'User',
    name: 'Target User',
    isRootAdmin: false,
    status: 'ACTIVE',
    leagues: [
      { id: 'league-a', leagueCode: 'AARD1', name: 'Aardvark League' },
      { id: 'league-b', leagueCode: 'OFFICE1', name: 'Office Pool' },
    ],
    joinedAt: '2026-04-13T00:00:00.000Z',
    lastSignInAt: '2026-11-18T15:30:00.000Z',
    ...overrides,
  };
}

const SIGNED_IN_ADMIN: UserDto = {
  id: 'admin-1',
  email: 'admin@example.com',
  username: 'admin',
  firstName: 'Root',
  lastName: 'Admin',
  status: 'ACTIVE',
  name: 'Root Admin',
  isRootAdmin: true,
  accountLimit: null,
  canInactivate: true,
  canReactivate: false,
  canDelete: false,
  displayTimeZone: 'America/New_York',
  displayLocale: 'en-US',
  authProvider: 'email',
  timezone: 'America/New_York',
  locale: 'en-US',
  timeFormat: '12H',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const GONE = customer({ id: 'user-3', email: 'gone@example.com', firstName: 'Gone', lastName: 'Away', name: 'Gone Away', status: 'INACTIVE', isRootAdmin: true, leagues: [], lastSignInAt: null });

function answersUsers(...users: CustomerUserDto[]) {
  mocks.listCustomerUsers.mockResolvedValue({ data: { users } });
}

const refusal = (code: string, kind: string) => ({ error: { error: { code, kind, message: 'Refused.' } } });

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderPage(entry = USERS_PATH) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={[entry]}>
          <RootAdminCustomerUsersPage />
          <LocationProbe />
          <Toaster />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

const rowOf = (id: string) => screen.findByTestId(`root-admin-customer-users-row-${id}`);

async function openUser(id: string) {
  fireEvent.click(within(await rowOf(id)).getByRole('button', { name: 'Open details' }));
  return within(await screen.findByRole('dialog'));
}

async function openMenu(name: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
  return screen.findByRole('menu');
}

/** Picks an action from a user's menu, and answers with the question it asks. */
async function choose(action: string, name = 'Target User') {
  await openMenu(name);
  await userEvent.click(screen.getByRole('menuitem', { name: action }));
  return screen.findByRole('dialog');
}

const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

describe('RootAdminCustomerUsersPage', () => {
  beforeEach(() => {
    mocks.refreshToken.mockResolvedValue({ data: null });
    mocks.getUser.mockResolvedValue({ data: { user: SIGNED_IN_ADMIN } });
    answersUsers(customer(), GONE);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('the list', () => {
    it('shows every user with their email, status, whether they are a root admin, their leagues and when they last signed in', async () => {
      renderPage();

      const target = within(await rowOf('user-2'));
      for (const shown of ['Target User', 'target@example.com', 'Active', 'No', 'Aardvark League, Office Pool']) {
        expect(target.getByText(shown)).toBeInTheDocument();
      }
      expect(target.getByText(/^Nov 18, 2026/)).toBeInTheDocument();
      const gone = within(await rowOf('user-3'));
      for (const shown of ['Inactive', 'Yes', 'None']) {
        expect(gone.getByText(shown)).toBeInTheDocument();
      }
    });

    it('finds users by status or by any league they are in, without asking the API again', async () => {
      renderPage();
      await rowOf('user-2');

      applyTextFilter('root-admin-customer-users-filter-leagues', 'office');
      expect(screen.getByText('Target User')).toBeInTheDocument();
      expect(screen.queryByText('Gone Away')).not.toBeInTheDocument();

      applyTextFilter('root-admin-customer-users-filter-leagues', '');
      applyEnumFilter('root-admin-customer-users-filter-status', ['INACTIVE']);
      expect(screen.queryByText('Target User')).not.toBeInTheDocument();
      expect(screen.getByText('Gone Away')).toBeInTheDocument();
      expect(mocks.listCustomerUsers).toHaveBeenCalledTimes(1);
    });

    it('says the users could not load when no reason comes back', async () => {
      mocks.listCustomerUsers.mockRejectedValue(new TypeError('Failed to fetch'));
      renderPage();

      expect(await screen.findByText(/We could not load the users right now\./)).toBeInTheDocument();
    });
  });

  describe("a user's name", () => {
    it('opens from a link that names the user, and Cancel takes them out of the address', async () => {
      renderPage(buildManageUserPath('user-2'));

      const dialog = within(await screen.findByRole('dialog', { name: 'Target User' }));
      expect(dialog.getByLabelText('First name')).toHaveValue('Target');
      fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/manage\/customers\/users$/);
    });

    it('opens nothing for a link to a user who is gone', async () => {
      renderPage(buildManageUserPath('deleted'));

      await rowOf('user-2');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it("saves the new name with the account's own email and no role, closes, and reads the users again", async () => {
      mocks.updateUserProfile.mockResolvedValue({ data: { user: SIGNED_IN_ADMIN } });
      renderPage();

      const dialog = await openUser('user-2');
      fireEvent.change(dialog.getByLabelText('First name'), { target: { value: '  Tess ' } });
      // The form takes its user from the list, and opening it reads nothing more.
      expect(mocks.listCustomerUsers).toHaveBeenCalledTimes(1);
      save();

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(mocks.updateUserProfile).toHaveBeenCalledWith(expect.objectContaining({
        path: { userId: 'user-2' },
        body: { email: 'target@example.com', firstName: 'Tess', lastName: 'User' },
      }));
      expect(screen.getByText('Saved')).toBeInTheDocument();
      await waitFor(() => expect(mocks.listCustomerUsers).toHaveBeenCalledTimes(2));
    });

    it('sends nothing while a name is empty, and says which', async () => {
      renderPage();

      const dialog = await openUser('user-2');
      fireEvent.change(dialog.getByLabelText('Last name'), { target: { value: '' } });
      save();

      await waitFor(() => expect(dialog.getByLabelText('Last name')).toBeInvalid());
      expect(mocks.updateUserProfile).not.toHaveBeenCalled();
    });

    it('stays open with what was typed when the save fails with no reason', async () => {
      mocks.updateUserProfile.mockRejectedValue(new TypeError('Failed to fetch'));
      renderPage();

      const dialog = await openUser('user-2');
      fireEvent.change(dialog.getByLabelText('First name'), { target: { value: 'Tess' } });
      save();

      expect(await dialog.findByText(/We could not save this user\./)).toBeInTheDocument();
      expect(dialog.getByLabelText('First name')).toHaveValue('Tess');
    });
  });

  describe("an account's actions", () => {
    it.each([
      ['Target User', ['Reset password', 'Set Inactive', 'Set Suspended', 'Make root admin', 'Delete']],
      ['Gone Away', ['Reset password', 'Set Active', 'Set Suspended', 'Remove root admin', 'Delete']],
    ])('offers %s the statuses they are not in and the role they do not hold', async (name, expected) => {
      renderPage();

      const menu = await openMenu(name);

      expect(within(menu).getAllByRole('menuitem').map(({ textContent }) => textContent)).toEqual(expected);
    });

    it("sends a root admin's own row to My account and offers nothing else", async () => {
      answersUsers(customer({ id: 'admin-1', name: 'Root Admin' }));
      renderPage();
      await screen.findByRole('button', { name: 'Actions for Root Admin' });
      await waitFor(() => expect(mocks.getUser).toHaveBeenCalled());

      const menu = await openMenu('Root Admin');
      expect(within(menu).getAllByRole('menuitem')).toHaveLength(1);
      await userEvent.click(within(menu).getByRole('menuitem', { name: 'My account' }));

      await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/(my-)?account/));
    });

    it('sends nothing when the question is cancelled', async () => {
      renderPage();

      const question = within(await choose('Set Suspended'));
      await userEvent.click(question.getByRole('button', { name: 'Cancel' }));

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(mocks.setUserStatus).not.toHaveBeenCalled();
    });

    it('sends a reset link once asked, and says it was sent', async () => {
      mocks.resetUserPassword.mockResolvedValue({ data: { outcome: 'SENT' } });
      renderPage();

      const question = within(await choose('Reset password'));
      expect(question.getByText(/emails target@example\.com a link/)).toBeInTheDocument();
      expect(mocks.resetUserPassword).not.toHaveBeenCalled();
      await userEvent.click(question.getByRole('button', { name: 'Send reset link' }));

      expect(await screen.findByText('Sent Target User a password reset link')).toBeInTheDocument();
      expect(mocks.resetUserPassword).toHaveBeenCalledWith(expect.objectContaining({ path: { userId: 'user-2' } }));
    });

    it('says no link was sent, and why, when the API held it back', async () => {
      mocks.resetUserPassword.mockResolvedValue({ data: { outcome: 'ACCOUNT_RATE_LIMITED' } });
      renderPage();

      const question = within(await choose('Reset password'));
      await userEvent.click(question.getByRole('button', { name: 'Send reset link' }));

      expect(await screen.findByText('No link was sent to Target User')).toBeInTheDocument();
      expect(screen.getByText('Too many links this hour')).toBeInTheDocument();
      expect(screen.queryByText('Sent Target User a password reset link')).not.toBeInTheDocument();
    });

    it.each([
      ['Target User', 'Set Inactive', 'INACTIVE', /They can sign in and come back on their own/, 'Target User is now Inactive'],
      ['Target User', 'Set Suspended', 'SUSPENDED', /locks them out/, 'Target User is now Suspended'],
      ['Gone Away', 'Set Active', 'ACTIVE', /Restores normal sign-in/, 'Gone Away is now Active'],
    ])('on %s, %s says what it does, sends %s, and reads the users again', async (name, action, status, sentence, said) => {
      mocks.setUserStatus.mockResolvedValue({ data: { user: SIGNED_IN_ADMIN } });
      renderPage();

      const question = within(await choose(action, name));
      expect(question.getByText(sentence)).toBeInTheDocument();
      await userEvent.click(question.getByRole('button', { name: 'Change status' }));

      expect(await screen.findByText(said)).toBeInTheDocument();
      expect(mocks.setUserStatus).toHaveBeenCalledWith(expect.objectContaining({ body: { status } }));
      await waitFor(() => expect(mocks.listCustomerUsers).toHaveBeenCalledTimes(2));
    });

    it.each([
      ['Target User', 'Make root admin', true, /Root admins can use every Manage page/, { email: 'target@example.com', firstName: 'Target', lastName: 'User' }, 'Target User is now a root admin'],
      ['Gone Away', 'Remove root admin', false, /signed out everywhere/, { email: 'gone@example.com', firstName: 'Gone', lastName: 'Away' }, 'Gone Away is no longer a root admin'],
    ])('on %s, %s asks first, then saves the role with the name and email unchanged and says so', async (name, action, isRootAdmin, sentence, unchanged, said) => {
      mocks.updateUserProfile.mockResolvedValue({ data: { user: SIGNED_IN_ADMIN } });
      renderPage();

      const question = within(await choose(action, name));
      expect(question.getByText(sentence)).toBeInTheDocument();
      expect(mocks.updateUserProfile).not.toHaveBeenCalled();
      await userEvent.click(question.getByRole('button', { name: action }));

      expect(await screen.findByText(said)).toBeInTheDocument();
      await waitFor(() => expect(mocks.updateUserProfile).toHaveBeenCalledWith(expect.objectContaining({ body: { ...unchanged, isRootAdmin } })));
      await waitFor(() => expect(mocks.listCustomerUsers).toHaveBeenCalledTimes(2));
    });

    it('deletes an account only once its email is typed, then says so and reads the users again', async () => {
      mocks.deleteUser.mockResolvedValue({ data: { success: true } });
      renderPage();

      const question = within(await choose('Delete', 'Gone Away'));
      const confirm = question.getByRole('button', { name: 'Delete account' });
      const typed = question.getByLabelText('Type gone@example.com to confirm');
      await userEvent.type(typed, 'target@example.com');
      expect(confirm).toBeDisabled();
      await userEvent.clear(typed);
      await userEvent.type(typed, 'Gone@Example.com');
      await userEvent.click(confirm);

      expect(await screen.findByText('Deleted Gone Away')).toBeInTheDocument();
      expect(mocks.deleteUser).toHaveBeenCalledWith(expect.objectContaining({ path: { userId: 'user-3' }, body: { email: 'gone@example.com' } }));
      await waitFor(() => expect(mocks.listCustomerUsers).toHaveBeenCalledTimes(2));
    });

    it('says an active account must be inactive first when the API refuses to delete it', async () => {
      mocks.deleteUser.mockResolvedValue(refusal('ACCOUNT_DELETE_REQUIRES_INACTIVE', 'CONFLICT'));
      renderPage();

      const question = within(await choose('Delete'));
      await userEvent.type(question.getByLabelText('Type target@example.com to confirm'), 'target@example.com');
      await userEvent.click(question.getByRole('button', { name: 'Delete account' }));

      expect(await screen.findByText('Account must be inactive before it can be permanently deleted.')).toBeInTheDocument();
    });

    it.each([
      ['Reset password', 'Send reset link', mocks.resetUserPassword, /We could not send a reset link\./],
      ['Set Suspended', 'Change status', mocks.setUserStatus, /We could not change this account\./],
      ['Make root admin', 'Make root admin', mocks.updateUserProfile, /We could not change this role\./],
    ])('says %s failed when no reason comes back', async (action, confirm, write, said) => {
      write.mockRejectedValue(new TypeError('Failed to fetch'));
      renderPage();

      const question = within(await choose(action));
      await userEvent.click(question.getByRole('button', { name: confirm }));

      expect(await screen.findByText(said)).toBeInTheDocument();
    });

    it('says a delete failed when no reason comes back', async () => {
      mocks.deleteUser.mockRejectedValue(new TypeError('Failed to fetch'));
      renderPage();

      const question = within(await choose('Delete', 'Gone Away'));
      await userEvent.type(question.getByLabelText('Type gone@example.com to confirm'), 'gone@example.com');
      await userEvent.click(question.getByRole('button', { name: 'Delete account' }));

      expect(await screen.findByText(/We could not delete this account\./)).toBeInTheDocument();
    });
  });
});
