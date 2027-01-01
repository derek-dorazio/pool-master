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
  RosterSizePrice,
  RowValuation,
  SeasonPoolRows,
  SlotPrice,
  SlotPriceAsk,
  SportEventSlotParticipantValuationRepository,
  TierAssignment,
  ValuationTierKey,
  ValuedSlot,
} from '@poolmaster/shared/db';
import { BUDGET_RULES_LIMITS, type CalculatedFactsWrite, type SlotTierSettings, type SportEventSlotParticipantValuation, type TierSetKind, type ValuationSource } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { forgettingReads, ReadMemoKey } from '../core/request-read-memo';
import { FIELD_SET } from './field-tier-set';
import { pricesForPicks, rewriteValuations, toValuation, valuedRow, type ValuationChange } from './slot-valuation-rows';

export class PrismaSportEventSlotParticipantValuationRepository implements SportEventSlotParticipantValuationRepository {
  constructor(
    private readonly prisma: ClientFor<'events'>,
    private readonly overrides: AdminOverrideSyncEffectWriter,
  ) {}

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

  async findSlotPrices(asks: readonly SlotPriceAsk[]): Promise<SlotPrice[]> {
    if (asks.length === 0) return [];
    return this.prisma.sportEventSlotParticipantPrice.findMany({
      where: { OR: asks.map(({ sportEventSlotId, rosterSize }) => ({ sportEventSlotId, rosterSize })) },
      select: { sportEventSlotId: true, rosterSize: true, sportEventParticipantId: true, price: true },
    });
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
        valuations: { where: FIELD_SET, select: { sportEventSlotTierId: true, prices: pricesForPicks(BUDGET_RULES_LIMITS.rosterSizeMin), sportEventParticipant: { select: { participantId: true } } } },
      },
      relationLoadStrategy: 'join',
    });
    return new Map(slots.map((slot) => [slot.id, {
      sportLeagueSeasonId: slot.sportEvent.sportLeagueSeasonId,
      rows: slot.valuations.map((valuation) => ({
        participantId: valuation.sportEventParticipant.participantId,
        tiered: valuation.sportEventSlotTierId !== null,
        priced: valuation.prices.length > 0,
      })),
    }] as const));
  }

  async findTierKeys(valuationIds: readonly string[]): Promise<ValuationTierKey[]> {
    if (valuationIds.length === 0) return [];
    const rows = await this.prisma.sportEventSlotParticipantValuation.findMany({
      where: { id: { in: [...valuationIds] } },
      select: { id: true, tier: { select: { tierKey: true } } },
      relationLoadStrategy: 'join',
    });
    return rows.map((row) => ({ id: row.id, tierKey: row.tier?.tierKey ?? null }));
  }

  async findOfRows(sportEventSlotId: string, setKind: TierSetKind, sportEventParticipantIds: readonly string[]): Promise<RowValuation[]> {
    if (sportEventParticipantIds.length === 0) return [];
    const rows = await this.prisma.sportEventSlotParticipantValuation.findMany({
      where: { sportEventSlotId, setKind, sportEventParticipantId: { in: [...sportEventParticipantIds] } },
      select: { id: true, sportEventParticipantId: true, tier: { select: { tierKey: true } } },
      relationLoadStrategy: 'join',
    });
    return rows.map(({ id, sportEventParticipantId, tier }) => ({ id, sportEventParticipantId, tierKey: tier?.tierKey ?? null }));
  }

  async findPickValuesOfRows(sportEventSlotId: string, setKind: TierSetKind, sportEventParticipantIds: readonly string[], rosterSize: number | null): Promise<PickedRowValue[]> {
    if (sportEventParticipantIds.length === 0) return [];
    const rows = await this.prisma.sportEventSlotParticipantValuation.findMany({
      where: { sportEventSlotId, setKind, sportEventParticipantId: { in: [...sportEventParticipantIds] } },
      select: { sportEventParticipantId: true, prices: pricesForPicks(rosterSize), tier: { select: { tierNumber: true } } },
      relationLoadStrategy: 'join',
    });
    return rows.map(({ sportEventParticipantId, prices, tier }) => ({ sportEventParticipantId, tierNumber: tier?.tierNumber ?? null, price: prices.at(0)?.price ?? null }));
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

  async replaceSlotPrices({ slot, salaryCap, source, prices }: {
    slot: ValuedSlot;
    salaryCap: number;
    source: ValuationSource;
    prices: readonly RosterSizePrice[];
  }): Promise<'MADE' | 'UNCHANGED'> {
    const rowIds = [...new Set(prices.map((price) => price.sportEventParticipantId))];
    const rowsInSlot = { sportEventSlotId: slot.id, sportEventParticipantId: { in: rowIds } };
    return forgettingReads(ReadMemoKey.sportEvent, () => this.prisma.$transaction(async (tx) => {
      const held = await tx.sportEventSlot.findUnique({
        where: { id: slot.id },
        select: { salaryCap: true, valuations: { where: { sportEventParticipantId: { in: rowIds } }, select: { sportEventParticipantId: true, priceAssignedSource: true, prices: { select: { rosterSize: true, price: true } } } } },
      });
      const valuations = held?.valuations ?? [];
      const heldPrices = new Map(valuations.flatMap((row) => row.prices.map((price) => [priceKey(row.sportEventParticipantId, price.rosterSize), price.price] as const)));
      if (held?.salaryCap === salaryCap
        && valuations.every((row) => row.priceAssignedSource === source)
        && heldPrices.size === prices.length
        && prices.every((price) => heldPrices.get(priceKey(price.sportEventParticipantId, price.rosterSize)) === price.price)) return 'UNCHANGED';
      const valued = new Set(valuations.map((row) => row.sportEventParticipantId));
      await tx.sportEventSlotParticipantValuation.createMany({ data: rowIds.filter((id) => !valued.has(id)).map((id) => valuedRow(slot, id)) });
      await tx.sportEventSlotParticipantValuation.updateMany({ where: rowsInSlot, data: { priceAssignedSource: source } });
      await tx.sportEventSlotParticipantPrice.deleteMany({ where: rowsInSlot });
      await tx.sportEventSlotParticipantPrice.createMany({ data: prices.map(({ sportEventParticipantId, rosterSize, price }) => ({ sportEventSlotId: slot.id, sportEventParticipantId, rosterSize, price })) });
      await tx.sportEventSlot.update({ where: { id: slot.id }, data: { salaryCap } });
      return 'MADE';
    }));
  }
}

/** A price's key among a slot's: its field row and the number of picks it is for. */
function priceKey(sportEventParticipantId: string, rosterSize: number): string {
  return `${sportEventParticipantId}:${rosterSize}`;
}

function tierChanges(slot: ValuedSlot, assignments: readonly TierAssignment[]): ValuationChange[] {
  return assignments.map((assignment) => ({
    ...valuedRow(slot, assignment.sportEventParticipantId),
    sportEventSlotTierId: assignment.sportEventSlotTierId,
    tierOrderIndex: assignment.tierOrderIndex,
    tierAssignedSource: assignment.source,
  }));
}
