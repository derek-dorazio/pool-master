import { useAuth } from '@/features/auth/auth-context';
import { Page } from '@/features/shared/ui';
import { myAccountHeader } from './my-account-header';
import { MyAccountNotices } from './my-account-notices';
import { MyAccountPreferencesSection } from './my-account-preferences-section';

/** My account › Preferences: how dates, numbers and the site look for the member. */
export function MyAccountPreferencesPage() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <Page header={myAccountHeader(user)} testId="my-account-preferences-page">
      <MyAccountNotices user={user} />
      <MyAccountPreferencesSection user={user} />
    </Page>
  );
}
