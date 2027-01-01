import { buildOwners } from '../../../packages/core-api/src/composition/owners';
import { LeagueMembershipCache } from '../../../packages/core-api/src/core/league-membership-cache';
import { asAppClient } from '../../support/prisma-double';
import { inUnitOfWorkOver, withUnitOfWork } from '../../support/unit-of-work';
import { TEST_TUNING } from '../../support/system-config';

// How the Season seed group names write is put together (10h.2f): cleared names in one delete,
// each named group upserted on its Season key, all in the caller's unit of work. The SQL itself, and the
// database's refusal of another competition's group, are pinned in
// bracket-seat-repository.integration.

const TARGET = { sportLeagueSeasonCompetitionId: 'season-competition', sportLeagueCompetitionId: 'competition' };

function fakePrisma() {
  const deleteMany = jest.fn((args: unknown) => ({ op: 'deleteMany', args }));
  const upsert = jest.fn((args: unknown) => ({ op: 'upsert', args }));
  const prisma = asAppClient(withUnitOfWork({ sportLeagueSeasonCompetitionSeedGroup: { deleteMany, upsert } }));
  return { prisma, deleteMany, upsert };
}

const seatsOver = (prisma: ReturnType<typeof asAppClient>) => buildOwners(prisma, { tuning: TEST_TUNING, leagueMembershipCache: new LeagueMembershipCache(0, () => new Date()) }).sportCatalog.bracketSeats;

describe('PrismaBracketSeatRepository.setSeasonSeedGroupNames', () => {
  it('clears every blanked name in one delete and upserts each named group on its Season key, in the caller\'s unit of work', async () => {
    const { prisma, deleteMany, upsert } = fakePrisma();

    await inUnitOfWorkOver(prisma, () => seatsOver(prisma).setSeasonSeedGroupNames(TARGET, [
      { seedGroupId: 'region-1', name: 'South' },
      { seedGroupId: 'region-2', name: null },
      { seedGroupId: 'region-3', name: null },
    ]));

    expect(deleteMany.mock.calls).toEqual([[{ where: { sportLeagueSeasonCompetitionId: 'season-competition', seedGroupId: { in: ['region-2', 'region-3'] } } }]]);
    expect(upsert.mock.calls).toEqual([[{
      where: { sportLeagueSeasonCompetitionId_seedGroupId: { sportLeagueSeasonCompetitionId: 'season-competition', seedGroupId: 'region-1' } },
      create: { sportLeagueSeasonCompetitionId: 'season-competition', sportLeagueCompetitionId: 'competition', seedGroupId: 'region-1', name: 'South' },
      update: { name: 'South' },
    }]]);
  });

  it('sends no delete when no name is cleared', async () => {
    const { prisma, deleteMany, upsert } = fakePrisma();

    await inUnitOfWorkOver(prisma, () => seatsOver(prisma).setSeasonSeedGroupNames(TARGET, [{ seedGroupId: 'region-1', name: 'East' }]));

    expect([deleteMany.mock.calls.length, upsert.mock.calls.length]).toEqual([0, 1]);
  });

  it('writes nothing for no names', async () => {
    const { prisma, deleteMany, upsert } = fakePrisma();

    await inUnitOfWorkOver(prisma, () => seatsOver(prisma).setSeasonSeedGroupNames(TARGET, []));

    expect([deleteMany.mock.calls.length, upsert.mock.calls.length]).toEqual([0, 0]);
  });
});
