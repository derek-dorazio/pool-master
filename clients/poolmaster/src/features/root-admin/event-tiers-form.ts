import { z } from 'zod';
import type { ReplaceSportEventTiersRequest, SportEventTierDto } from '@/lib/api';

/** The ⚙ Tiers dialog's form: the event's tiers in order, each named by its place (#2047). */
export const eventTiersSchema = z.object({
  tiers: z.array(z.object({
    /** Kept for a tier the event has, so its participants stay in it; a new one gets a fresh key. */
    tierKey: z.string(),
  })).min(1, 'Keep at least one tier'),
});
export type EventTiersValues = z.infer<typeof eventTiersSchema>;

export function eventTiersValuesOf(tiers: readonly SportEventTierDto[]): EventTiersValues {
  return {
    tiers: [...tiers].sort((left, right) => left.tierNumber - right.tierNumber).map(({ tierKey }) => ({ tierKey })),
  };
}

/**
 * A key no tier has, in the list or among the event's saved tiers, so a new tier never takes over
 * a removed tier's participants.
 */
export function nextTierKey(keys: readonly string[]): string {
  const taken = new Set(keys);
  let number = taken.size + 1;
  while (taken.has(`TIER_${String(number)}`)) number += 1;
  return `TIER_${String(number)}`;
}

export function eventTiersRequestBody(values: EventTiersValues): ReplaceSportEventTiersRequest {
  return { tiers: values.tiers.map((tier, index) => ({ tierKey: tier.tierKey, tierNumber: index + 1 })) };
}
