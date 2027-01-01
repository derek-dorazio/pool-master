import { explicitOrderValues, type LeaguePlan, LeaguePlanOrder } from '@poolmaster/contract';
import type { BillingConfig, ExpansionPrice, PlanConfig } from '@/lib/api';
import { toCents } from './dollars';

/** One row of the Pricing page's Plan prices list (#1886): a plan's subscription and its entries. */
export type PlanPriceRow = {
  plan: LeaguePlan;
  yearlyCents: number;
  monthlyCents: number;
  /** The plan's entries per contest cap from PLAN_CONFIG; null is unlimited. */
  entriesIncluded: number | null;
};

/** One row per plan, lowest first, from the payments settings and the plan caps. */
export function planPriceRows(billing: BillingConfig, plans: PlanConfig): PlanPriceRow[] {
  return explicitOrderValues(LeaguePlanOrder).map((plan) => ({
    plan,
    yearlyCents: billing.planPrices[plan].yearlyCents,
    monthlyCents: billing.planPrices[plan].monthlyCents,
    entriesIncluded: plans.caps.ENTRIES_PER_CONTEST[plan],
  }));
}

/** The whole payments settings with only `plan`'s subscription prices changed; they are typed in dollars. */
export function withPlanPrice(config: BillingConfig, plan: LeaguePlan, typed: { yearly: number; monthly: number }): BillingConfig {
  return {
    ...config,
    planPrices: { ...config.planPrices, [plan]: { yearlyCents: toCents(typed.yearly), monthlyCents: toCents(typed.monthly) } },
  };
}

function withBands(config: BillingConfig, plan: LeaguePlan, bands: ExpansionPrice[]): BillingConfig {
  return { ...config, expansionPrices: { ...config.expansionPrices, [plan]: bands } };
}

/**
 * The whole payments settings with `next` in `plan`'s bands, in place of `replaced` when one is
 * named, and the bands in size order, which the API holds them to.
 */
export function withExpansionBand(config: BillingConfig, plan: LeaguePlan, replaced: ExpansionPrice | undefined, next: ExpansionPrice): BillingConfig {
  const kept = config.expansionPrices[plan].filter((band) => band.entriesPerContest !== replaced?.entriesPerContest);
  return withBands(config, plan, [...kept, next].sort((a, b) => a.entriesPerContest - b.entriesPerContest));
}

/** The whole payments settings without that band of `plan`'s. */
export function withoutExpansionBand(config: BillingConfig, plan: LeaguePlan, removed: ExpansionPrice): BillingConfig {
  return withBands(config, plan, config.expansionPrices[plan].filter((band) => band.entriesPerContest !== removed.entriesPerContest));
}
