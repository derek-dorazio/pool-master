import { getEvent, type Client } from '@poolmaster/contract/sdk';
import { getFunctionalPrisma } from './setup';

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

/**
 * Gives an event slot's set another salary cap, below the API: every league is priced under one
 * budget, so no request makes two events of different caps (#4427).
 */
export async function capTierSet({ eventId, seasonSlotId }: { eventId: string; seasonSlotId: string }, salaryCap: number): Promise<void> {
  await getFunctionalPrisma().sportEventSlot.updateMany({ where: { sportEventId: eventId, sportLeagueSeasonCompetitionSlotId: seasonSlotId }, data: { salaryCap } });
}
