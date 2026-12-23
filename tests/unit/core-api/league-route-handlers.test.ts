/**
 * The league route handlers (#1482), called with a stand-in league service, plan service and
 * repositories: who may list which leagues, the league context a read answers with and when it
 * refuses, the status each refusal is sent with, and that an error the handler does not own
 * reaches the global error handler unchanged.
 */
import type { OpenContestsSummary } from '../../../packages/core-api/src/modules/contests/service';
import { expect } from '@jest/globals';
import { LeagueIconKey, LeagueMembershipStatus, LeagueRole, PlanFeature, SquadMembershipStatus } from '@poolmaster/shared/domain';
import { LeaguePlanService } from '../../../packages/core-api/src/modules/plans/league-plan-service';
import { PlanFeatureNotIncludedError } from '../../../packages/core-api/src/modules/plans/plan-feature-error';
import { createLeagueHandlers } from '../../../packages/core-api/src/modules/leagues/handler';
import { LeagueNotFoundError, LeagueOperationError, LeagueService } from '../../../packages/core-api/src/modules/leagues/service';
import { buildLeague, buildMembership, buildUser } from '../../factories';
import { authUser, callHandler, stubRequest } from '../../support/handler-call';
import { platinumEntitlements } from '../../support/plan-entitlements';
import { fakeSquadMembershipRepo, fakeSquadRepo, fakeUserRepo } from '../../support/repo-fakes';
import { stubInstance } from '../../support/stub-instance';

const AT = new Date('2026-04-10T12:00:00.000Z');
const boom = new Error('database down');
const league = buildLeague({ id: 'league-1', leagueCode: 'OFFICE' });
const membership = buildMembership({ leagueId: 'league-1', userId: 'user-1', status: LeagueMembershipStatus.ACTIVE });
const counts = { memberCount: 4, activeContestCount: 2 };
const squadEdge = {
  id: 'sm-1', squadId: 'squad-1', leagueId: 'league-1', userId: 'user-1', status: SquadMembershipStatus.ACTIVE,
  joinedAt: AT, createdAt: AT, updatedAt: AT, squadName: 'The Squad',
};
const me = authUser('user-1');
const admin = authUser('admin', { isRootAdmin: true });

function leagueService(overrides: Partial<LeagueService> = {}) {
  const defaults = {
    listLeagues: jest.fn((..._args: unknown[]) => Promise.resolve([
      { league, membership, ...counts },
      { league: buildLeague({ id: 'league-2' }), membership: null, ...counts },
    ])),
    createLeague: jest.fn((..._args: unknown[]) => Promise.resolve({ league, membership })),
    getLeagueForViewer: jest.fn((..._args: unknown[]) => Promise.resolve({ league, membership })),
    getLeagueByCodeForViewer: jest.fn((..._args: unknown[]) => Promise.resolve({ league, membership })),
    countActivityFor: jest.fn((..._args: unknown[]) => Promise.resolve(counts)),
    inactivateLeague: jest.fn((..._args: unknown[]) => Promise.resolve(league)),
    activateLeague: jest.fn((..._args: unknown[]) => Promise.resolve(league)),
    updateLeagueDetails: jest.fn((..._args: unknown[]) => Promise.resolve(league)),
    updateCupSettings: jest.fn((..._args: unknown[]) => Promise.resolve(league)),
    deleteInactiveLeague: jest.fn((..._args: unknown[]) => Promise.resolve()),
  } satisfies Partial<LeagueService>;
  return Object.assign(defaults, overrides);
}
function planService(overrides: Partial<LeaguePlanService> = {}) {
  const defaults = {
    changePlan: jest.fn((..._args: unknown[]) => Promise.resolve(league)),
    extendRenewal: jest.fn((..._args: unknown[]) => Promise.resolve(league)),
    extendRunningRenewals: jest.fn((..._args: unknown[]) => Promise.resolve({ extendedCount: 3, renewsAt: AT })),
    saveAsRootAdmin: jest.fn((..._args: unknown[]) => Promise.resolve(league)),
  } satisfies Partial<LeaguePlanService>;
  return Object.assign(defaults, overrides);
}
interface Repos { viewer?: boolean; squadEdge?: boolean; openContests?: Map<string, OpenContestsSummary> }
function handlersOver(service = leagueService(), plans = planService(), repos: Repos = {}) {
  const { viewer = true, squadEdge: hasEdge = true, openContests = new Map<string, OpenContestsSummary>() } = repos;
  const users = fakeUserRepo({ findById: (id: string) => Promise.resolve(viewer ? buildUser({ id }) : null) });
  const squads = fakeSquadRepo({ countActiveByLeague: () => Promise.resolve(5) });
  const squadMemberships = fakeSquadMembershipRepo({ findByLeagueAndUserWithSquadName: () => Promise.resolve(hasEdge ? squadEdge : null) });
  return createLeagueHandlers(
    stubInstance(LeagueService, service),
    squads,
    squadMemberships,
    users,
    platinumEntitlements(),
    stubInstance(LeaguePlanService, plans),
    { summarizeOpenContests: () => Promise.resolve(openContests) },
    () => new Date(),
  );
}

