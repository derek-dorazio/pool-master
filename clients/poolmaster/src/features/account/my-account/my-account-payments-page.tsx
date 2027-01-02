import { useAuth } from '@/features/auth/auth-context';
import { MyPaymentsSection } from '@/features/billing/components';
import { Page } from '@/features/shared/ui';
import { myAccountHeader } from './my-account-header';
import { MyAccountNotices } from './my-account-notices';

/** My account › Payments: what the member has paid in their leagues. */
export function MyAccountPaymentsPage() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <Page header={myAccountHeader(user)} testId="my-account-payments-page">
      <MyAccountNotices user={user} />
      <MyPaymentsSection />
    </Page>
  );
}
