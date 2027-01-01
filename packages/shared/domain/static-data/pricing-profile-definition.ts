/**
 * Static data: the platform's pricing profiles (#4427). How an event's field is priced for budget
 * contests, one entry per `PricingProfile`. They are part of the domain model, loaded from code
 * instead of a table because nothing changes them while the app runs: by the static adapter
 * (`staticDefinitionReader`), read through `PricingProfileDefinitionReader`. Read `README.md`
 * beside this file before changing it.
 *
 * - Belongs here: what a profile is, the same for every league that names it (its budget, what it
 *   orders a field by, how it spreads the prices).
 * - Does not belong here: a fact about one sport league (which profile it names is
 *   `SportLeague.pricingProfile`, a root admin's choice), a price (an event slot's valuation),
 *   anything a root admin edits, or words a member reads (display strings).
 * - To change a value: a PR that changes it here. It reaches only events not yet released: a
 *   league's draft events are priced again by their next field sync, and a released one keeps its
 *   prices and its budget.
 * - To add a profile: a PR with the `PricingProfile` member (and its Prisma enum value, by
 *   migration), its entry here, which the compiler then asks for, and its display string
 *   (`enum.PricingProfile.<CODE>`). A league starts using it when a root admin picks it in the league's
 *   settings or a migration sets it.
 *
 * Do not import this list's value. Only the composition root does, to hand it to the adapter
 * (`packages/core-api/src/composition/definitions.ts`); everything else asks the reader.
 */
import { FieldOrderBasis, PricingProfile } from '@poolmaster/contract';
import type { PricingProfileDefinition } from '../budget-pricing';

export const PRICING_PROFILE_DEFINITIONS = {
  [PricingProfile.STANDARD]: {
    code: PricingProfile.STANDARD,
    description: 'Budget prices under a $50,000 cap, in steps of $100, with the field ordered by odds, then seed, then ranking. The default for a field with no seeds.',
    budget: 50_000,
    sources: [FieldOrderBasis.ODDS, FieldOrderBasis.SEED, FieldOrderBasis.RANKING],
    unit: 100,
    topSharePercent: 24,
    floorSharePercent: 12,
    steepness: 4,
  },
  [PricingProfile.STANDARD_BY_SEED]: {
    code: PricingProfile.STANDARD_BY_SEED,
    description: 'The Standard prices with the field ordered by seed first, then odds, then ranking. For a seeded playoff field, so it starts with the same source as the league\'s seed tier profile.',
    budget: 50_000,
    sources: [FieldOrderBasis.SEED, FieldOrderBasis.ODDS, FieldOrderBasis.RANKING],
    unit: 100,
    topSharePercent: 24,
    floorSharePercent: 12,
    steepness: 4,
  },
} as const satisfies Record<PricingProfile, PricingProfileDefinition>;