describe('league list handler', () => {
  it('lists the caller\'s own leagues with their memberships beside the leagues', async () => {
    const fake = leagueService();

    const reply = await callHandler(handlersOver(fake).listLeagues, stubRequest({ query: {}, authUser: me }));

    expect(fake.listLeagues).toHaveBeenCalledWith({ userId: 'user-1' });
    expect(reply.body).toMatchObject({
      leagues: [{ id: 'league-1', memberCount: 4, activeContestCount: 2 }, { id: 'league-2' }],
      memberships: [{ leagueId: 'league-1', user: { id: 'user-1' } }],
    });
    expect(reply.body).toHaveProperty('memberships.length', 1);
  });

  it('names the leagues where the caller holds an active commissioner membership, and no other', async () => {
    const fake = leagueService({
      listLeagues: () => Promise.resolve([
        { league, membership: buildMembership({ leagueId: 'league-1', userId: 'user-1', role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE }), ...counts },
        { league: buildLeague({ id: 'league-2' }), membership: buildMembership({ leagueId: 'league-2', userId: 'user-1', role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.INACTIVE }), ...counts },
        { league: buildLeague({ id: 'league-3' }), membership: buildMembership({ leagueId: 'league-3', userId: 'user-1' }), ...counts },
        { league: buildLeague({ id: 'league-4' }), membership: null, ...counts },
      ]),
    });

    const reply = await callHandler(handlersOver(fake).listLeagues, stubRequest({ query: {}, authUser: admin }));

    expect(reply.body).toMatchObject({ commissionerLeagueIds: ['league-1'], runningLeagueIds: ['league-1'], runsOnlyInactiveLeagues: false });
  });

  it('answers what each league has open as the contest service sums it, in league order, leaving out a league with nothing open', async () => {
    const fake = leagueService();
    const closesAt = new Date('2099-05-01T12:00:00.000Z');
    const openContests = new Map([['league-2', { openCount: 3, closesAt }], ['league-1', { openCount: 1, closesAt: null }]]);

    const reply = await callHandler(handlersOver(fake, planService(), { openContests }).listLeagues, stubRequest({ query: {}, authUser: me }));

    expect(reply.body).toMatchObject({ openContests: [
      { leagueId: 'league-1', openCount: 1, closesAt: null },
      { leagueId: 'league-2', openCount: 3, closesAt: closesAt.toISOString() },
    ] });
  });

  it('sends no memberships when the viewer\'s user record is gone', async () => {
    const fake = leagueService();

    const reply = await callHandler(handlersOver(fake, planService(), { viewer: false }).listLeagues, stubRequest({ query: {}, authUser: me }));

    expect(reply.body).toMatchObject({ memberships: [] });
  });

  it('refuses a list with no session with 401 AUTH_SESSION_REQUIRED, reading nothing', async () => {
    const fake = leagueService();

    const reply = await callHandler(handlersOver(fake).listLeagues, stubRequest({ query: {} }));

    expect(reply).toMatchObject({ statusCode: 401, body: { error: { code: 'AUTH_SESSION_REQUIRED' } } });
    expect(fake.listLeagues).not.toHaveBeenCalled();
  });
});

