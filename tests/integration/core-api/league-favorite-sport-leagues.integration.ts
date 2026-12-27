/**
 * #2709 — a league's favorite sport leagues against the database: the commissioner's read lists
 * them in the platform's sport league order with the first one's sport, costs the same statements
 * for 2 favorites as for 20, and the commissioner notices read every league's favorites in one go.
 */
import { randomUUID } from 'crypto';
import { LeagueFavoriteSportLeaguesResponseSchema } from '@poolmaster/shared/dto';
import { PrismaLeagueFavoriteSportLeagueRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, eachCallAsWriteRoute, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { get, okBody, seedLeagueWithTeams } from '../list-route-seeds';
import { expectConstantQueries } from '../query-scaling';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { EventEmailDelivery, Sport } from '@poolmaster/shared/domain';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A league whose commissioner favors `count` new golf sport leagues of their own. */
async function seedFavorites(count: number) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(0);
  for (let index = 0; index < count; index += 1) {
    const sportLeague = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Favorite Tour ${randomUUID().slice(0, 8)}`, timeZone: 'UTC' });
    await prisma.leagueFavoriteSportLeague.create({ data: { leagueId: seeded.league.id, sportLeagueId: sportLeague.id } });
  }
  return seeded;
}

describe('League favorite sport leagues (#2709)', () => {
  it('lists a league\'s favorites by sport then name, the first one\'s sport its preferred sport', async () => {
    const prisma = getPrisma();
    const { commissioner, league } = await seedLeagueWithTeams(0);
    const golfB = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `B Golf ${randomUUID().slice(0, 8)}`, timeZone: 'UTC' });
    const golfA = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `A Golf ${randomUUID().slice(0, 8)}`, timeZone: 'UTC' });
    const football = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Z Football ${randomUUID().slice(0, 8)}`, timeZone: 'UTC' });
    await prisma.leagueFavoriteSportLeague.createMany({ data: [golfB, golfA, football].map((sportLeague) => ({ leagueId: league.id, sportLeagueId: sportLeague.id })) });
    const [footballOrder, golfOrder] = await Promise.all([Sport.FOOTBALL, Sport.GOLF].map(async (sport) => (await prisma.sport.findUniqueOrThrow({ where: { sport } })).displayOrder));
    const sportsInOrder = footballOrder < golfOrder ? [football.id, golfA.id, golfB.id] : [golfA.id, golfB.id, football.id];

    const read = okBody(await get(`/api/v1/leagues/${league.id}/favorite-sport-leagues`, commissioner), LeagueFavoriteSportLeaguesResponseSchema);

    expect(read.favoriteSportLeagueIds).toEqual(sportsInOrder);
    expect(read.preferredSport).toBe(sportsInOrder[0] === football.id ? Sport.FOOTBALL : Sport.GOLF);
    expect(read.preferredSportLeagueId).toBe(sportsInOrder[0]);
  });

  it('reads each league\'s favorites in one statement, leaving out a league that favors none', async () => {
    const favored = await seedFavorites(2);
    const plain = await seedLeagueWithTeams(0);

    const favorites = await eachCallAsWriteRoute(new PrismaLeagueFavoriteSportLeagueRepository(getAppPrisma()), ['saveEventEmailSettings']).findByLeagues([favored.league.id, plain.league.id]);

    expect(favorites.get(favored.league.id)?.size).toBe(2);
    expect(favorites.has(plain.league.id)).toBe(false);
  });

  it('answers no favorites for no leagues', async () => {
    const favorites = await eachCallAsWriteRoute(new PrismaLeagueFavoriteSportLeagueRepository(getAppPrisma()), ['saveEventEmailSettings']).findByLeagues([]);

    expect(favorites.size).toBe(0);
  });

  it('[leaves-others] PrismaLeagueFavoriteSportLeagueRepository.saveEventEmailSettings saves a league\'s favorites as the set given, keeping one still listed, dropping one left out and adding a new one, with the delivery saved alongside, leaving another league\'s favorite of the dropped one', async () => {
    const prisma = getPrisma();
    const { league } = await seedLeagueWithTeams(0);
    const { league: other } = await seedLeagueWithTeams(0);
    const [kept, dropped, added] = await Promise.all(['Kept', 'Dropped', 'Added'].map((name) =>
      insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `${name} Tour ${randomUUID().slice(0, 8)}`, timeZone: 'UTC' })));
    await prisma.leagueFavoriteSportLeague.createMany({ data: [kept, dropped].map((sportLeague) => ({ leagueId: league.id, sportLeagueId: sportLeague.id })) });
    await prisma.leagueFavoriteSportLeague.create({ data: { leagueId: other.id, sportLeagueId: dropped.id } });
    const repository = eachCallAsWriteRoute(new PrismaLeagueFavoriteSportLeagueRepository(getAppPrisma()), ['saveEventEmailSettings']);

    await repository.saveEventEmailSettings(league.id, { favoriteSportLeagueIds: [kept.id, added.id], eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });

    expect([...((await repository.findByLeagues([league.id])).get(league.id) ?? [])].sort()).toEqual([kept.id, added.id].sort());
    expect([...((await repository.findByLeagues([other.id])).get(other.id) ?? [])]).toEqual([dropped.id]);
    expect((await prisma.league.findUniqueOrThrow({ where: { id: league.id }, select: { eventEmailDelivery: true } })).eventEmailDelivery).toBe(EventEmailDelivery.WEEKLY_DIGEST);
  });

  it('GET a league\'s favorite sport leagues: the same statements for 2 favorites as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/favorite-sport-leagues',
      seed: seedFavorites,
      call: ({ commissioner, league }) => get(`/api/v1/leagues/${league.id}/favorite-sport-leagues`, commissioner),
      rowsShown: (response) => okBody(response, LeagueFavoriteSportLeaguesResponseSchema).favoriteSportLeagueIds.length,
    });
  });
});

describe('PrismaLeagueFavoriteSportLeagueRepository.findByLeague', () => {
  it('reads the league\'s favorites with each sport, leaving out another league\'s favorite', async () => {
    const prisma = getPrisma();
    const [{ league }, other] = await Promise.all([seedLeagueWithTeams(0), seedLeagueWithTeams(0)]);
    const [mine, theirs] = await Promise.all(['Mine', 'Theirs'].map((name) =>
      insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `${name} Tour ${randomUUID().slice(0, 8)}`, timeZone: 'UTC' })));
    await prisma.leagueFavoriteSportLeague.createMany({
      data: [{ leagueId: league.id, sportLeagueId: mine.id }, { leagueId: other.league.id, sportLeagueId: theirs.id }],
    });

    const favorites = await eachCallAsWriteRoute(new PrismaLeagueFavoriteSportLeagueRepository(getAppPrisma()), ['saveEventEmailSettings']).findByLeague(league.id);

    expect(favorites).toEqual([{ sportLeagueId: mine.id, sport: Sport.GOLF }]);
  });
});
