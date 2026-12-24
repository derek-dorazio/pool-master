/**
 * #2705 — a league's setup guide, read through its routes against the database: each step is
 * worked out from the league's own rows, the settings step and the dismissal are written once,
 * a plain member is refused, and the read costs a pinned number of statements.
 */
import { randomUUID } from 'crypto';
import { ContestStatus, ContestType, LeagueSetupStep, LeagueSetupStepDoneBy } from '@poolmaster/shared/domain';
import { LeagueSetupGuideResponseSchema } from '@poolmaster/shared/dto';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getAppPrisma, getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  type TestUserResult,
} from '../helpers';
import { DAY, get, okBody, seedLeagueWithTeams } from '../list-route-seeds';
import { expectFixedQueries } from '../query-scaling';
import { anySeason } from '../../support/contest-rows';
import { PrismaLeagueSetupGuideRepository } from '../../../packages/core-api/src/adapters/prisma-league-setup-guide-repository';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

function post(url: string, viewer: TestUserResult) {
  return getApp().inject({ method: 'POST', url, headers: viewer.headers, payload: {} });
}

async function readGuide(leagueId: string, viewer: TestUserResult) {
  return okBody(await get(`/api/v1/leagues/${leagueId}/setup-guide`, viewer), LeagueSetupGuideResponseSchema).guide;
}

describe('League setup guide routes (#2705)', () => {
  it('works out each step from the league\'s rows: nothing done for a new league, then invited by an email invitation, a favorite sport chosen, a contest set up as a draft, and settings confirmed once, after which the guide is no longer shown', async () => {
    const prisma = getPrisma();
    const { commissioner, league, suffix } = await seedLeagueWithTeams(0);

    const fresh = await readGuide(league.id, commissioner);
    expect(fresh).toEqual({
      isShown: true,
      steps: [
        { step: LeagueSetupStep.INVITE_MEMBERS, isDone: false, doneBy: null, count: null },
        { step: LeagueSetupStep.CHOOSE_FAVORITES, isDone: false, doneBy: null, count: null },
        { step: LeagueSetupStep.CHOOSE_CHAMPIONSHIPS, isDone: false, doneBy: null, count: null },
        { step: LeagueSetupStep.REVIEW_SETTINGS, isDone: false, doneBy: null, count: null },
        { step: LeagueSetupStep.CREATE_CONTEST, isDone: false, doneBy: null, count: null },
      ],
    });

    await prisma.leagueInvitation.create({
      data: { leagueId: league.id, email: `guide-${suffix}@integration.test`, inviteCode: `GUIDE-${randomUUID()}`, inviteType: 'EMAIL', invitedBy: commissioner.user.id, expiresAt: new Date(Date.now() + 7 * DAY) },
    });
    await prisma.contest.create({
      data: { leagueId: league.id, ...await anySeason(prisma, new Date().getUTCFullYear()), name: `Guide draft ${suffix}`, status: ContestStatus.DRAFT, contestType: ContestType.TIERED },
    });
    const sportLeague = await prisma.sportLeague.findFirstOrThrow({ select: { id: true } });
    await prisma.leagueFavoriteSportLeague.create({ data: { leagueId: league.id, sportLeagueId: sportLeague.id } });
    await prisma.league.update({ where: { id: league.id }, data: { setupGuideChampionshipsChosenAt: new Date() } });
    const progressed = await readGuide(league.id, commissioner);
    expect(progressed.steps.map(({ step, isDone, doneBy, count }) => [step, isDone, doneBy, count])).toEqual([
      [LeagueSetupStep.INVITE_MEMBERS, true, LeagueSetupStepDoneBy.EMAILS_INVITED, 1],
      [LeagueSetupStep.CHOOSE_FAVORITES, true, LeagueSetupStepDoneBy.FAVORITES_CHOSEN, 1],
      [LeagueSetupStep.CHOOSE_CHAMPIONSHIPS, true, LeagueSetupStepDoneBy.CHAMPIONSHIPS_CHOSEN, null],
      [LeagueSetupStep.REVIEW_SETTINGS, false, null, null],
      [LeagueSetupStep.CREATE_CONTEST, true, LeagueSetupStepDoneBy.CONTEST_SET_UP, null],
    ]);
    expect(progressed.isShown).toBe(true);

    const confirmed = okBody(await post(`/api/v1/leagues/${league.id}/setup-guide/settings-confirmed`, commissioner), LeagueSetupGuideResponseSchema).guide;
    expect(confirmed.isShown).toBe(false);
    const first = (await prisma.league.findUniqueOrThrow({ where: { id: league.id } })).setupGuideReviewedAt;
    expect(first).not.toBeNull();
    okBody(await post(`/api/v1/leagues/${league.id}/setup-guide/settings-confirmed`, commissioner), LeagueSetupGuideResponseSchema);
    expect((await prisma.league.findUniqueOrThrow({ where: { id: league.id } })).setupGuideReviewedAt).toEqual(first);
  });

  it('counts members beyond the first as joined, and hides the guide for good once a commissioner dismisses it', async () => {
    const { commissioner, league } = await seedLeagueWithTeams(2);

    const joined = await readGuide(league.id, commissioner);
    expect(joined.steps[0]).toEqual({ step: LeagueSetupStep.INVITE_MEMBERS, isDone: true, doneBy: LeagueSetupStepDoneBy.MEMBERS_JOINED, count: 2 });

    const dismissed = okBody(await post(`/api/v1/leagues/${league.id}/setup-guide/dismiss`, commissioner), LeagueSetupGuideResponseSchema).guide;
    expect(dismissed.isShown).toBe(false);
    expect((await readGuide(league.id, commissioner)).isShown).toBe(false);
  });

  it('refuses a plain member every setup guide route with 403, changing nothing', async () => {
    const prisma = getPrisma();
    const { league } = await seedLeagueWithTeams(0);
    const member = await createTestUser({ displayName: `Guide Member ${randomUUID().slice(0, 8)}` });
    await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: member.user.id, role: 'MEMBER', status: 'ACTIVE' } });

    expect((await get(`/api/v1/leagues/${league.id}/setup-guide`, member)).statusCode).toBe(403);
    expect((await post(`/api/v1/leagues/${league.id}/setup-guide/settings-confirmed`, member)).statusCode).toBe(403);
    expect((await post(`/api/v1/leagues/${league.id}/setup-guide/dismiss`, member)).statusCode).toBe(403);
    expect(await prisma.league.findUniqueOrThrow({ where: { id: league.id }, select: { setupGuideReviewedAt: true, setupGuideDismissedAt: true } }))
      .toEqual({ setupGuideReviewedAt: null, setupGuideDismissedAt: null });
  });

  it('GET a league\'s setup guide: the commissioner check, the league with its member, contest and favorite counts, and its invitations counted by kind: three statements, however many steps it lists', async () => {
    const { commissioner, league } = await seedLeagueWithTeams(3);

    await expectFixedQueries({
      route: 'GET /api/v1/leagues/{id}/setup-guide',
      fixedBy: 'the guide\'s steps',
      call: () => get(`/api/v1/leagues/${league.id}/setup-guide`, commissioner),
      rowsShown: (response) => okBody(response, LeagueSetupGuideResponseSchema).guide.steps.length,
      statements: 3,
    });
  });
});

describe('PrismaLeagueSetupGuideRepository (#2705)', () => {
  it('answers no facts for a league id that has no league row, so the service can refuse it as not found', async () => {
    const repository = new PrismaLeagueSetupGuideRepository(getAppPrisma());

    await expect(repository.readFacts(randomUUID())).resolves.toBeNull();
  });
});
