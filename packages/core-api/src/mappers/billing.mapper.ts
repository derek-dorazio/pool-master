/**
 * Billing mappers (#987): payment history lines → the DTOs a league's commissioners and the
 * payer read them from.
 */
import { formatPersonName } from '@poolmaster/shared/domain';
import type { LeaguePaymentListResponse, UserPaymentListResponse } from '@poolmaster/shared/dto';
import type { LeaguePaymentRecord, PayerPaymentRecord } from '../modules/billing/payment-history-service';

export function toLeaguePaymentListResponse(payments: readonly LeaguePaymentRecord[]): LeaguePaymentListResponse {
  return {
    payments: payments.map((payment) => ({
      id: payment.id,
      paidAt: payment.paidAt.toISOString(),
      amountCents: payment.amountCents,
      description: payment.description,
      grantReason: payment.grantReason,
      contest: payment.contest,
      payer: payment.payer ? { id: payment.payer.id, name: formatPersonName(payment.payer) } : null,
    })),
  };
}

export function toUserPaymentListResponse(payments: readonly PayerPaymentRecord[]): UserPaymentListResponse {
  return {
    payments: payments.map((payment) => ({
      id: payment.id,
      paidAt: payment.paidAt.toISOString(),
      amountCents: payment.amountCents,
      description: payment.description,
      league: { ...payment.league },
    })),
  };
}
