import { PrismaSportEventSlotTierRepository } from '../../../packages/core-api/src/adapters/prisma-sport-event-slot-tier-repository';
import { runWithReadMemo } from '../../../packages/core-api/src/core/request-read-memo';
import { TierSetKind } from '@poolmaster/shared/domain';
import { asAppClient, asOwnerClient } from '../../support/prisma-double';
import { inUnitOfWorkOver, withUnitOfWork } from '../../support/unit-of-work';

// The slot tier repository's request-scoped reads (#2107): a contest's rules check and its reply
// ask for the same slots' tiers, so the read is made once per request and a tier write forgets it;
// the tier sizes come from one grouped count by slot and tier. The SQL itself is pinned in
// sport-event-repositories.integration.

const AT = new Date('2026-11-30T12:00:00.000Z');

function tierRow(id: string, sportEventSlotId: string, tierNumber: number) {
  return { id, sportEventSlotId, tierKey: `tier-${String(tierNumber)}`, tierNumber, createdAt: AT, updatedAt: AT };
}

function fakePrisma() {
  const findMany = jest.fn(({ where }: { where: { sportEventSlotId: { in: string[] }; setKind?: string } }) => Promise.resolve([
    tierRow('t1', 'slot-a', 1),
    tierRow('t2', 'slot-a', 2),
    tierRow('t3', 'slot-b', 1),
  ].filter((row) => where.sportEventSlotId.in.includes(row.sportEventSlotId))));
  const createMany = jest.fn(() => Promise.resolve({ count: 1 }));
  const groupBy = jest.fn(() => Promise.resolve([
    { sportEventSlotId: 'slot-a', setKind: 'FIELD', sportEventSlotTierId: 't1', _count: { _all: 4 } },
    { sportEventSlotId: 'slot-a', setKind: 'FIELD', sportEventSlotTierId: null, _count: { _all: 2 } },
  ]));
  const prisma = asAppClient(withUnitOfWork({
    sportEventSlotTier: { findMany, createMany },
    sportEventSlotParticipantValuation: { groupBy },
  }));
  return { prisma, findMany, createMany, groupBy };
}

describe('PrismaSportEventSlotTierRepository — request-scoped tier reads', () => {
  it('reads a slot\'s tiers once per request, loading only the slots not yet read, and answers each slot\'s tiers in order', async () => {
    const { prisma, findMany } = fakePrisma();
    const repository = new PrismaSportEventSlotTierRepository(asOwnerClient<'events'>(prisma));

    const [first, second] = await runWithReadMemo(async () => [
      await repository.findBySlots(['slot-a'], TierSetKind.FIELD),
      await repository.findBySlots(['slot-a', 'slot-b'], TierSetKind.FIELD),
    ]);

    expect(first.map((tier) => tier.id)).toEqual(['t1', 't2']);
    expect(second.map((tier) => tier.id)).toEqual(['t1', 't2', 't3']);
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(findMany.mock.calls[1]?.[0]).toMatchObject({ where: { sportEventSlotId: { in: ['slot-b'] } } });
  });

  it('remembers a slot\'s team tiers and its player tiers apart, reading each kind by its own set, and forgets both on a tier write', async () => {
    const { prisma, findMany } = fakePrisma();
    const repository = new PrismaSportEventSlotTierRepository(asOwnerClient<'events'>(prisma));

    await runWithReadMemo(async () => {
      await repository.findBySlots(['slot-a'], TierSetKind.FIELD);
      await repository.findBySlots(['slot-a'], TierSetKind.PLAYER);
      await repository.findBySlots(['slot-a'], TierSetKind.PLAYER);
      await inUnitOfWorkOver(prisma, () => repository.createMany([{ sportEventSlotId: 'slot-a', tierKey: 'tier-3', tierNumber: 3 }]));
      await repository.findBySlots(['slot-a'], TierSetKind.PLAYER);
    });

    expect(findMany.mock.calls.map(([query]) => query.where.setKind)).toEqual([TierSetKind.FIELD, TierSetKind.PLAYER, TierSetKind.PLAYER]);
  });

  it('reads the tiers again after a tier write in the same request, so a request never answers tiers it changed', async () => {
    const { prisma, findMany } = fakePrisma();
    const repository = new PrismaSportEventSlotTierRepository(asOwnerClient<'events'>(prisma));

    await runWithReadMemo(async () => {
      await repository.findBySlots(['slot-a'], TierSetKind.FIELD);
      await inUnitOfWorkOver(prisma, () => repository.createMany([{ sportEventSlotId: 'slot-a', tierKey: 'tier-3', tierNumber: 3 }]));
      await repository.findBySlots(['slot-a'], TierSetKind.FIELD);
    });

    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it('reads nothing for no slots, and writes nothing for no tiers', async () => {
    const { prisma, findMany, createMany, groupBy } = fakePrisma();
    const repository = new PrismaSportEventSlotTierRepository(asOwnerClient<'events'>(prisma));

    await expect(repository.findBySlots([], TierSetKind.FIELD)).resolves.toEqual([]);
    await expect(repository.countValuations([], [TierSetKind.FIELD])).resolves.toEqual([]);
    await inUnitOfWorkOver(prisma, () => repository.createMany([]));

    expect([findMany, createMany, groupBy].map((call) => call.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('counts each tier\'s placed field rows with its slot, leaving out rows placed in no tier', async () => {
    const { prisma } = fakePrisma();
    const repository = new PrismaSportEventSlotTierRepository(asOwnerClient<'events'>(prisma));

    await expect(repository.countValuations(['slot-a'], [TierSetKind.FIELD])).resolves.toEqual([
      { sportEventSlotId: 'slot-a', setKind: TierSetKind.FIELD, sportEventSlotTierId: 't1', count: 4 },
    ]);
  });
});
