import type { FieldOrderBasis, PricingProfile } from '@poolmaster/contract';

/**
 * Budget pricing (#93): how an event's field is priced for budget contests.
 *
 * Every golfer gets a price on a curve over the field's seed order, as a share of the budget:
 *
 *   x     = position / (fieldSize - 1)          0 for the best seed, 1 for the worst
 *   share = floor + (top - floor) * (1 - x) ^ steepness
 *   price = round(budget * share / unit) * unit
 *
 * A steepness of 1 is a straight line; higher keeps the top few expensive and drops the middle
 * of the field towards the floor.
 */

/**
 * What a pricing profile is (#4427): the budget of a contest whose field it prices, what it
 * orders that field by, and the curve it prices it on. One per `PricingProfile`, fixed in code and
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
  /** Whole dollars. Every price is rounded to a multiple of it. At most the worst seed's price. */
  readonly unit: number;
  /** The best seed's price, as a percentage of the budget. */
  readonly topSharePercent: number;
  /** The worst seed's price, as a percentage of the budget. At most `topSharePercent`. */
  readonly floorSharePercent: number;
  /** How fast prices fall from the top: 1 is a straight line; higher keeps the top few expensive. */
  readonly steepness: number;
}

/**
 * The price of the golfer at `position` (0 for the best seed) in a field of `fieldSize`, in whole
 * dollars. A field of one is priced at the top share.
 */
export function priceOnBudgetCurve(profile: PricingProfileDefinition, position: number, fieldSize: number): number {
  const x = fieldSize > 1 ? position / (fieldSize - 1) : 0;
  const sharePercent = profile.floorSharePercent
    + (profile.topSharePercent - profile.floorSharePercent) * (1 - x) ** profile.steepness;
  return Math.round((profile.budget * sharePercent) / 100 / profile.unit) * profile.unit;
}

/**
 * Prices a field already in its one order, best first (#1807, `orderField`), on the profile's
 * budget curve. Each id's place in that order puts it on the curve, so a withdrawal leaves no gap,
 * and a price is explainable from the order alone.
 */
export function priceFieldOnBudgetCurve<Id>(profile: PricingProfileDefinition, orderedField: readonly Id[]): Array<{ id: Id; price: number }> {
  return orderedField.map((id, position) => ({ id, price: priceOnBudgetCurve(profile, position, orderedField.length) }));
}
