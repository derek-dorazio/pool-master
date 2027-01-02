import type { AccountLimit } from '@poolmaster/contract';
import { displayString, type DisplayStringKey, enumLine } from '@poolmaster/contract/display-strings';
import { Notice } from '@/features/shared/ui';
import type { UserDto } from '@/lib/api';
import { useOwnEmailPreferences } from '../email-preferences';

/** What each limit on an account means for the member. */
const LIMIT_WORDS: Record<AccountLimit, DisplayStringKey> = {
  HIDDEN_FROM_LEAGUES: 'page.account.limitHiddenFromLeagues',
};

/** What the member needs to know on every My account page: a limit on the account, and why no email reaches them. */
export function MyAccountNotices({ user }: { user: UserDto }) {
  const suppression = useOwnEmailPreferences().data?.emailSuppression;
  return (
    <>
      {user.accountLimit ? (
        <Notice data-testid="my-account-limit-notice" tone="warning">{displayString(LIMIT_WORDS[user.accountLimit])}</Notice>
      ) : null}
      {suppression ? (
        <Notice data-testid="email-suppression-notice" title={displayString('page.account.pageWeCanT')} tone="warning">
          {enumLine('EmailSuppressionReason', suppression)}
        </Notice>
      ) : null}
    </>
  );
}
