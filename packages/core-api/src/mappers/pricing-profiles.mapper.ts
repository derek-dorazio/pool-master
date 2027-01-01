import type { AssertTrue } from '@poolmaster/contract';
import type { PricingProfileDefinition } from '@poolmaster/shared/domain';
import type { PricingProfileDefinitionDto, PricingProfileListResponse } from '@poolmaster/shared/dto';

/**
 * The read returns every fact the definition has (#4427): a field added to
 * `PricingProfileDefinition` fails the typecheck here until the DTO and the mapper below carry it.
 */
export type EveryPricingProfileFactIsReturned = AssertTrue<keyof PricingProfileDefinition extends keyof PricingProfileDefinitionDto ? true : false>;

/** One pricing profile's definition as the API sends it: each field picked by name, never spread. */
function toPricingProfileDefinitionDto(definition: PricingProfileDefinition): PricingProfileDefinitionDto {
  return {
    code: definition.code,
    description: definition.description,
    budget: definition.budget,
    sources: [...definition.sources],
    unit: definition.unit,
    topSharePercent: definition.topSharePercent,
    floorSharePercent: definition.floorSharePercent,
    steepness: definition.steepness,
  };
}

/** `listPricingProfiles`' answer: every definition, in the order it was read. */
export function toPricingProfileListResponse(definitions: readonly PricingProfileDefinition[]): PricingProfileListResponse {
  return { pricingProfiles: definitions.map(toPricingProfileDefinitionDto) };
}
