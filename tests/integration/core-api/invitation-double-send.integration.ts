/**
 * #2870 — the same invitation request sent twice at once writes one pending invitation and queues
 * one email, and the second request answers what it answers when sent again afterwards. Postgres
 * holds the rule: one PENDING league invitation per (league, email), and one PENDING co-owner
 * invitation per (league, email). Through the real routes, against real Postgres.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { ErrorEnvelope, LeagueBulkOperationResponse, LeagueContextResponse, SendLeagueInvitationsResponse } from '@poolmaster/shared/dto';
import type { Response } from 'light-my-request';
import { InvitationStatus, InviteType, SquadOwnerInvitationStatus } from '@poolmaster/shared/domain';
import { PrismaLeagueInvitationRepository, PrismaSquadOwnerInvitationRepository } from '../../../packages/core-api/src/adapters';
import { takenKeyOf, UniqueKey } from '../../../packages/core-api/src/core/unique-key-taken';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  type TestUserResult,
} from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A league of a commissioner of its own, and the commissioner's team. */
async function leagueWithCommissioner(name: string) {
  const commissioner = await createTestUser({ displayName: `${name} Commissioner` });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload(name) });
  expect(created.statusCode).toBe(201);
  const leagueId = created.json<LeagueContextResponse>().league.id;
  const { squadId } = await getPrisma().squadMembership.findFirstOrThrow({ where: { leagueId, userId: commissioner.user.id } });
  return { commissioner, leagueId, squadId };
}

/** The same request, sent twice at once. */
function twiceAtOnce(caller: TestUserResult, url: string, payload: object): Promise<[Response, Response]> {
  const send = () => getApp().inject({ method: 'POST', url, headers: caller.headers, payload });
  return Promise.all([send(), send()]);
}

/** A request the route has answered once already, sent again. */
function again(caller: TestUserResult, url: string, payload: object): Promise<Response> {
  return getApp().inject({ method: 'POST', url, headers: caller.headers, payload });
}

const pendingLeagueInvitations = (leagueId: string, email: string) =>
  getPrisma().leagueInvitation.count({ where: { leagueId, email, status: 'PENDING' } });
const pendingOwnerInvitations = (leagueId: string, email: string) =>
  getPrisma().squadOwnerInvitation.count({ where: { leagueId, email, status: 'PENDING' } });
const queuedEmails = (leagueId: string, recipientEmail: string) =>
  getPrisma().emailMessage.count({ where: { leagueId, recipientEmail } });

