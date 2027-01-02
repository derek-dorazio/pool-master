/**
 * The league setup guide's repository (#2705) against real Postgres: the facts the guide's steps
 * are worked out from (whether the league has another member, an invitation of each kind, a
 * contest and a favorite, only its own), and the two stamps,
 * each written once and never moved by a later call. No mocks.
 */
import { randomUUID } from 'node:crypto';
import { InviteType, LeagueMembershipStatus, LeagueRole, Sport } from '@poolmaster/shared/domain';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { cleanupTestData, createTestUser, eachCallAsWriteRoute, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const FIRST = new Date('2026-12-01T10:00:00Z');
const LATER = new Date('2026-12-05T10:00:00Z');

async function seedLeague() {
  const prisma = getPrisma();
  const commissioner = await createTestUser();
  const suffix = randomUUID().slice(0, 6).toUpperCase();
  const league = await prisma.league.create({ data: { cupName: 'Guide Cup', leagueCode: `GD${suffix}`, name: `Guide ${suffix}` } });
  await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: commissioner.user.id, role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE } });
  return { league, commissioner };
}

const repository = () => eachCallAsWriteRoute(integrationAdapters().leagueSetupGuides, ['markSettingsReviewed', 'markDismissed']);

describe('PrismaLeagueSetupGuideRepository.readFacts', () => {
  it('sees the league\'s own email invitations and join link, and leaves out another league\'s invitations', async () => {
    const { league, commissioner } = await seedLeague();
    const other = await seedLeague();
    const code = () => `GD-${randomUUID()}`;
    await getPrisma().leagueInvitation.createMany({
      data: [
        { leagueId: league.id, email: `a-${randomUUID()}@integration.test`, inviteCode: code(), inviteType: InviteType.EMAIL, invitedBy: commissioner.user.id },
        { leagueId: league.id, email: `b-${randomUUID()}@integration.test`, inviteCode: code(), inviteType: InviteType.EMAIL, invitedBy: commissioner.user.id },
        { leagueId: league.id, inviteCode: code(), inviteType: InviteType.LINK, maxUses: 0, invitedBy: commissioner.user.id },
        { leagueId: other.league.id, email: `c-${randomUUID()}@integration.test`, inviteCode: code(), inviteType: InviteType.EMAIL, invitedBy: other.commissioner.user.id },
      ],
    });

    await expect(repository().readFacts(league.id)).resolves.toMatchObject({ hasEmailInvitation: true, hasJoinLink: true });
    await expect(repository().readFacts(other.league.id)).resolves.toMatchObject({ hasEmailInvitation: true, hasJoinLink: false });
  });

  it('answers that a member joined only while someone beyond the league\'s first is active in it, and that it has a favorite only from its own', async () => {
    const { league } = await seedLeague();
    const other = await seedLeague();
    const joiner = await createTestUser();
    const sportLeague = await getPrisma().sportLeague.findFirstOrThrow({ where: { isActive: true }, select: { id: true } });
    const joined = await getPrisma().leagueMembership.create({ data: { leagueId: league.id, userId: joiner.user.id, role: LeagueRole.MEMBER, status: LeagueMembershipStatus.ACTIVE } });
    await getPrisma().leagueFavoriteSportLeague.create({ data: { leagueId: league.id, sportLeagueId: sportLeague.id } });

    await expect(repository().readFacts(league.id)).resolves.toMatchObject({ hasMemberBeyondFirst: true, hasFavorite: true, hasEmailInvitation: false, hasJoinLink: false });
    await expect(repository().readFacts(other.league.id)).resolves.toMatchObject({ hasMemberBeyondFirst: false, hasFavorite: false });

    await getPrisma().leagueMembership.update({ where: { id: joined.id }, data: { status: LeagueMembershipStatus.INACTIVE } });
    await expect(repository().readFacts(league.id)).resolves.toMatchObject({ hasMemberBeyondFirst: false });
  });

  it('sees no favorite in a league whose only one is a sport league that is off, as League settings shows it, and sees it again once it is on', async () => {
    const { league } = await seedLeague();
    const sportLeague = await insertTestSportLeague(getPrisma(), { sport: Sport.GOLF, name: `Guide Tour ${randomUUID().slice(0, 8)}`, timeZone: 'UTC' });
    await getPrisma().sportLeague.update({ where: { id: sportLeague.id }, data: { isActive: false } });
    await getPrisma().leagueFavoriteSportLeague.create({ data: { leagueId: league.id, sportLeagueId: sportLeague.id } });

    await expect(repository().readFacts(league.id)).resolves.toMatchObject({ hasFavorite: false });
    await getPrisma().sportLeague.update({ where: { id: sportLeague.id }, data: { isActive: true } });
    await expect(repository().readFacts(league.id)).resolves.toMatchObject({ hasFavorite: true });
  });

  it('answers null for a league that does not exist', async () => {
    await expect(repository().readFacts(randomUUID())).resolves.toBeNull();
  });
});

describe('PrismaLeagueSetupGuideRepository.markSettingsReviewed', () => {
  it('[leaves-others] stamps the league\'s settings reviewed once and keeps the first stamp on a later call, leaving another league unstamped', async () => {
    const { league } = await seedLeague();
    const other = await seedLeague();

    await repository().markSettingsReviewed(league.id, FIRST);
    await repository().markSettingsReviewed(league.id, LATER);

    await expect(repository().readFacts(league.id)).resolves.toMatchObject({ settingsReviewedAt: FIRST });
    await expect(repository().readFacts(other.league.id)).resolves.toMatchObject({ settingsReviewedAt: null });
  });
});

describe('PrismaLeagueSetupGuideRepository.markDismissed', () => {
  it('[leaves-others] stamps the guide dismissed once and keeps the first stamp on a later call, leaving another league undismissed', async () => {
    const { league } = await seedLeague();
    const other = await seedLeague();

    await repository().markDismissed(league.id, FIRST);
    await repository().markDismissed(league.id, LATER);

    await expect(repository().readFacts(league.id)).resolves.toMatchObject({ dismissedAt: FIRST });
    await expect(repository().readFacts(other.league.id)).resolves.toMatchObject({ dismissedAt: null });
  });
});
