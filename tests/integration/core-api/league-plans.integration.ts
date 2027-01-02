/**
 * Choosing a plan against Postgres (#945): PUT /leagues/:id/plan moves the league at once and logs
 * the change, and GET /plans lists every plan's caps and features for the comparison table. A new
 * league is gifted Premium until its renewal date, which a root admin can extend (#986).
 */
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { LeaguePlan, LeaguePlanChangeReason, LeagueStatus, PlanFeature } from '@poolmaster/shared/domain';
import {
  ExtendRunningPlanRenewalsResponseSchema,
  LeagueContextResponseSchema,
  LeaguePlanListResponseSchema,
  LeagueResponseSchema,
  type ErrorEnvelope,
  type LeagueContextResponse,
} from '@poolmaster/shared/dto';
import { refusedFieldOf } from '@poolmaster/contract/error-details';
import { zErrorEnvelope, zUpdateCustomerLeaguePlanRequest } from '@poolmaster/contract/sdk/schemas';
import { buildCreateLeaguePayload, cleanupTestData, createTestUser, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests, asWriteRoute, integrationAdapters } from '../helpers';
import { holdTransaction, waitUntilBlockedBy } from '../contest-lock';
import { whileTableRefuses } from '../refused-writes';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

async function createLeague() {
  const commissioner = await createTestUser({ displayName: `Plan Commissioner ${randomUUID().slice(0, 6)}` });
  const res = await getApp().inject({
    method: 'POST',
    url: API_ROUTES.leagues.create,
    headers: commissioner.headers,
    payload: buildCreateLeaguePayload('Plan League'),
  });
  return { commissioner, league: res.json<LeagueContextResponse>().league };
}