describe('sending the same invitation request twice at once', () => {
  it('sendLeagueInvitations writes one pending invitation and one email, and the second request skips the address as a duplicate', async () => {
    const { commissioner, leagueId } = await leagueWithCommissioner('Double Send');
    const email = 'double.send@integration.test';
    const url = `/api/v1/leagues/${leagueId}/invitations`;

    const answers = await twiceAtOnce(commissioner, url, { emails: [email] });

    expect(answers.map((answer) => answer.statusCode)).toEqual([201, 201]);
    const bodies = answers.map((answer) => answer.json<SendLeagueInvitationsResponse>());
    expect(bodies.map((body) => body.sent.length).sort((a, b) => a - b)).toEqual([0, 1]);
    expect(bodies.flatMap((body) => body.skippedDuplicates)).toEqual([email]);
    await expect(pendingLeagueInvitations(leagueId, email)).resolves.toBe(1);
    await expect(queuedEmails(leagueId, email)).resolves.toBe(1);
  });

  it('importMembers writes one pending invitation, and the second request reports the address in duplicates', async () => {
    const { commissioner, leagueId } = await leagueWithCommissioner('Double Import');
    const email = 'double.import@integration.test';
    const url = `/api/v1/leagues/${leagueId}/members/import`;

    const answers = await twiceAtOnce(commissioner, url, { rows: [{ email }] });

    expect(answers.map((answer) => answer.statusCode)).toEqual([201, 201]);
    const bodies = answers.map((answer) => answer.json<LeagueBulkOperationResponse>());
    expect(bodies.map((body) => body.sent).sort((a, b) => a - b)).toEqual([0, 1]);
    expect(bodies.flatMap((body) => body.duplicates)).toEqual([email]);
    await expect(pendingLeagueInvitations(leagueId, email)).resolves.toBe(1);
  });

  it('createSquadOwnerInvitation writes one pending co-owner invitation and one email, and the second request is refused with SQUAD_OWNER_INVITATION_DUPLICATE', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner('Double Owner');
    const email = 'double.owner@integration.test';
    const url = `/api/v1/leagues/${leagueId}/squads/${squadId}/owner-invitations`;

    const answers = await twiceAtOnce(commissioner, url, { email });

    expect(answers.map((answer) => answer.statusCode).sort((a, b) => a - b)).toEqual([201, 400]);
    const refused = answers.find((answer) => answer.statusCode === 400);
    expect(refused?.json<ErrorEnvelope>().error.code).toBe('SQUAD_OWNER_INVITATION_DUPLICATE');
    await expect(pendingOwnerInvitations(leagueId, email)).resolves.toBe(1);
    await expect(queuedEmails(leagueId, email)).resolves.toBe(1);
  });

  it('replaceSquadOwner writes one pending invitation for the replacement and one email, and the second request answers 404 as the owner is already replaced', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner('Double Replace');
    const outgoing = await createTestUser({ displayName: 'Outgoing Owner' });
    const joinedAt = new Date();
    await getPrisma().leagueMembership.create({ data: { leagueId, userId: outgoing.user.id, role: 'MEMBER', status: 'ACTIVE', joinedAt } });
    await getPrisma().squadMembership.create({ data: { leagueId, squadId, userId: outgoing.user.id, status: 'ACTIVE', joinedAt } });
    const email = 'double.replace@integration.test';
    const url = `/api/v1/leagues/${leagueId}/squads/${squadId}/owners/${outgoing.user.id}/replace`;

    const answers = await twiceAtOnce(commissioner, url, { email });

    expect(answers.map((answer) => answer.statusCode).sort((a, b) => a - b)).toEqual([201, 404]);
    await expect(pendingOwnerInvitations(leagueId, email)).resolves.toBe(1);
    await expect(queuedEmails(leagueId, email)).resolves.toBe(1);
  });

  it('replaceSquadOwner with an address that has an account seats it once, and the second request answers 404 as the owner is already replaced', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner('Double Replace Account');
    const outgoing = await createTestUser({ displayName: 'Outgoing Owner Two' });
    const incoming = await createTestUser({ displayName: 'Incoming Owner' });
    const joinedAt = new Date();
    await getPrisma().leagueMembership.create({ data: { leagueId, userId: outgoing.user.id, role: 'MEMBER', status: 'ACTIVE', joinedAt } });
    await getPrisma().squadMembership.create({ data: { leagueId, squadId, userId: outgoing.user.id, status: 'ACTIVE', joinedAt } });
    const url = `/api/v1/leagues/${leagueId}/squads/${squadId}/owners/${outgoing.user.id}/replace`;

    const answers = await twiceAtOnce(commissioner, url, { email: incoming.user.email });

    expect(answers.map((answer) => answer.statusCode).sort((a, b) => a - b)).toEqual([201, 404]);
    await expect(getPrisma().squadOwnerInvitation.count({ where: { leagueId, email: incoming.user.email } })).resolves.toBe(1);
    await expect(queuedEmails(leagueId, incoming.user.email)).resolves.toBe(1);
  });

  it('answers each route a second time, sent afterwards, the way the losing request answered', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner('Send Again');
    const invitations = `/api/v1/leagues/${leagueId}/invitations`;
    const owners = `/api/v1/leagues/${leagueId}/squads/${squadId}/owner-invitations`;
    const email = 'send.again@integration.test';
    await again(commissioner, invitations, { emails: [email] });
    await again(commissioner, owners, { email });

    const resent = await again(commissioner, invitations, { emails: [email] });
    expect(resent.json<SendLeagueInvitationsResponse>().skippedDuplicates).toEqual([email]);
    const reimported = await again(commissioner, `/api/v1/leagues/${leagueId}/members/import`, { rows: [{ email }] });
    expect(reimported.json<LeagueBulkOperationResponse>().duplicates).toEqual([email]);
    const reinvited = await again(commissioner, owners, { email });
    expect(reinvited.json<ErrorEnvelope>().error.code).toBe('SQUAD_OWNER_INVITATION_DUPLICATE');
  });
});

