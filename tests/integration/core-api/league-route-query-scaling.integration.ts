/**
 * #1248 — a league's, a team's and a user's list reads cost the same SQL statements for 2 rows as
 * for 20, which keeps the audit's fixes to them fixed (#1176, #1182).
 *
 * Each case seeds one fresh league or user and scales one thing the read lists: its teams, a
 * team's owners, its invitations, its payments, or the users a search finds.
 * `rules/testing-rules.md` §9B *Query Scaling Tests* says when a route needs one.
 */
import { randomUUID } from 'crypto';
import { ContestStatus, EmailSubjectKind, LEAGUE_PLANS, OptionalEmailCategory, ContestType } from '@poolmaster/shared/domain';
import {
  EmailPreferencesResponseSchema,
  LeagueContextResponseSchema,
  LeaguePlanListResponseSchema,
  LeaguePaymentListResponseSchema,
  ListLeagueInvitationsResponseSchema,
  SquadResponseSchema,
  TeamOwnerInvitationListResponseSchema,
  UserPaymentListResponseSchema,
} from '@poolmaster/shared/dto';
import {
  cleanupTestData,
  createTestUser,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  integrationOwners,
} from '../helpers';
import { DAY, get, okBody, seedLeagueWithTeams } from '../list-route-seeds';
import { expectDefined } from '../../support/expect-defined';
import { recordStatements } from '../statement-log';
import { expectConstantQueries, expectFixedQueries } from '../query-scaling';
import { anySeason } from '../../support/contest-rows';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** A league whose first team has `owners` owners, each a member with a user of their own. */
async function seedTeamWithOwners(owners: number) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(1);
  const squad = expectDefined(seeded.squads[0]);
  for (let index = 1; index < owners; index += 1) {
    const owner = await createTestUser({ displayName: `Scaling Owner ${seeded.suffix}${index}` });
    await prisma.leagueMembership.create({ data: { leagueId: seeded.league.id, userId: owner.user.id, role: 'MEMBER', status: 'ACTIVE' } });
    await prisma.squadMembership.create({ data: { squadId: squad.id, leagueId: seeded.league.id, userId: owner.user.id } });
  }
  return { ...seeded, squad };
}

/**
 * A league with `invitations` outstanding invitations, each sent by a commissioner of its own:
 * every other one an email invite whose invite email is queued, the rest join links.
 */
async function seedInvitations(invitations: number) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(0);
  for (let index = 0; index < invitations; index += 1) {
    const inviter = await createTestUser({ displayName: `Scaling Inviter ${seeded.suffix}${index}` });
    await prisma.leagueMembership.create({ data: { leagueId: seeded.league.id, userId: inviter.user.id, role: 'COMMISSIONER', status: 'ACTIVE' } });
    const email = index % 2 === 0 ? `invitee-${seeded.suffix}-${String(index)}@integration.test` : null;
    const invitation = await prisma.leagueInvitation.create({
      data: {
        leagueId: seeded.league.id,
        email,
        inviteCode: `SCALE-${randomUUID()}`,
        inviteType: email ? 'EMAIL' : 'LINK',
        maxUses: email ? 1 : 10,
        invitedBy: inviter.user.id,
        expiresAt: new Date(Date.now() + 7 * DAY),
      },
    });
    if (email) {
      const { message } = await integrationOwners().email.emailMessages.record({
        templateKey: 'LEAGUE_MEMBER_INVITE',
        about: { kind: EmailSubjectKind.LEAGUE_INVITATION_CODE, leagueInvitationId: invitation.id, inviteCode: invitation.inviteCode },
        recipientEmail: email,
        leagueId: seeded.league.id,
        invitationId: invitation.id,
        fromName: 'Scaling',
        fromAddress: 'scaling@integration.test',
        status: 'SKIPPED',
        skipReason: 'EMAIL_DISABLED',
      });
      await prisma.emailMessage.update({ where: { id: message.id }, data: { status: 'SENT', skipReason: null, sentAt: new Date() } });
    }
  }
  return seeded;
}

/** A league with `invitations` pending co-owner invitations, each to a team of its own from that team's owner. */
async function seedOwnerInvitations(invitations: number) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(invitations);
  for (const [index, squad] of seeded.squads.entries()) {
    await prisma.squadOwnerInvitation.create({
      data: {
        leagueId: seeded.league.id,
        squadId: squad.id,
        email: `co-owner-${seeded.suffix}-${String(index)}@integration.test`,
        inviteCode: `SCALE-OWNER-${randomUUID()}`,
        invitedBy: squad.createdBy,
        expiresAt: new Date(Date.now() + 7 * DAY),
      },
    });
  }
  return seeded;
}

/** One contest expansion paid by `payer` in `leagueId`, on a contest of its own. */
async function seedExpansionPayment(leagueId: string, payerId: string, name: string) {
  const prisma = getPrisma();
  const contest = await prisma.contest.create({
    data: { leagueId, ...await anySeason(prisma, new Date().getUTCFullYear()), name, status: ContestStatus.OPEN, contestType: ContestType.TIERED },
  });
  const payment = await prisma.leaguePayment.create({
    data: { leagueId, contestId: contest.id, payerId, kind: 'CONTEST_EXPANSION_PAYMENTS_OFF', amountCents: 0, description: `Expanded ${name}` },
  });
  await prisma.contestExpansion.create({ data: { contestId: contest.id, entriesPerContest: 50, paymentId: payment.id } });
}

/** A league with `payments` contest expansions, each paid by a commissioner of its own. */
async function seedLeaguePayments(payments: number) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(0);
  for (let index = 0; index < payments; index += 1) {
    const payer = await createTestUser({ displayName: `Scaling Payer ${seeded.suffix}${index}` });
    await prisma.leagueMembership.create({ data: { leagueId: seeded.league.id, userId: payer.user.id, role: 'COMMISSIONER', status: 'ACTIVE' } });
    await seedExpansionPayment(seeded.league.id, payer.user.id, `Contest ${seeded.suffix} ${String(index)}`);
  }
  return seeded;
}

