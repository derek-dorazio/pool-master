/**
 * A member who joins a league gets a team named after them, and a name another team of the league
 * already holds moves to the next numbered name (#3158). The join tries the name and lets the
 * league's team name key refuse it: the refused insert undoes only itself, so the join's other
 * writes stay. Through the real routes, against real Postgres.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { LeagueContextResponse } from '@poolmaster/shared/dto';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  integrationAdapters,
  asWriteRoute,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A league made through the API and an unlimited invite link to it. */
async function leagueWithLink(name: string) {
  const commissioner = await createTestUser({ displayName: `${name} Commissioner` });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload(name) });
  expect(created.statusCode).toBe(201);
  const leagueId = created.json<LeagueContextResponse>().league.id;
  const link = await getPrisma().leagueInvitation.create({
    data: { leagueId, inviteCode: `LINK${randomUUID().replace(/-/g, '').slice(0, 12)}`, inviteType: 'LINK', maxUses: 0, invitedBy: commissioner.user.id, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  return { commissioner, leagueId, inviteCode: link.inviteCode };
}

const accept = (headers: Record<string, string>, inviteCode: string) =>
  getApp().inject({ method: 'POST', url: API_ROUTES.invitations.accept, headers, payload: { inviteCode } });

/** The name of the active team `userId` owns in the league. */
async function teamNameOf(leagueId: string, userId: string) {
  const { squad } = await getPrisma().squadMembership.findFirstOrThrow({ where: { leagueId, userId, status: 'ACTIVE' }, select: { squad: { select: { name: true } } } });
  return squad.name;
}

describe('a member joining a league gets a team under their default name', () => {
  it('names the team after the next free number when an inactive team holds the name and another holds "<name> 2", keeping the membership the join wrote', async () => {
    const { commissioner, leagueId, inviteCode } = await leagueWithLink('Default Names Taken');
    const last = `Taken${randomUUID().slice(0, 6)}`;
    const name = `Dee ${last}`;
    const inactive = await getPrisma().squad.create({ data: { leagueId, createdBy: commissioner.user.id, name, iconKey: 'CAPTAIN_SMILE_FIELD' } });
    await getPrisma().squad.create({ data: { leagueId, createdBy: commissioner.user.id, name: `${name} 2`, iconKey: 'CAPTAIN_SMILE_FIELD' } });
    // No owner is seated on the first, so the owner's move takes it inactive.
    await asWriteRoute(() => integrationAdapters().squads.inactivateIfOwnerless(inactive.id));
    const member = await createTestUser({ firstName: 'Dee', lastName: last });

    const answer = await accept(member.headers, inviteCode);

    expect(answer.statusCode).toBe(201);
    await expect(teamNameOf(leagueId, member.user.id)).resolves.toBe(`${name} 3`);
    await expect(getPrisma().leagueMembership.count({ where: { leagueId, userId: member.user.id, status: 'ACTIVE' } })).resolves.toBe(1);
  });

  it('gives two members of one name who join at once a team each, one under the name and one under "<name> 2"', async () => {
    const { leagueId, inviteCode } = await leagueWithLink('Default Names At Once');
    const last = `Twin${randomUUID().slice(0, 6)}`;
    const first = await createTestUser({ firstName: 'Dee', lastName: last });
    const second = await createTestUser({ firstName: 'Dee', lastName: last });

    const answers = await Promise.all([accept(first.headers, inviteCode), accept(second.headers, inviteCode)]);

    expect(answers.map((answer) => answer.statusCode)).toEqual([201, 201]);
    const names = await Promise.all([teamNameOf(leagueId, first.user.id), teamNameOf(leagueId, second.user.id)]);
    expect(names.sort()).toEqual([`Dee ${last}`, `Dee ${last} 2`]);
  });
});
