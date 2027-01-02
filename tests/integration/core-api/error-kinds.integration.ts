/**
 * #4434: every error the API answers carries its code's kind, and its HTTP status is that kind's.
 *
 * One real route per kind, each answer checked against the published envelope
 * (`zErrorEnvelope`, generated from the published schema), so a kind that stops reaching the wire or a status that stops
 * following its kind fails here. Three kinds need more than a request to produce, and are held
 * to the same check where they are produced: INTERNAL in `unexpected-error.integration.ts` (a
 * database fault), BUSY in `unit-of-work-lock-limits.integration.ts` (a held row lock) and
 * RATE_LIMIT in `activity-rate-limit.integration.ts` (a burst).
 *
 * The last block is the codes that answered with two statuses before the kind decided: each
 * now gives one answer on both of its routes.
 */
import { randomUUID } from 'node:crypto';
import { ApiErrorKind, type ApiErrorCode } from '@poolmaster/contract';
import { EventEmailDelivery, LeaguePlan, LeagueFeatureSwitch, PointsSource } from '@poolmaster/shared/domain';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { cleanupTestData, createTestUser, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests, type TestUserResult } from '../helpers';
import { seedLeagueWithTeams } from '../list-route-seeds';
import { kindOf, messageOf } from '../../support/api-error-definitions';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

type Answer = Awaited<ReturnType<ReturnType<typeof getApp>['inject']>>;

/** The answer is the published envelope, and says of `code` exactly what its definition does. */
function expectAnswer(answer: Answer, status: number, code: ApiErrorCode, kind: ApiErrorKind): void {
  const envelope = zErrorEnvelope.safeParse(answer.json());
  expect(envelope.error).toBeUndefined();
  expect([answer.statusCode, envelope.data?.error.code, envelope.data?.error.kind]).toEqual([status, code, kind]);
  expect(envelope.data?.error.kind).toBe(kindOf(code));
  expect(envelope.data?.error.message).toBe(messageOf(code));
}

function send(method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, viewer?: TestUserResult, payload?: Record<string, unknown>) {
  return getApp().inject({ method, url, ...(viewer ? { headers: viewer.headers } : {}), ...(payload ? { payload } : {}) });
}

describe('an error answer carries its code\'s kind, and the kind\'s HTTP status', () => {
  it('answers a request with no session as NOT_SIGNED_IN, 401', async () => {
    const { league } = await seedLeagueWithTeams(0);

    expectAnswer(await send('GET', `/api/v1/leagues/${league.id}`), 401, 'AUTH_SESSION_REQUIRED', ApiErrorKind.NOT_SIGNED_IN);
  });

  it('answers someone outside the league as NO_ACCESS, 403', async () => {
    const { league } = await seedLeagueWithTeams(0);
    const outsider = await createTestUser({ displayName: 'Kinds Outsider' });

    expectAnswer(await send('GET', `/api/v1/leagues/${league.id}`, outsider), 403, 'LEAGUE_MEMBERSHIP_REQUIRED', ApiErrorKind.NO_ACCESS);
  });

  it('answers a league that does not exist as NOT_FOUND, 404', async () => {
    const viewer = await createTestUser({ displayName: 'Kinds Viewer' });

    expectAnswer(await send('GET', `/api/v1/leagues/${randomUUID()}`, viewer), 404, 'LEAGUE_NOT_FOUND', ApiErrorKind.NOT_FOUND);
  });

  it('answers an unsubscribe link the app did not issue as INVALID_LINK, 400', async () => {
    expectAnswer(await send('POST', '/api/v1/email/unsubscribe?token=not-a-token'), 400, 'EMAIL_UNSUBSCRIBE_LINK_INVALID', ApiErrorKind.INVALID_LINK);
  });

  it('answers a body that does not fit the route\'s schema as INVALID_REQUEST, 400, with the issues as details', async () => {
    const viewer = await createTestUser({ displayName: 'Kinds Creator' });

    const answer = await send('POST', API_ROUTES.leagues.create, viewer, {});

    expectAnswer(answer, 400, 'FST_ERR_VALIDATION', ApiErrorKind.INVALID_REQUEST);
    expect(zErrorEnvelope.parse(answer.json()).error.details).toBeDefined();
  });

  it('answers a team name of only spaces as VALIDATION, 422, and one another team holds as CONFLICT, 409, naming the field', async () => {
    const { commissioner, league, squads } = await seedLeagueWithTeams(2);
    const [mine, theirs] = squads;
    const url = `/api/v1/leagues/${league.id}/squads/${mine.id}`;

    const blank = await send('PATCH', url, commissioner, { name: '   ' });
    const taken = await send('PATCH', url, commissioner, { name: theirs.name });

    expectAnswer(blank, 422, 'SQUAD_NAME_REQUIRED', ApiErrorKind.VALIDATION);
    expectAnswer(taken, 409, 'SQUAD_NAME_TAKEN', ApiErrorKind.CONFLICT);
    expect(zErrorEnvelope.parse(taken.json()).error.details).toEqual({ field: 'name' });
    expect((await getPrisma().squad.findUniqueOrThrow({ where: { id: mine.id } })).name).toBe(mine.name);
  });

  it('answers a setting the league\'s plan leaves out as PLAN_LIMIT, 403', async () => {
    const { commissioner, league } = await seedLeagueWithTeams(0);
    const held = await getPrisma().league.update({
      where: { id: league.id },
      data: { plan: LeaguePlan.FREE },
      select: { championshipSwitch: true, cupsSwitch: true, cupName: true, platformPointsProfileId: true, platformChampionshipProfileId: true, hallOfLameVisible: true },
    });

    const answer = await send('PUT', `/api/v1/leagues/${league.id}/championship-settings`, commissioner, { ...held, pointsSource: PointsSource.PROFILE, cupsSwitch: LeagueFeatureSwitch.OFF });

    expectAnswer(answer, 403, 'PLAN_FEATURE_NOT_INCLUDED', ApiErrorKind.PLAN_LIMIT);
  });
});

describe('a code that answered with two statuses answers with one', () => {
  it('answers SPORT_LEAGUE_NOT_FOUND as 404 on the sport league\'s own route and on the league\'s favorites, which answered 400', async () => {
    const { commissioner, league } = await seedLeagueWithTeams(0);
    const unknown = randomUUID();

    const own = await send('GET', `/api/v1/sport-leagues/${unknown}/seasons`, commissioner);
    const favorites = await send('PUT', `/api/v1/leagues/${league.id}/event-email-settings`, commissioner, { favoriteSportLeagueIds: [unknown], eventEmailDelivery: EventEmailDelivery.PER_EVENT });

    expectAnswer(own, 404, 'SPORT_LEAGUE_NOT_FOUND', ApiErrorKind.NOT_FOUND);
    expectAnswer(favorites, 404, 'SPORT_LEAGUE_NOT_FOUND', ApiErrorKind.NOT_FOUND);
  });
});
