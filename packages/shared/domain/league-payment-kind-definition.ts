import type { LeaguePaymentKind } from '@poolmaster/contract';

/**
 * What a kind of league payment line is: one object per `LeaguePaymentKind`, holding every fact
 * that is true of the kind itself and changes only with a deployment (#4421).
 */
export interface LeaguePaymentKindDefinition {
  /** Which kind this is. The key a table and the API hold; never the definition. */
  readonly code: LeaguePaymentKind;
  /** What the kind records, in English, for agents and root admins. Not a display string. */
  readonly description: string;
  /**
   * Whether the payer named on the line paid it, so it is listed on their account. A root admin's
   * grant is Poolmaster's gift, not the admin's payment.
   */
  readonly paidByPayer: boolean;
}
