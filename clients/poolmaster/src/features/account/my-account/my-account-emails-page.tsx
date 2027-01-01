import { useAuth } from '@/features/auth/auth-context';
import { Page, useDisplayPreferences } from '@/features/shared/ui';
import { myAccountHeader } from './my-account-header';
import { MyAccountNotices } from './my-account-notices';
import { MyAccountNotificationsSection } from './my-account-notifications-section';

/** My account › Email notifications: one switch for each kind of optional email. */
export function MyAccountEmailsPage() {
  const { user } = useAuth();
  const preferences = useDisplayPreferences();
  if (!user) return null;
  return (
    <Page header={myAccountHeader(user, preferences)} testId="my-account-emails-page">
      <MyAccountNotices user={user} />
      <MyAccountNotificationsSection />
    </Page>
  );
}
