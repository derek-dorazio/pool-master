/**
 * #193 — the contest routes reached by `:contestId` authorized nowhere: any signed-in user could
 * read, rename or delete any contest by id. Reads now require membership of the contest's league
 * (`LEAGUE_MEMBER` access); writes require its commissioner (`COMMISSIONER`, #3161).
 *
 * Real HTTP through the generated SDK against a spawned server, because a route-level gate is only
 * observable there. Each denial also re-reads the contest as its commissioner, so a 403 that still
 * wrote fails too. That is not hypothetical: the contest commissioner gate sent its 403 without
 * awaiting the reply, so Fastify ran the handler anyway and the write landed behind the refusal —
 * on the four lifecycle routes it already guarded, as well as on the routes #193 gates with it.
 */
import { randomUUID } from 'node:crypto';
import {
  acceptInvitation,
  deleteContest,
  enterContest,
  generateInviteLink,
  getContest,
  getContestEntry,
  getSelectionState,
  getContestLeaderboard,
  withdrawContestEntry,
  listContestEntries,
  getContestTopStandings,
  getLeagueHomeContests,
  listCurrentContests,
  listMyContestEntries,
  leaveLeague,
  updateContestEntry,
} from '@poolmaster/contract/sdk';
import { ContestType } from '@poolmaster/shared/domain';
import { buildLeagueWithCommissioner, buildRegisteredUser, seedContestFixture } from './builders';
import type { RegisteredUserContext } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  getFunctionalPrisma,
  expectFunctionalError,
} from './setup';