describe('league create handler', () => {
  it('creates a league with 201, the creator\'s membership and their default squad', async () => {
    const fake = leagueService();

    const reply = await callHandler(handlersOver(fake).createLeague, stubRequest({
      body: { name: 'Office', leagueCode: 'OFFICE', description: ' Pool ' }, authUser: me,
    }));

    expect(fake.createLeague).toHaveBeenCalledWith({ createdBy: 'user-1', name: 'Office', leagueCode: 'OFFICE', description: ' Pool ' });
    expect(reply).toMatchObject({
      statusCode: 201,
      body: {
        league: { id: 'league-1', memberCount: 1, activeContestCount: 0 },
        membership: { leagueId: 'league-1' },
        squadMembership: { squadId: 'squad-1', user: { id: 'user-1' } },
        squadName: 'The Squad',
        activeTeamCount: 5,
      },
    });
  });

  it('answers a create whose creator cannot be read back with no membership and no squad edge', async () => {
    const reply = await callHandler(handlersOver(leagueService(), planService(), { viewer: false }).createLeague, stubRequest({
      body: { name: 'Office', leagueCode: 'OFFICE' }, authUser: me,
    }));

    expect(reply.body).toMatchObject({ membership: null, squadMembership: null, squadName: null });
  });

  it('answers that the creator manages the league they created, as its commissioner', async () => {
    const commissioner = buildMembership({ leagueId: 'league-1', userId: 'user-1', role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE });
    const fake = leagueService({ createLeague: () => Promise.resolve({ league, membership: commissioner }) });

    const reply = await callHandler(handlersOver(fake).createLeague, stubRequest({
      body: { name: 'Office', leagueCode: 'OFFICE' }, authUser: me,
    }));

    expect(reply.body).toMatchObject({ managesLeague: true, seesSetupGuide: true });
  });

  it('refuses a create with no session with 401 AUTH_SESSION_REQUIRED', async () => {
    const fake = leagueService();

    const reply = await callHandler(handlersOver(fake).createLeague, stubRequest({ body: { name: 'Office', leagueCode: 'OFFICE' } }));

    expect(reply).toMatchObject({ statusCode: 401, body: { error: { code: 'AUTH_SESSION_REQUIRED' } } });
    expect(fake.createLeague).not.toHaveBeenCalled();
  });
});

