import type { PrismaClient } from '@prisma/client';
import { PrismaBracketSeatRepository } from '../../../packages/core-api/src/adapters/prisma-bracket-seat-repository';

// How the Season seed group names write is put together (10h.2f): cleared names in one delete,
// each named group upserted on its Season key, all in one transaction. The SQL itself, and the
// database's refusal of another competition's group, are pinned in
// bracket-seat-repository.integration.

const TARGET = { sportLeagueSeasonCompetitionId: 'season-competition', sportLeagueCompetitionId: 'competition' };

function fakePrisma() {
  const deleteMany = jest.fn((args: unknown) => ({ op: 'deleteMany', args }));
  const upsert = jest.fn((args: unknown) => ({ op: 'upsert', args }));
  const $transaction = jest.fn((operations: unknown[]) => Promise.resolve(operations));
  const prisma = { $transaction, sportLeagueSeasonCompetitionSeedGroup: { deleteMany, upsert } } as unknown as PrismaClient;
  return { prisma, deleteMany, upsert, $transaction };
}

describe('PrismaBracketSeatRepository.setSeasonSeedGroupNames', () => {
  it('clears every blanked name in one delete and upserts each named group on its Season key, in one transaction', async () => {
    const { prisma, deleteMany, upsert, $transaction } = fakePrisma();

    await new PrismaBracketSeatRepository(prisma).setSeasonSeedGroupNames(TARGET, [
      { seedGroupId: 'region-1', name: 'South' },
      { seedGroupId: 'region-2', name: null },
      { seedGroupId: 'region-3', name: null },
    ]);

    expect(deleteMany.mock.calls).toEqual([[{ where: { sportLeagueSeasonCompetitionId: 'season-competition', seedGroupId: { in: ['region-2', 'region-3'] } } }]]);
    expect(upsert.mock.calls).toEqual([[{
      where: { sportLeagueSeasonCompetitionId_seedGroupId: { sportLeagueSeasonCompetitionId: 'season-competition', seedGroupId: 'region-1' } },
      create: { sportLeagueSeasonCompetitionId: 'season-competition', sportLeagueCompetitionId: 'competition', seedGroupId: 'region-1', name: 'South' },
      update: { name: 'South' },
    }]]);
    expect($transaction).toHaveBeenCalledTimes(1);
    expect(($transaction.mock.calls[0]?.[0] ?? []).length).toBe(2);
  });

  it('sends no delete when no name is cleared', async () => {
    const { prisma, deleteMany, upsert } = fakePrisma();

    await new PrismaBracketSeatRepository(prisma).setSeasonSeedGroupNames(TARGET, [{ seedGroupId: 'region-1', name: 'East' }]);

    expect([deleteMany.mock.calls.length, upsert.mock.calls.length]).toEqual([0, 1]);
  });

  it('writes nothing, not even a transaction, for no names', async () => {
    const { prisma, $transaction } = fakePrisma();

    await new PrismaBracketSeatRepository(prisma).setSeasonSeedGroupNames(TARGET, []);

    expect($transaction).not.toHaveBeenCalled();
  });
});
