import { displayString } from '@poolmaster/contract/display-strings';
import { useNavigate } from 'react-router';
import { useAuth } from '@/features/auth/auth-context';
import { AUTH_ME_READ } from '@/features/auth/auth-session-cache';
import { actionOf, Page, refusalOf, SectionCard, SectionRow, SectionRows } from '@/features/shared/ui';
import { deleteUserMutation, disableUserMutation, enableUserMutation, getUserDeletionOptions, getUserDeletionQueryKey, getUserOptions } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite } from '@/lib/api-writes';
import { SELF_USER_ID } from '../user-routing';
import { myAccountHeader } from './my-account-header';
import { accountActionError } from './my-account-helpers';
import { MyAccountNotices } from './my-account-notices';

const OWN_ACCOUNT = { path: { userId: SELF_USER_ID } };

/** Why the account can't be deleted now: hiding it, showing it again or a refused delete can each change the answer. */
const deletionReads = () => [readsOf(getUserDeletionQueryKey, OWN_ACCOUNT)];

const inactivateWrite = apiWrite(disableUserMutation, {
  asks: {
    title: () => displayString('page.account.accountInactivateAccount'),
    sentence: () => displayString('page.account.accountYouLlBe'),
    confirmLabel: displayString('page.account.accountInactivateAccount'),
  },
  caches: (answer, _request, fill) => [fill(getUserOptions(AUTH_ME_READ), answer)],
  invalidates: deletionReads,
  saved: () => ({ title: displayString('page.account.accountAccountInactivated'), tone: 'success' }),
  refused: { fallback: accountActionError() },
  log: { feature: 'my-account-account', action: 'account.inactivate' },
});

const reactivateWrite = apiWrite(enableUserMutation, {
  asks: {
    title: () => displayString('page.account.accountReactivateAccount'),
    sentence: () => displayString('page.account.accountYourAccountWill'),
    confirmLabel: displayString('page.account.accountReactivateAccount'),
  },
  caches: (answer, _request, fill) => [fill(getUserOptions(AUTH_ME_READ), answer)],
  invalidates: deletionReads,
  saved: () => ({ title: displayString('page.account.accountAccountReactivated'), tone: 'success' }),
  refused: { fallback: accountActionError() },
  log: { feature: 'my-account-account', action: 'account.reactivate' },
});

const deleteAccountWrite = apiWrite(deleteUserMutation, {
  asks: {
    title: () => displayString('page.account.accountDeleteAccount'),
    sentence: () => displayString('page.account.accountYourAccountAnd'),
    confirmLabel: displayString('page.account.accountDeleteAccount'),
    tone: 'danger',
    typed: {
      label: (request) => displayString('page.account.accountEnterEmailToConfirm', { email: request.body.email }),
      expects: (request) => request.body.email,
    },
  },
  invalidates: () => [],
  rereadsWhenRefused: deletionReads,
  saved: () => ({ title: displayString('page.account.accountYourAccountWas'), tone: 'success' }),
  refused: { fallback: accountActionError() },
  log: { feature: 'my-account-account', action: 'account.delete' },
});

/**
 * My account › Account: hide the account from its leagues, show it again, or delete it. Each asks
 * first. Delete is always drawn, held with the reason the API gives while the account can't be
 * deleted; an inactive account can still sign in and come back (access rule A9).
 */
export function MyAccountAccountPage() {
  const { clearSession, user } = useAuth();
  const navigate = useNavigate();
  if (!user) return null;

  // The account is gone, so its session is too: sign out and go home.
  const leave = () => void clearSession().then(() => navigate('/', { replace: true }));

  return (
    <Page header={myAccountHeader(user)} testId="my-account-account-page">
      <MyAccountNotices user={user} />
      <SectionCard
        reads={getUserDeletionOptions(OWN_ACCOUNT)}
        rows={2}
        testId="my-account-account"
        title={displayString('page.account.accountAccount')}
        tone="danger"
      >
        {({ refusal }) => (
          <SectionRows>
            {/* One row for both, so hiding and showing swap its words and action in place. */}
            {user.canInactivate || user.canReactivate ? (
              <SectionRow
                aside={actionOf.runs({
                  label: user.canInactivate ? displayString('page.account.accountInactivate') : displayString('page.account.accountReactivate'),
                  testId: 'my-account-lifecycle-open',
                  action: { write: user.canInactivate ? inactivateWrite : reactivateWrite, request: OWN_ACCOUNT },
                })}
                layout="setting"
                name={user.canInactivate ? displayString('page.account.accountHideMeFromLeagues') : displayString('page.account.accountShowMeInLeagues')}
                testId="my-account-lifecycle"
              />
            ) : null}
            <SectionRow
              aside={actionOf.delete({
                testId: 'my-account-delete-open',
                action: { write: deleteAccountWrite, request: { ...OWN_ACCOUNT, body: { email: user.email } }, then: leave },
                refusal: refusalOf('AccountDeleteRefusal', refusal),
              })}
              layout="setting"
              name={displayString('page.account.accountDeleteAccount')}
              testId="my-account-delete"
            />
          </SectionRows>
        )}
      </SectionCard>
    </Page>
  );
}
