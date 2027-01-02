import { ColorScheme, TimeFormat } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zUserPreferencesUpdateRequest } from '@poolmaster/contract/sdk/schemas';
import { useAuth } from '@/features/auth/auth-context';
import { AUTH_ME_READ } from '@/features/auth/auth-session-cache';
import { FormPage, localeDisplayName, Page, useDisplayPreferences } from '@/features/shared/ui';
import { getUserOptions, updateUserPreferencesMutation, type UserDto } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { SELF_USER_ID } from '../user-routing';
import { myAccountHeader } from './my-account-header';
import { matchMyDevice } from './my-account-helpers';
import { MyAccountNotices } from './my-account-notices';

const savePreferencesWrite = apiWrite(updateUserPreferencesMutation, {
  // The answer is the signed-in member as the API saved them, so the theme and dates follow at once.
  caches: (answer, _request, fill) => [fill(getUserOptions(AUTH_ME_READ), answer)],
  invalidates: () => [],
  saved: () => ({ title: displayString('page.account.preferencesPreferencesSaved'), tone: 'success' }),
  refused: { fallback: displayString('page.account.preferencesWeCouldNot') },
  log: { feature: 'my-account-preferences', action: 'preferences.save' },
});

const valuesOf = (user: UserDto) => ({
  timezone: user.displayTimeZone,
  locale: user.locale ?? '',
  timeFormat: user.timeFormat ?? '' as const,
  // No choice saved means the website follows the device, so that is what the form shows.
  colorScheme: user.colorScheme ?? ColorScheme.DEVICE,
});

/** My account › Preferences: the time zone, number and date style, clock and theme dates and pages use. */
export function MyAccountPreferencesPage() {
  const { user } = useAuth();
  const displayPreferences = useDisplayPreferences();
  if (!user) return null;
  return (
    <Page header={myAccountHeader(user)} testId="my-account-preferences-page">
      <MyAccountNotices user={user} />
      <FormPage
        fields={(field) => [
          field.timeZone('timezone', { label: displayString('page.account.preferencesTimeZone') }),
          field.text('locale', {
            label: displayString('page.account.preferencesNumberAndDate'),
            helperText: ({ locale }) => locale
              ? localeDisplayName(locale, displayPreferences)
              : displayString('page.account.preferencesLocaleEmpty'),
          }),
          field.select('timeFormat', {
            label: displayString('page.account.preferencesClock'),
            noChoice: matchMyDevice(),
            options: Object.values(TimeFormat).map((value) => ({ value, label: enumLabel('TimeFormat', value) })),
          }),
          field.select('colorScheme', {
            label: displayString('page.account.preferencesTheme'),
            options: Object.values(ColorScheme).map((value) => ({ value, label: enumLabel('ColorScheme', value) })),
          }),
        ]}
        inSection
        key={user.id}
        // The theme is sent only when the member changed it: saving another preference must not turn
        // "no choice yet" into Match my device, since the mobile app treats the two apart.
        request={({ colorScheme, ...preferences }) => ({
          path: { userId: SELF_USER_ID },
          body: colorScheme === valuesOf(user).colorScheme ? preferences : { ...preferences, colorScheme },
        })}
        savedValues={(answer) => valuesOf(answer.user)}
        schema={zUserPreferencesUpdateRequest}
        testId="my-account-preferences"
        title={displayString('page.account.preferencesPreferences')}
        values={valuesOf(user)}
        write={savePreferencesWrite}
      />
    </Page>
  );
}