/** A user who paid for `payments` contest expansions, each in a league of its own that they run. */
async function seedUserPayments(payments: number) {
  const prisma = getPrisma();
  const payer = await createTestUser();
  for (let index = 0; index < payments; index += 1) {
    const { league, suffix } = await seedLeagueWithTeams(0);
    await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: payer.user.id, role: 'COMMISSIONER', status: 'ACTIVE' } });
    await seedExpansionPayment(league.id, payer.user.id, `Contest ${suffix}`);
  }
  return payer;
}

describe('league, team and user reads cost the same statements for 2 rows as for 20', () => {
  it("GET a viewer's leagues, a league and a league by its code: read no contest and count no member and no team, whatever the league holds (#3978, #4106, #4108)", async () => {
    const { league, commissioner } = await seedLeagueWithTeams(2);
    const reads = ['/api/v1/leagues/', `/api/v1/leagues/${league.id}`, `/api/v1/leagues/code/${league.leagueCode}`];

    for (const url of reads) {
      const { result, statements } = await recordStatements(() => get(url, commissioner));

      expect(result.statusCode).toBe(200);
      expect(statements.filter(({ sql }) => sql.includes('"contests"') || (/count\(/i.test(sql) && (sql.includes('"league_memberships"') || sql.includes('"squads"'))))).toEqual([]);
    }
  });

  // The one list a league answers is its plan's features; what the league holds never sizes the read.
  it('GET a league, by its id and by its code: a fixed number of statements, its only list the plan\'s features', async () => {
    const { league, commissioner } = await seedLeagueWithTeams(2);
    const featuresShown = (response: Parameters<typeof okBody>[0]) => okBody(response, LeagueContextResponseSchema).league.planEntitlements.features.length;

    await expectFixedQueries({
      route: 'GET /api/v1/leagues/{id}',
      fixedBy: 'the plan\'s features',
      call: () => get(`/api/v1/leagues/${league.id}`, commissioner),
      rowsShown: featuresShown,
      statements: 4,
    });
    await expectFixedQueries({
      route: 'GET /api/v1/leagues/code/{leagueCode}',
      fixedBy: 'the plan\'s features',
      call: () => get(`/api/v1/leagues/code/${league.leagueCode}`, commissioner),
      rowsShown: featuresShown,
      statements: 4,
    });
  });

  it("GET a league's invitations: the same statements for 2 invitations from 2 commissioners as for 20 from 20 (#1182)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/invitations',
      seed: seedInvitations,
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/invitations`, commissioner),
      rowsShown: (response) => okBody(response, ListLeagueInvitationsResponseSchema).invitations.length,
    });
  });

  it("GET a league's co-owner invitations: the same statements for 2 teams' invitations as for 20 (#1182)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/squads/owner-invitations',
      seed: seedOwnerInvitations,
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/squads/owner-invitations`, commissioner),
      rowsShown: (response) => okBody(response, TeamOwnerInvitationListResponseSchema).invitations.length,
    });
  });

  it('GET a team: the same statements for 2 owners as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/squads/{squadId}',
      seed: seedTeamWithOwners,
      call: ({ league, squad, commissioner }) => get(`/api/v1/leagues/${league.id}/squads/${squad.id}`, commissioner),
      rowsShown: (response) => okBody(response, SquadResponseSchema).squad.members.length,
    });
  });

  it("GET a league's payments: the same statements for 2 expansions from 2 payers as for 20 from 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/billing/payments',
      seed: seedLeaguePayments,
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/billing/payments`, commissioner),
      rowsShown: (response) => okBody(response, LeaguePaymentListResponseSchema).payments.length,
    });
  });

  it("GET a user's payments: the same statements for 2 expansions in 2 leagues as for 20 in 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/users/{userId}/payments',
      seed: seedUserPayments,
      call: (payer) => get(`/api/v1/users/${payer.user.id}/payments`, payer),
      rowsShown: (response) => okBody(response, UserPaymentListResponseSchema).payments.length,
    });
  });

});

describe('fixed-length lists cost the same statements every time', () => {
  it('GET the plans: one row per plan, read without a query of its own', async () => {
    const viewer = await createTestUser();
    await expectFixedQueries({
      route: 'GET /api/v1/plans/',
      fixedBy: 'the plans',
      call: () => get('/api/v1/plans/', viewer),
      rowsShown: (response) => {
        const { plans } = okBody(response, LeaguePlanListResponseSchema);
        expect(plans).toHaveLength(LEAGUE_PLANS.length);
        return plans.length;
      },
      statements: 0,
    });
  });

  it("GET a user's email preferences: one switch per category from the user, their bounce status and one read of their opt-outs, whichever they turned off", async () => {
    const user = await createTestUser();
    await getPrisma().emailOptOut.createMany({
      data: [OptionalEmailCategory.LIVE_STANDINGS, OptionalEmailCategory.RESULTS].map((category) => ({ userId: user.user.id, category })),
    });
    await expectFixedQueries({
      route: 'GET /api/v1/users/{userId}/email-preferences',
      fixedBy: 'the optional email categories',
      call: () => get(`/api/v1/users/${user.user.id}/email-preferences`, user),
      rowsShown: (response) => {
        const { preferences } = okBody(response, EmailPreferencesResponseSchema);
        expect(preferences).toHaveLength(Object.values(OptionalEmailCategory).length);
        expect(preferences.filter((preference) => !preference.enabled)).toHaveLength(2);
        return preferences.length;
      },
      statements: 3,
    });
  });
});
