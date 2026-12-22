/**
 * #2981 — an invitation's status moves only from PENDING, in the write itself: of a revoke (or a
 * resend) and an accept of one invitation that overlap, exactly one wins and the other is refused
 * with its typed code. The invitation is never left revoked with the invitee seated, or accepted
 * after the commissioner was told it was revoked. League invitations and co-owner invitations
 * alike, against real Postgres.
 *
 * Each case fixes the overlap rather than hoping for it: one call is held just after its read of
 * the invitation while the other runs to the end, which is the window an unguarded write loses.
 */
import { testDomainEvents } from '../../support/domain-events';
import { calledVia, viaMemberRequest } from '../../support/in-memory-background-jobs';
import { outsideUnitOfWork } from '../../../packages/core-api/src/core/unit-of-work';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { MembershipTransaction } from '@poolmaster/shared/db';
import {
  InvitationStatus,
  InviteType,
  LeagueMembershipStatus,
  LeagueRole,
  SquadMembershipStatus,
  SquadOwnerInvitationStatus,
} from '@poolmaster/shared/domain';
import {
  PrismaInvitationEmailTransaction,
  PrismaLeagueInvitationRepository,
  PrismaLeagueJoinTransaction,
  PrismaLeagueMembershipRepository,
  PrismaLeagueRepository,
  PrismaMembershipTransaction,
  PrismaSquadMembershipRepository,
  PrismaSquadOwnerInvitationRepository,
  PrismaSquadRepository,
  PrismaUserRepository,
} from '../../../packages/core-api/src/adapters';
import { InvitationService } from '../../../packages/core-api/src/modules/leagues/invitation-service';
import { SquadOwnerInvitationService } from '../../../packages/core-api/src/modules/squads/owner-invitation-service';
import { emailServiceInto } from '../../support/email-service';
import {
  cleanupTestData,
  createTestUser,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests, leagueMembershipCache } from '../helpers';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/**
 * `target`, whose `method` runs `between` once, after its first call has read and before that
 * caller goes on: the caller then acts on a row another request has changed since.
 */
function heldAfterFirst<T extends object>(target: T, method: keyof T, between: () => Promise<unknown>): T {
  let held = false;
  return new Proxy(target, {
    get(object, property, receiver) {
      const value: unknown = Reflect.get(object, property, receiver);
      if (property !== method || typeof value !== 'function') return value;
      return async (...args: unknown[]) => {
        const result: unknown = await Reflect.apply(value, object, args);
        if (!held) {
          held = true;
          // The other request runs on its own connection, outside this one's unit of work.
          await outsideUnitOfWork(between);
        }
        return result;
      };
    },
  });
}

/** What a call settled to: 'done', or its error's code when it was refused. */
async function outcomeOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return 'done';
  } catch (error) {
    if (error instanceof Error && 'code' in error && typeof error.code === 'string') return error.code;
    throw error;
  }
}

