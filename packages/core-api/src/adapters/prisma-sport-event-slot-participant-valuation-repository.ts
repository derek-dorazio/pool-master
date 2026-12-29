/**
 * Prisma adapter for SportEventSlotParticipantValuationRepository: a field row's tier and price in
 * an event slot's set (#2044). An events owner's adapter (#3975): its client holds the events tables
 * only, so what a calculation does to the root admins' overrides it met is written by the admin
 * overrides owner's writer, which the composition root hands it, in the same unit of work.
 */

import type {
  AdminOverrideSyncEffectWriter,
  HandTierPlacement,
  PickedRowValue,
  PriceAssignment,
  RowValuation,
  SeasonPoolRows,
  SportEventSlotParticipantValuationRepository,
  TierAssignment,
  ValuationTierKeyAndPrice,
  ValuedSlot,
} from '@poolmaster/shared/db';
import type { CalculatedFactsWrite, SlotPricing, SlotTierSettings, SportEventSlotParticipantValuation, TierSetKind } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { forgettingReads, ReadMemoKey } from '../core/request-read-memo';
import { FIELD_SET } from './field-tier-set';
import { rewriteValuations, toValuation, valuedRow, type ValuationChange } from './slot-valuation-rows';

export class PrismaSportEventSlotParticipantValuationRepository implements SportEventSlotParticipantValuationRepository {
  constructor(
    private readonly prisma: ClientFor<'events'>,
    private readonly overrides: AdminOverrideSyncEffectWriter,
  ) {}

  async countSlotsNamingPricingProfile(platformPricingProfileId: string): Promise<number> {
    return this.prisma.sportEventSlot.count({ where: { platformPricingProfileId } });
  }

  async findBySlot(sportEventSlotId: string, setKind: TierSetKind): Promise<SportEventSlotParticipantValuation[]> {
    return this.findBySlots([sportEventSlotId], setKind);
  }

  async findBySlots(sportEventSlotIds: readonly string[], setKind: TierSetKind): Promise<SportEventSlotParticipantValuation[]> {
    if (sportEventSlotIds.length === 0) return [];
    const rows = await this.prisma.sportEventSlotParticipantValuation.findMany({
      where: { sportEventSlotId: { in: [...sportEventSlotIds] }, setKind },
      orderBy: [{ tier: { tierNumber: 'asc' } }, { tierOrderIndex: 'asc' }],
    });
    return rows.map(toValuation);
  }

  async findLastPlaces(sportEventSlotTierIds: readonly string[], exceptRowIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    if (sportEventSlotTierIds.length === 0) return new Map();
    const tiers = await this.prisma.sportEventSlotParticipantValuation.groupBy({
      by: ['sportEventSlotTierId'],
      where: { sportEventSlotTierId: { in: [...sportEventSlotTierIds] }, sportEventParticipantId: { notIn: [...exceptRowIds] } },
      _max: { tierOrderIndex: true },
      orderBy: { sportEventSlotTierId: 'asc' },
    });
    return new Map(tiers.flatMap(({ sportEventSlotTierId, _max: { tierOrderIndex } }) => (sportEventSlotTierId === null || tierOrderIndex === null ? [] : [[sportEventSlotTierId, tierOrderIndex] as const])));
  }

  async findSeasonPoolRows(sportEventSlotIds: readonly string[]): Promise<ReadonlyMap<string, SeasonPoolRows>> {
    if (sportEventSlotIds.length === 0) return new Map();
    const slots = await this.prisma.sportEventSlot.findMany({
      where: { id: { in: [...sportEventSlotIds] } },
      select: {
        id: true,
        sportEvent: { select: { sportLeagueSeasonId: true } },
        valuations: { where: FIELD_SET, select: { sportEventSlotTierId: true, price: true, sportEventParticipant: { select: { participantId: true } } } },
      },
      relationLoadStrategy: 'join',
    });
    return new Map(slots.map((slot) => [slot.id, {
      sportLeagueSeasonId: slot.sportEvent.sportLeagueSeasonId,
      rows: slot.valuations.map((valuation) => ({
        participantId: valuation.sportEventParticipant.participantId,
        tiered: valuation.sportEventSlotTierId !== null,
        priced: valuation.price !== null,
      })),
    }] as const));
  }

  async findTierKeysAndPrices(valuationIds: readonly string[]): Promise<ValuationTierKeyAndPrice[]> {
    if (valuationIds.length === 0) return [];
    const rows = await this.prisma.sportEventSlotParticipantValuation.findMany({
      where: { id: { in: [...valuationIds] } },
      select: { id: true, price: true, tier: { select: { tierKey: true } } },
      relationLoadStrategy: 'join',
    });
    return rows.map((row) => ({ id: row.id, tierKey: row.tier?.tierKey ?? null, price: row.price === null ? null : Number(row.price) }));
  }

