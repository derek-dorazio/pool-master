import {
  acceptInvitation,
  changeMemberRole,
  enterContest,
  expandContest,
  generateInviteLink,
  getContest,
  getContestExpansion,
  grantContestExpansion,
  listLeaguePayments,
  listUserPayments,
  updateLeaguePlan,
} from '@poolmaster/shared/generated/hey-api';
import { LeaguePaymentKind, LeaguePlan, ContestType } from '@poolmaster/shared/domain';
import { ContestExpansionResponseSchema, LeaguePaymentListResponseSchema, UserPaymentListResponseSchema } from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, seedContestFixture } from './builders';
import { awaitSentMailTo, linksIn, sentMailWithSubject } from './mail';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { FUNCTIONAL_APP_BASE_URL } from './state';
import { expectDefined } from '../support/expect-defined';

// Contest expansions end to end (#987): a Free contest is offered Free's bands above its 20
// entries; expanding it is free while payments are off, raises the cap at once and writes a $0
// line in the league's payment history; a root admin can give any size free, with a reason.

const RUN = `expansions-${Date.now()}`;

afterAll(async () => {
  await cleanupFunctionalData();
  await disconnectFunctionalPrisma();
});

async function freeContest(name: string, status: 'DRAFT' | 'OPEN' = 'OPEN') {
  const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: `${name} Keeper`, leagueName: `${name} ${RUN}` });
  await updateLeaguePlan({ client: commissioner.client, path: { id: league.id }, body: { plan: LeaguePlan.FREE } });
  const { contestId } = await seedContestFixture(league.id, {
    name: `${name} Picks`,
    contestType: ContestType.TIERED,
    status,
    configuration: { maxEntriesPerSquad: 60 },
  });
  return { commissioner, league, contestId };
}

function paymentLines(leagueId: string) {
  return getFunctionalPrisma().leaguePayment.findMany({
    where: { leagueId },
    orderBy: { paidAt: 'asc' },
    select: { kind: true, amountCents: true, description: true, grant: { select: { reason: true } }, payerId: true },
  }).then((lines) => lines.map(({ grant, ...line }) => ({ ...line, grantReason: grant?.reason ?? null })));
}

