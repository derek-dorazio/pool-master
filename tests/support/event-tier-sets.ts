/**
 * Test-code fixtures for an event slot's team tier set (#2044): the slot an event's tiers and
 * valuations are written on below the API. Every template's starting point today is its event's
 * first slot; these fixtures' events cover one slot, so that slot is the first. An event a test
 * made below the API may cover none yet: a slot the sync keeps is linked to it then, so it stays
 * no test event.
 */
import type { PrismaClient } from '@prisma/client';
import { TierSetKind, ValuationSource } from '@poolmaster/shared/domain';
import { linkTestSlot } from './test-slots';
import { adaptersOver, seedUnit } from './adapters-over';
import { samePriceForEverySize, STANDARD_PRICING } from './budget-pricing';
import { ADMIN_FIELD_FACTS } from './fed-facts';

type Db = Parameters<typeof linkTestSlot>[0] & Pick<PrismaClient, 'sportEvent'>;

/** An event slot, as a valuation row names it: its id and its event's. */
export interface TierSetSlot {
  id: string;
  sportEventId: string;
}

/** The event's one slot, whose set its tiers and valuations go in; linked now when it has none. */
export async function tierSetSlot(prisma: Db, sportEventId: string): Promise<TierSetSlot> {
  const select = { id: true, sportEventId: true } as const;
  const slots = await prisma.sportEventSlot.findMany({ where: { sportEventId }, select });
  if (slots.length > 1) throw new Error(`Sport event ${sportEventId} has ${String(slots.length)} slots; tierSetSlot writes the set of an event with one.`);
  if (slots.length === 1) return slots[0];
  const event = await prisma.sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { id: true, sportLeagueSeasonId: true, startDate: true } });
  await linkTestSlot(prisma, event, false);
  return prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId }, select });
}

/** A valuation row's keys in the slot's set, for a create below the API. */
export function inTierSet(slot: TierSetSlot): { sportEventId: string; sportEventSlotId: string } {
  return { sportEventId: slot.sportEventId, sportEventSlotId: slot.id };
}

/** The slot tier and price routes' URL for the event's one slot (#2044): `/api/v1/events/<event>/slots/<Season slot>/<path>`. */
export async function tierSetSlotRoute(prisma: Db, sportEventId: string, path: string): Promise<string> {
  const { id } = await tierSetSlot(prisma, sportEventId);
  const { sportLeagueSeasonCompetitionSlotId } = await prisma.sportEventSlot.findUniqueOrThrow({ where: { id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  return `/api/v1/events/${sportEventId}/slots/${sportLeagueSeasonCompetitionSlotId}/${path}`;
}

/** One tier a root admin defines (`replaceTiers`): its key and number. */
export interface TierByHand {
  tierKey: string;
  tierNumber: number;
}

/**
 * The slot's field tiers as a root admin's tier edit leaves them (`SportEventTierService.replaceTiers`),
 * written through the production repository: a tier's key and number are the admin's or the tier
 * profile's (`createDefaultTiers`), never a fixture's own. Answers each tier's id by its key.
 */
export async function defineTiersByHand(prisma: PrismaClient, slot: TierSetSlot, tiers: readonly TierByHand[]): Promise<Map<string, string>> {
  await seedUnit(prisma, async () => {
    const { sportEventSlotTiers } = adaptersOver(prisma);
    await sportEventSlotTiers.replace(slot.id, { existing: await sportEventSlotTiers.findBySlot(slot.id, TierSetKind.FIELD), tiers, ownGroups: null });
  });
  const rows = await prisma.sportEventSlotTier.findMany({ where: { sportEventSlotId: slot.id, setKind: TierSetKind.FIELD }, select: { id: true, tierKey: true } });
  return new Map(rows.map((row) => [row.tierKey, row.id]));
}

/** One field row valued by hand: placed in a tier (by its key, at its place in the tier's order), given a price, or both. */
export interface ValuationByHand {
  sportEventParticipantId: string;
  tierKey?: string;
  tierOrderIndex?: number;
  price?: number;
}

/**
 * Values field rows through the production repositories: a tier as a root admin's field grid save
 * places it (`updateEventParticipants`), and a price as the pricing step writes it, the same for
 * every number of picks (#4428), under the slot's own cap or the Standard profile's.
 */
export async function valueByHand(prisma: PrismaClient, slot: TierSetSlot, rows: readonly ValuationByHand[]): Promise<void> {
  const tiers = await prisma.sportEventSlotTier.findMany({ where: { sportEventSlotId: slot.id, setKind: TierSetKind.FIELD }, select: { id: true, tierKey: true } });
  const tierIdOf = new Map(tiers.map((tier) => [tier.tierKey, tier.id]));
  const placed = rows.flatMap(({ sportEventParticipantId: id, tierKey, tierOrderIndex }) => {
    if (tierKey === undefined) return [];
    const sportEventSlotTierId = tierIdOf.get(tierKey);
    if (sportEventSlotTierId === undefined) throw new Error(`Slot ${slot.id} has no tier ${tierKey}.`);
    return [{ id, updates: {}, valuation: { slot, tier: { sportEventSlotTierId, tierOrderIndex: tierOrderIndex ?? 1 } } }];
  });
  const prices = samePriceForEverySize(rows.flatMap(({ sportEventParticipantId, price }) => (price === undefined ? [] : [{ sportEventParticipantId, price }])));
  const { salaryCap } = await prisma.sportEventSlot.findUniqueOrThrow({ where: { id: slot.id }, select: { salaryCap: true } });
  await seedUnit(prisma, async () => {
    if (placed.length > 0) await adaptersOver(prisma).sportEventParticipants.updateMany({ enterableFacts: ADMIN_FIELD_FACTS, entries: placed });
    if (prices.length > 0) await adaptersOver(prisma).sportEventSlotParticipantValuations.replaceSlotPrices({ slot, salaryCap: salaryCap ?? STANDARD_PRICING.budget, source: ValuationSource.AUTO_ODDS, prices });
  });
}

/** Tiers an event's whole field by hand, dealt round `tierCount` tiers in turn, so a contest picking by tier can open on it: it opens once every tier holds a player. */
export async function tierWholeField(prisma: PrismaClient, sportEventId: string, tierCount: number): Promise<void> {
  const slot = await tierSetSlot(prisma, sportEventId);
  const keys = Array.from({ length: tierCount }, (_, index) => String.fromCharCode(65 + index));
  const field = await prisma.sportEventParticipant.findMany({ where: { sportEventId }, select: { id: true }, orderBy: { id: 'asc' } });
  await defineTiersByHand(prisma, slot, keys.map((tierKey, index) => ({ tierKey, tierNumber: index + 1 })));
  await valueByHand(prisma, slot, field.map(({ id }, index) => ({ sportEventParticipantId: id, tierKey: keys[index % tierCount], tierOrderIndex: Math.floor(index / tierCount) + 1 })));
}
