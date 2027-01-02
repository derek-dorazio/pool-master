/**
 * Prisma adapter for SportEventSlotTierRepository: an event slot's tiers, and what each slot of an
 * event was last tiered and priced with (#2044). An events owner's adapter (#3975): its client holds
 * the events tables only, so what a slot's Season slot, the templates that list it and its tier
 * profile say is asked of their owners by `EventSetSlotReader`.
 */

import type { Prisma } from '@prisma/client';
import type { SportEventSetSlot, SportEventSlotTierCreate, SportEventSlotTierDefinition, SportEventSlotTierRepository, TierPlacementCount } from '@poolmaster/shared/db';
import { IN_FIELD_STATUS, lastTierMaxOf, PlatformTierProfileLastTier, TierSetKind, type SlotOwnGroups, type SportEventSlotTier } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { forgettingReads, memoizedReadGroups, memoizedReadMany, ReadMemoKey, type ReadMemoPrefix } from '../core/request-read-memo';
import { FIELD_SET } from './field-tier-set';

/** Where a set's tier rows are remembered for the request, by its kind: the player rows under the team rows' prefix. */
const SLOT_TIERS_MEMO_KEY = {
  [TierSetKind.FIELD]: ReadMemoKey.sportEventSlotTiers,
  [TierSetKind.PLAYER]: ReadMemoKey.sportEventSlotPlayerTiers,
} as const satisfies Record<TierSetKind, ReadMemoPrefix>;

/** An event slot's own columns that say how its set was tiered and priced, with its event's status: the tier-set rule keeps a released event's built slot (#2248). */
const SET_SLOT_SELECT = {
  id: true,
  sportEventId: true,
  sportLeagueSeasonCompetitionSlotId: true,
  platformTierProfileId: true,
  tierSize: true,
  lastTier: true,
  lastTierMax: true,
  tierSpread: true,
  salaryCap: true,
  sportEvent: { select: { status: true } },
} as const satisfies Prisma.SportEventSlotSelect;

type SetSlotRow = Prisma.SportEventSlotGetPayload<{ select: typeof SET_SLOT_SELECT }>;

function toSetSlot(row: SetSlotRow): SportEventSetSlot {
  return {
    id: row.id,
    sportEventId: row.sportEventId,
    seasonSlotId: row.sportLeagueSeasonCompetitionSlotId,
    eventStatus: row.sportEvent.status,
    tierSettings: row.platformTierProfileId === null ? null : { platformTierProfileId: row.platformTierProfileId, spread: row.tierSpread },
    ownGroups: ownGroupsOfRow(row),
    salaryCap: row.salaryCap,
  };
}

/** The slot's own groups: whole or not at all, as the table's checks keep the three columns. */
function ownGroupsOfRow({ id, tierSize, lastTier, lastTierMax }: Pick<SetSlotRow, 'id' | 'tierSize' | 'lastTier' | 'lastTierMax'>): SlotOwnGroups | null {
  if (tierSize === null || lastTier === null) return null;
  if (lastTier === PlatformTierProfileLastTier.ALL_REMAINING) return { tierSize, lastTier };
  if (lastTierMax === null) throw new Error(`Event slot ${id} caps its last tier without the most it takes.`);
  return { tierSize, lastTier, lastTierMax };
}

export class PrismaSportEventSlotTierRepository implements SportEventSlotTierRepository {
  constructor(private readonly prisma: ClientFor<'events'>) {}

  async findSetSlots(sportEventIds: readonly string[]): Promise<ReadonlyMap<string, SportEventSetSlot[]>> {
    if (sportEventIds.length === 0) return new Map();
    // Read once per request (#2044): contest setup, opening and the reply each ask for the same
    // events' slots. A write to an event or its slots forgets them with the event.
    return memoizedReadGroups(this.prisma, ReadMemoKey.sportEventSetSlots, sportEventIds, async (missing) => {
      const rows = await this.prisma.sportEventSlot.findMany({ where: { sportEventId: { in: [...missing] } }, select: SET_SLOT_SELECT, relationLoadStrategy: 'join' });
      return new Map(missing.map((id) => [id, rows.filter((row) => row.sportEventId === id).map(toSetSlot)] as const));
    });
  }

  async findSlotId(sportEventId: string, seasonSlotId: string): Promise<string | null> {
    // A Season slot belongs to at most one event slot (its unique key), so there is one row or none.
    const slot = await this.prisma.sportEventSlot.findFirst({ where: { sportEventId, sportLeagueSeasonCompetitionSlotId: seasonSlotId }, select: { id: true } });
    return slot?.id ?? null;
  }

  async findBySlot(sportEventSlotId: string, setKind: TierSetKind): Promise<SportEventSlotTier[]> {
    const rows = await this.prisma.sportEventSlotTier.findMany({ where: { sportEventSlotId, setKind }, orderBy: { tierNumber: 'asc' } });
    return rows.map(toTier);
  }

  async findByKeys(sportEventSlotId: string, setKind: TierSetKind, tierKeys: readonly string[]): Promise<SportEventSlotTier[]> {
    if (tierKeys.length === 0) return [];
    const rows = await this.prisma.sportEventSlotTier.findMany({ where: { sportEventSlotId, setKind, tierKey: { in: [...tierKeys] } }, orderBy: { tierNumber: 'asc' } });
    return rows.map(toTier);
  }

