/**
 * Budget prices for tests (#4427): the pricing profiles the app's composition root serves, so no
 * test writes a definition by hand (`packages/shared/domain/static-data/README.md`).
 */
import type { PrismaClient } from '@prisma/client';
import type { RosterSizePrice } from '@poolmaster/shared/db';
import { budgetRosterSizes, PricingProfile } from '@poolmaster/shared/domain';
import { pricingProfileDefinitions } from '../../packages/core-api/src/composition/definitions';

export { pricingProfileDefinitions };

/** The profile a test league is priced by unless it names another. */
export const STANDARD_PRICING = pricingProfileDefinitions.definitionOf(PricingProfile.STANDARD);

/** Each row's one price for every number of picks a budget contest may ask for (#4428): a field whose prices a test fixes rather than works out. */
export function samePriceForEverySize(rows: readonly Pick<RosterSizePrice, 'sportEventParticipantId' | 'price'>[]): RosterSizePrice[] {
  return rows.flatMap((row) => budgetRosterSizes().map((rosterSize) => ({ ...row, rosterSize })));
}

/** Stores this salary cap on an event slot as its set's, below the API, as pricing it would. */
export async function priceTierSetIn(prisma: Pick<PrismaClient, 'sportEventSlot'>, sportEventSlotId: string, salaryCap: number = STANDARD_PRICING.budget): Promise<void> {
  await prisma.sportEventSlot.update({ where: { id: sportEventSlotId }, data: { salaryCap } });
}
