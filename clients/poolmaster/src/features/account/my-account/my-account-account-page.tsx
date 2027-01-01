import { useAuth } from '@/features/auth/auth-context';
import { Page, useDisplayPreferences } from '@/features/shared/ui';
import { myAccountHeader } from './my-account-header';
import { MyAccountNotices } from './my-account-notices';
import { MyAccountAccountSection } from './my-account-account-section';

/** My account › Account: hide the account from its leagues, show it again, or delete it. */
export function MyAccountAccountPage() {
  const { user } = useAuth();
  const preferences = useDisplayPreferences();
  if (!user) return null;
  return (
    <Page header={myAccountHeader(user, preferences)} testId="my-account-account-page">
      <MyAccountNotices user={user} />
      <MyAccountAccountSection user={user} />
    </Page>
  );
}
