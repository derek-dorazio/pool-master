/**
 * Three columns that hold a user's id are real foreign keys to the user (#2359), as the plan
 * change tables beside them are: deleting the user nulls the column, and an id no user has is
 * refused on write.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { cleanupTestData, createTestUser, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

const made = { configKeys: new Set<string>(), leagueIds: new Set<string>() };

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  const prisma = getPrisma();
  await prisma.platformRuntimeConfigHistory.deleteMany({ where: { configKey: { in: [...made.configKeys] } } });
  await prisma.platformRuntimeConfig.deleteMany({ where: { configKey: { in: [...made.configKeys] } } });
  await prisma.squadOwnerInvitation.deleteMany({ where: { leagueId: { in: [...made.leagueIds] } } });
  await prisma.squad.deleteMany({ where: { leagueId: { in: [...made.leagueIds] } } });
  await prisma.league.deleteMany({ where: { id: { in: [...made.leagueIds] } } });
  await cleanupTestData();
  await teardownIntegrationTests();
});

function configKey(): string {
  const key = `test_fk_${randomUUID().slice(0, 8)}`;
  made.configKeys.add(key);
  return key;
}

/** A user nothing else points at, so deleting them touches only the column under test. */
async function loneUser(): Promise<string> {
  return (await createTestUser({ displayName: 'Foreign Key User' })).user.id;
}

async function invitation(replacementForUserId: string | null) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const inviter = await createTestUser({ displayName: `Inviter ${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `UFK${suffix}`, name: `Foreign keys ${suffix}` } });
  made.leagueIds.add(league.id);
  const squad = await prisma.squad.create({ data: { leagueId: league.id, createdBy: inviter.user.id, name: 'Replacing Team', iconKey: 'CAPTAIN_SMILE_OCEAN' } });
  return prisma.squadOwnerInvitation.create({
    data: { leagueId: league.id, squadId: squad.id, email: `owner-${suffix.toLowerCase()}@integration.test`, inviteCode: `UFK-${randomUUID()}`, invitedBy: inviter.user.id, replacementForUserId },
  });
}

describe('user-id columns are foreign keys to the user', () => {
  it('nulls a runtime setting\'s last saver when that user is deleted, keeping the setting', async () => {
    const prisma = getPrisma();
    const userId = await loneUser();
    const config = await prisma.platformRuntimeConfig.create({ data: { configKey: configKey(), configJson: { on: true }, updatedById: userId } });

    await prisma.user.delete({ where: { id: userId } });

    await expect(prisma.platformRuntimeConfig.findUniqueOrThrow({ where: { id: config.id } })).resolves.toMatchObject({ updatedById: null, configJson: { on: true } });
  });

  it('nulls a runtime setting history row\'s saver when that user is deleted, keeping the row', async () => {
    const prisma = getPrisma();
    const userId = await loneUser();
    const change = await prisma.platformRuntimeConfigHistory.create({ data: { configKey: configKey(), newJson: { on: false }, changedById: userId } });

    await prisma.user.delete({ where: { id: userId } });

    await expect(prisma.platformRuntimeConfigHistory.findUniqueOrThrow({ where: { id: change.id } })).resolves.toMatchObject({ changedById: null, newJson: { on: false } });
  });

  it('nulls the owner an invitation replaces when that user is deleted, keeping the invitation', async () => {
    const prisma = getPrisma();
    const userId = await loneUser();
    const invite = await invitation(userId);

    await prisma.user.delete({ where: { id: userId } });

    await expect(prisma.squadOwnerInvitation.findUniqueOrThrow({ where: { id: invite.id } })).resolves.toMatchObject({ replacementForUserId: null, status: 'PENDING' });
  });

  it('refuses a write naming a user id no user has, in each of the three columns', async () => {
    const prisma = getPrisma();
    const nobody = randomUUID();
    const invite = await invitation(null);

    await expect(prisma.platformRuntimeConfig.create({ data: { configKey: configKey(), configJson: {}, updatedById: nobody } })).rejects.toThrow(/Foreign key constraint/);
    await expect(prisma.platformRuntimeConfigHistory.create({ data: { configKey: configKey(), newJson: {}, changedById: nobody } })).rejects.toThrow(/Foreign key constraint/);
    await expect(prisma.squadOwnerInvitation.update({ where: { id: invite.id }, data: { replacementForUserId: nobody } })).rejects.toThrow(/Foreign key constraint/);
  });
});
