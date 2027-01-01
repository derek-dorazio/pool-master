import type { PricingProfileDefinitionReader } from '@poolmaster/shared/db';
import type { PricingProfileDefinition } from '@poolmaster/shared/domain';

/** What each pricing profile is (#4427), for the read that returns the set. */
export class PricingProfileDefinitionService {
  constructor(private readonly pricingProfileDefinitions: Pick<PricingProfileDefinitionReader, 'allDefinitions'>) {}

  /**
   * Every pricing profile's definition, the default first: what `listPricingProfiles` answers.
   * Returns: each definition whole; no read of a table is made.
   * Don't use for: pricing a field, which asks the reader for the one its league names.
   */
  listPricingProfiles(): readonly PricingProfileDefinition[] {
    return this.pricingProfileDefinitions.allDefinitions();
  }
}