  async findBySlots(sportEventSlotIds: readonly string[], setKind: TierSetKind): Promise<SportEventSlotTier[]> {
    if (sportEventSlotIds.length === 0) return [];
    // Read once per request: a contest's rules check and its reply both ask for the same slots'
    // tiers. A write to a slot's tiers forgets them.
    const slots = await memoizedReadMany(this.prisma, SLOT_TIERS_MEMO_KEY[setKind], sportEventSlotIds, async (missing) => {
      const rows = await this.prisma.sportEventSlotTier.findMany({
        where: { sportEventSlotId: { in: [...missing] }, setKind },
        orderBy: [{ sportEventSlotId: 'asc' }, { tierNumber: 'asc' }],
      });
      return missing.map((id) => ({ id, tiers: rows.filter((row) => row.sportEventSlotId === id).map(toTier) }));
    });
    return slots.flatMap((slot) => slot.tiers);
  }

  async createMany(tiers: readonly SportEventSlotTierCreate[]): Promise<void> {
    if (tiers.length === 0) return;
    await forgettingReads(ReadMemoKey.sportEventSlotTiers, () => this.prisma.sportEventSlotTier.createMany({
      data: tiers.map((tier) => ({ sportEventSlotId: tier.sportEventSlotId, ...tierColumns(tier) })),
    }));
  }

  async replace(sportEventSlotId: string, tiers: readonly SportEventSlotTierDefinition[], ownGroups: SlotOwnGroups | null): Promise<void> {
    const keep = new Set(tiers.map((tier) => tier.tierKey));
    await forgettingReads([ReadMemoKey.sportEventSlotTiers, ReadMemoKey.sportEventSetSlots], () => this.prisma.$transaction(async (tx) => {
      await tx.sportEventSlot.update({
        where: { id: sportEventSlotId },
        data: ownGroups === null
          ? { tierSize: null, lastTier: null, lastTierMax: null }
          : { tierSize: ownGroups.tierSize, lastTier: ownGroups.lastTier, lastTierMax: lastTierMaxOf(ownGroups) },
      });
      const existing = await tx.sportEventSlotTier.findMany({ where: { sportEventSlotId, ...FIELD_SET } });
      const existingByKey = new Map(existing.map((tier) => [tier.tierKey, tier]));
      const removed = existing.filter((tier) => !keep.has(tier.tierKey));
      const changed = tiers.flatMap((tier) => {
        const before = existingByKey.get(tier.tierKey);
        return before && before.tierNumber !== tier.tierNumber ? [{ id: before.id, tier }] : [];
      });
      const added = tiers.filter((tier) => !existingByKey.has(tier.tierKey));
      // Park every number that moves or goes away below zero in one statement first (tier numbers
      // start at 1), so two tiers swapping numbers, or a new tier taking a removed one's, never
      // collide on the (sportEventSlotId, tierNumber) unique index.
      const parkedIds = [...changed.map(({ id }) => id), ...removed.map((tier) => tier.id)];
      if (parkedIds.length > 0) {
        await tx.sportEventSlotTier.updateMany({ where: { id: { in: parkedIds } }, data: { tierNumber: { multiply: -1 } } });
      }
      // Each changed tier takes its own number, so these stay one statement apiece;
      // valuations point at a tier, so a tier cannot be deleted and inserted again instead.
      for (const { id, tier } of changed) {
        // poolmaster-allow-query-in-loop: only the tiers whose number changed, of a set's handful
        await tx.sportEventSlotTier.update({ where: { id }, data: { tierNumber: tier.tierNumber } });
      }
      if (added.length > 0) {
        await tx.sportEventSlotTier.createMany({ data: added.map((tier) => ({ sportEventSlotId, ...tierColumns(tier) })) });
      }
      if (removed.length === 0) {
        return;
      }
      const removedIds = removed.map((tier) => tier.id);
      // A valuation left with no tier loses its source too: a tierless row with a source is one
      // auto-tiering placed beyond a capped last tier (#1844), which release doesn't wait on.
      await tx.sportEventSlotParticipantValuation.updateMany({
        where: { sportEventSlotTierId: { in: removedIds } },
        data: { sportEventSlotTierId: null, tierOrderIndex: null, tierAssignedSource: null },
      });
      await tx.sportEventSlotTier.deleteMany({ where: { id: { in: removedIds } } });
    }));
  }

  async countSlotsNamingTierProfile(platformTierProfileId: string): Promise<number> {
    return this.prisma.sportEventSlot.count({ where: { platformTierProfileId } });
  }

  async countValuations(sportEventSlotIds: readonly string[], setKinds: readonly TierSetKind[]): Promise<TierPlacementCount[]> {
    if (sportEventSlotIds.length === 0 || setKinds.length === 0) return [];
    const groups = await this.prisma.sportEventSlotParticipantValuation.groupBy({
      by: ['sportEventSlotId', 'setKind', 'sportEventSlotTierId'],
      // A tier's golfers are its rows still in the field (#3708): a row out of it keeps its place, uncounted.
      where: { sportEventSlotId: { in: [...sportEventSlotIds] }, setKind: { in: [...setKinds] }, sportEventSlotTierId: { not: null }, sportEventParticipant: { status: IN_FIELD_STATUS } },
      _count: { _all: true },
    });
    return groups.flatMap((group) => (group.sportEventSlotTierId === null
      ? []
      : [{ sportEventSlotId: group.sportEventSlotId, setKind: group.setKind, sportEventSlotTierId: group.sportEventSlotTierId, count: group._count._all }]));
  }
}

function tierColumns(tier: SportEventSlotTierDefinition) {
  return { tierKey: tier.tierKey, tierNumber: tier.tierNumber };
}

function toTier(row: Prisma.SportEventSlotTierGetPayload<object>): SportEventSlotTier {
  return {
    id: row.id,
    sportEventSlotId: row.sportEventSlotId,
    ...tierColumns(row),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
