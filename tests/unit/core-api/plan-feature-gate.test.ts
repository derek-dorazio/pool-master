import { z } from 'zod';
import { refusalOfferOf } from '@poolmaster/contract/error-details';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { LeagueFeatureSwitch, LeaguePlan, LeagueRole, LeagueStatus, PlanFeature, RefusalOffer, type League } from '@poolmaster/shared/domain';
import { PlanEntitlementsService } from '../../../packages/core-api/src/modules/plans/plan-entitlements-service';
import { describePlanFeatureGate, featuresNeeded, requirePlanFeatures, type PlanFeatureGateReads } from '../../../packages/core-api/src/modules/plans/plan-feature-gate';
import { PLAN_SETTINGS } from '../../../packages/core-api/src/modules/plans/plan-settings';
import { buildLeague, buildMembership } from '../../factories';
import { fakeLogger, requestLoggers } from '../../support/fake-logger';
import { asFastifyReply, asFastifyRequest } from '../../support/fastify-doubles';
import { buildTestFastify } from '../../support/test-fastify';
import { type FastifyReply } from 'fastify';

// The plan feature gate (#948): a route whose features the league's plan lacks answers 403
// PLAN_FEATURE_NOT_INCLUDED naming the missing feature, and an earlier year also needs PAST_YEARS.

/** A reply that records the status and payload it was given. */
function createReply() {
  const recorded: { payload: unknown } = { payload: undefined };
  const reply: FastifyReply = asFastifyReply({
    statusCode: 200,
    status(code: number) {
      reply.statusCode = code;
      return reply;
    },
    send(payload?: unknown) {
      recorded.payload = payload;
      return reply;
    },
  });
  return { reply, recorded };
}

const APP = buildTestFastify();

/** The gate's reads for one league, whose only member, user-1, holds `role`. */
function readsOver(league: League, planEntitlements: PlanFeatureGateReads['planEntitlements'], role: LeagueRole = LeagueRole.MEMBER): PlanFeatureGateReads {
  return {
    planEntitlements,
    leagues: { findById: (id) => Promise.resolve(id === league.id ? league : null) },
    leagueMemberships: { findByLeagueAndUser: (leagueId, userId) => Promise.resolve(userId === 'user-1' ? buildMembership({ leagueId, userId, role }) : null) },
  };
}

function entitlementsFor(plan: LeaguePlan, overrides: Partial<Pick<League, 'championshipSwitch' | 'cupsSwitch' | 'status'>> = {}, role?: LeagueRole) {
  const league = buildLeague({ plan, ...overrides });
  const service = new PlanEntitlementsService({
    leagues: { findById: (id) => Promise.resolve(id === league.id ? league : null) },
    readConfig: () => PLAN_SETTINGS.defaults({}),
  });
  return { league, reads: readsOver(league, service, role) };
}

async function run(hook: ReturnType<typeof requirePlanFeatures>, request: { params: Record<string, unknown>; query?: Record<string, unknown>; isRootAdmin?: boolean }) {
  const { reply, recorded } = createReply();
  const logger = fakeLogger();
  await hook.call(
    APP,
    asFastifyRequest({
      authUser: { userId: 'user-1', email: 'user-1@unit.test', isRootAdmin: request.isRootAdmin ?? false, sessionId: null },
      params: request.params,
      query: request.query ?? {},
      method: 'GET',
      url: '/plan-route',
      routeOptions: { url: '/plan-route' },
      ...requestLoggers(logger),
    }),
    reply,
  );
  return { reply: { statusCode: reply.statusCode, payload: recorded.payload }, logger };
}

describe('featuresNeeded', () => {
  it('adds PAST_YEARS only for a championship year the league has closed', () => {
    expect(featuresNeeded([PlanFeature.CHAMPIONSHIP], true)).toEqual([PlanFeature.CHAMPIONSHIP, PlanFeature.PAST_YEARS]);
    expect(featuresNeeded([PlanFeature.CHAMPIONSHIP], false)).toEqual([PlanFeature.CHAMPIONSHIP]);
  });
});