describe('League plans', () => {
  it('starts a new league on Premium, renewing six months after signup, with Premium\'s caps and the all-years summary and record book', async () => {
    const before = new Date();
    const { league } = await createLeague();

    expect(league.planEntitlements.plan).toBe(LeaguePlan.PREMIUM);
    expect(league.planEntitlements.caps).toEqual({ ENTRIES_PER_CONTEST: 100, SPORTS_LEAGUES_PER_YEAR: 30 });
    expect(league.planEntitlements.features).toEqual(expect.arrayContaining([PlanFeature.ALL_TIME_SUMMARY, PlanFeature.RECORD_BOOK]));
    const sixMonthsOn = new Date(before);
    sixMonthsOn.setUTCMonth(sixMonthsOn.getUTCMonth() + 6);
    const renewsAt = new Date(league.planRenewsAt).getTime();
    expect(renewsAt).toBeGreaterThan(sixMonthsOn.getTime() - 3 * 24 * 60 * 60_000);
    expect(renewsAt).toBeLessThan(sixMonthsOn.getTime() + 3 * 24 * 60 * 60_000);
  });

  it('gifts a new league the plan the public plan list names as its preview, for the months it names, so the Plans page never promises another plan', async () => {
    const before = new Date();
    const { league } = await createLeague();
    const list = LeaguePlanListResponseSchema.parse((await getApp().inject({ method: 'GET', url: API_ROUTES.plans.list })).json());

    expect(list.previewPlan).not.toBeNull();
    expect(league.planEntitlements.plan).toBe(list.previewPlan);
    const promised = new Date(before);
    promised.setUTCMonth(promised.getUTCMonth() + list.previewPeriodMonths);
    expect(Math.abs(new Date(league.planRenewsAt).getTime() - promised.getTime())).toBeLessThan(3 * 24 * 60 * 60_000);
  });

  it('lets a commissioner move the league to Free at once, returning Free caps and logging who changed it', async () => {
    const { commissioner, league } = await createLeague();

    const res = await getApp().inject({
      method: 'PUT',
      url: API_ROUTES.leagues.plan(league.id),
      headers: commissioner.headers,
      payload: { plan: LeaguePlan.FREE },
    });

    expect(res.statusCode).toBe(200);
    const parsed = LeagueResponseSchema.parse(res.json());
    expect(parsed.league.planEntitlements).toMatchObject({
      plan: LeaguePlan.FREE,
      caps: { ENTRIES_PER_CONTEST: 20, SPORTS_LEAGUES_PER_YEAR: 5 },
    });
    expect(parsed.league.planEntitlements.features).not.toContain(PlanFeature.CHAMPIONSHIP);
    const changes = await getPrisma().leaguePlanChange.findMany({ where: { leagueId: league.id } });
    expect(changes).toEqual([
      expect.objectContaining({
        fromPlan: 'PREMIUM', toPlan: 'FREE', changedById: commissioner.user.id, changeReason: LeaguePlanChangeReason.CHOSEN,
      }),
    ]);
  });

  it('refuses a plan change from a member who is not a commissioner with 403, leaving the plan as it was', async () => {
    const { league } = await createLeague();
    const member = await createTestUser({ displayName: 'Plan Member' });
    await getPrisma().leagueMembership.create({
      data: { leagueId: league.id, userId: member.user.id, role: 'MEMBER', status: 'ACTIVE', joinedAt: new Date() },
    });

    const res = await getApp().inject({
      method: 'PUT',
      url: API_ROUTES.leagues.plan(league.id),
      headers: member.headers,
      payload: { plan: LeaguePlan.FREE },
    });

    expect(res.statusCode).toBe(403);
    expect(zErrorEnvelope.safeParse(res.json()).success).toBe(true);
    const stored = await getPrisma().league.findUniqueOrThrow({ where: { id: league.id } });
    expect(stored.plan).toBe('PREMIUM');
    expect(await getPrisma().leaguePlanChange.count({ where: { leagueId: league.id } })).toBe(0);
  });

  it('lets a root admin who is not in the league move it to Platinum, which commissioners cannot pick, logging the root admin as the changer', async () => {
    const { league } = await createLeague();
    const rootAdmin = await createTestUser({ displayName: 'Plan Root Admin', isRootAdmin: true });

    const res = await getApp().inject({
      method: 'PUT',
      url: API_ROUTES.leagues.plan(league.id),
      headers: rootAdmin.headers,
      payload: { plan: LeaguePlan.PLATINUM },
    });

    expect(res.statusCode).toBe(200);
    expect(LeagueResponseSchema.parse(res.json()).league.planEntitlements.plan).toBe(LeaguePlan.PLATINUM);
    const changes = await getPrisma().leaguePlanChange.findMany({ where: { leagueId: league.id } });
    expect(changes.map((change) => change.changedById)).toEqual([rootAdmin.user.id]);
  });

  it('refuses a plan that is not one of the four with a 400 error envelope', async () => {
    const { commissioner, league } = await createLeague();

    const res = await getApp().inject({
      method: 'PUT',
      url: API_ROUTES.leagues.plan(league.id),
      headers: commissioner.headers,
      payload: { plan: 'GOLD' },
    });

    expect(res.statusCode).toBe(400);
    expect(zErrorEnvelope.safeParse(res.json()).success).toBe(true);
  });

  it('refuses a plan change on an inactive league with 409 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE', async () => {
    const { commissioner, league } = await createLeague();
    await asWriteRoute(() => integrationAdapters().leagues.inactivate(league.id));

    const res = await getApp().inject({
      method: 'PUT',
      url: API_ROUTES.leagues.plan(league.id),
      headers: commissioner.headers,
      payload: { plan: LeaguePlan.FREE },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json<ErrorEnvelope>().error.code).toBe('LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE');
  });

  it('changes nothing and logs nothing when the league has left the plan the change started from, so the log never records a stale from-plan', async () => {
    const { commissioner, league } = await createLeague();
    const repository = integrationAdapters().leagues;
    await repository.changePlan(league.id, { fromPlan: LeaguePlan.PREMIUM, toPlan: LeaguePlan.FREE, changedById: commissioner.user.id });

    // A second commissioner's change read the league while it was still on Premium.
    const stale = await repository.changePlan(league.id, { fromPlan: LeaguePlan.PREMIUM, toPlan: LeaguePlan.PRO, changedById: commissioner.user.id });

    expect(stale).toBeNull();
    const stored = await getPrisma().league.findUniqueOrThrow({ where: { id: league.id } });
    expect(stored.plan).toBe('FREE');
    const changes = await getPrisma().leaguePlanChange.findMany({ where: { leagueId: league.id } });
    expect(changes.map((change) => [change.fromPlan, change.toPlan])).toEqual([['PREMIUM', 'FREE']]);
  });

  it('refuses a commissioner\'s change with 409 LEAGUE_PLAN_CHANGED when another change moved the league while it was being made, keeping the other change and logging only it', async () => {
    const { commissioner, league } = await createLeague();
    const prisma = getPrisma();
    // Another commissioner's change has moved the league to Free and not yet committed: it holds the league row.
    const other = holdTransaction(prisma, async (tx) => {
      await tx.league.update({ where: { id: league.id }, data: { plan: LeaguePlan.FREE } });
      await tx.leaguePlanChange.create({ data: { leagueId: league.id, fromPlan: LeaguePlan.PREMIUM, toPlan: LeaguePlan.FREE, changeReason: LeaguePlanChangeReason.CHOSEN, changedById: commissioner.user.id } });
    });
    const otherPid = await other.ready;

    // This change read the league on Premium, and waits behind the other for the row.
    const change = getApp().inject({
      method: 'PUT',
      url: API_ROUTES.leagues.plan(league.id),
      headers: commissioner.headers,
      payload: { plan: LeaguePlan.PRO },
    });
    await waitUntilBlockedBy(prisma, otherPid).finally(() => other.release());
    const res = await change;

    expect([res.statusCode, zErrorEnvelope.parse(res.json()).error.code]).toEqual([409, 'LEAGUE_PLAN_CHANGED']);
    expect((await prisma.league.findUniqueOrThrow({ where: { id: league.id } })).plan).toBe(LeaguePlan.FREE);
    const changes = await prisma.leaguePlanChange.findMany({ where: { leagueId: league.id } });
    expect(changes.map((logged) => [logged.fromPlan, logged.toPlan])).toEqual([['PREMIUM', 'FREE']]);
  });

  it('lists all four plans in order, lowest first, each capped and only Platinum not offered to commissioners, for the comparison table', async () => {
    const user = await createTestUser({ displayName: 'Plan Reader' });

    const res = await getApp().inject({ method: 'GET', url: API_ROUTES.plans.list, headers: user.headers });

    expect(res.statusCode).toBe(200);
    const { plans } = LeaguePlanListResponseSchema.parse(res.json());
    expect(plans.map((plan) => plan.plan)).toEqual([LeaguePlan.FREE, LeaguePlan.PRO, LeaguePlan.PREMIUM, LeaguePlan.PLATINUM]);
    expect(plans[0]?.caps).toEqual({ ENTRIES_PER_CONTEST: 20, SPORTS_LEAGUES_PER_YEAR: 5 });
    expect(plans[3]?.caps).toEqual({ ENTRIES_PER_CONTEST: 500, SPORTS_LEAGUES_PER_YEAR: 50 });
    expect(plans.map((plan) => plan.commissionerSelectable)).toEqual([true, true, true, false]);
  });

  it('refuses a commissioner Platinum with 422 LEAGUE_PLAN_NOT_AVAILABLE, leaving the plan as it was and logging nothing', async () => {
    const { commissioner, league } = await createLeague();

    const res = await getApp().inject({
      method: 'PUT',
      url: API_ROUTES.leagues.plan(league.id),
      headers: commissioner.headers,
      payload: { plan: LeaguePlan.PLATINUM },
    });

    expect(res.statusCode).toBe(422);
    expect(res.json<ErrorEnvelope>().error.code).toBe('LEAGUE_PLAN_NOT_AVAILABLE');
    expect((await getPrisma().league.findUniqueOrThrow({ where: { id: league.id } })).plan).toBe('PREMIUM');
    expect(await getPrisma().leaguePlanChange.count({ where: { leagueId: league.id } })).toBe(0);
  });

  it('lets a root admin extend one league\'s gift, logging who moved it from which date to which, the plan unchanged', async () => {
    const { league } = await createLeague();
    const rootAdmin = await createTestUser({ displayName: 'Gift Root Admin', isRootAdmin: true });
    const before = await getPrisma().league.findUniqueOrThrow({ where: { id: league.id } });

    const res = await getApp().inject({
      method: 'PUT',
      url: `${API_ROUTES.leagues.detail(league.id)}/customer-plan`,
      headers: rootAdmin.headers,
      payload: { extendRenewalMonths: 12 },
    });

    expect(res.statusCode).toBe(200);
    const parsed = LeagueResponseSchema.parse(res.json()).league;
    expect(parsed.planEntitlements.plan).toBe(LeaguePlan.PREMIUM);
    expect(new Date(parsed.planRenewsAt).getTime()).toBeGreaterThan(before.planRenewsAt.getTime());
    expect(parsed.giftEndsAt).toBe(parsed.planRenewsAt);
    const changes = await getPrisma().leaguePlanRenewalChange.findMany({ where: { leagueId: league.id } });
    expect(changes).toEqual([expect.objectContaining({
      fromRenewsAt: before.planRenewsAt,
      toRenewsAt: new Date(parsed.planRenewsAt),
      changedById: rootAdmin.user.id,
    })]);
  });

  it('saves a root admin\'s plan change and gift extension in one request, logging both as theirs', async () => {
    const { league } = await createLeague();
    const rootAdmin = await createTestUser({ displayName: 'One Save Root Admin', isRootAdmin: true });
    const before = await getPrisma().league.findUniqueOrThrow({ where: { id: league.id } });

    const res = await getApp().inject({
      method: 'PUT',
      url: `${API_ROUTES.leagues.detail(league.id)}/customer-plan`,
      headers: rootAdmin.headers,
      payload: { plan: LeaguePlan.PLATINUM, extendRenewalMonths: 12 },
    });

    expect(res.statusCode).toBe(200);
    const parsed = LeagueResponseSchema.parse(res.json()).league;
    expect(parsed.planEntitlements.plan).toBe(LeaguePlan.PLATINUM);
    expect(new Date(parsed.planRenewsAt).getTime()).toBeGreaterThan(before.planRenewsAt.getTime());
    await expect(getPrisma().leaguePlanChange.findMany({ where: { leagueId: league.id }, select: { toPlan: true, changedById: true } }))
      .resolves.toEqual([{ toPlan: LeaguePlan.PLATINUM, changedById: rootAdmin.user.id }]);
    await expect(getPrisma().leaguePlanRenewalChange.count({ where: { leagueId: league.id, changedById: rootAdmin.user.id } })).resolves.toBe(1);
  });

  it('keeps neither part of a root admin\'s plan change and gift extension when the extension cannot be written, so the plan and its log stay as they were', async () => {
    const { league } = await createLeague();
    const rootAdmin = await createTestUser({ displayName: 'Refused Save Root Admin', isRootAdmin: true });
    const before = await getPrisma().league.findUniqueOrThrow({ where: { id: league.id } });

    const res = await whileTableRefuses(getPrisma(), 'league_plan_renewal_changes', 'INSERT', () => getApp().inject({
      method: 'PUT',
      url: `${API_ROUTES.leagues.detail(league.id)}/customer-plan`,
      headers: rootAdmin.headers,
      payload: { plan: LeaguePlan.PLATINUM, extendRenewalMonths: 12 },
    }));

    expect(res.statusCode).toBe(500);
    const after = await getPrisma().league.findUniqueOrThrow({ where: { id: league.id } });
    expect([after.plan, after.planRenewsAt]).toEqual([before.plan, before.planRenewsAt]);
    await expect(getPrisma().leaguePlanChange.count({ where: { leagueId: league.id } })).resolves.toBe(0);
  });

  it('refuses a plan below the gift plan sent with a gift extension, which would drop the plan, with 422 LEAGUE_PLAN_BELOW_PREVIEW naming the plan field, changing and logging nothing (#4617)', async () => {
    const { league } = await createLeague();
    const rootAdmin = await createTestUser({ displayName: 'Dropped Plan Root Admin', isRootAdmin: true });
    const before = await getPrisma().league.findUniqueOrThrow({ where: { id: league.id } });

    const res = await getApp().inject({
      method: 'PUT',
      url: `${API_ROUTES.leagues.detail(league.id)}/customer-plan`,
      headers: rootAdmin.headers,
      payload: { plan: LeaguePlan.PRO, extendRenewalMonths: 12 },
    });

    expect(res.statusCode).toBe(422);
    const { error } = res.json<ErrorEnvelope>();
    expect([error.code, refusedFieldOf(error)]).toEqual(['LEAGUE_PLAN_BELOW_PREVIEW', 'plan']);
    expect(zUpdateCustomerLeaguePlanRequest.shape).toHaveProperty('plan');
    const after = await getPrisma().league.findUniqueOrThrow({ where: { id: league.id } });
    expect([after.plan, after.planRenewsAt]).toEqual([before.plan, before.planRenewsAt]);
    expect(await getPrisma().leaguePlanChange.count({ where: { leagueId: league.id } })).toBe(0);
    expect(await getPrisma().leaguePlanRenewalChange.count({ where: { leagueId: league.id } })).toBe(0);
  });

  it('refuses the one-save plan route to a commissioner with 403, changing and logging neither the plan nor the gift end', async () => {
    const { commissioner, league } = await createLeague();
    const before = await getPrisma().league.findUniqueOrThrow({ where: { id: league.id } });

    const res = await getApp().inject({
      method: 'PUT',
      url: `${API_ROUTES.leagues.detail(league.id)}/customer-plan`,
      headers: commissioner.headers,
      payload: { plan: LeaguePlan.FREE, extendRenewalMonths: 12 },
    });

    expect(res.statusCode).toBe(403);
    const after = await getPrisma().league.findUniqueOrThrow({ where: { id: league.id } });
    expect([after.plan, after.planRenewsAt]).toEqual([before.plan, before.planRenewsAt]);
    await expect(getPrisma().leaguePlanRenewalChange.count({ where: { leagueId: league.id } })).resolves.toBe(0);
    await expect(getPrisma().leaguePlanChange.count({ where: { leagueId: league.id } })).resolves.toBe(0);
  });

  it('puts a league its ended preview period moved to Free back on the plan it had when a root admin extends its gift, logging the plan change as theirs', async () => {
    const { league } = await createLeague();
    const rootAdmin = await createTestUser({ displayName: 'Gift Root Admin', isRootAdmin: true });
    const now = new Date();
    await getPrisma().league.update({ where: { id: league.id }, data: { planRenewsAt: new Date(now.getTime() - 60_000) } });
    await integrationAdapters().leagues.moveEndedPlansToFree(now);

    const res = await getApp().inject({
      method: 'PUT',
      url: `${API_ROUTES.leagues.detail(league.id)}/customer-plan`,
      headers: rootAdmin.headers,
      payload: { extendRenewalMonths: 3 },
    });

    expect(res.statusCode).toBe(200);
    expect(LeagueResponseSchema.parse(res.json()).league.planEntitlements.plan).toBe(LeaguePlan.PREMIUM);
    expect(await getPrisma().leaguePlanChange.findMany({ where: { leagueId: league.id }, orderBy: { changedAt: 'asc' } })).toEqual([
      expect.objectContaining({ fromPlan: LeaguePlan.PREMIUM, toPlan: LeaguePlan.FREE, changeReason: LeaguePlanChangeReason.PREVIEW_ENDED, changedById: null }),
      expect.objectContaining({
        fromPlan: LeaguePlan.FREE, toPlan: LeaguePlan.PREMIUM, changeReason: LeaguePlanChangeReason.GIFT_RESTORED, changedById: rootAdmin.user.id,
      }),
    ]);
  });

  it('moves a league its commissioner moved to Pro after its gift ended up to the gift plan when a root admin extends the gift, logged as theirs', async () => {
    const { commissioner, league } = await createLeague();
    const rootAdmin = await createTestUser({ displayName: 'Gift Root Admin', isRootAdmin: true });
    const now = new Date();
    await getPrisma().league.update({ where: { id: league.id }, data: { planRenewsAt: new Date(now.getTime() - 60_000) } });
    await integrationAdapters().leagues.moveEndedPlansToFree(now);
    await getApp().inject({
      method: 'PUT',
      url: API_ROUTES.leagues.plan(league.id),
      headers: commissioner.headers,
      payload: { plan: LeaguePlan.PRO },
    });

    const res = await getApp().inject({
      method: 'PUT',
      url: `${API_ROUTES.leagues.detail(league.id)}/customer-plan`,
      headers: rootAdmin.headers,
      payload: { extendRenewalMonths: 12 },
    });

    expect(res.statusCode).toBe(200);
    expect(LeagueResponseSchema.parse(res.json()).league.planEntitlements.plan).toBe(LeaguePlan.PREMIUM);
    expect(await getPrisma().leaguePlanChange.findFirst({ where: { leagueId: league.id }, orderBy: { changedAt: 'desc' } })).toEqual(expect.objectContaining({
      fromPlan: LeaguePlan.PRO, toPlan: LeaguePlan.PREMIUM, changeReason: LeaguePlanChangeReason.GIFT_RESTORED, changedById: rootAdmin.user.id,
    }));
  });

  it('answers no running gift on the league read for a league its commissioner moved to Free, though its renewal date is ahead', async () => {
    const { commissioner, league } = await createLeague();
    await getApp().inject({
      method: 'PUT',
      url: API_ROUTES.leagues.plan(league.id),
      headers: commissioner.headers,
      payload: { plan: LeaguePlan.FREE },
    });

    const res = await getApp().inject({ method: 'GET', url: API_ROUTES.leagues.detail(league.id), headers: commissioner.headers });

    expect(res.statusCode).toBe(200);
    const parsed = LeagueContextResponseSchema.parse(res.json()).league;
    expect(new Date(parsed.planRenewsAt).getTime()).toBeGreaterThan(Date.now());
    expect(parsed.giftEndsAt).toBeNull();
  });

  it('moves a league its commissioner moved to Free up to the gift plan when its gift is extended to a date sooner than its stored one, keeping the later date and logging no date move', async () => {
    const { commissioner, league } = await createLeague();
    const rootAdmin = await createTestUser({ displayName: 'Sooner Gift Root Admin', isRootAdmin: true });
    const storedRenewsAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
    await getPrisma().league.update({ where: { id: league.id }, data: { planRenewsAt: storedRenewsAt } });
    await getApp().inject({
      method: 'PUT',
      url: API_ROUTES.leagues.plan(league.id),
      headers: commissioner.headers,
      payload: { plan: LeaguePlan.FREE },
    });

    const res = await getApp().inject({
      method: 'PUT',
      url: `${API_ROUTES.leagues.detail(league.id)}/customer-plan`,
      headers: rootAdmin.headers,
      payload: { extendRenewalMonths: 3 },
    });

    expect(res.statusCode).toBe(200);
    const parsed = LeagueResponseSchema.parse(res.json()).league;
    expect(parsed.planEntitlements.plan).toBe(LeaguePlan.PREMIUM);
    expect(new Date(parsed.planRenewsAt).getTime()).toBe(storedRenewsAt.getTime());
    expect(await getPrisma().leaguePlanChange.findFirst({ where: { leagueId: league.id }, orderBy: { changedAt: 'desc' } })).toEqual(expect.objectContaining({
      fromPlan: LeaguePlan.FREE, toPlan: LeaguePlan.PREMIUM, changeReason: LeaguePlanChangeReason.GIFT_RESTORED, changedById: rootAdmin.user.id,
    }));
    expect(await getPrisma().leaguePlanRenewalChange.count({ where: { leagueId: league.id } })).toBe(0);
  });

  it('extends the gift of an inactive league too, so the league comes back with it, leaving it inactive', async () => {
    const { league } = await createLeague();
    const rootAdmin = await createTestUser({ displayName: 'Inactive Gift Root Admin', isRootAdmin: true });
    const before = await getPrisma().league.update({ where: { id: league.id }, data: { status: LeagueStatus.INACTIVE } });

    const res = await getApp().inject({
      method: 'PUT',
      url: `${API_ROUTES.leagues.detail(league.id)}/customer-plan`,
      headers: rootAdmin.headers,
      payload: { extendRenewalMonths: 12 },
    });

    expect(res.statusCode).toBe(200);
    const after = await getPrisma().league.findUniqueOrThrow({ where: { id: league.id } });
    expect(after.status).toBe(LeagueStatus.INACTIVE);
    expect(after.planRenewsAt.getTime()).toBeGreaterThan(before.planRenewsAt.getTime());
  });

  it('takes an extension of 24 months and refuses zero or 25 with 400', async () => {
    const { league } = await createLeague();
    const rootAdmin = await createTestUser({ displayName: 'Gift Root Admin', isRootAdmin: true });

    for (const [months, status] of [[0, 400], [25, 400], [24, 200]] as const) {
      const res = await getApp().inject({
        method: 'PUT',
        url: `${API_ROUTES.leagues.detail(league.id)}/customer-plan`,
        headers: rootAdmin.headers,
        payload: { extendRenewalMonths: months },
      });
      expect(res.statusCode).toBe(status);
    }
  });

  it('extends every running gift that ends sooner, leaving ended ones and leagues moved off the gift plan alone and logging each move', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Gift Root Admin', isRootAdmin: true });
    const { league: running } = await createLeague();
    const { league: ended } = await createLeague();
    const { league: leftGift } = await createLeague();
    const endedAt = new Date(Date.now() - 24 * 60 * 60_000);
    await getPrisma().league.update({ where: { id: ended.id }, data: { planRenewsAt: endedAt } });
    // A league its commissioner moved to Free keeps its renewal date ahead, but has no gift running.
    await getPrisma().league.update({ where: { id: leftGift.id }, data: { plan: LeaguePlan.FREE } });
    const leftGiftRenewsAt = (await getPrisma().league.findUniqueOrThrow({ where: { id: leftGift.id } })).planRenewsAt;

    const res = await getApp().inject({
      method: 'POST',
      url: `${API_ROUTES.leagues.list}plan-renewals/extend`,
      headers: rootAdmin.headers,
      payload: { months: 12 },
    });

    expect(res.statusCode).toBe(200);
    const body = ExtendRunningPlanRenewalsResponseSchema.parse(res.json());
    expect(body.extendedCount).toBeGreaterThanOrEqual(1);
    const renewsAt = new Date(body.renewsAt);
    expect((await getPrisma().league.findUniqueOrThrow({ where: { id: running.id } })).planRenewsAt).toEqual(renewsAt);
    expect((await getPrisma().league.findUniqueOrThrow({ where: { id: ended.id } })).planRenewsAt).toEqual(endedAt);
    expect(await getPrisma().leaguePlanRenewalChange.findMany({ where: { leagueId: running.id } }))
      .toEqual([expect.objectContaining({ toRenewsAt: renewsAt, changedById: rootAdmin.user.id })]);
    expect(await getPrisma().leaguePlanRenewalChange.count({ where: { leagueId: ended.id } })).toBe(0);
    expect((await getPrisma().league.findUniqueOrThrow({ where: { id: leftGift.id } })).planRenewsAt).toEqual(leftGiftRenewsAt);
    expect(await getPrisma().leaguePlanRenewalChange.count({ where: { leagueId: leftGift.id } })).toBe(0);
  });

  describe('PrismaLeagueRepository.extendRunningPlanRenewals', () => {
    it('moves each league on a running gift that ends sooner to the new date and logs its move, leaving a league moved off the gift plan alone', async () => {
      const rootAdmin = await createTestUser({ displayName: 'Gift Root Admin', isRootAdmin: true });
      const { league: running } = await createLeague();
      const { league: leftGift } = await createLeague();
      await getPrisma().league.update({ where: { id: leftGift.id }, data: { plan: LeaguePlan.FREE } });
      const before = await getPrisma().league.findUniqueOrThrow({ where: { id: running.id } });
      const later = new Date(before.planRenewsAt.getTime() + 500 * 24 * 60 * 60_000);

      const extended = await integrationAdapters().leagues
        .extendRunningPlanRenewals({ renewsAt: later, now: new Date(), changedById: rootAdmin.user.id, giftPlan: LeaguePlan.PREMIUM });

      expect(extended).toBeGreaterThanOrEqual(1);
      expect((await getPrisma().league.findUniqueOrThrow({ where: { id: running.id } })).planRenewsAt).toEqual(later);
      expect(await getPrisma().leaguePlanRenewalChange.findMany({ where: { leagueId: running.id } }))
        .toEqual([expect.objectContaining({ fromRenewsAt: before.planRenewsAt, toRenewsAt: later, changedById: rootAdmin.user.id })]);
      expect(await getPrisma().leaguePlanRenewalChange.count({ where: { leagueId: leftGift.id } })).toBe(0);
    });
  });

  describe('PrismaLeagueRepository.extendPlanRenewal', () => {
    it('moves a league to a later renewal date and logs the move from its stored date, the plan unchanged', async () => {
      const { league } = await createLeague();
      const rootAdmin = await createTestUser({ displayName: 'Gift Root Admin', isRootAdmin: true });
      const before = await getPrisma().league.findUniqueOrThrow({ where: { id: league.id } });
      const later = new Date(before.planRenewsAt.getTime() + 90 * 24 * 60 * 60_000);

      const extended = await integrationAdapters().leagues
        .extendPlanRenewal(league.id, { renewsAt: later, changedById: rootAdmin.user.id, giftPlan: LeaguePlan.PREMIUM });

      expect(extended).toMatchObject({ id: league.id, plan: LeaguePlan.PREMIUM, planRenewsAt: later });
      expect(await getPrisma().leaguePlanRenewalChange.findMany({ where: { leagueId: league.id } }))
        .toEqual([expect.objectContaining({ fromRenewsAt: before.planRenewsAt, toRenewsAt: later, changedById: rootAdmin.user.id })]);
      expect(await getPrisma().leaguePlanChange.count({ where: { leagueId: league.id, changeReason: LeaguePlanChangeReason.GIFT_RESTORED } })).toBe(0);
    });

    it('answers null for a league that does not exist, writing nothing', async () => {
      const rootAdmin = await createTestUser({ displayName: 'Gift Root Admin', isRootAdmin: true });
      const missing = randomUUID();

      const extended = await integrationAdapters().leagues
        .extendPlanRenewal(missing, { renewsAt: new Date(), changedById: rootAdmin.user.id, giftPlan: LeaguePlan.PREMIUM });

      expect(extended).toBeNull();
      expect(await getPrisma().leaguePlanRenewalChange.count({ where: { leagueId: missing } })).toBe(0);
    });

    it('brings the gift plan back to a league below it and logs the restore, leaving another league on its plan', async () => {
      const { league } = await createLeague();
      const { league: bystander } = await createLeague();
      const rootAdmin = await createTestUser({ displayName: 'Gift Root Admin', isRootAdmin: true });
      await getPrisma().league.updateMany({ where: { id: { in: [league.id, bystander.id] } }, data: { plan: LeaguePlan.FREE } });
      const before = await getPrisma().league.findUniqueOrThrow({ where: { id: league.id } });

      const extended = await integrationAdapters().leagues
        .extendPlanRenewal(league.id, { renewsAt: before.planRenewsAt, changedById: rootAdmin.user.id, giftPlan: LeaguePlan.PREMIUM });

      expect(extended).toMatchObject({ id: league.id, plan: LeaguePlan.PREMIUM });
      expect(await getPrisma().leaguePlanChange.findMany({ where: { leagueId: league.id, changeReason: LeaguePlanChangeReason.GIFT_RESTORED } }))
        .toEqual([expect.objectContaining({ fromPlan: LeaguePlan.FREE, toPlan: LeaguePlan.PREMIUM, changedById: rootAdmin.user.id })]);
      expect(await getPrisma().leaguePlanRenewalChange.count({ where: { leagueId: league.id } })).toBe(0);
      expect((await getPrisma().league.findUniqueOrThrow({ where: { id: bystander.id } })).plan).toBe(LeaguePlan.FREE);
    });
  });

  it('lets an extension that starts while another write holds the league wait for it, then log the move from the date that write left', async () => {
    const { league } = await createLeague();
    const rootAdmin = await createTestUser({ displayName: 'Gift Root Admin', isRootAdmin: true });
    const repo = integrationAdapters().leagues;
    const movedMeanwhile = new Date(Date.now() + 200 * 24 * 60 * 60_000);
    const later = new Date(Date.now() + 400 * 24 * 60 * 60_000);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let moved: () => void = () => undefined;
    const movedSignal = new Promise<void>((resolve) => { moved = resolve; });

    const holder = getPrisma().$transaction(async (tx) => {
      await tx.league.update({ where: { id: league.id }, data: { planRenewsAt: movedMeanwhile } });
      moved();
      await held;
    });
    await movedSignal;
    const extendOne = repo.extendPlanRenewal(league.id, { renewsAt: later, changedById: rootAdmin.user.id, giftPlan: LeaguePlan.PREMIUM });
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await holder;

    await expect(extendOne).resolves.toMatchObject({ planRenewsAt: later });
    expect(await getPrisma().leaguePlanRenewalChange.findMany({ where: { leagueId: league.id } }))
      .toEqual([expect.objectContaining({ fromRenewsAt: movedMeanwhile, toRenewsAt: later })]);
  });

  it('lets an extend-all that starts while another write holds a running league wait for it, then log that league\'s move from the date that write left', async () => {
    const { league } = await createLeague();
    const rootAdmin = await createTestUser({ displayName: 'Gift Root Admin', isRootAdmin: true });
    const repo = integrationAdapters().leagues;
    const movedMeanwhile = new Date(Date.now() + 200 * 24 * 60 * 60_000);
    const later = new Date(Date.now() + 400 * 24 * 60 * 60_000);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let moved: () => void = () => undefined;
    const movedSignal = new Promise<void>((resolve) => { moved = resolve; });

    const holder = getPrisma().$transaction(async (tx) => {
      await tx.league.update({ where: { id: league.id }, data: { planRenewsAt: movedMeanwhile } });
      moved();
      await held;
    });
    await movedSignal;
    const extendAll = repo.extendRunningPlanRenewals({ renewsAt: later, now: new Date(), changedById: rootAdmin.user.id, giftPlan: LeaguePlan.PREMIUM });
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await holder;

    await expect(extendAll).resolves.toBeGreaterThanOrEqual(1);
    expect(await getPrisma().leaguePlanRenewalChange.findMany({ where: { leagueId: league.id } }))
      .toEqual([expect.objectContaining({ fromRenewsAt: movedMeanwhile, toRenewsAt: later })]);
  });

  it('moves every league whose preview period has ended to Free, logged as made by no one, once, leaving a running gift alone', async () => {
    const repo = integrationAdapters().leagues;
    const { league: ended } = await createLeague();
    const { league: running } = await createLeague();
    const now = new Date();
    await getPrisma().league.update({ where: { id: ended.id }, data: { planRenewsAt: new Date(now.getTime() - 60_000) } });

    const moved = await repo.moveEndedPlansToFree(now);
    const again = await repo.moveEndedPlansToFree(now);

    expect(moved).toContainEqual({ leagueId: ended.id, fromPlan: LeaguePlan.PREMIUM });
    expect(moved.map((league) => league.leagueId)).not.toContain(running.id);
    expect(again.map((league) => league.leagueId)).not.toContain(ended.id);
    expect((await getPrisma().league.findUniqueOrThrow({ where: { id: ended.id } })).plan).toBe(LeaguePlan.FREE);
    expect((await getPrisma().league.findUniqueOrThrow({ where: { id: running.id } })).plan).toBe(LeaguePlan.PREMIUM);
    expect(await getPrisma().leaguePlanChange.findMany({ where: { leagueId: ended.id } }))
      .toEqual([expect.objectContaining({ fromPlan: LeaguePlan.PREMIUM, toPlan: LeaguePlan.FREE, changedById: null })]);
    expect(await getPrisma().leaguePlanChange.count({ where: { leagueId: running.id } })).toBe(0);
  });

  it('stamps each move to Free with the time the sweep picked the league by, not the database clock', async () => {
    const repo = integrationAdapters().leagues;
    const { league } = await createLeague();
    const sweptAt = new Date(Date.now() - 60 * 60_000);
    await getPrisma().league.update({ where: { id: league.id }, data: { planRenewsAt: new Date(sweptAt.getTime() - 60_000) } });

    await repo.moveEndedPlansToFree(sweptAt);

    expect(await getPrisma().leaguePlanChange.findMany({ where: { leagueId: league.id } }))
      .toEqual([expect.objectContaining({ toPlan: LeaguePlan.FREE, changedAt: sweptAt })]);
  });

  it('leaves an ended league on its plan when an extension holding it commits while the move to Free waits', async () => {
    const repo = integrationAdapters().leagues;
    const { league } = await createLeague();
    const now = new Date();
    await getPrisma().league.update({ where: { id: league.id }, data: { planRenewsAt: new Date(now.getTime() - 60_000) } });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let extended: () => void = () => undefined;
    const extendedSignal = new Promise<void>((resolve) => { extended = resolve; });

    const holder = getPrisma().$transaction(async (tx) => {
      await tx.league.update({ where: { id: league.id }, data: { planRenewsAt: new Date(now.getTime() + 90 * 24 * 60 * 60_000) } });
      extended();
      await held;
    });
    await extendedSignal;
    const move = repo.moveEndedPlansToFree(now);
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await holder;

    expect((await move).map((moved) => moved.leagueId)).not.toContain(league.id);
    expect((await getPrisma().league.findUniqueOrThrow({ where: { id: league.id } })).plan).toBe(LeaguePlan.PREMIUM);
    expect(await getPrisma().leaguePlanChange.count({ where: { leagueId: league.id } })).toBe(0);
  });

  describe('PrismaLeagueRepository.findPlansEndingBetween', () => {
    it('finds the active leagues not on Free whose preview period ends within the window, soonest first, for the reminders', async () => {
      const repo = integrationAdapters().leagues;
      const now = new Date();
      const at = (days: number) => new Date(now.getTime() + days * 24 * 60 * 60_000);
      const { league: inWeek } = await createLeague();
      const { league: tomorrow } = await createLeague();
      const { league: free } = await createLeague();
      const { league: inactive } = await createLeague();
      const { league: later } = await createLeague();
      await getPrisma().league.update({ where: { id: inWeek.id }, data: { planRenewsAt: at(7) } });
      await getPrisma().league.update({ where: { id: tomorrow.id }, data: { planRenewsAt: at(1), plan: LeaguePlan.PRO } });
      await getPrisma().league.update({ where: { id: free.id }, data: { planRenewsAt: at(2), plan: LeaguePlan.FREE } });
      await getPrisma().league.update({ where: { id: inactive.id }, data: { planRenewsAt: at(2) } });
      await asWriteRoute(() => integrationAdapters().leagues.inactivate(inactive.id));
      await getPrisma().league.update({ where: { id: later.id }, data: { planRenewsAt: at(40) } });
      const mine = new Set([inWeek.id, tomorrow.id, free.id, inactive.id, later.id]);

      const ending = await repo.findPlansEndingBetween(now, at(31));

      expect(ending.filter((league) => mine.has(league.id)).map((league) => league.id)).toEqual([tomorrow.id, inWeek.id]);
    });

    it('findWithPlanEndingBetween reads the one league asked about while its preview period ends within the window, and none for one on Free or ending later', async () => {
      const repo = integrationAdapters().leagues;
      const now = new Date();
      const at = (days: number) => new Date(now.getTime() + days * 24 * 60 * 60_000);
      const { league: asked } = await createLeague();
      const { league: later } = await createLeague();
      const { league: free } = await createLeague();
      await getPrisma().league.update({ where: { id: asked.id }, data: { planRenewsAt: at(7) } });
      await getPrisma().league.update({ where: { id: later.id }, data: { planRenewsAt: at(40) } });
      await getPrisma().league.update({ where: { id: free.id }, data: { planRenewsAt: at(7), plan: LeaguePlan.FREE } });

      const found = await Promise.all([asked, later, free].map(({ id }) => repo.findWithPlanEndingBetween(id, now, at(31))));

      expect(found.map((league) => league?.id ?? null)).toEqual([asked.id, null, null]);
    });
  });

  it('refuses a commissioner extending every gift with 403', async () => {
    const { commissioner } = await createLeague();

    const res = await getApp().inject({
      method: 'POST',
      url: `${API_ROUTES.leagues.list}plan-renewals/extend`,
      headers: commissioner.headers,
      payload: { months: 12 },
    });

    expect(res.statusCode).toBe(403);
  });

  it('lets a visitor without a session read the plan list, for the public Plans page', async () => {
    const res = await getApp().inject({ method: 'GET', url: API_ROUTES.plans.list });

    expect(res.statusCode).toBe(200);
    expect(LeaguePlanListResponseSchema.parse(res.json()).plans).toHaveLength(4);
  });
});
