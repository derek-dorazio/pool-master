import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { useAuth } from '@/features/auth/auth-context';
import { Page, SectionCard, SectionRow, SectionRows, Switch } from '@/features/shared/ui';
import { getUserEmailPreferencesOptions, updateUserEmailPreferenceMutation } from '@/lib/api';
import { apiSaveOnPress } from '@/lib/api-writes';
import { EMAIL_CATEGORY_COPY, OWN_EMAIL_PREFERENCES } from '../email-preferences';
import { SELF_USER_ID } from '../user-routing';
import { myAccountHeader } from './my-account-header';
import { MyAccountNotices } from './my-account-notices';

/** Turns one category on or off. Its answer is the whole set of switches, which replaces the read. */
const updateEmailPreferenceWrite = apiSaveOnPress(updateUserEmailPreferenceMutation, {
  log: { feature: 'my-account-notifications', action: 'emailPreferences.update' },
  caches: (answer, request, fill) => [fill(getUserEmailPreferencesOptions({ path: request.path }), answer)],
  invalidates: () => [],
  refused: { fallback: displayString('page.account.notificationsWeCouldNot') },
  // A flip changes nothing but its own switch, which says "Saved" beside itself.
  toastWhen: () => null,
});

/** My account › Email notifications: one switch per kind of optional email, the same for every league. */
export function MyAccountEmailsPage() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <Page header={myAccountHeader(user)} testId="my-account-emails-page">
      <MyAccountNotices user={user} />
      <SectionCard
        failed={displayString('page.account.notificationsWeCouldNot2')}
        help={displayString('page.account.notificationsInvitationsAndAccount')}
        loading={displayString('page.account.notificationsLoadingYourEmail')}
        reads={getUserEmailPreferencesOptions(OWN_EMAIL_PREFERENCES)}
        rows={5}
        testId="my-account-notifications"
        title={displayString('page.account.emailUnsubscribeEmailNotifications')}
      >
        {(data) => (
          <SectionRows>
            {data.preferences.map(({ category, enabled }) => {
              const label = enumLabel('OptionalEmailCategory', category);
              return (
                <SectionRow
                  layout="setting"
                  aside={(
                    <Switch
                      action={{
                        write: updateEmailPreferenceWrite,
                        request: (next) => ({ path: { userId: SELF_USER_ID }, body: { category, enabled: next } }),
                      }}
                      checked={enabled}
                      label={label}
                      testId={`my-account-notifications-${category}`}
                    />
                  )}
                  help={{ label: displayString('page.shared.aboutLabel', { label }), testId: `my-account-notifications-${category}-help`, text: EMAIL_CATEGORY_COPY[category].description }}
                  key={category}
                  name={label}
                  testId={`my-account-notifications-row-${category}`}
                />
              );
            })}
          </SectionRows>
        )}
      </SectionCard>
    </Page>
  );
}
