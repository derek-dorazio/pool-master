import { getEvent, type Client } from '@poolmaster/contract/sdk';

/**
 * The slot tier and price routes' path for an event's tier-set slot (#2044), read through the
 * API: the set the event read marks as its tier-set slot, the one a contest starting at the
 * event's first listed slot picks from.
 */
export async function tierSetSlotPath(client: Client, eventId: string): Promise<{ eventId: string; seasonSlotId: string }> {
  const { data } = await getEvent({ client, path: { eventId } });
  const set = data.event.tierSets.find((each) => each.isTierSetSlot);
  if (set === undefined) throw new Error(`Event ${eventId} lists no tier-set slot.`);
  return { eventId, seasonSlotId: set.seasonSlotId };
}
