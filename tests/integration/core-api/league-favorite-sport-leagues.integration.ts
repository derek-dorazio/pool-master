/**
 * #2709 — a league's favorite sport leagues against the database: the commissioner's read lists
 * them in the platform's sport league order, costs the same statements
 * for 2 favorites as for 20, and the commissioner notices read every league's favorites in one go.
 */
import { randomUUID } from 'crypto';
import { LeagueEventEmailSettingsResponseSchema, LeagueSettingsResponseSchema } from '@poolmaster/shared/dto';
import { cleanupTestData, createTestUser, eachCallAsWriteRoute, getApp, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { get, okBody, seedLeagueWithTeams } from '../list-route-seeds';
import { expectConstantQueries } from '../query-scaling';
import { recordStatements } from '../statement-log';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { EventEmailDelivery, LeagueMembershipStatus, LeagueRole, Sport } from '@poolmaster/shared/domain';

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

/** A league with `count` favorites and `count` commissioners, the one who reads included. */
async function seedSettings(count: number) {
  const prisma = getPrisma();
  const seeded = await seedFavorites(count);
  for (let index = 1; index < count; index += 1) {
    const { user } = await createTestUser({ displayName: `Co Commissioner ${randomUUID().slice(0, 8)}` });
    await prisma.leagueMembership.create({ data: { leagueId: seeded.league.id, userId: user.id, role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE } });
  }
  return seeded;
}

describe('League favorite sport leagues (#2709)', () => {
  it('lists a league\'s favorites in the order of the choices: by sport, then the sport league\'s own place, then name', async () => {
    const prisma = getPrisma();
    const { commissioner, league } = await seedLeagueWithTeams(0);
    const golfB = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `B Golf ${randomUUID().slice(0, 8)}`, timeZone: 'UTC' });
    const golfA = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `A Golf ${randomUUID().slice(0, 8)}`, timeZone: 'UTC' });
    // Two with a place of their own, against their names, come before the unplaced ones of their sport.
    const placedZ = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Z Golf ${randomUUID().slice(0, 8)}`, timeZone: 'UTC' });
    const placedY = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Y Golf ${randomUUID().slice(0, 8)}`, timeZone: 'UTC' });
    await prisma.sportLeague.update({ where: { id: placedZ.id }, data: { displayOrder: 901 } });
    await prisma.sportLeague.update({ where: { id: placedY.id }, data: { displayOrder: 902 } });
    const football = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Z Football ${randomUUID().slice(0, 8)}`, timeZone: 'UTC' });
    await prisma.leagueFavoriteSportLeague.createMany({ data: [golfB, golfA, placedY, placedZ, football].map((sportLeague) => ({ leagueId: league.id, sportLeagueId: sportLeague.id })) });
    const [footballOrder, golfOrder] = await Promise.all([Sport.FOOTBALL, Sport.GOLF].map(async (sport) => (await prisma.sport.findUniqueOrThrow({ where: { sport } })).displayOrder));
    const golfInOrder = [placedZ.id, placedY.id, golfA.id, golfB.id];
    const sportsInOrder = footballOrder < golfOrder ? [football.id, ...golfInOrder] : [...golfInOrder, football.id];

    const read = okBody(await get(`/api/v1/leagues/${league.id}/settings`, commissioner), LeagueSettingsResponseSchema);

    expect(read.favoriteSportLeagueIds).toEqual(sportsInOrder);
    expect(read.choosableSportLeagues.map(({ id }) => id).filter((id) => sportsInOrder.includes(id))).toEqual(sportsInOrder);
  });

  it('offers only the sport leagues that are on, by sport then name, and a save keeps a favorite whose sport league is off without answering it: with no other, the league favors none, and it is back once the sport league is on', async () => {
    const prisma = getPrisma();
    const { commissioner, league } = await seedLeagueWithTeams(0);
    const [off, zulu, alpha] = await Promise.all(['Off', 'Zulu', 'Alpha'].map((name) =>
      insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `${name} Tour ${randomUUID().slice(0, 8)}`, timeZone: 'UTC' })));
    await prisma.sportLeague.update({ where: { id: off.id }, data: { isActive: false } });
    await prisma.leagueFavoriteSportLeague.createMany({ data: [off, zulu].map((sportLeague) => ({ leagueId: league.id, sportLeagueId: sportLeague.id })) });
    const settings = async () => okBody(await get(`/api/v1/leagues/${league.id}/settings`, commissioner), LeagueSettingsResponseSchema);
    const favoritesForEmails = async () => (await eachCallAsWriteRoute(integrationAdapters().leagueFavoriteSportLeagues, ['saveEventEmailSettings']).findByLeagues([league.id])).get(league.id);

    const before = await settings();
    expect(before.choosableSportLeagues.filter(({ id }) => [off.id, zulu.id, alpha.id].includes(id))).toEqual([{ id: alpha.id, name: alpha.name }, { id: zulu.id, name: zulu.name }]);
    expect(before.favoriteSportLeagueIds).toEqual([zulu.id]);

    const saved = await getApp().inject({
      method: 'PUT',
      url: `/api/v1/leagues/${league.id}/event-email-settings`,
      headers: commissioner.headers,
      payload: { favoriteSportLeagueIds: [], eventEmailDelivery: EventEmailDelivery.PER_EVENT },
    });
    expect(okBody(saved, LeagueEventEmailSettingsResponseSchema).favoriteSportLeagueIds).toEqual([]);
    expect(await favoritesForEmails()).toBeUndefined();

    await prisma.sportLeague.update({ where: { id: off.id }, data: { isActive: true } });
    expect((await settings()).favoriteSportLeagueIds).toEqual([off.id]);
    expect(await favoritesForEmails()).toEqual(new Set([off.id]));
  });

  it('reads each league\'s favorites in one statement, leaving out a league that favors none', async () => {
    const favored = await seedFavorites(2);
    const plain = await seedLeagueWithTeams(0);

    const favorites = await eachCallAsWriteRoute(integrationAdapters().leagueFavoriteSportLeagues, ['saveEventEmailSettings']).findByLeagues([favored.league.id, plain.league.id]);

    expect(favorites.get(favored.league.id)?.size).toBe(2);
    expect(favorites.has(plain.league.id)).toBe(false);
  });

  it('answers no favorites for no leagues', async () => {
    const favorites = await eachCallAsWriteRoute(integrationAdapters().leagueFavoriteSportLeagues, ['saveEventEmailSettings']).findByLeagues([]);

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
    const repository = eachCallAsWriteRoute(integrationAdapters().leagueFavoriteSportLeagues, ['saveEventEmailSettings']);

    await repository.saveEventEmailSettings(league.id, { favoriteSportLeagueIds: [kept.id, added.id], eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });

    expect([...((await repository.findByLeagues([league.id])).get(league.id) ?? [])].sort()).toEqual([kept.id, added.id].sort());
    expect([...((await repository.findByLeagues([other.id])).get(other.id) ?? [])]).toEqual([dropped.id]);
    expect((await prisma.league.findUniqueOrThrow({ where: { id: league.id }, select: { eventEmailDelivery: true } })).eventEmailDelivery).toBe(EventEmailDelivery.WEEKLY_DIGEST);
  });

  it('GET the League settings: five statements beyond the access check, the same for 2 commissioners and 2 favorites as for 20 of each', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/settings',
      seed: seedSettings,
      call: ({ commissioner, league }) => get(`/api/v1/leagues/${league.id}/settings`, commissioner),
      rowsShown: (response) => okBody(response, LeagueSettingsResponseSchema).commissioners.length,
    });

    const { commissioner, league } = await seedSettings(2);
    const { statements } = await recordStatements(() => get(`/api/v1/leagues/${league.id}/settings`, commissioner));
    // The access check, the league, the commissioners' seats, their accounts, the favorites and the sport leagues to choose from.
    expect(statements).toHaveLength(6);
  });
});

describe('PrismaLeagueFavoriteSportLeagueRepository.findByLeague', () => {
  it('reads the ids of the league\'s favorite sport leagues, leaving out another league\'s favorite', async () => {
    const prisma = getPrisma();
    const [{ league }, other] = await Promise.all([seedLeagueWithTeams(0), seedLeagueWithTeams(0)]);
    const [mine, theirs] = await Promise.all(['Mine', 'Theirs'].map((name) =>
      insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `${name} Tour ${randomUUID().slice(0, 8)}`, timeZone: 'UTC' })));
    await prisma.leagueFavoriteSportLeague.createMany({
      data: [{ leagueId: league.id, sportLeagueId: mine.id }, { leagueId: other.league.id, sportLeagueId: theirs.id }],
    });

    const favorites = await eachCallAsWriteRoute(integrationAdapters().leagueFavoriteSportLeagues, ['saveEventEmailSettings']).findByLeague(league.id);

    expect(favorites).toEqual([mine.id]);
  });
});
