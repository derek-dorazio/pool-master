import { useEffect } from 'react';
import type { EmailSuppressionReason } from '@poolmaster/shared/domain';
import { AuthProvider, UserStatus } from '@poolmaster/shared/domain';
import { enumLabel, displayString } from '@poolmaster/shared/display-strings';
import { useAuth } from '@/features/auth/auth-context';
import { MyPaymentsSection } from '@/features/billing/payment-history-sections';
import {
  formatMonthYearDisplay,
  LoadingState,
  PendingPage,
  Notice,
  PageHeader,
  StatusBadge,
  Text,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { getLogger } from '@/lib/logger';
import { useOwnEmailPreferences } from '../email-preferences';
import { MyAccountAccountSection } from './my-account-account-section';
import { EMAIL_SUPPRESSION_MESSAGES, SIGN_IN_METHOD_SENTENCES } from './my-account-helpers';
import { MyAccountNotificationsSection } from './my-account-notifications-section';
import { MyAccountPreferencesSection } from './my-account-preferences-section';
import { MyAccountProfileSection } from './my-account-profile-section';
import { MyAccountSignInSection } from './my-account-sign-in-section';

/** Says why no email reaches the member at all, when their address bounced or was marked as spam. */
export function EmailSuppressionNotice({ reason }: { reason: EmailSuppressionReason | null | undefined }) {
  if (!reason) {
    return null;
  }
  return (
    <Notice data-testid="email-suppression-notice" title={displayString('page.account.pageWeCanT')} tone="warning">
      <Text as="p" className="mt-1">{EMAIL_SUPPRESSION_MESSAGES[reason]}</Text>
    </Notice>
  );
}

/**
 * My account (#1597): every setting the member has, shown as it stands, in "see it, then Edit"
 * sections. Each section owns its call, its actions and its dialog.
 */
export function MyAccountPage() {
  const { user } = useAuth();
  const displayPreferences = useDisplayPreferences();
  const emailPreferencesQuery = useOwnEmailPreferences(Boolean(user));

  useEffect(() => {
    if (user) {
      getLogger().child({ feature: 'my-account' }).info(
        { action: 'myAccount.page.loaded', data: { userId: user.id, status: user.status } },
        displayString('page.account.pageLoadedMyAccount'),
      );
    }
  }, [user]);

  if (!user) {
    return <PendingPage testId="my-account-pending"><LoadingState body={displayString('page.account.pageLoadingYourAccount')} testId="my-account-loading" /></PendingPage>;
  }

  const isInactive = user.status !== UserStatus.ACTIVE;
  return (
    <section className="space-y-6" data-testid="my-account-page">
      <PageHeader
        meta={(
          <>
            <span>{displayString('page.account.pageMemberSince', { date: formatMonthYearDisplay(user.createdAt, displayPreferences, displayString('page.account.pageUnknownDate')) })}</span>
            <span>{SIGN_IN_METHOD_SENTENCES[user.authProvider ?? AuthProvider.EMAIL]}</span>
          </>
        )}
        status={isInactive ? <StatusBadge data-testid="my-account-inactive-status" tone="inactive">{enumLabel('UserStatus', user.status)}</StatusBadge> : undefined}
        testId="my-account-header"
        title={displayString('page.account.pageMyAccount')}
      />
      {isInactive ? (
        <Notice data-testid="my-account-inactive-notice" tone="warning">
          {displayString('page.account.pageYourLeaguesCan')}
        </Notice>
      ) : null}
      <EmailSuppressionNotice reason={emailPreferencesQuery.data?.emailSuppression} />

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <MyAccountProfileSection user={user} />
        <MyAccountPreferencesSection user={user} />
        <MyAccountNotificationsSection />
        <MyAccountSignInSection />
        <MyPaymentsSection />
        <MyAccountAccountSection user={user} />
      </div>
    </section>
  );
}