describe.each([
  ['getLeague', 'getLeagueForViewer', { id: 'league-1' }],
  ['getLeagueByCode', 'getLeagueByCodeForViewer', { leagueCode: 'OFFICE' }],
] as const)('league context handler %s', (handler, method, params) => {
  it('answers an active member with the league, their membership, their squad and the counts', async () => {
    const reply = await callHandler(handlersOver()[handler], stubRequest({ params, authUser: me }));

    expect(reply).toMatchObject({
      statusCode: 200,
      body: {
        league: { id: 'league-1', memberCount: 4 },
        membership: { leagueId: 'league-1', user: { id: 'user-1' } },
        squadMembership: { squadId: 'squad-1' },
        squadName: 'The Squad',
        activeTeamCount: 5,
      },
    });
  });

  it('answers a member with no squad with no squad edge', async () => {
    const reply = await callHandler(handlersOver(leagueService(), planService(), { squadEdge: false })[handler], stubRequest({ params, authUser: me }));

    expect(reply.body).toMatchObject({ membership: { leagueId: 'league-1' }, squadMembership: null, squadName: null });
  });

  it('lets a root admin read a league they left or never joined, with no membership edge', async () => {
    const inactive = buildMembership({ leagueId: 'league-1', userId: 'admin', status: LeagueMembershipStatus.INACTIVE });
    const left = handlersOver(leagueService({ [method]: () => Promise.resolve({ league, membership: inactive }) }));
    const never = handlersOver(leagueService({ [method]: () => Promise.resolve({ league, membership: null }) }));

    for (const handlers of [left, never]) {
      expect(await callHandler(handlers[handler], stubRequest({ params, authUser: admin }))).toMatchObject({ statusCode: 200, body: { membership: null } });
    }
  });

  it.each([
    ['a member', me, membership, false, false],
    ['an active commissioner', me, buildMembership({ leagueId: 'league-1', userId: 'user-1', role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE }), true, true],
    ['a root admin with no membership', admin, null, true, false],
    ['a root admin whose commissioner membership ended', admin, buildMembership({ leagueId: 'league-1', userId: 'admin', role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.INACTIVE }), true, false],
  ] as const)('answers whether %s manages the league, and sees the setup guide only with an active commissioner membership of their own', async (_label, user, found, manages, seesGuide) => {
    const handlers = handlersOver(leagueService({ [method]: () => Promise.resolve({ league, membership: found }) }));

    const reply = await callHandler(handlers[handler], stubRequest({ params, authUser: user }));

    expect(reply).toMatchObject({ statusCode: 200, body: { managesLeague: manages, seesSetupGuide: seesGuide } });
  });

  it.each([
    ['no session with 401 AUTH_SESSION_REQUIRED', undefined, { league, membership }, 401, 'AUTH_SESSION_REQUIRED'],
    ['a missing league with 404 LEAGUE_NOT_FOUND', me, null, 404, 'LEAGUE_NOT_FOUND'],
  // A non-member or former member never reaches the handler: their `LEAGUE_MEMBER` access refuses them
  // on both routes (league-permissions.test.ts; for the code, #2825).
  ])('refuses %s', async (_label, user, found, status, code) => {
    const handlers = handlersOver(leagueService({ [method]: () => Promise.resolve(found) }));

    const reply = await callHandler(handlers[handler], stubRequest({ params, authUser: user }));

    expect(reply).toMatchObject({ statusCode: status, body: { error: { code } } });
  });
});

const writes = {
  inactivateLeague: { method: 'inactivateLeague', request: () => stubRequest({ params: { id: 'league-1' }, authUser: admin }) },
  activateLeague: { method: 'activateLeague', request: () => stubRequest({ params: { id: 'league-1' }, authUser: admin }) },
  updateLeagueDetails: { method: 'updateLeagueDetails', request: () => stubRequest({ params: { id: 'league-1' }, body: { description: 'New' }, authUser: me }) },
  updateLeagueCupSettings: { method: 'updateCupSettings', request: () => stubRequest({ params: { id: 'league-1' }, body: { cupPointsScale: 'STANDARD' }, authUser: me }) },
  deleteLeague: { method: 'deleteInactiveLeague', request: () => stubRequest({ params: { id: 'league-1' }, body: { leagueCode: 'OFFICE' }, authUser: admin }) },
} as const;
type Write = keyof typeof writes;
const writeNames = Object.keys(writes) as Write[];

