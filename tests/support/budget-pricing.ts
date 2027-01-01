/**
 * Budget prices for tests (#4427): the pricing profiles the app's composition root serves, so no
 * test writes a definition by hand (`packages/shared/domain/static-data/README.md`).
 */
import type { PrismaClient } from '@prisma/client';
import { PricingProfile } from '@poolmaster/shared/domain';
import { pricingProfileDefinitions } from '../../packages/core-api/src/composition/definitions';

export { pricingProfileDefinitions };

/** The profile a test league is priced by unless it names another. */
export const STANDARD_PRICING = pricingProfileDefinitions.definitionOf(PricingProfile.STANDARD);

/** Stores this salary cap on an event slot as its set's, below the API, as pricing it would. */
export async function priceTierSetIn(prisma: Pick<PrismaClient, 'sportEventSlot'>, sportEventSlotId: string, salaryCap: number = STANDARD_PRICING.budget): Promise<void> {
  await prisma.sportEventSlot.update({ where: { id: sportEventSlotId }, data: { salaryCap } });
}