describe('requirePlanFeatures', () => {
  it('lets a request through when the league\'s plan has every feature', async () => {
    const { league, reads } = entitlementsFor(LeaguePlan.PRO);

    const { reply } = await run(requirePlanFeatures(reads, [PlanFeature.CHAMPIONSHIP, PlanFeature.PAST_YEARS]), { params: { id: league.id } });

    expect(reply.payload).toBeUndefined();
  });

  it('refuses a feature the league\'s commissioners switched off with 403 LEAGUE_FEATURE_SWITCHED_OFF naming it, not the plan upsell (#2667)', async () => {
    const { league, reads } = entitlementsFor(LeaguePlan.PLATINUM, { cupsSwitch: LeagueFeatureSwitch.OFF });

    const { reply, logger } = await run(requirePlanFeatures(reads, [PlanFeature.CUP_STANDINGS]), { params: { id: league.id } });

    expect(reply.statusCode).toBe(403);
    expect(reply.payload).toEqual({
      error: { code: 'LEAGUE_FEATURE_SWITCHED_OFF', message: 'This league\'s commissioners turned this off.', details: { feature: PlanFeature.CUP_STANDINGS, offers: null } },
    });
    expect(logger.info).toHaveBeenCalledWith(
      { action: 'planFeature.gate.switchedOff', data: { leagueId: league.id, feature: PlanFeature.CUP_STANDINGS, userId: 'user-1' } },
      expect.any(String),
    );
  });

  it('refuses with 403 PLAN_FEATURE_NOT_INCLUDED naming the first missing feature, never the plan, and logs it', async () => {
    const { league, reads } = entitlementsFor(LeaguePlan.FREE);

    const { reply, logger } = await run(requirePlanFeatures(reads, [PlanFeature.CHAMPIONSHIP]), { params: { id: league.id } });

    expect(reply.statusCode).toBe(403);
    expect(reply.payload).toEqual({
      error: { code: 'PLAN_FEATURE_NOT_INCLUDED', message: 'This league\'s plan does not include this.', details: { feature: PlanFeature.CHAMPIONSHIP, offers: null } },
    });
    expect(JSON.stringify(reply.payload)).not.toMatch(/FREE|Free/);
    expect(logger.info).toHaveBeenCalledWith(
      { action: 'planFeature.gate.denied', data: { leagueId: league.id, feature: PlanFeature.CHAMPIONSHIP, userId: 'user-1' } },
      expect.any(String),
    );
  });

  it.each([
    ['a plan without the feature, SEE_PLANS', LeaguePlan.FREE, LeagueFeatureSwitch.ON, RefusalOffer.SEE_PLANS],
    ['a feature switched off, OPEN_CHAMPIONSHIP_SETTINGS', LeaguePlan.PLATINUM, LeagueFeatureSwitch.OFF, RefusalOffer.OPEN_CHAMPIONSHIP_SETTINGS],
  ])('offers a commissioner, and a root admin outside the league, the step that gets %s; a member, and anyone in an inactive league, none (#4312)', async (_case, plan, cupsSwitch, offer) => {
    const offered = async (role: LeagueRole, request: { isRootAdmin?: boolean; status?: LeagueStatus } = {}) => {
      const { league, reads } = entitlementsFor(plan, { cupsSwitch, status: request.status ?? LeagueStatus.ACTIVE }, role);
      const { reply } = await run(requirePlanFeatures(reads, [PlanFeature.CUP_STANDINGS]), { params: { id: league.id }, isRootAdmin: request.isRootAdmin });
      return refusalOfferOf(zErrorEnvelope.parse(reply.payload).error);
    };

    expect(await offered(LeagueRole.COMMISSIONER)).toBe(offer);
    expect(await offered(LeagueRole.MEMBER, { isRootAdmin: true })).toBe(offer);
    expect(await offered(LeagueRole.MEMBER)).toBeUndefined();
    expect(await offered(LeagueRole.COMMISSIONER, { status: LeagueStatus.INACTIVE })).toBeUndefined();
  });

  it('holds a root admin to the league\'s plan, so testing a lower plan shows what members see', async () => {
    const { league, reads } = entitlementsFor(LeaguePlan.FREE);

    const { reply } = await run(requirePlanFeatures(reads, [PlanFeature.RECORD_BOOK]), { params: { id: league.id }, isRootAdmin: true });

    expect(reply.statusCode).toBe(403);
  });

  it('asks for PAST_YEARS when the request reads a closed year, and not for a year still open after the calendar turned (#2021)', async () => {
    // Premium with PAST_YEARS moved up to Platinum: the championship, but only open years.
    const league = buildLeague({ plan: LeaguePlan.PREMIUM });
    const defaults = PLAN_SETTINGS.defaults({});
    const service = new PlanEntitlementsService({
      leagues: { findById: () => Promise.resolve(league) },
      readConfig: () => ({ ...defaults, features: { ...defaults.features, [PlanFeature.PAST_YEARS]: LeaguePlan.PLATINUM } }),
    });
    const closedYears = { isClosed: jest.fn(({ championshipYear }: { championshipYear: number }) => Promise.resolve(championshipYear === 2024)) };
    const hook = requirePlanFeatures(readsOver(league, service), [PlanFeature.CHAMPIONSHIP], {
      year: { yearOf: (request) => z.object({ year: z.number() }).parse(request.query).year, closedYears },
    });

    const closed = await run(hook, { params: { id: league.id }, query: { year: 2024 } });
    // 2025 is still open in 2026 while its Super Bowl is to play.
    const open = await run(hook, { params: { id: league.id }, query: { year: 2025 } });

    expect(closed.reply.statusCode).toBe(403);
    expect(closed.reply.payload).toMatchObject({ error: { details: { feature: PlanFeature.PAST_YEARS } } });
    expect(open.reply.payload).toBeUndefined();
    expect(closedYears.isClosed).toHaveBeenCalledWith({ leagueId: league.id, championshipYear: 2025 });
  });

  it('reads the year from the record a path names before gating, and asks for no year when the record names none (#961)', async () => {
    const league = buildLeague({ plan: LeaguePlan.PREMIUM });
    const defaults = PLAN_SETTINGS.defaults({});
    const service = new PlanEntitlementsService({
      leagues: { findById: () => Promise.resolve(league) },
      readConfig: () => ({ ...defaults, features: { ...defaults.features, [PlanFeature.PAST_YEARS]: LeaguePlan.PLATINUM } }),
    });
    const closedYears = { isClosed: jest.fn(() => Promise.resolve(true)) };
    const cupYears: Partial<Record<string, number>> = { 'cup-2024': 2024 };
    const hook = requirePlanFeatures(readsOver(league, service), [PlanFeature.CHAMPIONSHIP], {
      year: { yearOf: (request) => Promise.resolve(cupYears[z.object({ cupId: z.string() }).parse(request.params).cupId] ?? null), closedYears },
    });

    const closed = await run(hook, { params: { id: league.id, cupId: 'cup-2024' } });
    const unknown = await run(hook, { params: { id: league.id, cupId: 'cup-gone' } });

    expect(closed.reply.statusCode).toBe(403);
    expect(closed.reply.payload).toMatchObject({ error: { details: { feature: PlanFeature.PAST_YEARS } } });
    expect(unknown.reply.payload).toBeUndefined();
    expect(closedYears.isClosed).toHaveBeenCalledTimes(1);
  });

  it('answers 404 LEAGUE_NOT_FOUND for a league that does not exist', async () => {
    const { reads } = entitlementsFor(LeaguePlan.PLATINUM);

    const { reply } = await run(requirePlanFeatures(reads, [PlanFeature.CHAMPIONSHIP]), { params: { id: 'missing-league' } });

    expect(reply.statusCode).toBe(404);
    expect(reply.payload).toMatchObject({ error: { code: 'LEAGUE_NOT_FOUND' } });
  });

  it('fails as a fault (a 500) without reading a plan when mounted on a route that names no league', async () => {
    const forLeague = jest.fn();

    await expect(run(requirePlanFeatures(readsOver(buildLeague(), { forLeague }), [PlanFeature.CHAMPIONSHIP]), { params: {} })).rejects.toThrow('League scope used on GET /plan-route, which has no :id');

    expect(forLeague).not.toHaveBeenCalled();
  });

  it('lets a plan read that fails for any other reason through to the error handler', async () => {
    const forLeague = jest.fn().mockRejectedValue(new Error('database unavailable'));

    await expect(run(requirePlanFeatures(readsOver(buildLeague(), { forLeague }), [PlanFeature.CHAMPIONSHIP]), { params: { id: 'league-1' } }))
      .rejects.toThrow('database unavailable');
  });
});

describe('describePlanFeatureGate', () => {
  it('names the features a route needs, and PAST_YEARS for a closed year when the route reads one', () => {
    expect(describePlanFeatureGate([PlanFeature.CHAMPIONSHIP])).toContain('unless the league\'s plan has CHAMPIONSHIP (root admins too).');
    expect(describePlanFeatureGate([PlanFeature.CHAMPIONSHIP], true))
      .toContain('has CHAMPIONSHIP, PAST_YEARS for a championship year the league has closed (root admins too).');
  });
});