describe('league write handlers', () => {
  it.each(writeNames)('%s answers with the changed league and its counts read back', async (handler) => {
    const fake = leagueService();
    const { request } = writes[handler];

    const reply = await callHandler(handlersOver(fake)[handler], request());

    expect(reply.statusCode).toBe(200);
    expect(reply.body).toEqual(handler === 'deleteLeague' ? { success: true } : { league: expect.objectContaining({ id: 'league-1', memberCount: 4 }) as unknown });
  });

  it('passes the league, the details and the confirming code on to the service', async () => {
    const details = { name: 'Renamed', iconKey: LeagueIconKey.GOLF_FLAG };
    const cupSettings = { cupName: 'Office Cup', platformPointsProfileId: 'points-standard', customPoints: null, platformChampionshipProfileId: 'champ-all', hallOfLameVisible: true };
    const fake = leagueService();
    const handlers = handlersOver(fake);

    await callHandler(handlers.updateLeagueDetails, stubRequest({ params: { id: 'league-1' }, body: details }));
    await callHandler(handlers.updateLeagueCupSettings, stubRequest({ params: { id: 'league-1' }, body: cupSettings }));
    for (const handler of ['inactivateLeague', 'activateLeague', 'deleteLeague'] as const) {
      await callHandler(handlers[handler], stubRequest({ params: { id: 'league-1' }, body: { leagueCode: 'OFFICE' } }));
    }

    expect(fake.updateLeagueDetails).toHaveBeenCalledWith('league-1', details);
    expect(fake.updateCupSettings).toHaveBeenCalledWith('league-1', cupSettings, expect.any(Set));
    expect(fake.deleteInactiveLeague).toHaveBeenCalledWith('league-1', 'OFFICE');
  });

  it.each(writeNames)('%s answers a missing league with 404 LEAGUE_NOT_FOUND', async (handler) => {
    const { method, request } = writes[handler];
    const handlers = handlersOver(leagueService({ [method]: () => Promise.reject(new LeagueNotFoundError('league-1')) }));

    await expect(callHandler(handlers[handler], request())).rejects.toMatchObject({ statusCode: 404, code: 'LEAGUE_NOT_FOUND' });
  });

  it.each(writeNames)('%s answers a refused change with the error\'s own status and code', async (handler) => {
    const { method, request } = writes[handler];
    const handlers = handlersOver(leagueService({ [method]: () => Promise.reject(new LeagueOperationError('Still active', 'LEAGUE_DELETE_REQUIRES_INACTIVE', 409)) }));

    await expect(callHandler(handlers[handler], request())).rejects.toMatchObject({ statusCode: 409, code: 'LEAGUE_DELETE_REQUIRES_INACTIVE' });
  });

  it.each(writeNames)('%s passes an unexpected failure on to the global error handler', async (handler) => {
    const { method, request } = writes[handler];
    const handlers = handlersOver(leagueService({ [method]: () => Promise.reject(boom) }));

    await expect(callHandler(handlers[handler], request())).rejects.toBe(boom);
  });

  it('refuses cup settings the league\'s plan does not include with 403 PLAN_FEATURE_NOT_INCLUDED', async () => {
    const handlers = handlersOver(leagueService({ updateCupSettings: () => Promise.reject(new PlanFeatureNotIncludedError(PlanFeature.CUP_STANDINGS)) }));

    const reply = await callHandler(handlers.updateLeagueCupSettings, writes.updateLeagueCupSettings.request());

    expect(reply).toMatchObject({ statusCode: 403, body: { error: { code: 'PLAN_FEATURE_NOT_INCLUDED', details: { feature: PlanFeature.CUP_STANDINGS } } } });
  });
});

