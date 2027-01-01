import { useAuth } from '@/features/auth/auth-context';
import { MyPaymentsSection } from '@/features/billing/components';
import { Page, useDisplayPreferences } from '@/features/shared/ui';
import { myAccountHeader } from './my-account-header';
import { MyAccountNotices } from './my-account-notices';

/** My account › Payments: what the member has paid in their leagues. */
export function MyAccountPaymentsPage() {
  const { user } = useAuth();
  const preferences = useDisplayPreferences();
  if (!user) return null;
  return (
    <Page header={myAccountHeader(user, preferences)} testId="my-account-payments-page">
      <MyAccountNotices user={user} />
      <MyPaymentsSection />
    </Page>
  );
}
