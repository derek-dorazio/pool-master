import { randomUUID } from 'crypto';
import { ProviderCode, Sport } from '@poolmaster/shared/domain';
import { PrismaProviderSettingsRepository } from '../../../packages/core-api/src/adapters/prisma-provider-settings-repository';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

// The Provider and ProviderLeague port against real Postgres (#1997): the refusals the
// Providers page's edits answer with, from the database's own keys and constraints. No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const repository = () => new PrismaProviderSettingsRepository(getPrisma());

async function seededProvider() {
  return getPrisma().provider.findUniqueOrThrow({
    where: { code: ProviderCode.BALLDONTLIE },
    include: { leagues: { orderBy: { code: 'asc' } } },
  });
}

describe('PrismaProviderSettingsRepository', () => {
  it('answers NOT_FOUND for an update of a provider id no row has, and null when reading one', async () => {
    const missing = randomUUID();

    await expect(repository().update(missing, { connection: { requestsPerMinute: 10 } })).resolves.toBe('NOT_FOUND');
    await expect(repository().findById(missing)).resolves.toBeNull();
  });

  it('passes on a refusal it does not own unchanged, such as a rate the CHECK constraint refuses', async () => {
    const provider = await seededProvider();

    await expect(repository().update(provider.id, { connection: { requestsPerMinute: 0 } })).rejects.toThrow();
    await expect(seededProvider()).resolves.toMatchObject({ requestsPerMinute: provider.requestsPerMinute });
  });

  it('changes no league and answers null for a league under another provider id, or a league id no row has', async () => {
    const provider = await seededProvider();
    const [league] = provider.leagues;

    await expect(repository().updateLeague(randomUUID(), league.id, { typicalGameMinutes: league.typicalGameMinutes + 1 })).resolves.toBeNull();
    await expect(repository().updateLeague(provider.id, randomUUID(), { typicalGameMinutes: 30 })).resolves.toBeNull();
    const after = await getPrisma().providerLeague.findUniqueOrThrow({ where: { id: league.id } });
    expect(after.typicalGameMinutes).toBe(league.typicalGameMinutes);
  });

  it('seeds every league a 48-hour stat correction window (#2666), saves a new one, and refuses one outside 1 to 720 hours at the database', async () => {
    const provider = await seededProvider();
    const [league] = provider.leagues;
    expect(provider.leagues.map((each) => each.statCorrectionHours)).toEqual(provider.leagues.map(() => 48));

    await expect(repository().updateLeague(provider.id, league.id, { statCorrectionHours: 72 })).resolves.toMatchObject({ id: league.id, statCorrectionHours: 72 });
    await expect(repository().updateLeague(provider.id, league.id, { statCorrectionHours: 721 })).rejects.toThrow();

    await repository().updateLeague(provider.id, league.id, { statCorrectionHours: league.statCorrectionHours });
  });

  it('[leaves-others] PrismaProviderSettingsRepository.updateLeague changes the league named, leaving the provider\'s other leagues', async () => {
    const provider = await seededProvider();
    const [league, ...others] = provider.leagues;

    await repository().updateLeague(provider.id, league.id, { typicalGameMinutes: league.typicalGameMinutes + 1 });

    try {
      expect(others.length).toBeGreaterThan(0);
      expect(await getPrisma().providerLeague.findMany({ where: { id: { in: others.map((each) => each.id) } }, orderBy: { code: 'asc' } })).toEqual(others);
    } finally {
      await repository().updateLeague(provider.id, league.id, { typicalGameMinutes: league.typicalGameMinutes });
    }
  });

  it('createLeague adds an enabled league that sends no webhook events to the provider, answers CODE_TAKEN for a code the provider already has, and adds none then', async () => {
    const provider = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER } });
    const code = `repo-${randomUUID().slice(0, 12)}`;
    const league = { code, name: 'Repository League', sport: Sport.GOLF, quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 };

    try {
      const added = await repository().createLeague(provider.id, league);
      const again = await repository().createLeague(provider.id, { ...league, name: 'Second' });

      expect(added).toMatchObject({ ...league, isEnabled: true, webhookEventSet: 'NONE' });
      expect(again).toBe('CODE_TAKEN');
      expect(await getPrisma().providerLeague.findMany({ where: { providerId: provider.id, code }, select: { name: true } })).toEqual([{ name: 'Repository League' }]);
      expect((await repository().findById(provider.id))?.leagues.map((each) => each.code)).toContain(code);
    } finally {
      await getPrisma().providerLeague.deleteMany({ where: { providerId: provider.id, code } });
    }
  });
});
