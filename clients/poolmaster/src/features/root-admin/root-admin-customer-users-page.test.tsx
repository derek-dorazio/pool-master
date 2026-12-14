import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomerUserDto, UserDto } from '@/lib/api';
import { AuthProvider } from '@/features/auth/auth-provider';
import { bindApiMocks } from '@/test/msw-api';
import { applyEnumFilter } from '@/test/data-grid-filters';
import { RootAdminCustomerUsersPage } from './root-admin-customer-users-page';

// /manage/customers/users: every user in one grid, each opening its dialog with Details, the
// account actions behind their confirms, and Edit for the name and the role.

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

const DIALOG = 'root-admin-customer-user-dialog';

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
  authProvider: 'email',
  timezone: 'America/New_York',
  locale: 'en-US',
  timeFormat: '12H',
  createdAt: '2026-01-01T00:00:00.000Z',
};

function seed(users: CustomerUserDto[] = [customer()]) {
  mocks.refreshToken.mockResolvedValue({ data: null });
  mocks.getUser.mockResolvedValue({ data: { user: SIGNED_IN_ADMIN } });
  mocks.listCustomerUsers.mockResolvedValue({ data: { users } });
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderPage(entry = '/manage/customers/users') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route element={<><RootAdminCustomerUsersPage /><LocationProbe /></>} path="/manage/customers/users" />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

async function openUser(id = 'user-2') {
  fireEvent.click(within(await screen.findByTestId(`root-admin-customer-user-${id}`)).getByRole('button', { name: 'Open details' }));
  return screen.findByTestId(DIALOG);
}

describe('RootAdminCustomerUsersPage', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('lists every user with name, email, role, status, league count and joined date, under the Customers tabs with Users lit', async () => {
    seed([customer(), customer({ id: 'user-3', email: 'gone@example.com', firstName: 'Gone', lastName: 'Away', name: 'Gone Away', status: 'INACTIVE', isRootAdmin: true, leagues: [] })]);
    renderPage();

    const target = within(await screen.findByTestId('root-admin-customer-user-user-2'));
    expect(target.getByText('Target User')).toBeInTheDocument();
    expect(target.getByText('target@example.com')).toBeInTheDocument();
    expect(target.getByText('Member')).toBeInTheDocument();
    expect(target.getByText('Active')).toBeInTheDocument();
    expect(target.getByText('2')).toBeInTheDocument();
    const gone = within(screen.getByTestId('root-admin-customer-user-user-3'));
    expect(gone.getByText('Root admin')).toBeInTheDocument();
    expect(gone.getByText('Inactive')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-customers-tab-users')).toHaveAttribute('aria-current', 'page');
  });

  it('filters the loaded users by status in the grid, without asking the server again', async () => {
    seed([customer(), customer({ id: 'user-3', email: 'gone@example.com', status: 'INACTIVE' })]);
    renderPage();
    await screen.findByTestId('root-admin-customer-user-user-2');

    applyEnumFilter('root-admin-customer-users-filter-status', ['Inactive']);

    expect(screen.queryByTestId('root-admin-customer-user-user-2')).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-customer-user-user-3')).toBeInTheDocument();
    expect(mocks.listCustomerUsers).toHaveBeenCalledTimes(1);
  });

  it('opens a user in view mode with Details, the three account actions, and Close and Edit, naming the user in the address', async () => {
    seed();
    renderPage();

    const dialog = within(await openUser());
    const details = within(screen.getByTestId(`${DIALOG}-details`));
    expect(details.getByTestId(`${DIALOG}-name`)).toHaveTextContent('Target User');
    expect(details.getByTestId(`${DIALOG}-email`)).toHaveTextContent('target@example.com');
    expect(details.getByTestId(`${DIALOG}-role`)).toHaveTextContent('Member');
    expect(details.getByTestId(`${DIALOG}-status`)).toHaveTextContent('Active');
    expect(details.getByTestId(`${DIALOG}-leagues`)).toHaveTextContent('Aardvark League, Office Pool');
    expect(details.getByTestId(`${DIALOG}-joined`)).not.toBeEmptyDOMElement();
    expect(details.getByTestId(`${DIALOG}-last-sign-in`)).not.toHaveTextContent('Not recorded yet');
    const actions = within(screen.getByTestId(`${DIALOG}-actions`));
    expect(actions.getByTestId(`${DIALOG}-open-reset-password`)).toBeEnabled();
    expect(actions.getByTestId(`${DIALOG}-status-select`)).toHaveValue('ACTIVE');
    expect(dialog.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(dialog.getByTestId(`${DIALOG}-edit`)).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/manage/customers/users?user=user-2');
  });

  it('opens the user named in the address, so a link from elsewhere lands on their dialog, and Close drops it from the address', async () => {
    seed();
    renderPage('/manage/customers/users?user=user-2');

    const dialog = within(await screen.findByTestId(DIALOG));
    expect(screen.getByTestId(`${DIALOG}-name`)).toHaveTextContent('Target User');

    fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId(DIALOG)).not.toBeInTheDocument());
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/manage\/customers\/users$/);
  });

  it('says a user\'s last sign-in is not recorded yet, and lists no leagues, when they have neither', async () => {
    seed([customer({ lastSignInAt: null, leagues: [] })]);
    renderPage();

    await openUser();
    expect(screen.getByTestId(`${DIALOG}-last-sign-in`)).toHaveTextContent('Not recorded yet');
    expect(screen.getByTestId(`${DIALOG}-leagues`)).toHaveTextContent('None');
  });

  it('keeps Delete disabled on an active account, saying to set it Inactive or Suspended first', async () => {
    seed();
    renderPage();

    await openUser();
    expect(screen.getByTestId(`${DIALOG}-open-delete`)).toBeDisabled();
    expect(screen.getByTestId(`${DIALOG}-action-delete`)).toHaveTextContent('Set the account Inactive or Suspended first');
  });

  it('sends a reset link only after its confirm, then closes the confirm without showing any password', async () => {
    seed();
    mocks.resetUserPassword.mockResolvedValue({ data: { outcome: 'SENT' } });
    renderPage();

    await openUser();
    fireEvent.click(screen.getByTestId(`${DIALOG}-open-reset-password`));
    expect(await screen.findByTestId(`${DIALOG}-reset-password`)).toHaveTextContent('To lock them out now, set the account Inactive or Suspended');
    expect(mocks.resetUserPassword).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId(`${DIALOG}-submit-reset-password`));

    await waitFor(() => expect(screen.queryByTestId(`${DIALOG}-reset-password`)).not.toBeInTheDocument());
    expect(mocks.resetUserPassword).toHaveBeenCalledWith(expect.objectContaining({ path: { userId: 'user-2' } }));
    expect(screen.queryByTestId(`${DIALOG}-temp-password`)).not.toBeInTheDocument();
  });

  it('keeps the reset confirm open and says why when no link was sent', async () => {
    seed();
    mocks.resetUserPassword.mockResolvedValue({ data: { outcome: 'ACCOUNT_RATE_LIMITED' } });
    renderPage();

    await openUser();
    fireEvent.click(screen.getByTestId(`${DIALOG}-open-reset-password`));
    fireEvent.click(await screen.findByTestId(`${DIALOG}-submit-reset-password`));

    expect(await screen.findByText('No link was sent: Too many links this hour.')).toBeInTheDocument();
    expect(screen.getByTestId(`${DIALOG}-reset-password`)).toBeInTheDocument();
  });

  it('keeps the reset confirm open with the reason when the reset is refused', async () => {
    seed();
    mocks.resetUserPassword.mockResolvedValue({ error: { error: { code: 'USER_NOT_FOUND', message: 'User was not found.' } } });
    renderPage();

    await openUser();
    fireEvent.click(screen.getByTestId(`${DIALOG}-open-reset-password`));
    fireEvent.click(await screen.findByTestId(`${DIALOG}-submit-reset-password`));

    expect(await screen.findByText('USER_NOT_FOUND: User not found.')).toBeInTheDocument();
    expect(screen.getByTestId(`${DIALOG}-reset-password`)).toBeInTheDocument();
  });

  it('offers Active, Inactive and Suspended as the status choices, with an explainer of how Inactive and Suspended differ', async () => {
    seed();
    renderPage();

    await openUser();
    const select = screen.getByTestId(`${DIALOG}-status-select`);
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['Active', 'Inactive', 'Suspended']);
    expect(screen.getByTestId(`${DIALOG}-status-help`)).toBeInTheDocument();
  });

  it('cancels a status change without calling the server, leaving the status as it was', async () => {
    seed();
    renderPage();

    await openUser();
    fireEvent.change(screen.getByTestId(`${DIALOG}-status-select`), { target: { value: 'SUSPENDED' } });
    const confirm = within(await screen.findByTestId(`${DIALOG}-status-confirm`));
    fireEvent.click(confirm.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByTestId(`${DIALOG}-status-confirm`)).not.toBeInTheDocument());
    expect(mocks.setUserStatus).not.toHaveBeenCalled();
    expect(screen.getByTestId(`${DIALOG}-status-select`)).toHaveValue('ACTIVE');
  });

  it('suspends an account after its confirm, saying the person is locked out, and reloads the users', async () => {
    seed();
    mocks.setUserStatus.mockResolvedValue({ data: { user: { ...SIGNED_IN_ADMIN, id: 'user-2', status: 'SUSPENDED' } } });
    renderPage();

    await openUser();
    fireEvent.change(screen.getByTestId(`${DIALOG}-status-select`), { target: { value: 'SUSPENDED' } });
    expect(await screen.findByText('Set Target User to Suspended?')).toBeInTheDocument();
    expect(screen.getByTestId(`${DIALOG}-status-confirm`)).toHaveTextContent('locks them out');
    fireEvent.click(screen.getByTestId(`${DIALOG}-submit-status`));

    await waitFor(() => expect(mocks.setUserStatus).toHaveBeenCalledWith(expect.objectContaining({
      path: { userId: 'user-2' },
      body: { status: 'SUSPENDED' },
    })));
    await waitFor(() => expect(mocks.listCustomerUsers).toHaveBeenCalledTimes(2));
  });

  it('keeps the status confirm open with the reason when the change is refused, as for the last root admin', async () => {
    seed();
    mocks.setUserStatus.mockResolvedValue({ error: { error: { code: 'ACCOUNT_LAST_ROOT_ADMIN', message: 'The last root admin cannot be deactivated.' } } });
    renderPage();

    await openUser();
    fireEvent.change(screen.getByTestId(`${DIALOG}-status-select`), { target: { value: 'INACTIVE' } });
    fireEvent.click(await screen.findByTestId(`${DIALOG}-submit-status`));

    expect(await screen.findByText('ACCOUNT_LAST_ROOT_ADMIN: Cannot remove the last remaining root admin.')).toBeInTheDocument();
    expect(screen.getByTestId(`${DIALOG}-status-confirm`)).toBeInTheDocument();
  });

  it('says setting Inactive signs the person out but lets them come back, and Escape closes that confirm unsent', async () => {
    seed();
    renderPage();

    await openUser();
    fireEvent.change(screen.getByTestId(`${DIALOG}-status-select`), { target: { value: 'INACTIVE' } });
    const confirm = await screen.findByTestId(`${DIALOG}-status-confirm`);
    expect(confirm).toHaveTextContent('They can sign in and come back on their own.');
    fireEvent.keyDown(confirm, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByTestId(`${DIALOG}-status-confirm`)).not.toBeInTheDocument());
    expect(mocks.setUserStatus).not.toHaveBeenCalled();
  });

  it('keeps the status confirm open with a plain reason, no code, when the response carries neither the user nor an API error', async () => {
    seed();
    mocks.setUserStatus.mockResolvedValue({ data: {} });
    renderPage();

    await openUser();
    fireEvent.change(screen.getByTestId(`${DIALOG}-status-select`), { target: { value: 'SUSPENDED' } });
    fireEvent.click(await screen.findByTestId(`${DIALOG}-submit-status`));

    expect(await within(screen.getByTestId(`${DIALOG}-status-confirm`)).findByText('Status response is missing the updated user.')).toBeInTheDocument();
  });

  it('closes the reset-password and delete confirms on Escape without calling the server', async () => {
    seed([customer({ status: 'INACTIVE' })]);
    renderPage();

    await openUser();
    fireEvent.click(screen.getByTestId(`${DIALOG}-open-reset-password`));
    fireEvent.keyDown(await screen.findByTestId(`${DIALOG}-reset-password`), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId(`${DIALOG}-reset-password`)).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId(`${DIALOG}-open-delete`));
    fireEvent.keyDown(await screen.findByTestId(`${DIALOG}-delete`), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId(`${DIALOG}-delete`)).not.toBeInTheDocument());

    expect(mocks.resetUserPassword).not.toHaveBeenCalled();
    expect(mocks.deleteUser).not.toHaveBeenCalled();
  });

  it('sets a suspended account back to Active after its confirm', async () => {
    seed([customer({ status: 'SUSPENDED' })]);
    mocks.setUserStatus.mockResolvedValue({ data: { user: { ...SIGNED_IN_ADMIN, id: 'user-2', status: 'ACTIVE' } } });
    renderPage();

    await openUser();
    expect(screen.getByTestId(`${DIALOG}-status`)).toHaveTextContent('Suspended');
    fireEvent.change(screen.getByTestId(`${DIALOG}-status-select`), { target: { value: 'ACTIVE' } });
    fireEvent.click(await screen.findByTestId(`${DIALOG}-submit-status`));

    await waitFor(() => expect(mocks.setUserStatus).toHaveBeenCalledWith(expect.objectContaining({
      path: { userId: 'user-2' },
      body: { status: 'ACTIVE' },
    })));
  });

  it('deletes an inactive account only once its email is typed, ignoring case and spaces, then closes the dialog', async () => {
    seed([customer({ status: 'INACTIVE' })]);
    mocks.deleteUser.mockResolvedValue({ data: { success: true } });
    renderPage();

    await openUser();
    expect(screen.getByTestId(`${DIALOG}-open-delete`)).toBeEnabled();
    fireEvent.click(screen.getByTestId(`${DIALOG}-open-delete`));
    const submit = await screen.findByTestId(`${DIALOG}-submit-delete`);
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByTestId(`${DIALOG}-delete-confirmation`), { target: { value: 'someone@example.com' } });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByTestId(`${DIALOG}-delete-confirmation`), { target: { value: '  Target@Example.com ' } });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    await waitFor(() => expect(mocks.deleteUser).toHaveBeenCalledWith(expect.objectContaining({
      path: { userId: 'user-2' },
      body: { email: 'target@example.com' },
    })));
    await waitFor(() => expect(screen.queryByTestId(DIALOG)).not.toBeInTheDocument());
  });

  it('keeps the delete confirm open with the reason when the delete is refused', async () => {
    seed([customer({ status: 'INACTIVE' })]);
    mocks.deleteUser.mockResolvedValue({ error: { error: { code: 'ACCOUNT_DELETE_DEPENDENCIES_EXIST', message: 'This account still owns a league.' } } });
    renderPage();

    await openUser();
    fireEvent.click(screen.getByTestId(`${DIALOG}-open-delete`));
    fireEvent.change(await screen.findByTestId(`${DIALOG}-delete-confirmation`), { target: { value: 'target@example.com' } });
    fireEvent.click(screen.getByTestId(`${DIALOG}-submit-delete`));

    expect(await screen.findByText('ACCOUNT_DELETE_DEPENDENCIES_EXIST: This account still belongs to leagues. Remove it from them before deleting it.')).toBeInTheDocument();
    expect(screen.getByTestId(DIALOG)).toBeInTheDocument();
  });

  it('saves a changed name with the account\'s own email and a changed role in one request, then returns to view mode', async () => {
    seed();
    mocks.updateUserProfile.mockResolvedValue({ data: { user: { ...SIGNED_IN_ADMIN, id: 'user-2' } } });
    renderPage();

    await openUser();
    fireEvent.click(screen.getByTestId(`${DIALOG}-edit`));
    fireEvent.change(screen.getByTestId(`${DIALOG}-first-name-input`), { target: { value: ' Tara ' } });
    fireEvent.change(screen.getByTestId(`${DIALOG}-role-input`), { target: { value: 'ROOT_ADMIN' } });
    await waitFor(() => expect(screen.getByTestId(`${DIALOG}-save`)).toBeEnabled());
    fireEvent.click(screen.getByTestId(`${DIALOG}-save`));
    // Granting root admin asks first; nothing is sent until it is confirmed.
    expect(await screen.findByText('Make Target User a root admin?')).toBeInTheDocument();
    expect(mocks.updateUserProfile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId(`${DIALOG}-submit-role`));

    await waitFor(() => expect(mocks.updateUserProfile).toHaveBeenCalledWith(expect.objectContaining({
      path: { userId: 'user-2' },
      body: { email: 'target@example.com', firstName: 'Tara', lastName: 'User', isRootAdmin: true },
    })));
    expect(mocks.updateUserProfile).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId(`${DIALOG}-edit`)).toBeInTheDocument();
  });

  it('sends the role with the unchanged name when only the role changed, and shows a refused save in the form', async () => {
    seed([customer({ isRootAdmin: true })]);
    mocks.updateUserProfile.mockResolvedValue({ error: { error: { code: 'ACCOUNT_LAST_ROOT_ADMIN', message: 'The last root admin cannot be removed.' } } });
    renderPage();

    await openUser();
    fireEvent.click(screen.getByTestId(`${DIALOG}-edit`));
    fireEvent.change(screen.getByTestId(`${DIALOG}-role-input`), { target: { value: 'MEMBER' } });
    await waitFor(() => expect(screen.getByTestId(`${DIALOG}-save`)).toBeEnabled());
    fireEvent.click(screen.getByTestId(`${DIALOG}-save`));
    expect(await screen.findByText('Remove root admin from Target User?')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId(`${DIALOG}-submit-role`));

    expect(await screen.findByText(/Cannot remove the last remaining root admin\./)).toBeInTheDocument();
    expect(mocks.updateUserProfile).toHaveBeenCalledWith(expect.objectContaining({
      body: { email: 'target@example.com', firstName: 'Target', lastName: 'User', isRootAdmin: false },
    }));
    expect(screen.getByTestId(`${DIALOG}-save`)).toBeInTheDocument();
  });

  it('cancels a role change at its confirm, leaving the form unsaved and nothing sent', async () => {
    seed();
    renderPage();

    await openUser();
    fireEvent.click(screen.getByTestId(`${DIALOG}-edit`));
    fireEvent.change(screen.getByTestId(`${DIALOG}-role-input`), { target: { value: 'ROOT_ADMIN' } });
    await waitFor(() => expect(screen.getByTestId(`${DIALOG}-save`)).toBeEnabled());
    fireEvent.click(screen.getByTestId(`${DIALOG}-save`));
    fireEvent.click(within(await screen.findByTestId(`${DIALOG}-role-confirm`)).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByTestId(`${DIALOG}-role-confirm`)).not.toBeInTheDocument());
    expect(mocks.updateUserProfile).not.toHaveBeenCalled();
    expect(screen.getByTestId(`${DIALOG}-save`)).toBeInTheDocument();
  });

  it('saves a name change without a role confirm, sending no role', async () => {
    seed();
    mocks.updateUserProfile.mockResolvedValue({ data: { user: { ...SIGNED_IN_ADMIN, id: 'user-2' } } });
    renderPage();

    await openUser();
    fireEvent.click(screen.getByTestId(`${DIALOG}-edit`));
    fireEvent.change(screen.getByTestId(`${DIALOG}-last-name-input`), { target: { value: 'Usher' } });
    await waitFor(() => expect(screen.getByTestId(`${DIALOG}-save`)).toBeEnabled());
    fireEvent.click(screen.getByTestId(`${DIALOG}-save`));

    await waitFor(() => expect(mocks.updateUserProfile).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId(`${DIALOG}-role-confirm`)).not.toBeInTheDocument();
    expect(mocks.updateUserProfile).toHaveBeenCalledWith(expect.objectContaining({
      body: { email: 'target@example.com', firstName: 'Target', lastName: 'Usher' },
    }));
  });

  it('keeps the edit open with the refusal and nothing to report as half-saved when a name and role save is refused', async () => {
    seed();
    mocks.updateUserProfile.mockResolvedValue({ error: { error: { code: 'ROOT_ADMIN_ACCESS_REQUIRED', message: 'Root admin access required' } } });
    renderPage();

    await openUser();
    fireEvent.click(screen.getByTestId(`${DIALOG}-edit`));
    fireEvent.change(screen.getByTestId(`${DIALOG}-first-name-input`), { target: { value: 'Tara' } });
    fireEvent.change(screen.getByTestId(`${DIALOG}-role-input`), { target: { value: 'ROOT_ADMIN' } });
    await waitFor(() => expect(screen.getByTestId(`${DIALOG}-save`)).toBeEnabled());
    fireEvent.click(screen.getByTestId(`${DIALOG}-save`));
    fireEvent.click(await screen.findByTestId(`${DIALOG}-submit-role`));

    expect(await screen.findByText(/Root admin access required|Root-admin access is required/)).toBeInTheDocument();
    expect(screen.queryByText(/Saved the name/)).not.toBeInTheDocument();
    expect(mocks.updateUserProfile).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId(`${DIALOG}-save`)).toBeInTheDocument();
  });

  it('refuses to save an empty first name', async () => {
    seed();
    renderPage();

    await openUser();
    fireEvent.click(screen.getByTestId(`${DIALOG}-edit`));
    fireEvent.change(screen.getByTestId(`${DIALOG}-first-name-input`), { target: { value: '  ' } });

    expect(await screen.findByText('Enter a first name.')).toBeInTheDocument();
    expect(screen.getByTestId(`${DIALOG}-save`)).toBeDisabled();
  });

  it('cancels an edit back to the view, unsaved', async () => {
    seed();
    renderPage();

    const dialog = within(await openUser());
    fireEvent.click(screen.getByTestId(`${DIALOG}-edit`));
    fireEvent.change(screen.getByTestId(`${DIALOG}-last-name-input`), { target: { value: 'Changed' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));

    expect(screen.getByTestId(`${DIALOG}-name`)).toHaveTextContent('Target User');
    expect(mocks.updateUserProfile).not.toHaveBeenCalled();
  });

  it('gives a root admin\'s own row a link to My account instead of the account actions, and locks their own role', async () => {
    seed([customer({ id: 'admin-1', email: 'admin@example.com', firstName: 'Root', lastName: 'Admin', name: 'Root Admin', isRootAdmin: true })]);
    renderPage();

    await openUser('admin-1');
    // The signed-in account loads after the grid; wait for it to mark the row as theirs.
    expect(await screen.findByTestId(`${DIALOG}-my-account`)).toHaveAttribute('href', '/my-account');
    expect(screen.queryByTestId(`${DIALOG}-open-reset-password`)).not.toBeInTheDocument();
    expect(screen.queryByTestId(`${DIALOG}-open-delete`)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId(`${DIALOG}-edit`));
    expect(screen.getByTestId(`${DIALOG}-role-input`)).toBeDisabled();
  });
});
