import { explicitOrderValues, type LeaguePlan, LeaguePlanOrder } from '@poolmaster/shared/domain';
import { enumLabel, displayString } from '@poolmaster/shared/display-strings';
import { ExpansionPriceListSchema, ExpansionPriceSchema, PlanPriceSchema } from '@poolmaster/shared/dto';
import { z } from 'zod';
import type { BillingConfig, ExpansionPrice, PlanConfig } from '@/lib/api';
import { formatMoneyCents, formatNumber } from '@/features/shared/ui';
import { requestMaxItems, requestNumberRange } from '@/features/shared/ui/request-bounds';

const toDollars = (cents: number) => cents / 100;

/** The most expansion bands a plan's list holds, as BILLING_CONFIG's schema allows. */
export const MAX_EXPANSION_BANDS = requestMaxItems(ExpansionPriceListSchema);

/** A subscription price's and a band price's bounds, in cents, as BILLING_CONFIG's schema allows. */
const SUBSCRIPTION_CENTS = requestNumberRange(PlanPriceSchema.shape.yearlyCents);
const BAND_CENTS = requestNumberRange(ExpansionPriceSchema.shape.priceCents);
/** A band's entries bounds, as BILLING_CONFIG's schema allows. */
const BAND_ENTRIES = requestNumberRange(ExpansionPriceSchema.shape.entriesPerContest);

/** One row of the Pricing page's Plan prices grid (#1886): a plan's subscription and its expansion bands. */
export type PlanPriceRow = {
  plan: LeaguePlan;
  label: string;
  yearlyCents: number;
  monthlyCents: number;
  /** The plan's entries per contest cap from PLAN_CONFIG; null is unlimited. */
  entriesIncluded: number | null;
  bands: readonly ExpansionPrice[];
  /** The bands in a line, such as "50 for $10 · 100 for $20"; "—" when the plan has none. */
  expansions: string;
};

/** A plan's bands in a line: "50 for $10 · 100 for $20", or "—" when it has none. */
export function describeExpansionBands(bands: readonly ExpansionPrice[], locale: string): string {
  return bands.length > 0
    ? bands.map((band) => displayString('page.billing.planPriceBand', { n: formatNumber(band.entriesPerContest, locale), price: formatMoneyCents(band.priceCents, locale) })).join(' · ')
    : '—';
}

/** A plan's included entries as the grid and dialog show them. */
export function describeEntriesIncluded(entries: number | null, locale: string): string {
  return entries === null ? displayString('page.billing.planPriceRowsUnlimited') : formatNumber(entries, locale);
}

/** One row per plan, lowest first, from the payments settings and the plan caps. */
export function planPriceRows(billing: BillingConfig, plans: PlanConfig, locale: string): PlanPriceRow[] {
  return explicitOrderValues(LeaguePlanOrder).map((plan) => ({
    plan,
    label: enumLabel('LeaguePlan', plan),
    yearlyCents: billing.planPrices[plan].yearlyCents,
    monthlyCents: billing.planPrices[plan].monthlyCents,
    entriesIncluded: plans.caps.ENTRIES_PER_CONTEST[plan],
    bands: billing.expansionPrices[plan],
    expansions: describeExpansionBands(billing.expansionPrices[plan], locale),
  }));
}

// Zod 4 uses a schema's `error` for every issue without its own message, so each check names its
// own; the schema's message is left for a blank or non-numeric box. The form edits dollars; the
// schema's bounds are in cents.
const dollars = (enterMessage: string, cents: { min: number; max: number }, locale: string) => z.number({ error: enterMessage })
  .min(toDollars(cents.min), displayString('page.billing.planPriceRowsNotBelow', { min: formatMoneyCents(cents.min, locale) }))
  .max(toDollars(cents.max), displayString('page.billing.planPriceRowsAtMost', { max: formatMoneyCents(cents.max, locale) }))
  .multipleOf(0.01, displayString('page.billing.planPriceRowsDollarsAndCents'));

const bandSchema = (locale: string) => z.object({
  entriesPerContest: z.number({ error: displayString('page.billing.planPriceEnterBandEntries') }).int(displayString('page.billing.planPriceWholeEntries'))
    .min(BAND_ENTRIES.min, displayString('page.billing.planPriceBandEntriesAtLeast', { count: BAND_ENTRIES.min, n: formatNumber(BAND_ENTRIES.min, locale) }))
    .max(BAND_ENTRIES.max, displayString('page.billing.planPriceBandEntriesAtMost', { count: BAND_ENTRIES.max, n: formatNumber(BAND_ENTRIES.max, locale) })),
  dollars: dollars(displayString('page.billing.planPriceEnterBandPrice'), BAND_CENTS, locale),
});

/**
 * One plan's prices in dollars, as the admin types them; saved in cents. Each band and each
 * price must be above the one before, which the server checks too. Its bounds are BILLING_CONFIG's
 * schema's, quoted in the viewer's locale.
 */
export function planPriceFormSchema(locale: string) {
  return z.object({
    yearly: dollars(displayString('page.billing.planPriceEnterYearly'), SUBSCRIPTION_CENTS, locale),
    monthly: dollars(displayString('page.billing.planPriceEnterMonthly'), SUBSCRIPTION_CENTS, locale),
    bands: z.array(bandSchema(locale)).max(MAX_EXPANSION_BANDS, displayString('page.billing.planPriceBandsAtMost', { count: MAX_EXPANSION_BANDS, n: formatNumber(MAX_EXPANSION_BANDS, locale) })),
  }).superRefine((form, context) => {
    form.bands.forEach((band, index, bands) => {
      if (index === 0) return;
      const below = bands[index - 1];
      if (band.entriesPerContest <= below.entriesPerContest) {
        context.addIssue({ code: 'custom', path: ['bands', index, 'entriesPerContest'], message: displayString('page.billing.planPriceAboveBand', { n: String(below.entriesPerContest) }) });
      }
      if (band.dollars <= below.dollars) {
        context.addIssue({ code: 'custom', path: ['bands', index, 'dollars'], message: displayString('page.billing.planPriceRowsAboveTheBand') });
      }
    });
  });
}
export type PlanPriceForm = z.infer<ReturnType<typeof planPriceFormSchema>>;

const toCents = (amount: number) => Math.round(amount * 100);

/** One plan's prices and bands from the payments settings, in dollars, as the form edits them. */
export function planPriceForm(config: BillingConfig, plan: LeaguePlan): PlanPriceForm {
  return {
    yearly: toDollars(config.planPrices[plan].yearlyCents),
    monthly: toDollars(config.planPrices[plan].monthlyCents),
    bands: config.expansionPrices[plan].map((band) => ({ entriesPerContest: band.entriesPerContest, dollars: toDollars(band.priceCents) })),
  };
}

/** The whole payments settings with only `plan`'s prices and bands changed, as a save sends them. */
export function withPlanPrices(config: BillingConfig, plan: LeaguePlan, form: PlanPriceForm): BillingConfig {
  return {
    ...config,
    planPrices: { ...config.planPrices, [plan]: { yearlyCents: toCents(form.yearly), monthlyCents: toCents(form.monthly) } },
    expansionPrices: {
      ...config.expansionPrices,
      [plan]: form.bands.map((band) => ({ entriesPerContest: band.entriesPerContest, priceCents: toCents(band.dollars) })),
    },
  };
}
