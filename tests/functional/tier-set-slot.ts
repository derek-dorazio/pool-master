import { getEvent, getEventSlotTierSettings, replaceEventSlotTiers, type Client } from '@poolmaster/contract/sdk';
import { getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { tierSetSlot, valueByHand } from '../support/event-tier-sets';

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
 * Gives an event slot's tiers a size, as a root admin does on the event page's Tiers form (#3289):
 * the number of tiers it opens with, or `tierCount`, each but the last taking `tierSize` and the last
 * everyone left. The field is placed in them at once.
 */
export async function sizeTiers(client: Client, path: { eventId: string; seasonSlotId: string }, tierSize: number, tierCount?: number) {
  const settings = (await getEventSlotTierSettings({ client, path })).data;
  return replaceEventSlotTiers({ throwOnError: false, client, path, body: { tierCount: tierCount ?? settings.tierCount, tierSize, lastTier: 'ALL_REMAINING' } });
}

/**
 * Gives an event slot's set another salary cap, below the API: every league is priced under one
 * budget, so no request makes two events of different caps (#4427).
 */
export async function capTierSet({ eventId, seasonSlotId }: { eventId: string; seasonSlotId: string }, salaryCap: number): Promise<void> {
  await getFunctionalPrisma().sportEventSlot.updateMany({ where: { sportEventId: eventId, sportLeagueSeasonCompetitionSlotId: seasonSlotId }, data: { salaryCap } });
}

/**
 * Gives field rows a price of the test's own, the same for every number of picks, below the API:
 * the pricing step is the only writer of a price, so no request sets one (#4428).
 */
export async function setPrices(eventId: string, prices: ReadonlyArray<{ sportEventParticipantId: string; price: number }>): Promise<void> {
  const prisma = getFunctionalPrisma();
  await valueByHand(prisma, await tierSetSlot(prisma, eventId), prices);
}

/** The prices these field rows have for a budget contest of `rosterSize` picks, in the order asked, as stored: an admin's field read states none, since a price belongs to a number of picks. */
export async function pricesInOrder(eventId: string, rosterSize: number, fieldRowIds: readonly string[]): Promise<number[]> {
  const rows = await getFunctionalPrisma().sportEventSlotParticipantPrice.findMany({ where: { valuation: { sportEventId: eventId }, rosterSize }, select: { sportEventParticipantId: true, price: true } });
  const priceOf = new Map(rows.map((row) => [row.sportEventParticipantId, row.price]));
  return fieldRowIds.map((id) => expectDefined(priceOf.get(id), `the price of field row ${id}`));
}
