/**
 * #4312: what a refusal tells the screen beyond its words, through the real routes. A refusal about
 * one field names it as the refused request spells it, so for every route that answers such a code
 * the field is a property of that route's own request schema. A refusal with a next step offers it
 * only to a viewer who may take it. Both are read the way the web app reads them, which parses the
 * details by the code's published schema. The plan's sports leagues a year, whose refusal needs a
 * played-out contest, is asserted in `tests/functional/plan-caps.functional.ts`.
 */
import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { refusalOfferOf, refusedFieldOf } from '@poolmaster/contract/error-details';
import { zAcceptInvitationRequest, zCreateLeagueRequest, zCreateSquadRequest, zUpdateSquadRequest } from '@poolmaster/contract/sdk/schemas';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { LeagueFeatureSwitch, LeaguePlan, RefusalOffer } from '@poolmaster/shared/domain';
import type { ErrorEnvelope } from '@poolmaster/shared/dto';
import { asWriteRoute, buildCreateLeaguePayload, cleanupTestData, createTestUser, getApp, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests, type TestUserResult } from '../helpers';
import { get, seedLeagueWithTeams } from '../list-route-seeds';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** Another person's league of one named team. */
async function leagueWithTeam() {
  const { commissioner, league, squads: [team] } = await seedLeagueWithTeams(1);
  return { commissioner, league, team };
}

/** A member of the league, with no team yet. */
async function memberOf(leagueId: string) {
  const member = await createTestUser({ displayName: `Refused ${randomUUID().slice(0, 8)}` });
  await getPrisma().leagueMembership.create({ data: { leagueId, userId: member.user.id, role: 'MEMBER', status: 'ACTIVE' } });
  return member;
}

const errorOf = (answer: LightMyRequestResponse) => answer.json<ErrorEnvelope>().error;

describe('a refusal about one request field names it as the request spells it', () => {
  it('createLeague names leagueCode, a property of its request, for a reserved code and for one already taken', async () => {
    const founder = await createTestUser({ displayName: 'Refused Founder' });
    const { league } = await leagueWithTeam();
    const create = (leagueCode: string) => getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: founder.headers, payload: { ...buildCreateLeaguePayload('Refused League'), leagueCode } });

    const reserved = errorOf(await create('POSTMASTER'));
    const taken = errorOf(await create(league.leagueCode));

    expect([reserved.code, refusedFieldOf(reserved)]).toEqual(['LEAGUE_CODE_RESERVED', 'leagueCode']);
    expect([taken.code, refusedFieldOf(taken)]).toEqual(['LEAGUE_CODE_CONFLICT', 'leagueCode']);
    expect(zCreateLeagueRequest.shape).toHaveProperty('leagueCode');
  });

  it('createLeagueSquad and updateLeagueSquad name name, a property of both requests, for a team name already taken', async () => {
    const { commissioner, league, team } = await leagueWithTeam();
    const member = await memberOf(league.id);
    const createAs = (name: string) => getApp().inject({ method: 'POST', url: API_ROUTES.squads.list(league.id), headers: member.headers, payload: { name } });

    const createRefused = errorOf(await createAs(team.name));
    expect((await createAs('Free Name')).statusCode).toBe(201);
    const renameRefused = errorOf(await getApp().inject({ method: 'PATCH', url: API_ROUTES.squads.detail(league.id, team.id), headers: commissioner.headers, payload: { name: 'Free Name' } }));

    expect([createRefused.code, refusedFieldOf(createRefused)]).toEqual(['SQUAD_NAME_TAKEN', 'name']);
    expect([renameRefused.code, refusedFieldOf(renameRefused)]).toEqual(['SQUAD_NAME_TAKEN', 'name']);
    expect(zCreateSquadRequest.shape).toHaveProperty('name');
    expect(zUpdateSquadRequest.shape).toHaveProperty('name');
  });

  it('acceptInvitation names teamName, a property of its request, for a team name already taken', async () => {
    const { commissioner, league, team } = await leagueWithTeam();
    const joiner = await createTestUser({ displayName: 'Refused Joiner' });
    const link = await getPrisma().leagueInvitation.create({
      data: { leagueId: league.id, inviteCode: `REF${randomUUID().replace(/-/g, '').slice(0, 12)}`, inviteType: 'LINK', maxUses: 1, invitedBy: commissioner.user.id },
    });

    const refused = errorOf(await getApp().inject({ method: 'POST', url: API_ROUTES.invitations.accept, headers: joiner.headers, payload: { inviteCode: link.inviteCode, teamName: team.name } }));

    expect([refused.code, refusedFieldOf(refused)]).toEqual(['LEAGUE_INVITATION_TEAM_NAME_TAKEN', 'teamName']);
    expect(zAcceptInvitationRequest.shape).toHaveProperty('teamName');
  });
});

describe('a refusal offers the next step only to a viewer who may take it', () => {
  const YEAR = new Date().getUTCFullYear();

  it.each([
    ['championship', 'PLAN_FEATURE_NOT_INCLUDED', { plan: LeaguePlan.FREE }, RefusalOffer.SEE_PLANS],
    ['championship', 'LEAGUE_FEATURE_SWITCHED_OFF', { championshipSwitch: LeagueFeatureSwitch.OFF }, RefusalOffer.OPEN_CHAMPIONSHIP_SETTINGS],
    ['cups', 'PLAN_FEATURE_NOT_INCLUDED', { plan: LeaguePlan.FREE }, RefusalOffer.SEE_PLANS],
    ['history', 'PLAN_FEATURE_NOT_INCLUDED', { plan: LeaguePlan.FREE }, RefusalOffer.SEE_PLANS],
  ] as const)('the %s routes refused with %s offer it to the commissioner, not to a member, nor to anyone once the league is inactive', async (view, code, data, offer) => {
    const { commissioner, league } = await leagueWithTeam();
    const member = await memberOf(league.id);
    await getPrisma().league.update({ where: { id: league.id }, data });
    const url = {
      championship: `/api/v1/leagues/${league.id}/championship/${String(YEAR)}`,
      cups: `/api/v1/leagues/${league.id}/cups?championshipYear=${String(YEAR)}`,
      history: `/api/v1/leagues/${league.id}/history/records`,
    }[view];
    const refusedAs = async (viewer: TestUserResult) => {
      const error = errorOf(await get(url, viewer));
      return [error.code, refusalOfferOf(error)];
    };

    expect(await refusedAs(commissioner)).toEqual([code, offer]);
    expect(await refusedAs(member)).toEqual([code, undefined]);
    await asWriteRoute(() => integrationAdapters().leagues.inactivate(league.id));
    expect(await refusedAs(commissioner)).toEqual([code, undefined]);
  });
});
