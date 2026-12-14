import { useQuery } from '@tanstack/react-query';
import { listLeaguePaymentsOptions, listLeaguePaymentsQueryKey, listUserPaymentsOptions, listUserPaymentsQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';
import { SELF_USER_ID } from '@/features/account/user-routing';

const MY_PAYMENTS = { path: { userId: SELF_USER_ID } };

/** The payment reads a paid write in a league makes stale: the league's history and the payer's own. */
export function paymentReads(leagueId: string) {
  return [
    readsOf(listLeaguePaymentsQueryKey, { path: { id: leagueId } }),
    readsOf(listUserPaymentsQueryKey, MY_PAYMENTS),
  ];
}

/** A league's payment history, newest first (#987). Commissioners and root admins only. */
export function useLeaguePaymentsQuery(leagueId: string | undefined) {
  return useQuery({
    ...readWhenKnown(listLeaguePaymentsOptions, leagueId ? { path: { id: leagueId } } : null),
    select: (answer) => answer.payments,
  });
}

/** The signed-in user's payments in any of their leagues, newest first (#987). */
export function useMyPaymentsQuery() {
  return useQuery({
    ...listUserPaymentsOptions(MY_PAYMENTS),
    select: (answer) => answer.payments,
  });
}
