import type { FieldOrderBasis, PricingProfile } from '@poolmaster/contract';
import { itemAt } from './list-picks';

/**
 * Budget pricing (#4428): how an event's field is priced for budget contests, by number of picks.
 *
 * The field, best first, is cut into one band per pick, each wider than the one above it. The
 * bands' middle prices fall by the profile's step and add up to the budget, so an entry taking one
 * ordinary pick from every band spends it, and one taking the favorites cannot. Inside a band the
 * price slopes from the band's top to its bottom, which is the next band's top, so prices never
 * rise down the order.
 */

/**
 * What a pricing profile is (#4427): the budget of a contest whose field it prices, what it
 * orders that field by, and the bands it prices it in. One per `PricingProfile`, fixed in code and
 * the same for every sport league; each league names the one its events' fields are priced with
 * (`SportLeague.pricingProfile`).
 *
 * How code gets one: a service that holds a league's code asks `PricingProfileDefinitionReader`
 * (`packages/shared/db/definition-ports.ts`). The pricing functions below take the definition. An
 * event slot keeps only its prices and the budget they were worked out from (`salaryCap`), never a
 * copy of these values.
 */
export interface PricingProfileDefinition {
  /** Which profile this is. The key a sport league's row and the API hold; never the definition. */
  readonly code: PricingProfile;
  /** What the profile is and why it exists, in English, for agents and root admins. Not a display string: no member reads it. */
  readonly description: string;
  /** Whole dollars. What a contest on a field it priced may spend, and what its prices are a share of. */
  readonly budget: number;
  /** The values the field is ordered by before it is priced, first deciding (#2160). */
  readonly sources: readonly FieldOrderBasis[];
  /** How many times as wide each band is as the one above it. */
  readonly bandWidthGrowth: number;
  /** Each band's middle price, as a share of the middle price of the band above it. */
  readonly bandPriceStep: number;
}

/** The numbers' total. */
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/** The round dollar amounts a price list may be rounded to, smallest first. */
const PRICING_STEPS = [1, 5, 10, 50, 100, 500, 1000] as const;

/** The most of the budget one rounding step may be: half a percent. */
const PRICING_STEP_MAX_SHARE = 0.005;

/** What prices under `budget` are rounded to a multiple of: the largest step within half a percent of it, and at least $1. */
function pricingStepOf(budget: number): number {
  return PRICING_STEPS.reduce<number>((chosen, step) => (step <= budget * PRICING_STEP_MAX_SHARE ? step : chosen), PRICING_STEPS[0]);
}

/**
 * How many rows each price band holds, best band first: one band per pick, each `growth` times as
 * wide as the one above and none empty, adding up to `fieldSize`. A field smaller than `picks` is
 * one band per row. None for an empty field.
 */
export function priceBandSizes(fieldSize: number, picks: number, growth: number): number[] {
  const weights = Array.from({ length: Math.min(picks, fieldSize) }, (_, band) => growth ** band);
  const totalWeight = sum(weights);
  const shares = weights.map((weight) => (fieldSize * weight) / totalWeight);
  const sizes = shares.map((share) => Math.max(1, Math.floor(share)));
  // The rows left over go to the bands furthest below their share; rows a band was given only to
  // hold one come back from the widest bands, the ones furthest above theirs.
  while (sum(sizes) < fieldSize) addTo(sizes, shares, 1, () => true);
  while (sum(sizes) > fieldSize) addTo(sizes, shares, -1, (size) => size > 1);
  return sizes;
}

/** Adds `change` (1 or -1) to the band it brings closest to its share, among those `isOpen` takes. */
function addTo(sizes: number[], shares: readonly number[], change: 1 | -1, isOpen: (size: number) => boolean): void {
  const gaps = sizes.map((size, band) => (isOpen(size) ? change * (itemAt(shares, band, 'band share') - size) : -Infinity));
  const band = gaps.indexOf(Math.max(...gaps));
  sizes[band] = itemAt(sizes, band, 'band size') + change;
}

/**
 * Prices a field already in its one order, best first (`orderField`), for contests of `picks`
 * picks, in whole dollars. Each id's place in that order gives its price, so a withdrawal leaves no
 * gap and a price is explainable from the order alone.
 */
export function priceFieldInBands<Id>(
  profile: Pick<PricingProfileDefinition, 'budget' | 'bandWidthGrowth' | 'bandPriceStep'>,
  orderedField: readonly Id[],
  picks: number,
): Array<{ id: Id; price: number }> {
  const step = pricingStepOf(profile.budget);
  const sizes = priceBandSizes(orderedField.length, picks, profile.bandWidthGrowth);
  const totalMiddle = sum(sizes.map((_, band) => profile.bandPriceStep ** band));
  const shares = sizes.flatMap((size, band) => {
    const middle = profile.bandPriceStep ** band / totalMiddle;
    const top = middle / Math.sqrt(profile.bandPriceStep);
    // From the band's top to its bottom, `bandPriceStep` times the top.
    return Array.from({ length: size }, (_, place) => top * profile.bandPriceStep ** ((place + 0.5) / size));
  });
  return orderedField.map((id, position) => ({ id, price: Math.round((profile.budget * itemAt(shares, position, 'share')) / step) * step }));
}
