/**
 * #2818 — a fresh request for each create route (one that documents 201), for the route table's
 * double-submit check: a request that succeeds when sent once, made anew on every call so the
 * single send and the double send each start from rows of their own.
 *
 * Most create routes take the request the spec's schemas generate (`requestFor`), with league A's
 * ids. A route whose request needs rows the world does not hold (a user with no team, an
 * invitation for the caller's email, a sport league of a test's own) has a builder here.
 *
 * Scaffolding only: no assertions here.
 */
import { randomUUID } from 'crypto';
import { ContestType, ProviderCode, Sport } from '@poolmaster/shared/domain';
import { buildCreateLeaguePayload, createTestUser, getApp, getPrisma, withoutJsonBodyHeaders, type TestUserResult } from './helpers';
import { idsForPath, type RouteTableWorld } from './route-table-fixture';
import { requestFor, type Route, type SampleValues } from './route-table-requests';
import { insertTestSportLeague } from '../support/test-sport-league';
import { syncLeagueTo, syncSeasonsTo } from '../support/league-sync';
import { ensureChampionshipYears } from '../support/championship-years';
import { seedEventWithField } from './list-route-seeds';
import { templateForEvent } from '../support/contest-rows';
import { testSlotDefinitionId, testSlotId, uniqueTestSlotLabel } from '../support/test-slots';

/** One call of a create route: who sends it (no one, for a sign-up), where, and what. */
export interface CreateCall {
  caller: TestUserResult | undefined;
  url: string;
  payload?: unknown;
}

interface CreateContext {
  world: RouteTableWorld;
  route: Route;
  /** Who sends a request the spec generates: a root admin to a root admin route, else league A's commissioner. */
  defaultCaller: TestUserResult;
  values: SampleValues;
}

/** The code every provider league a builder's call makes starts with: deleted by it when the suite ends. */
export const CREATED_PROVIDER_LEAGUE_CODE_PREFIX = 'zz-route-create-';

/** Sport leagues the builders made, deleted when the suite ends. */
export const createdSportLeagueIds: string[] = [];

function fresh(): string {
  return randomUUID().replace(/-/g, '').slice(0, 10);
}

async function post(caller: TestUserResult, url: string, payload: object = {}): Promise<void> {
  const response = await getApp().inject({ method: 'POST', url, headers: caller.headers, payload });
  if (response.statusCode >= 300) throw new Error(`route table creates: POST ${url} answered ${String(response.statusCode)} ${response.body}`);
}

/** A new user who is an active member of league A, on no team. */
async function newMemberOfA(world: RouteTableWorld): Promise<TestUserResult> {
  const user = await createTestUser({ displayName: `Route Create ${fresh()}` });
  await getPrisma().leagueMembership.create({ data: { leagueId: world.a.ids.id, userId: user.user.id, role: 'MEMBER', status: 'ACTIVE' } });
  return user;
}

/** A new team in league A owned by a new member, as `{ squadId, owner }`. */
async function newTeamOfA(world: RouteTableWorld): Promise<{ squadId: string; owner: TestUserResult }> {
  const owner = await newMemberOfA(world);
  const squad = await getPrisma().squad.create({ data: { leagueId: world.a.ids.id, createdBy: owner.user.id, name: `Route Create Team ${fresh()}` } });
  await getPrisma().squadMembership.create({ data: { squadId: squad.id, leagueId: world.a.ids.id, userId: owner.user.id } });
  return { squadId: squad.id, owner };
}

/**
 * A league of the call's own and its commissioner, for a create that joins someone to a league. Not
 * league A: a league's first three joins of a US Eastern day are told to its commissioners at once
 * and the rest the next day (#3446), so in league A, which many cases join, whether a join is told
 * would depend on the hour the suite runs (#3791). Here every such join is its league's second.
 */
async function newLeagueOfItsOwn(): Promise<{ leagueId: string; commissioner: TestUserResult }> {
  const commissioner = await createTestUser({ displayName: `Route Create ${fresh()}` });
  const created = await getApp().inject({ method: 'POST', url: '/api/v1/leagues/', headers: commissioner.headers, payload: buildCreateLeaguePayload(`Route join ${fresh()}`) });
  if (created.statusCode >= 300) throw new Error(`route table creates: POST /api/v1/leagues/ answered ${String(created.statusCode)} ${created.body}`);
  return { leagueId: created.json<{ league: { id: string } }>().league.id, commissioner };
}

/** A pending co-owner invitation of the commissioner's team in a league of its own, to a new email, as its invite code. */
async function newOwnerInvitationCode(email: string): Promise<string> {
  const { leagueId, commissioner } = await newLeagueOfItsOwn();
  const { squadId } = await getPrisma().squadMembership.findFirstOrThrow({ where: { leagueId, userId: commissioner.user.id }, select: { squadId: true } });
  await post(commissioner, `/api/v1/leagues/${leagueId}/squads/${squadId}/owner-invitations`, { email });
  const invitation = await getPrisma().squadOwnerInvitation.findFirstOrThrow({ where: { squadId, email }, select: { inviteCode: true } });
  return invitation.inviteCode;
}

