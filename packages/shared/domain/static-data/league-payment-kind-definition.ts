/**
 * Static data: the league payment kind definitions (#4421), one entry per `LeaguePaymentKind`, loaded by the static adapter
 * (`staticDefinitionReader`) and read through `LeaguePaymentKindDefinitionReader`. Read `README.md` beside this file
 * before changing it.
 *
 * - Belongs here: a fact that is true of a kind of payment line itself (whether its payer paid it).
 * - Does not belong here: anything a root admin, a commissioner or a feed can change while the app
 *   runs (that is a table row or a setting), or words a member reads (display strings).
 * - To add a member: add it to `LeaguePaymentKind`, and the compiler asks for its entry here with every fact.
 *   To add a fact: add the field to `LeaguePaymentKindDefinition`, and the compiler asks for it on every entry.
 *
 * Do not import this list's value. Only the composition root does, to hand it to the adapter
 * (`packages/core-api/src/composition/definitions.ts`).
 */
import { LeaguePaymentKind } from '@poolmaster/contract';
import type { LeaguePaymentKindDefinition } from '../league-payment-kind-definition';

export const LEAGUE_PAYMENT_KIND_DEFINITIONS = {
  [LeaguePaymentKind.CONTEST_EXPANSION_PAYMENTS_OFF]: {
    code: LeaguePaymentKind.CONTEST_EXPANSION_PAYMENTS_OFF,
    description: 'A contest expansion a commissioner took while payments are off, at $0.',
    paidByPayer: true,
  },
  [LeaguePaymentKind.CONTEST_EXPANSION_GRANT]: {
    code: LeaguePaymentKind.CONTEST_EXPANSION_GRANT,
    description: 'A contest expansion a root admin gave, at $0.',
    paidByPayer: false,
  },
} as const satisfies Record<LeaguePaymentKind, LeaguePaymentKindDefinition>;
