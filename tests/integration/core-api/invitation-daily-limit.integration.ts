/**
 * #4628 — the most invitation emails a league may send in one US Eastern day, counted from the
 * emails recorded, behind the league's row lock. Through the real routes, against real Postgres.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { INVITATION_EMAILS_PER_LEAGUE_DAY_MAX, type EmailTemplateKey } from '@poolmaster/shared/domain';
import type { ErrorEnvelope, LeagueContextResponse, ListLeagueInvitationsResponse, SendLeagueInvitationsResponse } from '@poolmaster/shared/dto';
import type { Response } from 'light-my-request';
import { buildCreateLeaguePayload, cleanupTestData, createTestUser, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests, withoutJsonBodyHeaders, type TestUserResult } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

interface InvitingLeague { commissioner: TestUserResult; leagueId: string; squadId: string }

async function invitingLeague(name: string): Promise<InvitingLeague> {
  const commissioner = await createTestUser({ displayName: `${name} Commissioner` });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload(name) });
  expect(created.statusCode).toBe(201);
  const leagueId = created.json<LeagueContextResponse>().league.id;
  const { squadId } = await getPrisma().squadMembership.findFirstOrThrow({ where: { leagueId, userId: commissioner.user.id } });
  return { commissioner, leagueId, squadId };
}

/** `count` invitation emails the league recorded at `createdAt`, skipped ones, as they count too. */
async function recorded({ leagueId }: InvitingLeague, count: number, { createdAt = new Date(), templateKey = 'LEAGUE_MEMBER_INVITE' }: { createdAt?: Date; templateKey?: Extract<EmailTemplateKey, 'LEAGUE_MEMBER_INVITE' | 'SQUAD_OWNER_INVITE'> } = {}) {
  await getPrisma().emailMessage.createMany({ data: Array.from({ length: count }, () => {
    const recipientEmail = `${randomUUID()}@integration.test`;
    return {
      leagueId, templateKey, createdAt, recipientEmail, recipientKey: recipientEmail, status: 'SKIPPED' as const, skipReason: 'EMAIL_DISABLED' as const,
      subjectKind: templateKey === 'LEAGUE_MEMBER_INVITE' ? 'LEAGUE_INVITATION_CODE' as const : 'OWNER_INVITATION_CODE' as const,
      fromName: 'League', fromAddress: 'league@integration.test',
    };
  }) });
}

const invite = ({ commissioner, leagueId }: InvitingLeague, emails: string[]) =>
  getApp().inject({ method: 'POST', url: `/api/v1/leagues/${leagueId}/invitations`, headers: commissioner.headers, payload: { emails } });
const inviteOwner = ({ commissioner, leagueId, squadId }: InvitingLeague, email: string) =>
  getApp().inject({ method: 'POST', url: `/api/v1/leagues/${leagueId}/squads/${squadId}/owner-invitations`, headers: commissioner.headers, payload: { email } });
const resend = ({ commissioner, leagueId }: InvitingLeague, invitationId: string) =>
  getApp().inject({ method: 'POST', url: `/api/v1/leagues/${leagueId}/invitations/${invitationId}/resend`, headers: withoutJsonBodyHeaders(commissioner.headers) });
const newAddress = () => `${randomUUID()}@integration.test`;
const REFUSED = [409, 'LEAGUE_INVITATION_DAILY_LIMIT_REACHED', { leftToday: 0 }];
const refusalOf = (answer: Response) => {
  const { error } = answer.json<ErrorEnvelope>();
  return [answer.statusCode, error.code, error.details];
};

describe('the most invitation emails a league sends in one US Eastern day', () => {
  it('counts a first send, a resend and a co-owner invitation together, then refuses each with none left, while another league still sends', async () => {
    const league = await invitingLeague('Daily Limit');
    const other = await invitingLeague('Daily Limit Other');
    await recorded(league, INVITATION_EMAILS_PER_LEAGUE_DAY_MAX - 4);
    await recorded(league, 1, { templateKey: 'SQUAD_OWNER_INVITE' });

    const sent = await invite(league, [newAddress()]);
    expect(sent.statusCode).toBe(201);
    const invitationId = sent.json<SendLeagueInvitationsResponse>().sent[0]?.id ?? '';
    expect((await resend(league, invitationId)).statusCode).toBe(200);
    expect((await inviteOwner(league, newAddress())).statusCode).toBe(201);

    expect(refusalOf(await invite(league, [newAddress()]))).toEqual(REFUSED);
    expect(refusalOf(await resend(league, invitationId))).toEqual(REFUSED);
    expect(refusalOf(await inviteOwner(league, newAddress()))).toEqual(REFUSED);
    expect((await invite(other, [newAddress()])).statusCode).toBe(201);
    await expect(getPrisma().emailMessage.count({ where: { leagueId: league.leagueId } })).resolves.toBe(INVITATION_EMAILS_PER_LEAGUE_DAY_MAX);
  });

  it('starts again the next day: the day before\'s emails are not counted', async () => {
    const league = await invitingLeague('Daily Limit Yesterday');
    await recorded(league, INVITATION_EMAILS_PER_LEAGUE_DAY_MAX, { createdAt: new Date(Date.now() - 25 * 60 * 60_000) });

    expect((await invite(league, [newAddress()])).statusCode).toBe(201);
  });

  it.each([
    ['two sends', (league: InvitingLeague) => invite(league, [newAddress()])],
    ['a send and a co-owner invitation', (league: InvitingLeague) => inviteOwner(league, newAddress())],
  ])('lets one of %s at once take the last email of the day, and refuses the other', async (_name, second) => {
    const league = await invitingLeague(`Daily Limit Race ${randomUUID().slice(0, 6)}`);
    await recorded(league, INVITATION_EMAILS_PER_LEAGUE_DAY_MAX - 1);

    const answers = await Promise.all([invite(league, [newAddress()]), second(league)]);

    expect(answers.map((answer) => answer.statusCode).sort((a, b) => a - b)).toEqual([201, 409]);
    await expect(getPrisma().emailMessage.count({ where: { leagueId: league.leagueId } })).resolves.toBe(INVITATION_EMAILS_PER_LEAGUE_DAY_MAX);
    const listed = await getApp().inject({ method: 'GET', url: `/api/v1/leagues/${league.leagueId}/invitations`, headers: league.commissioner.headers });
    expect(listed.json<ListLeagueInvitationsResponse>().sendRefusal).toBe('DAILY_LIMIT_REACHED');
  });
});
