/**
 * Static data: the league plan definitions (#4421), one entry per `LeaguePlan`, loaded by the static adapter
 * (`staticDefinitionReader`) and read through `LeaguePlanDefinitionReader`. Read `README.md` beside this file
 * before changing it.
 *
 * - Belongs here: a fact that is true of a plan itself (whether it is offered yet, whether it is charged for, the signup gift).
 * - Does not belong here: anything a root admin, a commissioner or a feed can change while the app
 *   runs (that is a table row or a setting), or words a member reads (display strings).
 * - To add a member: add it to `LeaguePlan`, and the compiler asks for its entry here with every fact.
 *   To add a fact: add the field to `LeaguePlanDefinition`, and the compiler asks for it on every entry.
 *
 * Do not import this list's value. Only the composition root does, to hand it to the adapter
 * (`packages/core-api/src/composition/definitions.ts`).
 */
import { LeaguePlan, LeaguePlanPricing } from '@poolmaster/contract';
import type { LeaguePlanDefinition } from '../league-plan-definition';

export const LEAGUE_PLAN_DEFINITIONS = {
  [LeaguePlan.FREE]: {
    code: LeaguePlan.FREE,
    description: 'The plan with no charge.',
    pricing: LeaguePlanPricing.FREE,
    commissionerSelectable: true,
    signupGiftMonths: null,
  },
  [LeaguePlan.PRO]: {
    code: LeaguePlan.PRO,
    description: 'The first paid plan.',
    pricing: LeaguePlanPricing.FREE_FOR_NOW,
    commissionerSelectable: true,
    signupGiftMonths: null,
  },
  [LeaguePlan.PREMIUM]: {
    code: LeaguePlan.PREMIUM,
    description: 'The second paid plan, which every new league is gifted.',
    pricing: LeaguePlanPricing.FREE_FOR_NOW,
    commissionerSelectable: true,
    signupGiftMonths: 6,
  },
  [LeaguePlan.PLATINUM]: {
    code: LeaguePlan.PLATINUM,
    description: 'The highest plan, not offered to commissioners yet (Derek 2026-10-24, the #931 plan §3).',
    pricing: LeaguePlanPricing.FREE_FOR_NOW,
    commissionerSelectable: false,
    signupGiftMonths: null,
  },
} as const satisfies Record<LeaguePlan, LeaguePlanDefinition>;
