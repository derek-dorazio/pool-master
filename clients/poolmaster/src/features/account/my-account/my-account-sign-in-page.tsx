import { useAuth } from '@/features/auth/auth-context';
import { Page } from '@/features/shared/ui';
import { myAccountHeader } from './my-account-header';
import { MyAccountNotices } from './my-account-notices';
import { MyAccountSignInSection } from './my-account-sign-in-section';

/** My account › Sign in and security: the member's password. */
export function MyAccountSignInPage() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <Page header={myAccountHeader(user)} testId="my-account-sign-in-page">
      <MyAccountNotices user={user} />
      <MyAccountSignInSection />
    </Page>
  );
}