describe('league plan handlers', () => {
  const planChange = (user = me) => stubRequest({ params: { id: 'league-1' }, body: { plan: 'PRO' }, authUser: user });
  const renewal = (user = admin) => stubRequest({ params: { id: 'league-1' }, body: { months: 6 }, authUser: user });

  it('changes a league\'s plan as the caller, answering with the league', async () => {
    const plans = planService();

    const asMember = await callHandler(handlersOver(leagueService(), plans).updateLeaguePlan, planChange(me));
    await callHandler(handlersOver(leagueService(), plans).updateLeaguePlan, planChange(admin));

    expect(plans.changePlan.mock.calls).toEqual([
      ['league-1', 'PRO', { userId: 'user-1', isRootAdmin: false }],
      ['league-1', 'PRO', { userId: 'admin', isRootAdmin: true }],
    ]);
    expect(asMember.body).toMatchObject({ league: { id: 'league-1' } });
  });

  it.each([
    ['a missing league with 404 LEAGUE_NOT_FOUND', new LeagueNotFoundError('league-1'), 404, 'LEAGUE_NOT_FOUND'],
    ['a refused change with its own status and code', new LeagueOperationError('Not yours', 'LEAGUE_PLAN_NOT_AVAILABLE', 403), 403, 'LEAGUE_PLAN_NOT_AVAILABLE'],
  ])('answers a plan change for %s', async (_label, error, status, code) => {
    const handlers = handlersOver(leagueService(), planService({ changePlan: () => Promise.reject(error) }));

    await expect(callHandler(handlers.updateLeaguePlan, planChange())).rejects.toMatchObject({ statusCode: status, code });
  });

  it('extends a league\'s plan renewal as the root admin, and every running renewal at once', async () => {
    const plans = planService();
    const handlers = handlersOver(leagueService(), plans);

    const one = await callHandler(handlers.extendLeaguePlanRenewal, renewal(admin));
    const all = await callHandler(handlers.extendRunningPlanRenewals, stubRequest({ body: { months: 6 }, authUser: admin }));

    expect(plans.extendRenewal).toHaveBeenCalledWith('league-1', 6, 'admin');
    expect(plans.extendRunningRenewals).toHaveBeenCalledWith(6, 'admin');
    expect(one.body).toMatchObject({ league: { id: 'league-1' } });
    expect(all.body).toEqual({ extendedCount: 3, renewsAt: AT.toISOString() });
  });

  it('saves a league\'s plan and gifted plan end in one call as the root admin, answering with the league', async () => {
    const plans = planService();

    const answer = await callHandler(handlersOver(leagueService(), plans).updateCustomerLeaguePlan, stubRequest({
      params: { id: 'league-1' }, body: { plan: 'PREMIUM', extendRenewalMonths: 6 }, authUser: admin,
    }));

    expect(plans.saveAsRootAdmin).toHaveBeenCalledWith('league-1', { plan: 'PREMIUM', extendRenewalMonths: 6 }, 'admin');
    expect(answer.body).toMatchObject({ league: { id: 'league-1' } });
  });

  it('answers a renewal extension for a missing league with 404 LEAGUE_NOT_FOUND', async () => {
    const handlers = handlersOver(leagueService(), planService({ extendRenewal: () => Promise.reject(new LeagueNotFoundError('league-1')) }));

    await expect(callHandler(handlers.extendLeaguePlanRenewal, renewal())).rejects.toMatchObject({ statusCode: 404, code: 'LEAGUE_NOT_FOUND' });
  });

  it('passes an unexpected plan failure on to the global error handler', async () => {
    const handlers = handlersOver(leagueService(), planService({ changePlan: () => Promise.reject(boom), extendRenewal: () => Promise.reject(boom) }));

    await expect(callHandler(handlers.updateLeaguePlan, planChange())).rejects.toBe(boom);
    await expect(callHandler(handlers.extendLeaguePlanRenewal, renewal())).rejects.toBe(boom);
  });

  it('refuses each plan write with no session with 401 AUTH_SESSION_REQUIRED, changing nothing', async () => {
    const plans = planService();
    const handlers = handlersOver(leagueService(), plans);
    const anonymous = () => stubRequest({ params: { id: 'league-1' }, body: { plan: 'PRO', months: 6 } });

    for (const handler of ['updateLeaguePlan', 'extendLeaguePlanRenewal', 'extendRunningPlanRenewals', 'updateCustomerLeaguePlan'] as const) {
      expect(await callHandler(handlers[handler], anonymous())).toMatchObject({ statusCode: 401, body: { error: { code: 'AUTH_SESSION_REQUIRED' } } });
    }
    expect(plans.changePlan).not.toHaveBeenCalled();
    expect(plans.extendRenewal).not.toHaveBeenCalled();
    expect(plans.extendRunningRenewals).not.toHaveBeenCalled();
    expect(plans.saveAsRootAdmin).not.toHaveBeenCalled();
  });
});