/** A league with a commissioner who owns a team in it, and a new user to invite. */
async function leagueWithInvitee(label: string) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const commissioner = await createTestUser({ displayName: `${label} Commissioner ${suffix}` });
  const invitee = await createTestUser({ displayName: `${label} Invitee ${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `RACE${suffix}`, name: `${label} ${suffix}` } });
  await prisma.leagueMembership.create({
    data: { leagueId: league.id, userId: commissioner.user.id, role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE },
  });
  const squad = await prisma.squad.create({ data: { leagueId: league.id, createdBy: commissioner.user.id, name: `${label} Team ${suffix}` } });
  await prisma.squadMembership.create({ data: { squadId: squad.id, leagueId: league.id, userId: commissioner.user.id } });
  return { leagueId: league.id, squadId: squad.id, commissionerId: commissioner.user.id, invitee: invitee.user };
}

const inAWeek = () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

async function emailedLeagueInvitation(leagueId: string, invitedBy: string, email: string) {
  return getPrisma().leagueInvitation.create({
    data: {
      leagueId,
      email,
      inviteCode: randomUUID().replace(/-/g, '').slice(0, 12),
      inviteType: InviteType.EMAIL,
      status: InvitationStatus.PENDING,
      maxUses: 1,
      currentUses: 0,
      invitedBy,
      expiresAt: inAWeek(),
    },
  });
}

async function ownerInvitation(leagueId: string, squadId: string, invitedBy: string, email: string) {
  return getPrisma().squadOwnerInvitation.create({
    data: {
      leagueId,
      squadId,
      email,
      inviteCode: randomUUID().replace(/-/g, '').slice(0, 12),
      status: SquadOwnerInvitationStatus.PENDING,
      invitedBy,
      expiresAt: inAWeek(),
    },
  });
}

function leagueInvitationService(invitations: PrismaLeagueInvitationRepository = new PrismaLeagueInvitationRepository(getAppPrisma())): InvitationService {
  const prisma = getAppPrisma();
  return calledVia(new InvitationService({ now: () => new Date(),
    invitations,
    memberships: new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache, rowLocksOver(prisma)),
    leagues: new PrismaLeagueRepository(prisma, rowLocksOver(prisma)),
    joins: new PrismaLeagueJoinTransaction(prisma, leagueMembershipCache, rowLocksOver(prisma)),
    users: new PrismaUserRepository(prisma, rowLocksOver(prisma)),
    contests: { findOpenByLeague: async () => [] },
    domainEvents: testDomainEvents(),
    squadMemberships: new PrismaSquadMembershipRepository(prisma, rowLocksOver(prisma)),
    email: emailServiceInto(),
    invitationEmails: new PrismaInvitationEmailTransaction(prisma),
    appBaseUrl: 'https://app.example.test',
  }), viaMemberRequest);
}

function ownerInvitationService(overrides: {
  invitations?: PrismaSquadOwnerInvitationRepository;
  membershipTransaction?: MembershipTransaction;
} = {}): SquadOwnerInvitationService {
  const prisma = getAppPrisma();
  return calledVia(new SquadOwnerInvitationService({ now: () => new Date(),
    squadOwnerInvitations: overrides.invitations ?? new PrismaSquadOwnerInvitationRepository(prisma),
    leagueMemberships: new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache, rowLocksOver(prisma)),
    squads: new PrismaSquadRepository(prisma, rowLocksOver(prisma)),
    squadMemberships: new PrismaSquadMembershipRepository(prisma, rowLocksOver(prisma)),
    users: new PrismaUserRepository(prisma, rowLocksOver(prisma)),
    leagues: new PrismaLeagueRepository(prisma, rowLocksOver(prisma)),
    domainEvents: testDomainEvents(),
    membershipTransaction: overrides.membershipTransaction ?? new PrismaMembershipTransaction(prisma, leagueMembershipCache, rowLocksOver(prisma)),
    email: emailServiceInto(),
    appBaseUrl: 'https://app.example.test',
  }), viaMemberRequest);
}

const activeLeagueMembers = (leagueId: string, userId: string) =>
  getPrisma().leagueMembership.count({ where: { leagueId, userId, status: LeagueMembershipStatus.ACTIVE } });
const activeSeats = (squadId: string, userId: string) =>
  getPrisma().squadMembership.count({ where: { squadId, userId, status: SquadMembershipStatus.ACTIVE } });

describe('a league invitation revoked or resent while it is accepted', () => {
  it('refuses a revoke whose read came before an accept committed with LEAGUE_INVITATION_NOT_CANCELLABLE, and leaves the invitation accepted with the invitee a member', async () => {
    const { leagueId, commissionerId, invitee } = await leagueWithInvitee('Revoke After Accept');
    const invitation = await emailedLeagueInvitation(leagueId, commissionerId, invitee.email);
    let accepted: string = 'not run';
    const revoking = leagueInvitationService(heldAfterFirst(new PrismaLeagueInvitationRepository(getAppPrisma()), 'findByCode', async () => {
      accepted = await outcomeOf(leagueInvitationService().acceptInvitation(invitation.inviteCode, invitee.id));
    }));

    const revoked = await outcomeOf(revoking.revokeInviteLink(leagueId, invitation.inviteCode));

    expect({ accepted, revoked }).toEqual({ accepted: 'done', revoked: 'LEAGUE_INVITATION_NOT_CANCELLABLE' });
    await expect(getPrisma().leagueInvitation.findUniqueOrThrow({ where: { id: invitation.id } })).resolves.toMatchObject({ status: InvitationStatus.ACCEPTED });
    await expect(activeLeagueMembers(leagueId, invitee.id)).resolves.toBe(1);
  });

  it('refuses an accept whose read came before a revoke committed with LEAGUE_INVITATION_REVOKED, and leaves the invitation revoked with no membership', async () => {
    const { leagueId, commissionerId, invitee } = await leagueWithInvitee('Accept After Revoke');
    const invitation = await emailedLeagueInvitation(leagueId, commissionerId, invitee.email);
    let revoked: string = 'not run';
    const accepting = leagueInvitationService(heldAfterFirst(new PrismaLeagueInvitationRepository(getAppPrisma()), 'findByCode', async () => {
      revoked = await outcomeOf(leagueInvitationService().revokeInviteLink(leagueId, invitation.inviteCode));
    }));

    const accepted = await outcomeOf(accepting.acceptInvitation(invitation.inviteCode, invitee.id));

    expect({ accepted, revoked }).toEqual({ accepted: 'LEAGUE_INVITATION_REVOKED', revoked: 'done' });
    await expect(getPrisma().leagueInvitation.findUniqueOrThrow({ where: { id: invitation.id } })).resolves.toMatchObject({ status: InvitationStatus.REVOKED });
    await expect(activeLeagueMembers(leagueId, invitee.id)).resolves.toBe(0);
  });

  it('refuses a resend whose read came before an accept committed with LEAGUE_INVITATION_NOT_RESENDABLE, and keeps the accepted invitation\'s code and sends no new email', async () => {
    const { leagueId, commissionerId, invitee } = await leagueWithInvitee('Resend After Accept');
    const invitation = await emailedLeagueInvitation(leagueId, commissionerId, invitee.email);
    let accepted: string = 'not run';
    const resending = leagueInvitationService(heldAfterFirst(new PrismaLeagueInvitationRepository(getAppPrisma()), 'findById', async () => {
      accepted = await outcomeOf(leagueInvitationService().acceptInvitation(invitation.inviteCode, invitee.id));
    }));

    const resent = await outcomeOf(resending.resendEmailInvitation(leagueId, invitation.id, commissionerId));

    expect({ accepted, resent }).toEqual({ accepted: 'done', resent: 'LEAGUE_INVITATION_NOT_RESENDABLE' });
    await expect(getPrisma().leagueInvitation.findUniqueOrThrow({ where: { id: invitation.id } }))
      .resolves.toMatchObject({ status: InvitationStatus.ACCEPTED, inviteCode: invitation.inviteCode });
    await expect(getPrisma().emailMessage.count({ where: { invitationId: invitation.id } })).resolves.toBe(0);
  });
});

describe('a co-owner invitation revoked while it is accepted', () => {
  it('refuses a revoke whose read came before an accept committed with SQUAD_OWNER_INVITATION_NOT_PENDING, and leaves the invitation accepted with the invitee seated', async () => {
    const { leagueId, squadId, commissionerId, invitee } = await leagueWithInvitee('Owner Revoke After Accept');
    const invitation = await ownerInvitation(leagueId, squadId, commissionerId, invitee.email);
    let accepted: string = 'not run';
    const revoking = ownerInvitationService({
      invitations: heldAfterFirst(new PrismaSquadOwnerInvitationRepository(getAppPrisma()), 'findById', async () => {
        accepted = await outcomeOf(ownerInvitationService().acceptInvitation(invitation.inviteCode, invitee.id));
      }),
    });

    const revoked = await outcomeOf(revoking.revokeInvitation(leagueId, invitation.id));

    expect({ accepted, revoked }).toEqual({ accepted: 'done', revoked: 'SQUAD_OWNER_INVITATION_NOT_PENDING' });
    await expect(getPrisma().squadOwnerInvitation.findUniqueOrThrow({ where: { id: invitation.id } })).resolves.toMatchObject({ status: SquadOwnerInvitationStatus.ACCEPTED });
    await expect(activeSeats(squadId, invitee.id)).resolves.toBe(1);
  });

  it('refuses an accept whose read behind the league lock came before a revoke committed with SQUAD_OWNER_INVITATION_REVOKED, and leaves the invitation revoked with no seat', async () => {
    const { leagueId, squadId, commissionerId, invitee } = await leagueWithInvitee('Owner Accept After Revoke');
    const invitation = await ownerInvitation(leagueId, squadId, commissionerId, invitee.email);
    let revoked: string = 'not run';
    const transaction = new PrismaMembershipTransaction(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma()));
    const holdingAccept: MembershipTransaction = {
      run: (work) => transaction.run((repos) => work({
        ...repos,
        squadOwnerInvitations: heldAfterFirst(repos.squadOwnerInvitations, 'findById', async () => {
          revoked = await outcomeOf(ownerInvitationService().revokeInvitation(leagueId, invitation.id));
        }),
      })),
    };

    const accepted = await outcomeOf(ownerInvitationService({ membershipTransaction: holdingAccept }).acceptInvitation(invitation.inviteCode, invitee.id));

    expect({ accepted, revoked }).toEqual({ accepted: 'SQUAD_OWNER_INVITATION_REVOKED', revoked: 'done' });
    await expect(getPrisma().squadOwnerInvitation.findUniqueOrThrow({ where: { id: invitation.id } })).resolves.toMatchObject({ status: SquadOwnerInvitationStatus.REVOKED });
    await expect(activeSeats(squadId, invitee.id)).resolves.toBe(0);
    await expect(activeLeagueMembers(leagueId, invitee.id)).resolves.toBe(0);
  });
});
