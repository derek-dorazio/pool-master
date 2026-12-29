/**
 * A slot's player (PLAYER) tier set (#2030): the one reader and writer of the player tiers and the
 * player rows' valuations in them. Every other tier and valuation read is of the team (FIELD) set.
 */
import { Prisma } from '@prisma/client';
import type { BackgroundJobRepository, PlayerSetPlacement, PlayerSetRow, PlayerTierSetRepository, SportEventSlotTierDefinition, ValuedSlot } from '@poolmaster/shared/db';
import { IN_FIELD_STATUS, TierSetKind, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { forgettingReads, ReadMemoKey } from '../core/request-read-memo';
import { mayFailOnConstraint } from '../core/unit-of-work';
import type { ClientFor } from '../composition/model-owners';

const PLAYER_SET = { setKind: TierSetKind.PLAYER } as const;

export class PrismaPlayerTierSetRepository implements PlayerTierSetRepository {
  constructor(
    private readonly prisma: ClientFor<'events'>,
    private readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>,
  ) {}

  async findBuiltSlotIds(sportEventSlotIds: readonly string[]): Promise<Set<string>> {
    if (sportEventSlotIds.length === 0) return new Set();
    const rows = await this.prisma.sportEventSlotTier.findMany({
      where: { sportEventSlotId: { in: [...sportEventSlotIds] }, ...PLAYER_SET },
      distinct: ['sportEventSlotId'],
      select: { sportEventSlotId: true },
    });
    return new Set(rows.map((row) => row.sportEventSlotId));
  }

  async findActivePlayerRows(sportEventId: string): Promise<PlayerSetRow[]> {
    const rows = await this.prisma.sportEventParticipant.findMany({
      where: { sportEventId, status: IN_FIELD_STATUS, teamSportEventParticipantId: { not: null } },
      select: { id: true, participantId: true, teamSportEventParticipantId: true },
    });
    return rows.flatMap((row) => (row.teamSportEventParticipantId === null
      ? []
      : [{ sportEventParticipantId: row.id, participantId: row.participantId, teamSportEventParticipantId: row.teamSportEventParticipantId }]));
  }

  async writeSet(input: { slot: ValuedSlot; tiers: readonly SportEventSlotTierDefinition[]; placements: readonly PlayerSetPlacement[]; jobs: readonly BackgroundJobRequest[] }): Promise<boolean> {
    const { slot } = input;
    try {
      await mayFailOnConstraint(() => forgettingReads(ReadMemoKey.sportEventSlotTiers, () => this.prisma.$transaction(async (tx) => {
        // The tiers' unique keys hold a second writer of the same set off: its insert fails here.
        await tx.sportEventSlotTier.createMany({
          data: input.tiers.map((tier) => ({ sportEventSlotId: slot.id, ...PLAYER_SET, tierKey: tier.tierKey, tierNumber: tier.tierNumber })),
        });
        const written = await tx.sportEventSlotTier.findMany({ where: { sportEventSlotId: slot.id, ...PLAYER_SET }, select: { id: true, tierNumber: true } });
        const tierIdByNumber = new Map(written.map((tier) => [tier.tierNumber, tier.id]));
        await tx.sportEventSlotParticipantValuation.createMany({
          data: input.placements.map((placement) => ({
            sportEventId: slot.sportEventId,
            sportEventSlotId: slot.id,
            sportEventParticipantId: placement.sportEventParticipantId,
            ...PLAYER_SET,
            sportEventSlotTierId: placement.tierNumber === null ? null : tierIdByNumber.get(placement.tierNumber) ?? null,
            tierOrderIndex: placement.tierOrderIndex,
            tierAssignedSource: placement.source,
          })),
        });
        await this.jobQueue.enqueueAll(input.jobs);
      })));
      return true;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false;
      throw error;
    }
  }
}
