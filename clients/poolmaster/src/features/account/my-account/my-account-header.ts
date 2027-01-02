import { AuthProvider } from '@poolmaster/contract';
import { displayString, enumLine } from '@poolmaster/contract/display-strings';
import type { PageFacts } from '@/features/shared/ui';
import type { UserDto } from '@/lib/api';

/** The header every My account page shows: since when the member is here, how they sign in, and what limits the account. */
export function myAccountHeader(user: UserDto): PageFacts & { search?: never } {
  return {
    title: displayString('page.account.pageMyAccount'),
    facts: [
      ...(user.createdAt ? [{ kind: 'labelledDate' as const, label: displayString('page.account.pageMemberSince'), shows: 'month' as const, value: user.createdAt }] : []),
      { kind: 'text', text: enumLine('AuthProvider', user.authProvider ?? AuthProvider.EMAIL) },
    ],
    status: { kind: 'status', enumName: 'AccountLimit', value: user.accountLimit },
  };
}
