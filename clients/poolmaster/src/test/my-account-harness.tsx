import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import type { EmailPreferencesResponse } from '@/lib/api';
import { AccountDeleteRefusal, AccountLimit, OptionalEmailCategory, UserStatus } from '@poolmaster/contract';
import type { AuthSessionUser } from '@/features/auth/auth-session-cache';
import { AuthProvider } from '@/features/auth/auth-provider';
import { MyAccountAccountPage } from '@/features/account/my-account/my-account-account-page';
import { MyAccountEmailsPage } from '@/features/account/my-account/my-account-emails-page';
import { MyAccountPaymentsPage } from '@/features/account/my-account/my-account-payments-page';
import { MyAccountPreferencesPage } from '@/features/account/my-account/my-account-preferences-page';
import { MyAccountProfilePage } from '@/features/account/my-account/my-account-profile-page';
import { MyAccountSignInPage } from '@/features/account/my-account/my-account-sign-in-page';
import { UserPageRedirect } from '@/features/account/user-page-redirect';
import { Toaster } from '@/features/shared/ui';
import { DataMemoryRouter } from './data-memory-router';
import { mockApi } from './msw-api';

/** The My account tests' shared setup: the signed-in member, their reads, and the pages in their routes. */

export function buildCurrentUser(overrides: Partial<AuthSessionUser> = {}): AuthSessionUser {
  const inactive = overrides.status === UserStatus.INACTIVE;
  return {
    id: 'user-1',
    email: 'derek@example.com',
    username: 'ddorazio',
    firstName: 'Derek',
    lastName: 'Dorazio',
    status: 'ACTIVE',
    isRootAdmin: false,
    displayTimeZone: 'America/New_York',
    displayLocale: 'en-US',
    timezone: 'America/New_York',
    locale: 'en-US',
    timeFormat: '12H',
    createdAt: '2026-04-13T12:00:00.000Z',
    // As the API answers each for the status given.
    accountLimit: inactive ? AccountLimit.HIDDEN_FROM_LEAGUES : null,
    canInactivate: !inactive,
    canReactivate: inactive,
    ...overrides,
    // As the API would name the user from the first and last name given.
    name: overrides.name ?? `${overrides.firstName ?? 'Derek'} ${overrides.lastName ?? 'Dorazio'}`.trim(),
  };
}

export function buildEmailPreferences(overrides: Partial<EmailPreferencesResponse> = {}): EmailPreferencesResponse {
  return {
    preferences: Object.values(OptionalEmailCategory).map((category) => ({ category, enabled: true })),
    emailSuppression: null,
    ...overrides,
  };
}

/** Primes the signed-in member's own reads: who they are, their payments and their email switches. */
export function primeMyAccount(overrides: Partial<AuthSessionUser> = {}) {
  const user = buildCurrentUser(overrides);
  mockApi.getUser.mockResolvedValue({ data: { user } });
  mockApi.refreshToken.mockResolvedValue({ data: null });
  mockApi.listUserPayments.mockResolvedValue({ data: { payments: [] } });
  mockApi.getUserEmailPreferences.mockResolvedValue({ data: buildEmailPreferences() });
  mockApi.getUserDeletion.mockResolvedValue({ data: { refusal: user.status === UserStatus.INACTIVE ? null : AccountDeleteRefusal.ACCOUNT_ACTIVE } });
  return user;
}

/**
 * As `primeMyAccount`, but once the page has saved a change to the account, every read answers
 * with `updated`. Keyed on the save rather than on a count of reads, so a read still in flight
 * from an earlier test cannot use up the first answer.
 */
export function primeMyAccountThenRefetches(updated: AuthSessionUser, overrides: Partial<AuthSessionUser> = {}) {
  const user = primeMyAccount(overrides);
  const saves = [mockApi.updateUserProfile, mockApi.updateUserPreferences, mockApi.disableUser, mockApi.enableUser];
  mockApi.getUser.mockImplementation(() =>
    Promise.resolve({ data: { user: saves.some((save) => save.mock.calls.length > 0) ? updated : user } }));
  return user;
}

export function renderMyAccount(initialEntry: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <DataMemoryRouter initialEntries={[initialEntry]}>
          <Routes>
            <Route element={<MyAccountProfilePage />} path="/my-account" />
            <Route element={<MyAccountPreferencesPage />} path="/my-account/preferences" />
            <Route element={<MyAccountSignInPage />} path="/my-account/sign-in" />
            <Route element={<MyAccountEmailsPage />} path="/my-account/emails" />
            <Route element={<MyAccountPaymentsPage />} path="/my-account/payments" />
            <Route element={<MyAccountAccountPage />} path="/my-account/account" />
            <Route element={<UserPageRedirect />} path="/users/:userId" />
            <Route element={<div data-testid="root-route" />} path="/" />
            <Route element={<div data-testid="manage-user-route" />} path="/manage/customers/users" />
          </Routes>
          <Toaster />
        </DataMemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { ...utils, queryClient };
}
