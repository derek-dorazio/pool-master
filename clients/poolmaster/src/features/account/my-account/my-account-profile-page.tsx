import { displayString } from '@poolmaster/contract/display-strings';
import { zUserProfileUpdateRequest } from '@poolmaster/contract/sdk/schemas';
import { useAuth } from '@/features/auth/auth-context';
import { AUTH_ME_READ, authMeReads } from '@/features/auth/auth-session-cache';
import { FormPage, Page, useDisplayPreferences } from '@/features/shared/ui';
import { getUserOptions, updateUserProfileMutation, type UserDto } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { ownEmailPreferenceReads } from '../email-preferences';
import { SELF_USER_ID } from '../user-routing';
import { myAccountHeader } from './my-account-header';
import { MyAccountNotices } from './my-account-notices';

const saveProfileWrite = apiWrite(updateUserProfileMutation, {
  // The answer is the signed-in member as the API saved them, so the app bar's name follows at once.
  caches: (answer, _request, fill) => [fill(getUserOptions(AUTH_ME_READ), answer)],
  // A new email address is not suppressed, so the "we can't email you" notice may go.
  invalidates: () => [...authMeReads(), ...ownEmailPreferenceReads()],
  saved: () => ({ title: displayString('page.account.profileProfileSaved'), tone: 'success' }),
  refused: { fallback: displayString('page.account.profileWeCouldNot') },
  log: { feature: 'my-account-profile', action: 'profile.save' },
});

// The API reads an absent username as "leave it as it is"; the form always shows one, so it requires it.
const profileSchema = zUserProfileUpdateRequest
  .pick({ email: true, firstName: true, lastName: true, username: true })
  .required({ username: true });

const valuesOf = ({ email, firstName, lastName, username }: UserDto) => ({ email, firstName, lastName, username });

/** My account › Profile: the member's name, email and username, saved together in one request. */
export function MyAccountProfilePage() {
  const { user } = useAuth();
  const preferences = useDisplayPreferences();
  if (!user) return null;
  return (
    <Page header={myAccountHeader(user, preferences)} testId="my-account-page">
      <MyAccountNotices user={user} />
      <FormPage
        fields={(field) => [
          field.text('firstName', { label: displayString('page.account.profileFirstName'), autoComplete: 'given-name' }),
          field.text('lastName', { label: displayString('page.account.profileLastName'), autoComplete: 'family-name' }),
          field.text('email', { label: displayString('page.account.profileEmail'), as: 'email', autoComplete: 'email' }),
          field.text('username', { label: displayString('page.account.profileUsername'), autoComplete: 'username' }),
        ]}
        inSection
        key={user.id}
        // The API takes a sent username as a rename, so an unchanged one is left out.
        request={({ username, ...profile }) => ({
          path: { userId: SELF_USER_ID },
          body: username === user.username ? profile : { ...profile, username },
        })}
        savedValues={(answer) => valuesOf(answer.user)}
        schema={profileSchema}
        testId="my-account-profile"
        title={displayString('page.account.profileProfile')}
        values={valuesOf(user)}
        write={saveProfileWrite}
      />
    </Page>
  );
}
