import type { PricingProfileListResponse } from '@poolmaster/shared/dto';
import { toPricingProfileListResponse } from '../../mappers/pricing-profiles.mapper';
import type { PricingProfileDefinitionService } from './service';

export function createPricingProfileHandlers(service: Pick<PricingProfileDefinitionService, 'listPricingProfiles'>) {
  return {
    /** Every pricing profile's definition: the choices for a sport league. */
    listPricingProfiles: (): PricingProfileListResponse => toPricingProfileListResponse(service.listPricingProfiles()),
  };
}
