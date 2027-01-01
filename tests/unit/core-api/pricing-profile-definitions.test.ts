import { expect } from '@jest/globals';
import { PricingProfileOrder, compareByEnumOrder } from '@poolmaster/contract';
import { FieldOrderBasis, PricingProfile } from '@poolmaster/shared/domain';
import { zPricingProfileListResponse } from '@poolmaster/contract/sdk/schemas';
import { toPricingProfileListResponse } from '../../../packages/core-api/src/mappers/pricing-profiles.mapper';
import { createPricingProfileHandlers } from '../../../packages/core-api/src/modules/pricing-profiles/handler';
import { PricingProfileDefinitionService } from '../../../packages/core-api/src/modules/pricing-profiles/service';
import { pricingProfileDefinitions } from '../../support/budget-pricing';

/** Every pricing profile, in the order the enum declares for itself. */
const IN_DECLARED_ORDER = Object.values(PricingProfile).sort(compareByEnumOrder(PricingProfileOrder));

describe('the pricing profile definitions, read through their reader', () => {
  it('answers one definition for every pricing profile, in their declared order, each with its own code and a description', () => {
    const definitions = pricingProfileDefinitions.allDefinitions();

    expect(definitions.map((definition) => definition.code)).toEqual(IN_DECLARED_ORDER);
    expect(definitions.every((definition) => definition.description.length > 0)).toBe(true);
  });

  it('prices by odds first in Standard and by seed first in Standard by seed, both on a $50,000 budget', () => {
    const facts = pricingProfileDefinitions.allDefinitions().map(({ code, budget, sources }) => ({ code, budget, sources }));

    expect(facts).toEqual([
      { code: PricingProfile.STANDARD, budget: 50_000, sources: [FieldOrderBasis.ODDS, FieldOrderBasis.SEED, FieldOrderBasis.RANKING] },
      { code: PricingProfile.STANDARD_BY_SEED, budget: 50_000, sources: [FieldOrderBasis.SEED, FieldOrderBasis.ODDS, FieldOrderBasis.RANKING] },
    ]);
  });

  it('gives every profile values its curve can price with: the floor share under the top share, and a cheapest price of at least one rounding step', () => {
    for (const { budget, unit, topSharePercent, floorSharePercent, steepness } of pricingProfileDefinitions.allDefinitions()) {
      expect(floorSharePercent).toBeLessThan(topSharePercent);
      expect((budget * floorSharePercent) / 100).toBeGreaterThanOrEqual(unit);
      expect(steepness).toBeGreaterThan(0);
    }
  });
});

describe('listPricingProfiles', () => {
  it('returns every definition the reader answers, each fact by name, in the reader\'s order', () => {
    const handlers = createPricingProfileHandlers(new PricingProfileDefinitionService(pricingProfileDefinitions));

    const body = handlers.listPricingProfiles();

    expect(zPricingProfileListResponse.safeParse(body).success).toBe(true);
    expect(body.pricingProfiles.map((profile) => profile.code)).toEqual(IN_DECLARED_ORDER);
    expect(body.pricingProfiles[0]).toEqual(pricingProfileDefinitions.definitionOf(PricingProfile.STANDARD));
  });

  it('returns only the facts the contract names, leaving out anything else a definition object holds', () => {
    const withExtra = { ...pricingProfileDefinitions.definitionOf(PricingProfile.STANDARD), notInTheContract: true };

    const [dto] = toPricingProfileListResponse([withExtra]).pricingProfiles;

    expect(dto).not.toHaveProperty('notInTheContract');
  });
});
