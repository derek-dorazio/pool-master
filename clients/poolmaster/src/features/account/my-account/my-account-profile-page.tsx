import { useState } from 'react';
import { displayString } from '@poolmaster/contract/display-strings';
import { zUserProfileUpdateRequest } from '@poolmaster/contract/sdk/schemas';
import { useAuth } from '@/features/auth/auth-context';
import { AUTH_ME_READ } from '@/features/auth/auth-session-cache';
import { actionOf, FormPage, Page } from '@/features/shared/ui';
import { getUserOptions, updateUserProfileMutation, type UserDto } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { SELF_USER_ID } from '../user-routing';
import { ChangeEmailDialog } from './change-email-dialog';
import { myAccountHeader } from './my-account-header';
import { MyAccountNotices } from './my-account-notices';

const saveProfileWrite = apiWrite(updateUserProfileMutation, {
  // The answer is the signed-in member as the API saved them, so the app bar's name follows at once.
  caches: (answer, _request, fill) => [fill(getUserOptions(AUTH_ME_READ), answer)],
  invalidates: () => [],
  saved: () => ({ title: displayString('page.account.profileProfileSaved'), tone: 'success' }),
  refused: { fallback: displayString('page.account.profileWeCouldNot') },
  log: { feature: 'my-account-profile', action: 'profile.save' },
});

// The API reads an absent username as "leave it as it is"; the form always shows one, so it requires it.
const profileSchema = zUserProfileUpdateRequest
  .pick({ email: true, firstName: true, lastName: true, username: true })
  .required({ username: true });

const valuesOf = ({ email, firstName, lastName, username }: UserDto) => ({ email, firstName, lastName, username });

/**
 * My account › Profile: the member's name and username, saved together in one request. The email is
 * shown there and changed in a dialog of its own, because it alone needs the current password.
 */
export function MyAccountProfilePage() {
  const { user } = useAuth();
  const [isChangingEmail, setIsChangingEmail] = useState(false);
  if (!user) return null;
  return (
    <Page
      header={{
        ...myAccountHeader(user),
        actions: [actionOf.opens({
          label: displayString('page.account.profileChangeEmail'),
          opens: () => setIsChangingEmail(true),
          testId: 'my-account-change-email-open',
        })],
      }}
      testId="my-account-page"
    >
      <MyAccountNotices user={user} />
      <FormPage
        fields={(field) => [
          field.text('firstName', { label: displayString('page.account.profileFirstName'), autoComplete: 'given-name' }),
          field.text('lastName', { label: displayString('page.account.profileLastName'), autoComplete: 'family-name' }),
          field.text('email', { label: displayString('page.account.profileEmail'), locked: displayString('page.account.profileEmailLocked') }),
          field.text('username', { label: displayString('page.account.profileUsername'), autoComplete: 'username' }),
        ]}
        inSection
        key={user.id}
        // The API takes a sent username as a rename, so an unchanged one is left out. The email goes as it stands now.
        request={({ username, ...names }) => ({
          path: { userId: SELF_USER_ID },
          body: { ...names, email: user.email, ...(username === user.username ? {} : { username }) },
        })}
        savedValues={(answer) => valuesOf(answer.user)}
        schema={profileSchema}
        testId="my-account-profile"
        title={displayString('page.account.profileProfile')}
        values={valuesOf(user)}
        write={saveProfileWrite}
      />
      <ChangeEmailDialog onClose={() => setIsChangingEmail(false)} open={isChangingEmail} user={user} />
    </Page>
  );
}
