import { testDomainEvents } from '../../support/domain-events';
import { calledVia, viaMemberRequest } from '../../support/in-memory-background-jobs';
import { buildUser } from '../../factories';
import type {
  LeagueMembershipRepository,
  SquadMembershipRepository,
  SquadOwnerInvitationRepository,
  SquadRepository,
} from '@poolmaster/shared/db';
import { LeagueStatus,
  LeagueMembershipStatus,
  LeagueRole,
  SquadMembershipStatus,
  SquadOwnerInvitationStatus,
  TeamIconKey,
  SquadStatus,
} from '@poolmaster/shared/domain';
import {
  SquadOwnerInvitationService,
} from '../../../packages/core-api/src/modules/squads/owner-invitation-service';
import {
  fakeLeagueMembershipRepo,
  fakeLeagueRepo,
  fakeSquadMembershipRepo,
  fakeSquadOwnerInvitationRepo,
  fakeSquadRepo,
  fakeUserRepo,
} from '../../support/repo-fakes';
import { mockFn } from '../../support/mock-fn';
import { emailServiceInto } from '../../support/email-service';
import { commissionerActor, rootAdminActor } from '../../support/squad-actors';

const APP_BASE_URL = 'https://app.example.test';

function createMembershipRepo(
  overrides: Partial<LeagueMembershipRepository> = {},
): LeagueMembershipRepository {
  return fakeLeagueMembershipRepo({
    create: mockFn<LeagueMembershipRepository['create']>(async (input) => ({
      ...input,
      status: LeagueMembershipStatus.ACTIVE,
      id: 'membership-new',
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
    rejoinAsMember: mockFn<LeagueMembershipRepository['rejoinAsMember']>(async ({ id }, joinedAt) => ({
      id,
      leagueId: 'league-1',
      userId: 'user-2',
      role: LeagueRole.MEMBER,
      status: LeagueMembershipStatus.ACTIVE,
      joinedAt,
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
    ...overrides,
  });
}

const BEER_BELLIES = {
  id: 'squad-1',
  leagueId: 'league-1',
  createdBy: 'user-1',
  name: 'Beer Bellies',
  iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
  status: SquadStatus.ACTIVE,
  createdAt: new Date(),
  updatedAt: new Date(),
};

function createSquadRepo(overrides: Partial<SquadRepository> = {}): SquadRepository {
  return fakeSquadRepo({
    findById: jest.fn().mockResolvedValue(BEER_BELLIES),
    findByIds: jest.fn().mockResolvedValue([BEER_BELLIES]),
    ...overrides,
  });
}

function createSquadMembershipRepo(
  overrides: Partial<SquadMembershipRepository> = {},
): SquadMembershipRepository {
  return fakeSquadMembershipRepo({
    create: mockFn<SquadMembershipRepository['create']>(async (input) => ({
      seat: {
        ...input,
        status: SquadMembershipStatus.ACTIVE,
        id: 'squad-membership-new',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      squadStatus: SquadStatus.ACTIVE,
    })),
    reseat: mockFn<SquadMembershipRepository['reseat']>(async (seat, squadId, joinedAt) => ({
      seat: {
        id: seat.id,
        squadId,
        leagueId: 'league-1',
        userId: 'user-2',
        status: SquadMembershipStatus.ACTIVE,
        joinedAt,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      squadStatus: SquadStatus.ACTIVE,
    })),
    ...overrides,
  });
}

/** The invitation row a status move answers, as the database holds it. */
function storedInvitation(id: string) {
  return {
    id,
    leagueId: 'league-1',
    squadId: 'squad-1',
    email: 'invitee@example.com',
    inviteCode: 'invite-code',
    invitedBy: 'user-1',
    createdAt: new Date('2026-04-16T00:00:00Z'),
    updatedAt: new Date('2026-04-16T00:00:00Z'),
  };
}

function createInvitationRepo(
  overrides: Partial<SquadOwnerInvitationRepository> = {},
): SquadOwnerInvitationRepository {
  return fakeSquadOwnerInvitationRepo({
    create: mockFn<SquadOwnerInvitationRepository['create']>(async (input) => ({
      ...input,
      id: 'invite-1',
      createdAt: new Date('2026-04-16T00:00:00Z'),
      updatedAt: new Date('2026-04-16T00:00:00Z'),
    })),
    acceptPending: mockFn<SquadOwnerInvitationRepository['acceptPending']>(async (id, acceptance) => ({
      ...storedInvitation(id),
      status: SquadOwnerInvitationStatus.ACCEPTED,
      ...acceptance,
    })),
    revokePending: mockFn<SquadOwnerInvitationRepository['revokePending']>(async (id) => ({
      ...storedInvitation(id),
      status: SquadOwnerInvitationStatus.REVOKED,
    })),
    ...overrides,
  });
}

/** The league the service reads to check it is active and to name it in emails. */
function createLeagues() {
  return fakeLeagueRepo({
    findById: jest.fn().mockResolvedValue({
      id: 'league-1',
      leagueCode: 'BIGDAWGS',
      name: 'Big Dawgs',
      status: LeagueStatus.ACTIVE,
    }),
  });
}

describe('SquadOwnerInvitationService', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('rejects inviting an email that already belongs to a current league member', async () => {
    const membershipRepo = createMembershipRepo({
      findByLeagueAndUser: jest.fn().mockImplementation(async (_leagueId: string, userId: string) => {
        if (userId === 'user-1') {
          return {
            id: 'actor-membership',
            leagueId: 'league-1',
            userId: 'user-1',
            role: LeagueRole.COMMISSIONER,
            status: LeagueMembershipStatus.ACTIVE,
            joinedAt: new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
          };
        }
        if (userId === 'user-2') {
          return {
            id: 'target-membership',
            leagueId: 'league-1',
            userId: 'user-2',
            role: LeagueRole.MEMBER,
            status: LeagueMembershipStatus.ACTIVE,
            joinedAt: new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
          };
        }
        return null;
      }),
    });
    // #202 step 3.6 — the email lookup goes through `UserRepository.findByEmail`.
    const users = fakeUserRepo({ findByEmail: jest.fn().mockResolvedValue({ id: 'user-2', email: 'member@example.com' }) });
    const service = calledVia(new SquadOwnerInvitationService({ now: () => new Date(),
      squadOwnerInvitations: createInvitationRepo(),
      leagueMemberships: membershipRepo,
      squads: createSquadRepo(),
      squadMemberships: createSquadMembershipRepo(),
      users,
      leagues: createLeagues(),
      email: emailServiceInto(),
      domainEvents: testDomainEvents(),
      appBaseUrl: APP_BASE_URL,
    }), viaMemberRequest);

    await expect(service.inviteOwner({
      leagueId: 'league-1',
      squadId: 'squad-1',
      actor: commissionerActor('user-1'),
      email: 'member@example.com',
    })).rejects.toMatchObject({
      code: 'SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT',
    });
  });

  it('immediately provisions an existing PoolMaster user from outside the league', async () => {
    const membershipRepo = createMembershipRepo({
      findByLeagueAndUser: jest.fn().mockImplementation(async (_leagueId: string, userId: string) => {
        if (userId === 'user-1') {
          return {
            id: 'actor-membership',
            leagueId: 'league-1',
            userId: 'user-1',
            role: LeagueRole.COMMISSIONER,
            status: LeagueMembershipStatus.ACTIVE,
            joinedAt: new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
          };
        }
        return null;
      }),
    });
    const invitationRepo = createInvitationRepo();
    const squadMembershipRepo = createSquadMembershipRepo();
    // #202 step 3.6 — the email lookup goes through `UserRepository.findByEmail`.
    // The inviter is read for the email the invitee is sent.
    const users = fakeUserRepo({ findByEmail: jest.fn().mockResolvedValue({ id: 'user-9', email: 'outside@example.com' }), findById: jest.fn().mockResolvedValue(buildUser({ id: 'user-1' })) });
    const service = calledVia(new SquadOwnerInvitationService({ now: () => new Date(),
      squadOwnerInvitations: invitationRepo,
      leagueMemberships: membershipRepo,
      squads: createSquadRepo(),
      squadMemberships: squadMembershipRepo,
      users,
      leagues: createLeagues(),
      email: emailServiceInto(),
      domainEvents: testDomainEvents(),
      appBaseUrl: APP_BASE_URL,
    }), viaMemberRequest);

    const result = await service.inviteOwner({
      leagueId: 'league-1',
      squadId: 'squad-1',
      actor: commissionerActor('user-1'),
      email: 'outside@example.com',
    });

    expect(membershipRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      leagueId: 'league-1',
      userId: 'user-9',
      role: LeagueRole.MEMBER,
    }), [expect.objectContaining({ type: 'LEAGUE_MEMBER_JOINED_EMAIL', payload: { leagueId: 'league-1', userId: 'user-9' } })]);
    expect(squadMembershipRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      squadId: 'squad-1',
      userId: 'user-9',
    }));
    // Written once, already accepted: never written pending and then updated.
    expect(invitationRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      status: SquadOwnerInvitationStatus.ACCEPTED,
      acceptedBy: 'user-9',
    }));
    expect(invitationRepo.acceptPending).not.toHaveBeenCalled();
    expect(result.status).toBe(SquadOwnerInvitationStatus.ACCEPTED);
  });

  /** A service inviting user-9, a returning member whose league membership and team seat read INACTIVE. */
  function returningOwnerService(overrides: { leagueMemberships?: Partial<LeagueMembershipRepository>; squadMemberships?: Partial<SquadMembershipRepository> }) {
    const membershipRepo = createMembershipRepo({
      findByLeagueAndUser: jest.fn().mockImplementation(async (_leagueId: string, userId: string) => ({
        id: `${userId}-membership`,
        leagueId: 'league-1',
        userId,
        role: userId === 'user-1' ? LeagueRole.COMMISSIONER : LeagueRole.MEMBER,
        status: userId === 'user-1' ? LeagueMembershipStatus.ACTIVE : LeagueMembershipStatus.INACTIVE,
        joinedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
      ...overrides.leagueMemberships,
    });
    const squadMembershipRepo = createSquadMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue({
        id: 'old-seat', squadId: 'squad-2', leagueId: 'league-1', userId: 'user-9',
        status: SquadMembershipStatus.INACTIVE, joinedAt: new Date(), createdAt: new Date(), updatedAt: new Date(),
      }),
      ...overrides.squadMemberships,
    });
    const invitationRepo = createInvitationRepo();
    const service = calledVia(new SquadOwnerInvitationService({ now: () => new Date(),
      squadOwnerInvitations: invitationRepo,
      leagueMemberships: membershipRepo,
      squads: createSquadRepo(),
      squadMemberships: squadMembershipRepo,
      users: fakeUserRepo({ findByEmail: jest.fn().mockResolvedValue({ id: 'user-9', email: 'returning@example.com' }) }),
      leagues: createLeagues(),
      email: emailServiceInto(),
      domainEvents: testDomainEvents(),
      appBaseUrl: APP_BASE_URL,
    }), viaMemberRequest);
    const invite = () => service.inviteOwner({ leagueId: 'league-1', squadId: 'squad-1', actor: commissionerActor('user-1'), email: 'returning@example.com' });
    return { invite, invitationRepo, squadMembershipRepo };
  }

  it('refuses a returning member another request rejoined first as already in the league, seating them nowhere and recording no invitation', async () => {
    const { invite, invitationRepo, squadMembershipRepo } = returningOwnerService({
      leagueMemberships: { rejoinAsMember: jest.fn().mockResolvedValue(null) },
    });

    await expect(invite()).rejects.toMatchObject({ code: 'SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT' });
    expect(squadMembershipRepo.reseat).not.toHaveBeenCalled();
    expect(invitationRepo.create).not.toHaveBeenCalled();
  });

  it('refuses a returning member whose old team seat another request reactivated first as already in the league, recording no invitation', async () => {
    const { invite, invitationRepo, squadMembershipRepo } = returningOwnerService({
      squadMemberships: { reseat: jest.fn().mockResolvedValue({ seat: null, squadStatus: SquadStatus.ACTIVE }) },
    });

    await expect(invite()).rejects.toMatchObject({ code: 'SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT' });
    expect(squadMembershipRepo.reseat).toHaveBeenCalledWith(expect.objectContaining({ id: 'old-seat' }), 'squad-1', expect.any(Date));
    expect(invitationRepo.create).not.toHaveBeenCalled();
  });

  /**
   * #217 — `requireInvitationForRegistration`, the validator for the register-and-accept flow.
   *
   * It exists because the caller has no account yet, so there is no `userId` to key acceptance on.
   * Its job is to prove the invitation is usable AND to hand back the email the new account must
   * use — which is the whole security property of the flow.
   */
  describe('requireInvitationForRegistration (#217)', () => {
    function pendingInvitation(overrides: Record<string, unknown> = {}) {
      return {
        id: 'invite-1',
        leagueId: 'league-1',
        squadId: 'squad-1',
        email: 'stranger@example.com',
        inviteCode: 'invite-code',
        status: SquadOwnerInvitationStatus.PENDING,
        invitedBy: 'user-1',
        expiresAt: new Date(Date.now() + 86_400_000),
        acceptedAt: null,
        acceptedBy: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
      };
    }

    function createService(options: {
      invitation?: unknown;
      existingUser?: unknown;
      invitationRepo?: SquadOwnerInvitationRepository;
    } = {}) {
      const invitationRepo = options.invitationRepo ?? createInvitationRepo({
        findByCode: jest.fn().mockResolvedValue(
          options.invitation === undefined ? pendingInvitation() : options.invitation,
        ),
      });
      return {
        invitationRepo,
        service: calledVia(new SquadOwnerInvitationService({ now: () => new Date(),
          squadOwnerInvitations: invitationRepo,
          leagueMemberships: createMembershipRepo(),
          squads: createSquadRepo(),
          squadMemberships: createSquadMembershipRepo(),
          users: fakeUserRepo({ findByEmail: jest.fn().mockResolvedValue(options.existingUser ?? null) }),
          leagues: createLeagues(),
          email: emailServiceInto(),
          domainEvents: testDomainEvents(),
          appBaseUrl: APP_BASE_URL,
        }), viaMemberRequest),
      };
    }

    it('returns the INVITED email, not one the caller could supply', async () => {
      const { service } = createService();

      const result = await service.requireInvitationForRegistration('invite-code');

      // The security property, settled with the repo owner: bind to the invited email. A
      // squad-owner invitation grants league membership, so honouring an address from the request
      // would let a forwarded invite link admit an unintended person.
      expect(result.email).toBe('stranger@example.com');
      expect(result.invitation.leagueId).toBe('league-1');
      expect(result.invitation.squadId).toBe('squad-1');
    });

    it('refuses when the invited email already has an account', async () => {
      const { service } = createService({
        existingUser: { id: 'user-9', email: 'stranger@example.com' },
      });

      // This case never produces a pending invitation — `inviteOwner` provisions an existing user
      // straight away and marks it ACCEPTED. Reaching here means an account appeared between the
      // invite and the acceptance, and the answer is "sign in and accept", not "register again".
      await expect(service.requireInvitationForRegistration('invite-code')).rejects.toMatchObject({
        code: 'SQUAD_OWNER_INVITATION_ACCOUNT_EXISTS',
      });
    });

    it('refuses an invitation that is not pending', async () => {
      const { service } = createService({
        invitation: pendingInvitation({ status: SquadOwnerInvitationStatus.ACCEPTED }),
      });

      await expect(service.requireInvitationForRegistration('invite-code')).rejects.toMatchObject({
        code: 'SQUAD_OWNER_INVITATION_ALREADY_ACCEPTED',
      });
    });

    it('refuses an invitation past its expiry with SQUAD_OWNER_INVITATION_EXPIRED and writes nothing to it', async () => {
      const invitationRepo = createInvitationRepo({
        findByCode: jest.fn().mockResolvedValue(
          pendingInvitation({ expiresAt: new Date(Date.now() - 1_000) }),
        ),
      });
      const { service } = createService({ invitationRepo });

      await expect(service.requireInvitationForRegistration('invite-code')).rejects.toMatchObject({
        code: 'SQUAD_OWNER_INVITATION_EXPIRED',
      });
      // Expiry is read from expiresAt every time (#2411), never stored.
      expect(invitationRepo.revokePending).not.toHaveBeenCalled();
      expect(invitationRepo.acceptPending).not.toHaveBeenCalled();
    });

    it('refuses an unknown invite code', async () => {
      const { service } = createService({ invitation: null });

      await expect(service.requireInvitationForRegistration('nope')).rejects.toThrow(
        /not found/i,
      );
    });
  });

  it('allows a root admin outsider to list invitations for any team in the league', async () => {
    const invitationRepo = createInvitationRepo({
      findByLeague: jest.fn().mockResolvedValue([
        {
          id: 'invite-1',
          leagueId: 'league-1',
          squadId: 'squad-1',
          email: 'invitee@example.com',
          inviteCode: 'invite-code',
          status: SquadOwnerInvitationStatus.PENDING,
          invitedBy: 'user-2',
          acceptedBy: null,
          acceptedAt: null,
          expiresAt: new Date(Date.now() + 86_400_000),
          replacementForUserId: null,
          createdAt: new Date('2026-04-16T00:00:00Z'),
          updatedAt: new Date('2026-04-16T00:00:00Z'),
        },
      ]),
    });
    const membershipRepo = createMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(null),
    });
    const service = calledVia(new SquadOwnerInvitationService({ now: () => new Date(),
      squadOwnerInvitations: invitationRepo,
      leagueMemberships: membershipRepo,
      squads: createSquadRepo(),
      squadMemberships: createSquadMembershipRepo(),
      users: fakeUserRepo({ findById: jest.fn().mockResolvedValue(buildUser()) }),
      leagues: createLeagues(),
      email: emailServiceInto(),
      domainEvents: testDomainEvents(),
      appBaseUrl: APP_BASE_URL,
    }), viaMemberRequest);

    const result = await service.listInvitationsForViewer('league-1', rootAdminActor('root-admin-1'));

    expect(result).toHaveLength(1);
    expect(result[0]?.status).toBe(SquadOwnerInvitationStatus.PENDING);
    expect(invitationRepo.findByLeague).toHaveBeenCalledWith('league-1');
  });

  it('lists a league\'s invitations across teams with one read of the teams they name, not one per invitation nor the whole league\'s (#1182)', async () => {
    const invitation = (id: string, squadId: string) => ({
      id,
      leagueId: 'league-1',
      squadId,
      email: `${id}@example.com`,
      inviteCode: `${id}-code`,
      status: SquadOwnerInvitationStatus.PENDING,
      invitedBy: 'user-2',
      acceptedBy: null,
      acceptedAt: null,
      expiresAt: new Date('2026-04-23T00:00:00Z'),
      replacementForUserId: null,
      createdAt: new Date('2026-04-16T00:00:00Z'),
      updatedAt: new Date('2026-04-16T00:00:00Z'),
    });
    const squads = createSquadRepo({
      findByIds: jest.fn().mockResolvedValue([
        BEER_BELLIES,
        { ...BEER_BELLIES, id: 'squad-2', name: 'Weekend Hackers', status: SquadStatus.INACTIVE },
      ]),
    });
    const service = calledVia(new SquadOwnerInvitationService({ now: () => new Date(),
      squadOwnerInvitations: createInvitationRepo({
        findByLeague: jest.fn().mockResolvedValue([
          invitation('invite-1', 'squad-1'),
          invitation('invite-2', 'squad-2'),
          invitation('invite-3', 'squad-1'),
        ]),
      }),
      leagueMemberships: createMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(null) }),
      squads,
      squadMemberships: createSquadMembershipRepo(),
      users: fakeUserRepo({ findById: jest.fn().mockResolvedValue(buildUser()) }),
      leagues: createLeagues(),
      email: emailServiceInto(),
      domainEvents: testDomainEvents(),
      appBaseUrl: APP_BASE_URL,
    }), viaMemberRequest);

    const result = await service.listInvitationsForViewer('league-1', rootAdminActor('root-admin-1'));

    expect(result.map((row) => [row.id, row.team.name])).toEqual([
      ['invite-1', 'Beer Bellies'],
      ['invite-2', 'Weekend Hackers'],
      ['invite-3', 'Beer Bellies'],
    ]);
    expect(squads.findByIds).toHaveBeenCalledTimes(1);
    expect(squads.findByIds).toHaveBeenCalledWith(['squad-1', 'squad-2', 'squad-1']);
    expect(squads.findAllOfLeague).not.toHaveBeenCalled();
    expect(squads.findById).not.toHaveBeenCalled();
  });

  it('rejects replacing yourself as an owner', async () => {
    const membershipRepo = createMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue({
        id: 'actor-membership',
        leagueId: 'league-1',
        userId: 'user-1',
        role: LeagueRole.COMMISSIONER,
        status: LeagueMembershipStatus.ACTIVE,
        joinedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    });
    const service = calledVia(new SquadOwnerInvitationService({ now: () => new Date(),
      squadOwnerInvitations: createInvitationRepo(),
      leagueMemberships: membershipRepo,
      squads: createSquadRepo(),
      squadMemberships: createSquadMembershipRepo({
        findBySquadAndUser: jest.fn().mockResolvedValue({
          id: 'owner-membership',
          squadId: 'squad-1',
          leagueId: 'league-1',
          userId: 'user-1',
          status: SquadMembershipStatus.ACTIVE,
          joinedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
        findBySquad: jest.fn().mockResolvedValue([
          {
            id: 'owner-membership-1',
            squadId: 'squad-1',
            leagueId: 'league-1',
            userId: 'user-1',
            status: SquadMembershipStatus.ACTIVE,
            joinedAt: new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          {
            id: 'owner-membership-2',
            squadId: 'squad-1',
            leagueId: 'league-1',
            userId: 'user-2',
            status: SquadMembershipStatus.ACTIVE,
            joinedAt: new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]),
      }),
      users: fakeUserRepo({ findById: jest.fn().mockResolvedValue(buildUser()) }),
      leagues: createLeagues(),
      email: emailServiceInto(),
      domainEvents: testDomainEvents(),
      appBaseUrl: APP_BASE_URL,
    }), viaMemberRequest);

    await expect(service.replaceOwner({
      leagueId: 'league-1',
      squadId: 'squad-1',
      targetUserId: 'user-1',
      actor: commissionerActor('user-1'),
      email: 'replacement@example.com',
    })).rejects.toMatchObject({
      code: 'SQUAD_OWNER_REPLACE_SELF_FORBIDDEN',
    });
  });
});