afterEach(async () => {
  await cleanupFunctionalData();
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

async function buildContestWithMemberAndOutsider(status: 'DRAFT' | 'OPEN' = 'OPEN') {
  const { commissioner, league } = await buildLeagueWithCommissioner({
    displayName: 'Authz Commissioner',
    leagueName: 'Contest Authorization League',
  });
  const member = await buildRegisteredUser({ displayName: 'Authz Member' });
  const outsider = await buildRegisteredUser({ displayName: 'Authz Outsider' });

  const inviteLink = await generateInviteLink({
    client: commissioner.client,
    path: { id: league.id },
    body: { maxUses: 1 },
  });
  const accepted = await acceptInvitation({
    client: member.client,
    body: { inviteCode: inviteLink.data.invitation.inviteCode },
  });
  expect(accepted.data.membership.userId).toBe(member.userId);
  expect(accepted.data.membership.role).toBe('MEMBER');

  const { contestId } = await seedContestFixture(league.id, {
    name: 'Authorization Contest',
    contestType: ContestType.BUDGET_PICK,
    status,
  });

  return { commissioner, member, outsider, league, contestId };
}

async function expectContestUnchanged(commissioner: RegisteredUserContext, contestId: string) {
  const reread = await getContest({ throwOnError: false, client: commissioner.client, path: { contestId } });
  expect(reread.response?.status).toBe(200);
  expect(reread.data?.contest.name).toBe('Authorization Contest');
}

describe('SDK Functional: contest authorization by id (#193)', () => {
  it('lets a league member who is not a commissioner read the contest', async () => {
    const { member, contestId } = await buildContestWithMemberAndOutsider();

    const response = await getContest({ throwOnError: false, client: member.client, path: { contestId } });

    expect(response.response?.status).toBe(200);
    expect(response.data?.contest.id).toBe(contestId);
  });

  it('refuses a league member who is not a commissioner a DELETE, and the contest survives', async () => {
    const { commissioner, member, contestId } = await buildContestWithMemberAndOutsider();

    const response = await deleteContest({ throwOnError: false, client: member.client, path: { contestId } });

    expectFunctionalError(response, { status: 403, code: 'LEAGUE_PERMISSION_DENIED' });
    await expectContestUnchanged(commissioner, contestId);
  });

  it('refuses a user outside the league a GET', async () => {
    const { outsider, contestId } = await buildContestWithMemberAndOutsider();

    const response = await getContest({ throwOnError: false, client: outsider.client, path: { contestId } });

    expectFunctionalError(response, { status: 403, code: 'LEAGUE_MEMBERSHIP_REQUIRED' });
  });

  it('refuses a user outside the league a DELETE, and the contest is untouched', async () => {
    const { commissioner, outsider, contestId } = await buildContestWithMemberAndOutsider();

    const deleteResponse = await deleteContest({ throwOnError: false, client: outsider.client, path: { contestId } });
    expectFunctionalError(deleteResponse, { status: 403, code: 'LEAGUE_MEMBERSHIP_REQUIRED' });

    await expectContestUnchanged(commissioner, contestId);
  });

  it('still lets the commissioner delete the contest while it is a draft', async () => {
    const { commissioner, contestId } = await buildContestWithMemberAndOutsider('DRAFT');

    const deleteResponse = await deleteContest({ throwOnError: false, client: commissioner.client, path: { contestId } });
    expect(deleteResponse.response?.status).toBe(204);
  });
});

/**
 * #291 — the rest of #193's defect class. Four contest reads and the league's contest list
 * authorized nowhere; and the entry mutations accepted a member who had left the league, because
 * leaving keeps both membership rows as INACTIVE and nothing checked status. Every refused write
 * is followed by a re-read of the entry, since "403 and the write lands anyway" is this class.
 */
describe('SDK Functional: contest reads and entry access (#291)', () => {
  it('refuses a user outside the league each newly gated read', async () => {
    const { commissioner, outsider, league, contestId } = await buildContestWithMemberAndOutsider();
    const entered = await enterContest({ client: commissioner.client, path: { contestId } });
    const entryId = entered.data.entry.id;
    expect(entryId).toBeTruthy();

    const reads = {
      listContestEntries: await listContestEntries({ throwOnError: false, client: outsider.client, path: { contestId } }),
      getContestEntry: await getContestEntry({ throwOnError: false, client: outsider.client, path: { contestId, entryId } }),
      getContestLeaderboard: await getContestLeaderboard({ throwOnError: false, client: outsider.client, path: { contestId } }),
      getSelectionState: await getSelectionState({ throwOnError: false, client: outsider.client, path: { contestId } }),
      listCurrentContests: await listCurrentContests({ throwOnError: false, client: outsider.client, path: { id: league.id } }),
      getLeagueHomeContests: await getLeagueHomeContests({ throwOnError: false, client: outsider.client, path: { id: league.id } }),
      getContestTopStandings: await getContestTopStandings({ throwOnError: false, client: outsider.client, path: { contestId } }),
      listMyContestEntries: await listMyContestEntries({ throwOnError: false, client: outsider.client, path: { id: league.id } }),
    };
    // All at once, so a failure names every read that let the outsider through.
    expect(Object.fromEntries(Object.entries(reads).map(([name, response]) => [name, response.response?.status])))
      .toEqual({
        listContestEntries: 403,
        getContestEntry: 403,
        getContestLeaderboard: 403,
        getSelectionState: 403,
        listCurrentContests: 403,
        getLeagueHomeContests: 403,
        getContestTopStandings: 403,
        listMyContestEntries: 403,
      });
    for (const response of Object.values(reads)) {
      expectFunctionalError(response, { status: 403, code: 'LEAGUE_MEMBERSHIP_REQUIRED' });
    }
  });

  it('still serves those reads to a league member', async () => {
    const { member, league, contestId } = await buildContestWithMemberAndOutsider();
    const entered = await enterContest({ client: member.client, path: { contestId } });
    const entryId = entered.data.entry.id;

    expect((await listContestEntries({ throwOnError: false, client: member.client, path: { contestId } })).response?.status).toBe(200);
    expect((await getContestEntry({ throwOnError: false, client: member.client, path: { contestId, entryId } })).response?.status).toBe(200);
    expect((await listCurrentContests({ throwOnError: false, client: member.client, path: { id: league.id } })).response?.status).toBe(200);
    expect((await getLeagueHomeContests({ throwOnError: false, client: member.client, path: { id: league.id } })).response?.status).toBe(200);
    expect((await listMyContestEntries({ throwOnError: false, client: member.client, path: { id: league.id } })).response?.status).toBe(200);
    expectFunctionalError(
      await getContestTopStandings({ throwOnError: false, client: member.client, path: { contestId } }),
      { status: 409, code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN' },
    );
    // Past the gate, the contest leaderboard refuses a DRAFT contest on its own terms: 400, not 403.
    expectFunctionalError(
      await getContestLeaderboard({ throwOnError: false, client: member.client, path: { contestId } }),
      { status: 409, code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN' },
    );
  });

  it('refuses a member removed from the league a PATCH and a DELETE of their former entry, and the entry is unchanged', async () => {
    const { member, league, contestId } = await buildContestWithMemberAndOutsider();
    const entered = await enterContest({ throwOnError: false, client: member.client, path: { contestId } });
    expect(entered.response?.status).toBe(201);
    const entryId = entered.data?.entry.id as string;
    // Read from the database: a draft's own page answers its own team alone (#4263), which leaves.
    const storedEntry = () => getFunctionalPrisma().contestEntry.findUniqueOrThrow({ where: { id: entryId }, include: { slots: true } });
    const before = await storedEntry();

    const left = await leaveLeague({ throwOnError: false, client: member.client, path: { id: league.id } });
    expect(left.response?.status).toBe(200);

    const patchResponse = await updateContestEntry({
      throwOnError: false,
      client: member.client,
      path: { contestId, entryId },
      body: { name: 'Renamed After Removal', tiebreakerValue: 99 },
    });
    expectFunctionalError(patchResponse, { status: 403, code: 'LEAGUE_MEMBERSHIP_INACTIVE' });

    const deleteResponse = await withdrawContestEntry({ throwOnError: false, client: member.client, path: { contestId, entryId } });
    expectFunctionalError(deleteResponse, { status: 403, code: 'LEAGUE_MEMBERSHIP_INACTIVE' });

    expect(await storedEntry()).toEqual(before);
  });

  it('refuses an outsider entry into the contest with 403', async () => {
    const { outsider, contestId } = await buildContestWithMemberAndOutsider();

    expectFunctionalError(
      await enterContest({ throwOnError: false, client: outsider.client, path: { contestId } }),
      { status: 403, code: 'LEAGUE_MEMBERSHIP_REQUIRED' },
    );
  });

  it('refuses a user outside the league a delete of their own entry with 403', async () => {
    const { outsider, contestId } = await buildContestWithMemberAndOutsider();

    expectFunctionalError(
      await withdrawContestEntry({ throwOnError: false, client: outsider.client, path: { contestId, entryId: randomUUID() } }),
      { status: 403, code: 'LEAGUE_MEMBERSHIP_REQUIRED' },
    );
  });
});