  async findOfRows(sportEventSlotId: string, setKind: TierSetKind, sportEventParticipantIds: readonly string[]): Promise<RowValuation[]> {
    if (sportEventParticipantIds.length === 0) return [];
    const rows = await this.prisma.sportEventSlotParticipantValuation.findMany({
      where: { sportEventSlotId, setKind, sportEventParticipantId: { in: [...sportEventParticipantIds] } },
      select: { id: true, sportEventParticipantId: true, price: true, tier: { select: { tierKey: true } } },
      relationLoadStrategy: 'join',
    });
    return rows.map(({ id, sportEventParticipantId, price, tier }) => ({ id, sportEventParticipantId, tierKey: tier?.tierKey ?? null, price: price === null ? null : Number(price) }));
  }

  async findPickValuesOfRows(sportEventSlotId: string, setKind: TierSetKind, sportEventParticipantIds: readonly string[]): Promise<PickedRowValue[]> {
    if (sportEventParticipantIds.length === 0) return [];
    const rows = await this.prisma.sportEventSlotParticipantValuation.findMany({
      where: { sportEventSlotId, setKind, sportEventParticipantId: { in: [...sportEventParticipantIds] } },
      select: { sportEventParticipantId: true, price: true, tier: { select: { tierNumber: true } } },
      relationLoadStrategy: 'join',
    });
    return rows.map(({ sportEventParticipantId, price, tier }) => ({ sportEventParticipantId, tierNumber: tier?.tierNumber ?? null, price: price === null ? null : Number(price) }));
  }

  async findIdsOfRows(sportEventSlotId: string, setKind: TierSetKind, sportEventParticipantIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (sportEventParticipantIds.length === 0) return new Map();
    const rows = await this.prisma.sportEventSlotParticipantValuation.findMany({
      where: { sportEventSlotId, setKind, sportEventParticipantId: { in: [...sportEventParticipantIds] } },
      select: { id: true, sportEventParticipantId: true },
    });
    return new Map(rows.map((row) => [row.sportEventParticipantId, row.id]));
  }

  async assignTiers(slot: ValuedSlot, placements: readonly HandTierPlacement[]): Promise<void> {
    // No source: a hand placement leaves the calculation's basis as it was (#3287).
    await this.prisma.$transaction((tx) => rewriteValuations(tx, placements.map((placement) => ({
      ...valuedRow(slot, placement.sportEventParticipantId),
      sportEventSlotTierId: placement.sportEventSlotTierId,
      tierOrderIndex: placement.tierOrderIndex,
    }))));
  }

  async assignSlotTiers(input: {
    slot: ValuedSlot;
    tierSettings: SlotTierSettings;
    assignments: readonly TierAssignment[];
    write: CalculatedFactsWrite;
  }): Promise<void> {
    await forgettingReads(ReadMemoKey.sportEvent, () => this.prisma.$transaction(async (tx) => {
      await rewriteValuations(tx, tierChanges(input.slot, input.assignments));
      await this.overrides.applySyncEffects(input.write.overrideEffects, input.write.at);
      await tx.sportEventSlot.update({
        where: { id: input.slot.id },
        data: { platformTierProfileId: input.tierSettings.platformTierProfileId, tierSize: input.tierSettings.tierSize, tierSpread: input.tierSettings.spread },
      });
    }));
  }

  async assignSlotPrices(input: {
    slot: ValuedSlot;
    pricing: SlotPricing;
    assignments: readonly PriceAssignment[];
    write: CalculatedFactsWrite;
  }): Promise<void> {
    const { pricing } = input;
    await forgettingReads(ReadMemoKey.sportEvent, () => this.prisma.$transaction(async (tx) => {
      await rewriteValuations(tx, input.assignments.map((assignment) => ({
        ...valuedRow(input.slot, assignment.sportEventParticipantId),
        price: assignment.price,
        priceAssignedSource: assignment.source,
      })));
      await this.overrides.applySyncEffects(input.write.overrideEffects, input.write.at);
      await tx.sportEventSlot.update({
        where: { id: input.slot.id },
        data: {
          platformPricingProfileId: pricing.platformPricingProfileId,
          salaryCap: pricing.salaryCap,
          pricingUnit: pricing.unit,
          topSharePercent: pricing.topSharePercent,
          floorSharePercent: pricing.floorSharePercent,
          steepness: pricing.steepness,
        },
      });
    }));
  }
}

function tierChanges(slot: ValuedSlot, assignments: readonly TierAssignment[]): ValuationChange[] {
  return assignments.map((assignment) => ({
    ...valuedRow(slot, assignment.sportEventParticipantId),
    sportEventSlotTierId: assignment.sportEventSlotTierId,
    tierOrderIndex: assignment.tierOrderIndex,
    tierAssignedSource: assignment.source,
  }));
}
