/**
 * Two renames sent at once to one name answer as they do sent one after the other (#3151): one
 * rename takes the name, and the other gets the route's typed refusal, never a duplicate and never
 * a 500. An entry's name is unique among its team's entries in a contest whatever its case, and a
 * team's name is unique in its league; the database's unique index holds each, so a rename that
 * loses the race loses at the index. Through the real routes, against real Postgres.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { ContestStatus, ContestType, PickEmMode, SportEventStatus } from '@poolmaster/shared/domain';
import type { ErrorEnvelope, LeagueContextResponse } from '@poolmaster/shared/dto';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
} from '../helpers';
import { DAY, seedFootballWeek } from '../list-route-seeds';
import { contestOnEvents, contestTemplateId, entrySlotsCreate } from '../../support/contest-rows';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** The two answers, the success first: each pair holds one success and one other answer. */
function successAndOther(answers: LightMyRequestResponse[], success: number) {
  const winner = answers.find((answer) => answer.statusCode === success);
  const other = answers.find((answer) => answer !== winner);
  if (!winner || !other) throw new Error(`Expected one ${success} among ${answers.map((answer) => `${answer.statusCode} ${answer.body}`).join(', ')}`);
  return { winner, other };
}

const refusal = (answer: LightMyRequestResponse) => [answer.statusCode, answer.json<Partial<ErrorEnvelope>>().error?.code];

/** A league made through the API, its commissioner and the commissioner's team. */
async function leagueWithCommissioner() {
  const commissioner = await createTestUser({ displayName: 'Rename Commissioner' });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload('Rename League') });
  expect(created.statusCode).toBe(201);
  const leagueId = created.json<LeagueContextResponse>().league.id;
  const { squadId } = await getPrisma().squadMembership.findFirstOrThrow({ where: { leagueId, userId: commissioner.user.id } });
  return { commissioner, leagueId, squadId };
}

/** An OPEN pick'em contest on an upcoming week of one game, with two entries of the team. */
async function contestWithTwoEntries(leagueId: string, squadId: string) {
  const prisma = getPrisma();
  const { event } = await seedFootballWeek({ games: 1, startDate: new Date(Date.now() + 30 * DAY), status: SportEventStatus.SCHEDULED });
  const contest = await prisma.contest.create({
    data: { leagueId, ...(await contestOnEvents(prisma, [event.id])), name: `Rename Pick'em ${randomUUID().slice(0, 8)}`, status: ContestStatus.OPEN, contestType: ContestType.PICK_EM },
    select: { id: true },
  });
  const templateId = await contestTemplateId(prisma, contest.id);
  await prisma.contestConfiguration.create({
    data: {
      contestId: contest.id,
      templateId,
      scoringConfigurationId: await templateScoringConfigurationId(prisma, templateId),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }),
    },
  });
  const entry = async (entryNumber: number) => prisma.contestEntry.create({
    data: { contestId: contest.id, squadId, entryNumber, name: `Entry ${entryNumber}`, slots: await entrySlotsCreate(prisma, contest.id) },
    select: { id: true },
  });
  return { contestId: contest.id, first: await entry(1), second: await entry(2) };
}

describe('two renames sent at once to one name', () => {
  it('updateContestEntry renames one entry and refuses the other with 409 CONTEST_ENTRY_NAME_DUPLICATE when two of a team\'s entries take one name at once, whatever its case', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner();
    const { contestId, first, second } = await contestWithTwoEntries(leagueId, squadId);
    const rename = (entryId: string, name: string) => getApp().inject({ method: 'PATCH', url: `/api/v1/contests/${contestId}/entries/${entryId}`, headers: commissioner.headers, payload: { name } });

    const { other } = successAndOther(await Promise.all([rename(first.id, 'Sunday Charge'), rename(second.id, 'sunday charge')]), 200);

    expect(refusal(other)).toEqual([409, 'CONTEST_ENTRY_NAME_DUPLICATE']);
    const names = (await getPrisma().contestEntry.findMany({ where: { contestId }, select: { name: true } })).map(({ name }) => name.toLowerCase());
    expect(names.filter((name) => name === 'sunday charge')).toHaveLength(1);
  });

  it('updateLeagueSquad renames one team and refuses the other with 409 SQUAD_NAME_TAKEN when two teams take one name at once, not a 500', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner();
    const prisma = getPrisma();
    const owner = await createTestUser({ displayName: 'Second Team Owner' });
    await prisma.leagueMembership.create({ data: { leagueId, userId: owner.user.id, role: 'MEMBER', status: 'ACTIVE', joinedAt: new Date() } });
    const otherSquad = await prisma.squad.create({ data: { leagueId, createdBy: owner.user.id, name: `Second Team ${randomUUID().slice(0, 8)}` } });
    await prisma.squadMembership.create({ data: { squadId: otherSquad.id, leagueId, userId: owner.user.id } });
    const rename = (id: string, headers: Record<string, string>) => getApp().inject({ method: 'PATCH', url: API_ROUTES.squads.detail(leagueId, id), headers, payload: { name: 'Same Team Name' } });

    const { other } = successAndOther(await Promise.all([rename(squadId, commissioner.headers), rename(otherSquad.id, owner.headers)]), 200);

    expect(refusal(other)).toEqual([409, 'SQUAD_NAME_TAKEN']);
    await expect(prisma.squad.count({ where: { leagueId, name: 'Same Team Name' } })).resolves.toBe(1);
  });
});

describe('a new entry whose default name is taken', () => {
  it('enterContest refuses with 409 CONTEST_ENTRY_DEFAULT_NAME_TAKEN, naming no request field, when another entry was renamed to the name the new one would take, and adds no entry', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner();
    const { contestId, first } = await contestWithTwoEntries(leagueId, squadId);
    const { name: teamName } = await getPrisma().squad.findUniqueOrThrow({ where: { id: squadId }, select: { name: true } });
    const renamed = await getApp().inject({ method: 'PATCH', url: `/api/v1/contests/${contestId}/entries/${first.id}`, headers: commissioner.headers, payload: { name: `${teamName} 3` } });
    expect(renamed.statusCode).toBe(200);

    const refused = await getApp().inject({ method: 'POST', url: `/api/v1/contests/${contestId}/entries/me`, headers: withoutJsonBodyHeaders(commissioner.headers) });

    expect(refusal(refused)).toEqual([409, 'CONTEST_ENTRY_DEFAULT_NAME_TAKEN']);
    expect(refused.json<ErrorEnvelope>().error.details).toBeUndefined();
    expect(await getPrisma().contestEntry.count({ where: { contestId } })).toBe(2);
  });
});
