import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import { getUserEmailPreferencesOptions, updateUserEmailPreferenceMutation } from '@/lib/api';
import { apiSaveOnPress } from '@/lib/api-writes';
import { extractErrorMessage } from '@/lib/errors';
import { HelpTip, QueryState, SectionCard, SectionRow, SectionRows, Switch } from '@/features/shared/ui';
import { EMAIL_CATEGORY_COPY, useOwnEmailPreferences } from '../email-preferences';
import { SELF_USER_ID } from '../user-routing';

/** Turns one category on or off. Its answer is the whole set of switches, which replaces the read. */
const updateEmailPreferenceWrite = apiSaveOnPress(updateUserEmailPreferenceMutation, {
  log: { feature: 'my-account-notifications', action: 'emailPreferences.update' },
  caches: (answer, request, fill) => [fill(getUserEmailPreferencesOptions({ path: request.path }), answer)],
  invalidates: () => [],
  refused: { fallback: displayString('page.account.notificationsWeCouldNot') },
  // A flip changes nothing but its own switch, which says "Saved" beside itself.
  toastWhen: () => null,
});

/**
 * My account › Email notifications: one switch per category, the same for every league. Each
 * `Switch` saves its own flip.
 */
export function MyAccountNotificationsSection() {
  const preferencesQuery = useOwnEmailPreferences();

  return (
    <SectionCard
      help={displayString('page.account.notificationsInvitationsAndAccount')}
      testId="my-account-notifications"
      title={displayString('page.account.emailUnsubscribeEmailNotifications')}
    >
      <QueryState
        error={extractErrorMessage(preferencesQuery.error, { fallback: displayString('page.account.notificationsWeCouldNot2') })}
        loading={displayString('page.account.notificationsLoadingYourEmail')}
        query={preferencesQuery}
        rows={5}
        testId="my-account-notifications"
      >
        {(data) => <SectionRows>{data.preferences.map(({ category, enabled }) => {
          const { description } = EMAIL_CATEGORY_COPY[category];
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
              key={category}
              name={(
                <>
                  {label}
                  <HelpTip label={displayString('page.shared.aboutLabel', { label })} testId={`my-account-notifications-${category}-help`}>
                    {description}
                  </HelpTip>
                </>
              )}
              testId={`my-account-notifications-row-${category}`}
            />
          );
        })}</SectionRows>}
      </QueryState>
    </SectionCard>
  );
}
