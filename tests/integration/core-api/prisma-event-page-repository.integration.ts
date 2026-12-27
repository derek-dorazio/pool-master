/**
 * The event page repository's active page read (#1007) against real Postgres, one test per named
 * case of `findActive`: every sport's active pages, or one sport's, a retired page left out of
 * both. Pages are added beside the seeded Championship Weekend and removed after. No mocks.
 */
import { randomUUID } from 'node:crypto';
import { Sport } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { keyedSlotDefinitionId } from '../../support/event-edition';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { deleteTestSportLeagues } from '../../support/test-slots';
import { expectDefined } from '../../support/expect-defined';

const pageIds: string[] = [];
const leagueIds: string[] = [];
beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await getPrisma().eventPage.deleteMany({ where: { id: { in: pageIds } } });
  await deleteTestSportLeagues(getPrisma(), leagueIds);
  await cleanupTestData();
  await teardownIntegrationTests();
});

const pages = () => integrationOwners().eventPages.eventPages;

/** An active golf page in a golf league of its own, and a retired page on the seeded Championship Weekend's slot. */
async function seedPages() {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), sportId: sport.id, name: `Page Cases ${randomUUID().slice(0, 8)}` },
  });
  leagueIds.push(league.id);
  const golf = await prisma.eventPage.create({
    data: { urlSegment: `golf-page-${randomUUID()}`, displayOrder: 1, sportLeagueId: league.id, sportLeagueCompetitionSlotId: await keyedSlotDefinitionId(prisma, league.id, 'PAGE_CASES') },
  });
  const weekend = await prisma.eventPage.findFirstOrThrow({ where: { urlSegment: 'championship-weekend' }, select: { id: true, sportLeagueId: true, sportLeagueCompetitionSlotId: true } });
  const retired = await prisma.eventPage.create({
    data: { urlSegment: `retired-page-${randomUUID()}`, displayOrder: 999, isActive: false, sportLeagueId: weekend.sportLeagueId, sportLeagueCompetitionSlotId: weekend.sportLeagueCompetitionSlotId },
  });
  pageIds.push(golf.id, retired.id);
  return { golf, weekend, retired };
}

describe('PrismaEventPageRepository.findActive', () => {
  it('[every-sport] returns every sport\'s active pages and leaves out a retired page', async () => {
    const { golf, weekend, retired } = await seedPages();

    const ids = (await pages().findActive()).map((page) => page.id);

    expect(ids).toEqual(expect.arrayContaining([golf.id, weekend.id]));
    expect(ids).not.toContain(retired.id);
    // Grouped by sport in the sports' own display order.
    const order = Object.fromEntries((await getPrisma().sport.findMany({ where: { sport: { in: [Sport.GOLF, Sport.FOOTBALL] } } })).map((row) => [row.sport, row.displayOrder]));
    const golfFirst = expectDefined(order[Sport.GOLF]) < expectDefined(order[Sport.FOOTBALL]);
    expect(ids.indexOf(golf.id) < ids.indexOf(weekend.id)).toBe(golfFirst);
  });

  it('[one-sport] returns only the named sport\'s active pages, leaving out another sport\'s and a retired one', async () => {
    const { golf, weekend, retired } = await seedPages();

    const found = await pages().findActive(Sport.FOOTBALL);

    expect(found.map((page) => page.id)).toContain(weekend.id);
    expect(found.map((page) => page.id)).not.toContain(golf.id);
    expect(found.map((page) => page.id)).not.toContain(retired.id);
    const leagues = await getPrisma().sportLeague.findMany({ where: { id: { in: found.map((page) => page.sportLeagueId) } }, select: { sport: { select: { sport: true } } } });
    expect(new Set(leagues.map((league) => league.sport.sport))).toEqual(new Set([Sport.FOOTBALL]));
  });
});

describe('PrismaEventPageRepository.findByUrlSegments', () => {
  /** The stored URL segments of a page's sport and sport league, which its address is made of. */
  async function segmentsOf(sportLeagueId: string) {
    const league = await getPrisma().sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId }, select: { urlSegment: true, sport: { select: { urlSegment: true } } } });
    return { sportUrlSegment: league.sport.urlSegment, sportLeagueUrlSegment: league.urlSegment };
  }

  it('[with-league] finds a page, retired or not, only when its sport and sport league match too', async () => {
    const { golf, retired } = await seedPages();
    const [golfAt, retiredAt] = [await segmentsOf(golf.sportLeagueId), await segmentsOf(retired.sportLeagueId)];

    await expect(pages().findByUrlSegments({ ...golfAt, urlSegment: golf.urlSegment })).resolves.toMatchObject({ id: golf.id, sportLeagueId: golf.sportLeagueId });
    await expect(pages().findByUrlSegments({ ...retiredAt, urlSegment: retired.urlSegment })).resolves.toMatchObject({ id: retired.id, isActive: false });
    await expect(pages().findByUrlSegments({ ...golfAt, sportLeagueUrlSegment: retiredAt.sportLeagueUrlSegment, urlSegment: golf.urlSegment })).resolves.toBeNull();
  });

  it('[without-league] finds a page by its sport and its own segment, and none under another sport', async () => {
    const { golf, weekend } = await seedPages();
    const [golfAt, footballAt] = [await segmentsOf(golf.sportLeagueId), await segmentsOf(weekend.sportLeagueId)];

    await expect(pages().findByUrlSegments({ ...golfAt, sportLeagueUrlSegment: null, urlSegment: golf.urlSegment })).resolves.toMatchObject({ id: golf.id });
    await expect(pages().findByUrlSegments({ ...footballAt, sportLeagueUrlSegment: null, urlSegment: golf.urlSegment })).resolves.toBeNull();
  });
});
