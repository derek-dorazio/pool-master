import { displayString } from '@poolmaster/contract/display-strings';
import { zUserPasswordChangeRequest } from '@poolmaster/contract/sdk/schemas';
import { useAuth } from '@/features/auth/auth-context';
import { FormPage, Page } from '@/features/shared/ui';
import { changeUserPasswordMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { SELF_USER_ID } from '../user-routing';
import { myAccountHeader } from './my-account-header';
import { MyAccountNotices } from './my-account-notices';
import { accountActionError } from './my-account-helpers';

const changePasswordWrite = apiWrite(changeUserPasswordMutation, {
  invalidates: () => [],
  saved: () => ({ title: displayString('page.account.signInPasswordChanged'), tone: 'success' }),
  refused: { fallback: accountActionError() },
  log: { feature: 'my-account-sign-in', action: 'password.change' },
});

const EMPTY_PASSWORDS = { currentPassword: '', newPassword: '' };

/** My account › Sign in and security: the member's password, typed twice and saved in one request. */
export function MyAccountSignInPage() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <Page header={myAccountHeader(user)} testId="my-account-sign-in-page">
      <MyAccountNotices user={user} />
      <FormPage
        fields={(field) => [
          field.password('currentPassword', { label: displayString('page.account.signInCurrentPassword'), autoComplete: 'current-password' }),
          field.password('newPassword', {
            label: displayString('page.account.signInNewPassword'),
            autoComplete: 'new-password',
            confirm: { label: displayString('page.account.signInConfirmNewPassword') },
          }),
        ]}
        help={displayString('page.account.signInYouLlStay')}
        inSection
        key={user.id}
        request={(body) => ({ path: { userId: SELF_USER_ID }, body })}
        savedValues={() => EMPTY_PASSWORDS}
        schema={zUserPasswordChangeRequest}
        testId="my-account-password"
        title={displayString('page.account.signInSignIn')}
        values={EMPTY_PASSWORDS}
        write={changePasswordWrite}
      />
    </Page>
  );
}
