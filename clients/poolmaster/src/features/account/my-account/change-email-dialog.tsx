import { displayString } from '@poolmaster/contract/display-strings';
import { zUserProfileUpdateRequest } from '@poolmaster/contract/sdk/schemas';
import { AUTH_ME_READ } from '@/features/auth/auth-session-cache';
import { FormDialog } from '@/features/shared/ui';
import { getUserOptions, updateUserProfileMutation, type UserDto } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { ownEmailPreferenceReads } from '../email-preferences';
import { SELF_USER_ID } from '../user-routing';

const changeEmailWrite = apiWrite(updateUserProfileMutation, {
  caches: (answer, _request, fill) => [fill(getUserOptions(AUTH_ME_READ), answer)],
  // A new email address is not suppressed, so the "we can't email you" notice may go.
  invalidates: () => ownEmailPreferenceReads(),
  saved: () => ({ title: displayString('page.account.profileEmailChanged'), tone: 'success' }),
  refused: { fallback: displayString('page.account.profileEmailNotChanged') },
  log: { feature: 'my-account-profile', action: 'email.change' },
});

// The API reads the password only when a person's own email changes, so it is optional there; here it always does.
const changeEmailSchema = zUserProfileUpdateRequest
  .pick({ email: true, currentPassword: true })
  .required({ currentPassword: true });

/** Changes the member's own email, which takes their current password (#4619). The rest of their profile goes as it was saved. */
export function ChangeEmailDialog({ onClose, open, user }: { onClose: () => void; open: boolean; user: UserDto }) {
  return (
    <FormDialog
      creates={displayString('page.account.profileChangeEmail')}
      description={displayString('page.account.profileChangeEmailDescription')}
      fields={(field) => [
        field.text('email', { label: displayString('page.account.profileNewEmail'), as: 'email', autoComplete: 'email' }),
        field.password('currentPassword', { label: displayString('page.account.signInCurrentPassword'), autoComplete: 'current-password' }),
      ]}
      onClose={onClose}
      open={open}
      request={(body) => ({
        path: { userId: SELF_USER_ID },
        body: { ...body, firstName: user.firstName, lastName: user.lastName },
      })}
      schema={changeEmailSchema}
      size="sm"
      testId="my-account-change-email"
      title={displayString('page.account.profileChangeEmail')}
      values={{ email: '', currentPassword: '' }}
      write={changeEmailWrite}
    />
  );
}
