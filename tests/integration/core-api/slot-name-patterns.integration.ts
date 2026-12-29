import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ProviderCode, Sport } from '@poolmaster/shared/domain';
import { cleanupTestData, eachCallAsWriteRoute, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo, syncSeasonsTo } from '../../support/league-sync';
import { nameSlotDefinitionFor } from '../../support/sync-slots';
import { sportRowKeys } from '../../support/sport-rows';
import { expectSameStatementCount } from '../query-scaling';
import { sportPlay } from '../../support/sport-play';

// The slots "link to existing" offers a tournament name finding, and the pattern it adds (#2011),
// against real Postgres: only the league's selected mapping, only for the finding's Provider.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

async function golfLeague() {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
  return prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Pattern Tour ${randomUUID().slice(0, 8)}` }, select: { id: true } });
}

const patterns = () => eachCallAsWriteRoute(integrationAdapters().providerDefinitionMappings, ['addSlotNamePattern']);
const definitions = () => integrationAdapters().slotDefinitions;
const balldontlie = async () => (await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } })).id;

describe('the slots a tournament name can be linked to (#2011)', () => {
  it('PrismaSlotDefinitionReader.findEventsMappingAt answers the mapping the league\'s events sync reads at the provider, and null for a league with none, another Provider or no such league', async () => {
    const unsynced = await golfLeague();
    const synced = await golfLeague();
    const sportLeagueProviderMappingId = await syncLeagueTo(getPrisma(), synced.id, 'pga');
    const providerId = await balldontlie();

    expect(await definitions().findEventsMappingAt(synced.id, providerId)).toBe(sportLeagueProviderMappingId);
    expect(await definitions().findEventsMappingAt(unsynced.id, providerId)).toBeNull();
    expect(await definitions().findEventsMappingAt(synced.id, randomUUID())).toBeNull();
    expect(await definitions().findEventsMappingAt(randomUUID(), providerId)).toBeNull();
  });

  it('PrismaProviderDefinitionMappingRepository.findSlotNamePatterns answers every pattern of the mapping in order with its slot, leaving out another league\'s, and PrismaSlotDefinitionReader.findNames what each slot is called, once', async () => {
    const prisma = getPrisma();
    const [league, other] = [await golfLeague(), await golfLeague()];
    const sportLeagueProviderMappingId = await syncLeagueTo(prisma, league.id, 'pga');
    const otherMappingId = await syncLeagueTo(prisma, other.id, 'pga');
    const [seasonId] = await syncSeasonsTo(prisma, league.id, sportLeagueProviderMappingId, [2027]);
    const memorial = await nameSlotDefinitionFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId, pattern: 'the memorial tournament', seasonIds: [seasonId], covered: false });
    await nameSlotDefinitionFor(prisma, { sportLeagueId: other.id, sportLeagueProviderMappingId: otherMappingId, pattern: 'the other open', seasonIds: [], covered: false });
    expect(await patterns().addSlotNamePattern({ sportLeagueId: league.id, sportLeagueProviderMappingId, slotDefinitionId: memorial, pattern: 'memorial tournament' })).toBe('ADDED');

    expect(await patterns().findSlotNamePatterns(sportLeagueProviderMappingId)).toEqual([
      { slotDefinitionId: memorial, pattern: 'memorial tournament' },
      { slotDefinitionId: memorial, pattern: 'the memorial tournament' },
    ]);
    expect(await definitions().findNames([memorial, memorial, randomUUID()])).toEqual([expect.objectContaining({ slotDefinitionId: memorial, slotKind: 'TOURNAMENT', weekNumber: null })]);
    expect(await definitions().findNames([])).toEqual([]);
  });

  it('PrismaSlotDefinitionReader.findNames names the slots in the same statements for 2 slots as for 20', async () => {
    await expectSameStatementCount({
      seed: async (slots) => {
        const league = await golfLeague();
        const sportLeagueProviderMappingId = await syncLeagueTo(getPrisma(), league.id, 'pga');
        const ids = [];
        for (let index = 0; index < slots; index += 1) ids.push(await nameSlotDefinitionFor(getPrisma(), { sportLeagueId: league.id, sportLeagueProviderMappingId, pattern: `open ${String(index)}`, seasonIds: [], covered: false }));
        return ids;
      },
      call: (ids) => definitions().findNames(ids),
      rowsShown: (names) => names.length,
    });
  });

  it('PrismaProviderDefinitionMappingRepository.addSlotNamePattern answers TAKEN for a pattern another slot holds, and throws for a slot that does not exist', async () => {
    const prisma = getPrisma();
    const league = await golfLeague();
    const sportLeagueProviderMappingId = await syncLeagueTo(prisma, league.id, 'pga');
    const memorial = await nameSlotDefinitionFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId, pattern: 'the memorial tournament', seasonIds: [], covered: false });
    const open = await nameSlotDefinitionFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId, pattern: 'u.s. open', seasonIds: [], covered: false });

    expect(await patterns().addSlotNamePattern({ sportLeagueId: league.id, sportLeagueProviderMappingId, slotDefinitionId: open, pattern: 'the memorial tournament' })).toBe('TAKEN');
    await expect(patterns().addSlotNamePattern({ sportLeagueId: league.id, sportLeagueProviderMappingId, slotDefinitionId: randomUUID(), pattern: 'the new open' })).rejects.toThrow();
    expect(await prisma.sportLeagueCompetitionSlotProviderMapping.count({ where: { sportLeagueCompetitionSlotId: { in: [memorial, open] } } })).toBe(2);
  });
});