describe('the pending invitation index', () => {
  const repository = () => new PrismaLeagueInvitationRepository(getAppPrisma());
  const emailed = (leagueId: string, invitedBy: string, email: string | undefined, inviteType: InviteType = InviteType.EMAIL) => ({
    leagueId,
    email,
    inviteCode: randomUUID().replace(/-/g, '').slice(0, 12),
    inviteType,
    status: InvitationStatus.PENDING,
    maxUses: 1,
    currentUses: 0,
    invitedBy,
  });

  it('refuses a second pending league invitation to the same address as the pending invitation key, from create and createMany alike', async () => {
    const { commissioner, leagueId } = await leagueWithCommissioner('Index Refuses');
    const email = 'index.refuses@integration.test';
    await repository().create(emailed(leagueId, commissioner.user.id, email));

    const fromCreate = await repository().create(emailed(leagueId, commissioner.user.id, email)).catch((error: unknown) => error);
    const fromCreateMany = await repository().createMany([{ id: randomUUID(), ...emailed(leagueId, commissioner.user.id, email) }]).catch((error: unknown) => error);
    expect([takenKeyOf(fromCreate), takenKeyOf(fromCreateMany)]).toEqual([UniqueKey.PENDING_INVITATION, UniqueKey.PENDING_INVITATION]);
  });

  it('passes any other refusal through as it is: a taken invite code, or a league that does not exist', async () => {
    const { commissioner, leagueId } = await leagueWithCommissioner('Index Passes');
    const first = await repository().create(emailed(leagueId, commissioner.user.id, 'code.taken@integration.test'));
    const sameCode = { ...emailed(leagueId, commissioner.user.id, 'code.taker@integration.test'), inviteCode: first.inviteCode };

    const codeTaken = await repository().create(sameCode).catch((error: unknown) => error);
    expect(takenKeyOf(codeTaken)).toBeNull();
    expect(codeTaken).toMatchObject({ code: 'P2002' });
    const noLeague = await repository().create(emailed(randomUUID(), commissioner.user.id, 'no.league@integration.test')).catch((error: unknown) => error);
    expect(takenKeyOf(noLeague)).toBeNull();
    expect(noLeague).toMatchObject({ code: 'P2003' });
  });

  it('allows a new pending invitation once the address\'s last one is no longer pending, and any number of join links', async () => {
    const { commissioner, leagueId } = await leagueWithCommissioner('Index Allows');
    const email = 'index.allows@integration.test';
    const first = await repository().create(emailed(leagueId, commissioner.user.id, email));
    await repository().update(first.id, { status: InvitationStatus.REVOKED });

    await repository().create(emailed(leagueId, commissioner.user.id, email));
    await repository().create(emailed(leagueId, commissioner.user.id, undefined, InviteType.LINK));
    await repository().create(emailed(leagueId, commissioner.user.id, undefined, InviteType.LINK));

    await expect(pendingLeagueInvitations(leagueId, email)).resolves.toBe(1);
    await expect(getPrisma().leagueInvitation.count({ where: { leagueId, inviteType: InviteType.LINK, status: 'PENDING' } })).resolves.toBe(2);
  });

  it('refuses a second pending co-owner invitation to the same address in the league as the pending invitation key, on another team too', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner('Owner Index');
    const other = await getPrisma().squad.create({ data: { leagueId, name: 'Other Team', createdBy: commissioner.user.id } });
    const owners = new PrismaSquadOwnerInvitationRepository(getAppPrisma());
    const invitation = (squad: string) => ({
      leagueId,
      squadId: squad,
      email: 'owner.index@integration.test',
      inviteCode: randomUUID().replace(/-/g, '').slice(0, 12),
      status: SquadOwnerInvitationStatus.PENDING,
      invitedBy: commissioner.user.id,
    });
    await owners.create(invitation(squadId));

    const refused = await owners.create(invitation(other.id)).catch((error: unknown) => error);
    expect(takenKeyOf(refused)).toBe(UniqueKey.PENDING_INVITATION);
  });
});
