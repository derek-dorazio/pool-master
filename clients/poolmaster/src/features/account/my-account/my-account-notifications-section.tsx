import { useQueryClient } from '@tanstack/react-query';
import type { OptionalEmailCategory } from '@poolmaster/shared/domain';
import { enumLabel, displayString } from '@poolmaster/shared/display-strings';
import { updateUserEmailPreference } from '@/lib/api';
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { HelpTip, Notice, QueryState, SectionBody, SectionCard, SectionRow, SectionRows, Switch } from '@/features/shared/ui';
import { EMAIL_CATEGORY_COPY, SELF_EMAIL_PREFERENCES_KEY, useOwnEmailPreferences } from '../email-preferences';
import { SELF_USER_ID } from '../user-routing';

type EmailPreferenceChange = { category: OptionalEmailCategory; enabled: boolean };

/**
 * My account › Email notifications: one switch per category, the same for every league. A flip
 * shows at once and saves straight away; the answer is the whole set of switches, written into
 * the cache. A refused save puts the switch back and says why.
 */
export function MyAccountNotificationsSection() {
  const logger = getLogger().child({ feature: 'my-account-notifications' });
  const queryClient = useQueryClient();
  const preferencesQuery = useOwnEmailPreferences();
  const mutation = useInvalidatingMutation({
    mutationFn: async (change: EmailPreferenceChange) => {
      const response = await updateUserEmailPreference({ path: { userId: SELF_USER_ID }, body: change });
      if (!response.data) {
        throwApiError(response.error, 'Email preference update response is missing data.');
      }
      return response.data;
    },
    onSuccess: (preferences) => {
      queryClient.setQueryData(SELF_EMAIL_PREFERENCES_KEY, preferences);
    },
    onError: (error) => {
      logger.warn({ action: 'emailPreferences.update.failed', err: error }, 'Email preference update failed');
    },
    // The answer is the whole set of switches, written into the cache above.
    invalidates: [],
  });
  const pending = mutation.isPending ? mutation.variables : undefined;

  return (
    <SectionCard
      help={displayString('page.account.notificationsInvitationsAndAccount')}
      testId="my-account-notifications"
      title={displayString('page.account.emailUnsubscribeEmailNotifications')}
    >
      {mutation.isError ? (
        <SectionBody>
          <Notice data-testid="my-account-notifications-save-error" tone="danger">
            {extractErrorMessage(mutation.error, { fallback: displayString('page.account.notificationsWeCouldNot') })}
          </Notice>
        </SectionBody>
      ) : null}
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
          const checked = pending?.category === category ? pending.enabled : enabled;
          return (
            <SectionRow
              layout="setting"
              aside={(
                <Switch
                  checked={checked}
                  disabled={mutation.isPending}
                  label={label}
                  onCheckedChange={(next) => mutation.mutate({ category, enabled: next })}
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