/** A golf sport league of the suite's own, with no feed. */
async function newGolfLeague(): Promise<string> {
  const { id } = await insertTestSportLeague(getPrisma(), { sport: Sport.GOLF, name: `Route Create Tour ${fresh()}` });
  createdSportLeagueIds.push(id);
  return id;
}

/** A golf sport league synced from the PGA TOUR feed, with one Season of 2087, as `{ sportLeagueId, seasonId }`. */
async function newSyncedGolfLeague(): Promise<{ sportLeagueId: string; seasonId: string }> {
  const { id } = await insertTestSportLeague(getPrisma(), { sport: Sport.GOLF, name: `Route Create Synced Tour ${fresh()}`, championshipYear: 2086 });
  createdSportLeagueIds.push(id);
  const mappingId = await syncLeagueTo(getPrisma(), id, 'pga');
  const [seasonId = ''] = await syncSeasonsTo(getPrisma(), id, mappingId, [2087]);
  return { sportLeagueId: id, seasonId };
}

const BUILDERS: Readonly<Partial<Record<string, (context: CreateContext) => Promise<CreateCall>>>> = {
  registerUser: () => {
    const name = fresh();
    return Promise.resolve({ caller: undefined, url: '/api/v1/auth/register', payload: { username: `rt${name}`, email: `route-create-${name}@integration.test`, password: 'TestPass123', firstName: 'Route', lastName: 'Create' } });
  },
  createLeague: async () => ({ caller: await createTestUser(), url: '/api/v1/leagues/', payload: buildCreateLeaguePayload(`Route create ${fresh()}`) }),
  createLeagueSquad: async ({ world }) => ({ caller: await newMemberOfA(world), url: `/api/v1/leagues/${world.a.ids.id}/squads/`, payload: { name: `Route Create Team ${fresh()}` } }),
  replaceSquadOwner: async ({ world }) => {
    const { squadId, owner } = await newTeamOfA(world);
    return { caller: world.a.commissioner, url: `/api/v1/leagues/${world.a.ids.id}/squads/${squadId}/owners/${owner.user.id}/replace`, payload: { email: `route-create-${fresh()}@integration.test` } };
  },
  acceptInvitation: async () => {
    const { leagueId, commissioner } = await newLeagueOfItsOwn();
    const user = await createTestUser();
    await post(commissioner, `/api/v1/leagues/${leagueId}/invitations`, { emails: [user.user.email] });
    const { inviteCode } = await getPrisma().leagueInvitation.findFirstOrThrow({ where: { leagueId, email: user.user.email }, select: { inviteCode: true } });
    return { caller: user, url: '/api/v1/invitations/accept', payload: { inviteCode } };
  },
  acceptTeamOwnerInvitation: async () => {
    // Invited before they had an account, as an invitation to an account already made is accepted at once.
    const email = `route-create-${fresh()}@integration.test`;
    const inviteCode = await newOwnerInvitationCode(email);
    return { caller: await createTestUser({ email }), url: '/api/v1/team-invitations/accept', payload: { inviteCode } };
  },
  registerWithTeamOwnerInvitation: async () => {
    const inviteCode = await newOwnerInvitationCode(`route-create-${fresh()}@integration.test`);
    return { caller: undefined, url: '/api/v1/team-invitations/register', payload: { inviteCode, username: `rt${fresh()}`, password: 'TestPass123', firstName: 'Route', lastName: 'Create' } };
  },
  createContest: async ({ world }) => {
    // A contest is made from a seeded template, so on an event of a seeded league (the PGA TOUR's), with its field loaded.
    const { event } = await seedEventWithField(2, { onPgaTour: true });
    return {
      caller: world.a.commissioner,
      url: `/api/v1/leagues/${world.a.ids.id}/contests/`,
      payload: {
        name: `Route Create Contest ${fresh()}`,
        sportEventIds: [event.id],
        contestType: ContestType.TIERED,
        templateId: await templateForEvent(getPrisma(), event.id, ContestType.TIERED),
        configuration: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2, maxEntriesPerSquad: null },
      },
    };
  },
  createEvent: async ({ world }) => {
    const sportLeagueId = await newGolfLeague();
    const slotId = await testSlotId(getPrisma(), sportLeagueId, new Date('2084-06-16T08:00:00.000Z'), new Date('2084-06-19T20:00:00.000Z'));
    return { caller: world.rootAdmin, url: '/api/v1/events/', payload: { name: `Route Create Open ${fresh()}`, seasonSlotIds: [slotId], autoLifecycleEnabled: false } };
  },
  createTestSlot: async ({ world }) => {
    const sportLeagueId = await newGolfLeague();
    const { currentSeasonId } = await getPrisma().sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId }, select: { currentSeasonId: true } });
    return {
      caller: world.rootAdmin,
      url: `/api/v1/sport-leagues/${sportLeagueId}/test-slots`,
      payload: { slotDefinitionId: await testSlotDefinitionId(getPrisma(), sportLeagueId, currentSeasonId ?? ''), label: uniqueTestSlotLabel(), start: { at: '2084-07-16T08:00:00.000Z', precision: 'DATE_TIME' }, end: { at: '2084-07-19T20:00:00.000Z', precision: 'DATE_TIME' } },
    };
  },
  createSportLeagueSeason: async ({ world }) => {
    const { sportLeagueId } = await newSyncedGolfLeague();
    // The championship year exists already, so each send writes only the Season's own rows.
    await ensureChampionshipYears(getPrisma(), [2088]);
    return {
      caller: world.rootAdmin,
      url: `/api/v1/sport-leagues/${sportLeagueId}/seasons`,
      payload: { name: '2088', championshipYear: 2088, startsAt: '2088-01-01T00:00:00.000Z', endsAt: '2088-12-31T23:59:59.000Z', providerSeasonId: '2088' },
    };
  },
  addSportLeagueSeasonProviderId: async ({ world }) => {
    const { sportLeagueId, seasonId } = await newSyncedGolfLeague();
    const other = await getPrisma().providerLeague.findFirstOrThrow({ where: { code: { not: 'pga' } }, select: { id: true }, orderBy: { code: 'asc' } });
    await getPrisma().sportLeagueProviderMapping.create({ data: { sportLeagueId, providerLeagueId: other.id } });
    return { caller: world.rootAdmin, url: `/api/v1/sport-leagues/${sportLeagueId}/seasons/${seasonId}/provider-ids`, payload: { providerLeagueId: other.id, providerSeasonId: '2087' } };
  },
  createProviderLeague: async ({ world }) => {
    const provider = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
    const code = `${CREATED_PROVIDER_LEAGUE_CODE_PREFIX}${fresh()}`;
    return {
      caller: world.rootAdmin,
      url: `/api/v1/ingestion/provider-settings/${provider.id}/leagues`,
      payload: { code, name: `Route Create ${code}`, sport: Sport.GOLF, quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 48 },
    };
  },
  createPlatformTierProfile: ({ world }) => {
    // TEST_ marks it a test profile, which the seeded-profile checks leave out.
    const code = `TEST_RT_${fresh().toUpperCase()}`;
    return Promise.resolve({ caller: world.rootAdmin, url: '/api/v1/tier-profiles/', payload: { type: 'EQUAL_GROUPS', tierCount: 2, tierSize: 5, lastTier: 'ALL_REMAINING', lastTierMax: null, code, name: code, description: 'Route table double submit', sources: ['RANKING'] } });
  },
  createPlatformPricingProfile: ({ world }) => {
    // TEST_ marks it a test profile, which the seeded-profile checks leave out.
    const code = `TEST_RT_${fresh().toUpperCase()}`;
    return Promise.resolve({ caller: world.rootAdmin, url: '/api/v1/pricing-profiles/', payload: { salaryCap: 50000, unit: 100, topSharePercent: 20, floorSharePercent: 5, steepness: 1, code, name: code, description: 'Route table double submit', sources: ['RANKING'] } });
  },
  createParticipant: async ({ world }) => ({ caller: world.rootAdmin, url: '/api/v1/participants/', payload: { sportLeagueId: await newGolfLeague(), name: `Route Create Golfer ${fresh()}`, participantType: 'INDIVIDUAL' } }),
};

/** A new request for a create route that succeeds when sent once. */
export async function createCallFor(context: CreateContext): Promise<CreateCall> {
  const builder = context.route.operationId === undefined ? undefined : BUILDERS[context.route.operationId];
  if (builder !== undefined) return builder(context);
  return { caller: context.defaultCaller, ...requestFor(context.route, idsForPath(context.world.a, context.route.path), context.values) };
}

/** Sends a create call. */
export function sendCreate(route: Route, call: CreateCall) {
  const headers = call.caller?.headers ?? { 'content-type': 'application/json' };
  return getApp().inject({
    method: route.method,
    url: call.url,
    headers: call.payload === undefined ? withoutJsonBodyHeaders(headers) : headers,
    ...(call.payload === undefined ? {} : { payload: call.payload as object }),
  });
}

/** The create routes a builder here covers, so the test can tell a stale one. */
export const CREATE_BUILDER_OPERATIONS: readonly string[] = Object.keys(BUILDERS);