describe('SDK Functional: contest expansions (#987)', () => {
  it('expands a full Free contest to 50 entries free while payments are off, lets the 21st entry in, and steps up for the difference', async () => {
    const { commissioner, league, contestId } = await freeContest('Expand House');
    const path = { id: league.id, contestId };
    const read = async () => ContestExpansionResponseSchema.parse(expectDefined((await getContestExpansion({ client: commissioner.client, path })).data));

    expect(await read()).toEqual({
      entriesPerContest: 20,
      entryCount: 0,
      expandedTo: null,
      expandable: true,
      paymentsEnabled: false,
      offers: [
        { entriesPerContest: 50, priceCents: 1000 },
        { entriesPerContest: 100, priceCents: 2000 },
        { entriesPerContest: 200, priceCents: 3000 },
        { entriesPerContest: 500, priceCents: 4000 },
      ],
    });
    for (let entry = 1; entry <= 20; entry += 1) {
      expect((await enterContest({ throwOnError: false, client: commissioner.client, path: { contestId } })).response?.status).toBe(201);
    }
    expect((await enterContest({ throwOnError: false, client: commissioner.client, path: { contestId } })).error?.error.code).toBe('CONTEST_FULL');

    const expanded = await expandContest({ client: commissioner.client, path, body: { entriesPerContest: 50 } });

    expect(ContestExpansionResponseSchema.parse(expectDefined(expanded.data))).toEqual({
      entriesPerContest: 50,
      entryCount: 20,
      expandedTo: 50,
      expandable: true,
      paymentsEnabled: false,
      // The 50 band was given free, so it earns no credit: each step up is its full price.
      offers: [
        { entriesPerContest: 100, priceCents: 2000 },
        { entriesPerContest: 200, priceCents: 3000 },
        { entriesPerContest: 500, priceCents: 4000 },
      ],
    });
    expect((await enterContest({ throwOnError: false, client: commissioner.client, path: { contestId } })).response?.status).toBe(201);
    // Every contest read carries the contest's own cap, so the contest page shows 21 of 50.
    expect((await getContest({ client: commissioner.client, path: { contestId } })).data?.contest.entriesPerContest).toBe(50);

    await expandContest({ client: commissioner.client, path, body: { entriesPerContest: 100 } });
    expect(await paymentLines(league.id)).toEqual([
      { kind: LeaguePaymentKind.CONTEST_EXPANSION_PAYMENTS_OFF, amountCents: 0, description: 'Expand House Picks: up to 50 entries, free while payments are off', grantReason: null, payerId: commissioner.userId },
      { kind: LeaguePaymentKind.CONTEST_EXPANSION_PAYMENTS_OFF, amountCents: 0, description: 'Expand House Picks: 50 to 100 entries, free while payments are off', grantReason: null, payerId: commissioner.userId },
    ]);
  });

  it('lets a commissioner expand a draft contest before it opens', async () => {
    const { commissioner, league, contestId } = await freeContest('Draft House', 'DRAFT');

    const expanded = await expandContest({ client: commissioner.client, path: { id: league.id, contestId }, body: { entriesPerContest: 200 } });

    expect(expanded.data?.entriesPerContest).toBe(200);
  });

  it('refuses a band not offered and one already passed with 409 CONTEST_EXPANSION_BAND_UNAVAILABLE, writing nothing', async () => {
    const { commissioner, league, contestId } = await freeContest('Odd Sizes');
    const path = { id: league.id, contestId };
    await expandContest({ client: commissioner.client, path, body: { entriesPerContest: 100 } });

    const odd = await expandContest({ throwOnError: false, client: commissioner.client, path, body: { entriesPerContest: 75 } });
    const passed = await expandContest({ throwOnError: false, client: commissioner.client, path, body: { entriesPerContest: 50 } });

    expect([odd.response?.status, odd.error?.error.code]).toEqual([409, 'CONTEST_EXPANSION_BAND_UNAVAILABLE']);
    expect([passed.response?.status, passed.error?.error.code]).toEqual([409, 'CONTEST_EXPANSION_BAND_UNAVAILABLE']);
    expect(await paymentLines(league.id)).toHaveLength(1);
  });

  it('refuses another league\'s contest with 404 CONTEST_NOT_FOUND', async () => {
    const { commissioner, league } = await freeContest('Home League');
    const other = await freeContest('Away League');

    const read = await getContestExpansion({ throwOnError: false, client: commissioner.client, path: { id: league.id, contestId: other.contestId } });

    expect([read.response?.status, read.error?.error.code]).toEqual([404, 'CONTEST_NOT_FOUND']);
  });

  it('refuses a commissioner\'s expansion in an inactive league with 400 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE, but lets a root admin give one', async () => {
    const { commissioner, league, contestId } = await freeContest('Closed Doors');
    const admin = await buildRegisteredUser({ displayName: 'Door Opener' });
    await promoteToRootAdmin(admin);
    await getFunctionalPrisma().league.update({ where: { id: league.id }, data: { isActive: false } });
    const path = { id: league.id, contestId };

    const refused = await expandContest({ throwOnError: false, client: commissioner.client, path, body: { entriesPerContest: 50 } });
    const granted = await grantContestExpansion({ client: admin.client, path, body: { entriesPerContest: 50, reason: 'Reactivating soon' } });

    expect([refused.response?.status, refused.error?.error.code]).toEqual([400, 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE']);
    expect(granted.data?.entriesPerContest).toBe(50);
    expect(await paymentLines(league.id)).toEqual([
      expect.objectContaining({ kind: LeaguePaymentKind.CONTEST_EXPANSION_GRANT }),
    ]);
  });

  it('keeps prices and expanding to the league\'s commissioners: anyone else gets 403', async () => {
    const { league, contestId } = await freeContest('Members Only');
    const outsider = await buildRegisteredUser({ displayName: 'Price Peeker' });
    const path = { id: league.id, contestId };

    expect((await getContestExpansion({ throwOnError: false, client: outsider.client, path })).response?.status).toBe(403);
    expect((await expandContest({ throwOnError: false, client: outsider.client, path, body: { entriesPerContest: 50 } })).response?.status).toBe(403);
  });

  it('lets a root admin give any size above the cap free with a reason, recorded as a $0 grant, and refuses a commissioner', async () => {
    const { commissioner, league, contestId } = await freeContest('Favour House');
    const admin = await buildRegisteredUser({ displayName: 'Grant Giver' });
    await promoteToRootAdmin(admin);
    const path = { id: league.id, contestId };

    const byCommissioner = await grantContestExpansion({ throwOnError: false, client: commissioner.client, path, body: { entriesPerContest: 300, reason: 'Please' } });
    const tooSmall = await grantContestExpansion({ throwOnError: false, client: admin.client, path, body: { entriesPerContest: 20, reason: 'No change' } });
    const granted = await grantContestExpansion({ client: admin.client, path, body: { entriesPerContest: 300, reason: 'Charity pool' } });

    expect(byCommissioner.response?.status).toBe(403);
    expect([tooSmall.response?.status, tooSmall.error?.error.code]).toEqual([409, 'CONTEST_EXPANSION_NOT_ABOVE_CAP']);
    expect(granted.data).toMatchObject({ entriesPerContest: 300, expandedTo: 300 });
    expect(await paymentLines(league.id)).toEqual([
      { kind: LeaguePaymentKind.CONTEST_EXPANSION_GRANT, amountCents: 0, description: 'Favour House Picks: up to 300 entries', grantReason: 'Charity pool', payerId: admin.userId },
    ]);
  });

  it('emails the league\'s other commissioners who expanded the contest, and every commissioner a Primetime Commissioner grant, never naming the admin', async () => {
    const { commissioner, league, contestId } = await freeContest('Herald House');
    const coCommissioner = await buildRegisteredUser({ displayName: 'Herald Partner' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: coCommissioner.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
    await changeMemberRole({ client: commissioner.client, path: { id: league.id, userId: coCommissioner.userId }, body: { role: 'COMMISSIONER' } });
    const admin = await buildRegisteredUser({ firstName: 'Herald', lastName: 'Admin' });
    await promoteToRootAdmin(admin);
    const path = { id: league.id, contestId };

    await expandContest({ client: commissioner.client, path, body: { entriesPerContest: 50 } });
    await grantContestExpansion({ client: admin.client, path, body: { entriesPerContest: 300, reason: 'Office party' } });

    const toPartner = await awaitSentMailTo(coCommissioner.email, 1, 'Herald House Picks now takes 50 entries');
    expect(toPartner).toHaveLength(1);
    expect(toPartner[0].text).toContain(`Herald House Picks was expanded to 50 entries by ${commissioner.displayName}.`);
    expect(linksIn(toPartner[0])).toContain(`${FUNCTIONAL_APP_BASE_URL}/league/${league.leagueCode}/admin/contests/${contestId}`);
    const grantSubject = 'Herald House Picks now takes 300 entries';
    const grantToKeeper = await awaitSentMailTo(commissioner.email, 1, grantSubject);
    const grantToPartner = await awaitSentMailTo(coCommissioner.email, 1, grantSubject);
    expect([grantToKeeper.length, grantToPartner.length]).toEqual([1, 1]);
    expect(grantToKeeper[0].text).toContain('Herald House Picks was expanded to 300 entries by Primetime Commissioner.');
    expect(grantToKeeper[0].text).not.toContain('Herald Admin');
    // Whoever expanded it is not told of their own expansion.
    expect(await sentMailWithSubject(commissioner.email, 'Herald House Picks now takes 50 entries')).toEqual([]);
  });

  it('lists the league\'s payment history newest first, each line with its contest and that contest\'s status, to its commissioners and root admins only, naming no payer on a Primetime Commissioner grant', async () => {
    const { commissioner, league, contestId } = await freeContest('Ledger House');
    const admin = await buildRegisteredUser({ firstName: 'Ledger', lastName: 'Admin' });
    await promoteToRootAdmin(admin);
    const outsider = await buildRegisteredUser({ displayName: 'Ledger Peeker' });
    const member = await buildRegisteredUser({ displayName: 'Ledger Member' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
    const path = { id: league.id, contestId };
    await expandContest({ client: commissioner.client, path, body: { entriesPerContest: 50 } });
    await grantContestExpansion({ client: admin.client, path, body: { entriesPerContest: 300, reason: 'Office party' } });

    const byCommissioner = LeaguePaymentListResponseSchema.parse(expectDefined((await listLeaguePayments({ client: commissioner.client, path: { id: league.id } })).data));
    const byAdmin = await listLeaguePayments({ client: admin.client, path: { id: league.id } });
    const byOutsider = await listLeaguePayments({ throwOnError: false, client: outsider.client, path: { id: league.id } });
    const byMember = await listLeaguePayments({ throwOnError: false, client: member.client, path: { id: league.id } });

    // Each line names its contest and where that contest stands, so the page links it where it opens.
    const contest = { id: contestId, status: 'OPEN' };
    expect(byCommissioner.payments.map(({ amountCents, description, grantReason, contest: lineContest, payer }) => ({ amountCents, description, grantReason, contest: lineContest, payer }))).toEqual([
      { amountCents: 0, description: 'Ledger House Picks: 50 to 300 entries', grantReason: 'Office party', contest, payer: null },
      { amountCents: 0, description: 'Ledger House Picks: up to 50 entries, free while payments are off', grantReason: null, contest, payer: { id: commissioner.userId, name: commissioner.displayName } },
    ]);
    expect(byAdmin.data?.payments).toHaveLength(2);
    expect(byOutsider.response?.status).toBe(403);
    // Members never see money (the #931 plan §7).
    expect(byMember.response?.status).toBe(403);
  });

  it('lists a user\'s own payments on their account, and nobody else\'s, leaving a root admin\'s grants off the admin\'s list', async () => {
    const first = await freeContest('Purse One');
    const other = await buildRegisteredUser({ displayName: 'Purse Snoop' });
    const admin = await buildRegisteredUser({ displayName: 'Purse Giver' });
    await promoteToRootAdmin(admin);
    await expandContest({ client: first.commissioner.client, path: { id: first.league.id, contestId: first.contestId }, body: { entriesPerContest: 100 } });
    await grantContestExpansion({ client: admin.client, path: { id: first.league.id, contestId: first.contestId }, body: { entriesPerContest: 400, reason: 'Big office' } });

    const mine = UserPaymentListResponseSchema.parse(expectDefined((await listUserPayments({ client: first.commissioner.client, path: { userId: 'me' } })).data));
    const snooped = await listUserPayments({ throwOnError: false, client: other.client, path: { userId: first.commissioner.userId } });
    const theirOwn = await listUserPayments({ client: other.client, path: { userId: 'me' } });

    expect(mine.payments).toEqual([expect.objectContaining({
      amountCents: 0,
      description: 'Purse One Picks: up to 100 entries, free while payments are off',
      league: { id: first.league.id, name: first.league.name, leagueCode: first.league.leagueCode },
    })]);
    expect(snooped.response?.status).toBe(403);
    expect(theirOwn.data?.payments).toEqual([]);
    // A grant is Poolmaster's gift, not a payment the admin made.
    expect((await listUserPayments({ client: admin.client, path: { userId: 'me' } })).data?.payments).toEqual([]);
  });
});
