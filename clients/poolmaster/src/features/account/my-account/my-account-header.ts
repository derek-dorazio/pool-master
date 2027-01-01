import { AuthProvider } from '@poolmaster/contract';
import { displayString, enumLine } from '@poolmaster/contract/display-strings';
import { type DisplayPreferences, formatMonthYearDisplay, type PageFacts } from '@/features/shared/ui';
import type { UserDto } from '@/lib/api';

/** The header every My account page shows: since when the member is here, how they sign in, and what limits the account. */
export function myAccountHeader(user: UserDto, preferences: DisplayPreferences): PageFacts {
  return {
    title: displayString('page.account.pageMyAccount'),
    facts: [
      { kind: 'text', text: displayString('page.account.pageMemberSince', { date: formatMonthYearDisplay(user.createdAt, preferences, displayString('page.account.pageUnknownDate')) }) },
      { kind: 'text', text: enumLine('AuthProvider', user.authProvider ?? AuthProvider.EMAIL) },
    ],
    status: { kind: 'status', enumName: 'AccountLimit', value: user.accountLimit },
  };
}
