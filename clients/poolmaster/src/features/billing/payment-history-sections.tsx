import { displayString } from '@poolmaster/shared/display-strings';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { PRODUCT_NAME } from '@poolmaster/shared/domain';
import type { LeaguePayment, UserPayment } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { buildLeagueContestPath, buildLeaguePath } from '@/features/leagues/league-routing';
import { DateDisplay, QueryState, SectionCard, SectionRow, SectionRows, formatMoneyCents, useDisplayPreferences } from '@/features/shared/ui';
import { useLeaguePaymentsQuery, useMyPaymentsQuery } from './use-payments-queries';

/** One payment row: what it was for (linking to its contest or league), when and who, and how much. */
function PaymentLine({
  testId,
  paidAt,
  what,
  who,
  amountCents,
}: {
  testId: string;
  paidAt: string;
  what: ReactNode;
  who: string | null;
  amountCents: number;
}) {
  const { locale } = useDisplayPreferences();
  return (
    <SectionRow
      facts={(
        <>
          <DateDisplay timeStyle={null} tone="inherit" value={paidAt} />
          {who ? ` · ${who}` : null}
        </>
      )}
      name={what}
      testId={testId}
      value={formatMoneyCents(amountCents, locale)}
    />
  );
}

/** A payments card: its help line, and the payments' loading, error and empty states around the rows. */
function PaymentsCard<T>({ errorFallback, help, query, renderRow, testId }: {
  errorFallback: string;
  help: string;
  query: { data: readonly T[] | undefined; error: Error | null; isError: boolean; refetch: () => unknown };
  renderRow: (payment: T) => ReactNode;
  testId: string;
}) {
  return (
    <SectionCard help={help} testId={testId} title={displayString('page.billing.paymentHistoryPayments')}>
      <QueryState
        empty={displayString('page.billing.paymentHistoryNoPaymentsYet')}
        error={extractErrorMessage(query.error, { fallback: errorFallback })}
        isEmpty={(payments) => payments.length === 0}
        loading={displayString('page.billing.paymentHistoryLoadingPayments')}
        query={query}
        rows={3}
        testId={testId}
      >
        {(payments) => <SectionRows>{payments.map(renderRow)}</SectionRows>}
      </QueryState>
    </SectionCard>
  );
}

/**
 * What a league payment was for: a grant also says who gave it free and why (#1080), worded here
 * so the product's name is always today's.
 */
function leaguePaymentLine(payment: LeaguePayment): string {
  return payment.grantReason === null
    ? payment.description
    : displayString('page.billing.paymentGrantedFree', { description: payment.description, product: PRODUCT_NAME, reason: payment.grantReason });
}

/**
 * League settings › Payments (#987): the league's payment history for its commissioners and
 * root admins, newest first.
 */
export function LeaguePaymentsSection({ leagueId, leagueCode }: { leagueId: string; leagueCode: string }) {
  return (
    <PaymentsCard
      errorFallback={displayString('page.billing.paymentHistoryWeCouldNot')}
      help={displayString('page.billing.paymentHistoryLeagueHelp')}
      query={useLeaguePaymentsQuery(leagueId)}
      renderRow={(payment: LeaguePayment) => (
        <PaymentLine
          amountCents={payment.amountCents}
          key={payment.id}
          paidAt={payment.paidAt}
          testId={`league-payment-${payment.id}`}
          what={payment.contest
            ? <Link className="hover:underline" to={buildLeagueContestPath(leagueCode, payment.contest.id)}>{leaguePaymentLine(payment)}</Link>
            : leaguePaymentLine(payment)}
          who={payment.payer?.name ?? null}
        />
      )}
      testId="league-payments"
    />
  );
}

/** My account › Payments (#987): what the signed-in user paid, in any of their leagues. */
export function MyPaymentsSection() {
  return (
    <PaymentsCard
      errorFallback={displayString('page.billing.paymentHistoryWeCouldNot2')}
      help={displayString('page.billing.paymentHistoryMineHelp')}
      query={useMyPaymentsQuery()}
      renderRow={(payment: UserPayment) => (
        <PaymentLine
          amountCents={payment.amountCents}
          key={payment.id}
          paidAt={payment.paidAt}
          testId={`my-payment-${payment.id}`}
          what={<Link className="hover:underline" to={buildLeaguePath(payment.league.leagueCode)}>{payment.description}</Link>}
          who={payment.league.name}
        />
      )}
      testId="my-payments"
    />
  );
}
