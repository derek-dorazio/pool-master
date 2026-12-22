import type {
  LeagueMembershipRepository,
  SquadMembershipRepository,
  SquadRepository,
} from '@poolmaster/shared/db';
import {
  LeagueMembershipStatus,
  LeagueRole,
  SquadMembershipStatus,
} from '@poolmaster/shared/domain';
import {
  MemberService,
} from '../../../packages/core-api/src/modules/leagues/member-service';
import { buildMembership } from '../../factories';
import {
  fakeLeagueMembershipRepo,
  fakeSquadMembershipRepo,
  fakeSquadOwnerInvitationRepo,
  fakeSquadRepo,
  passThroughMembershipTransaction,
} from '../../support/repo-fakes';
import { mockFn } from '../../support/mock-fn';

function createMembershipRepo(
  overrides: Partial<LeagueMembershipRepository> = {},
): LeagueMembershipRepository {
  return fakeLeagueMembershipRepo({
    changeRole: mockFn<LeagueMembershipRepository['changeRole']>(async ({ id }, role) => ({
      ...buildMembership({ id }),
      role,
    })),
    ...overrides,
  });
}

function createSquadRepo(overrides: Partial<SquadRepository> = {}): SquadRepository {
  return fakeSquadRepo({
    ...overrides,
  });
}

function createSquadMembershipRepo(
  overrides: Partial<SquadMembershipRepository> = {},
): SquadMembershipRepository {
  return fakeSquadMembershipRepo({
    ...overrides,
  });
}

describe('MemberService', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('changes a member role when the membership is active', async () => {
    const membership = buildMembership({
      leagueId: 'league-1',
      userId: 'user-2',
      role: LeagueRole.MEMBER,
      status: LeagueMembershipStatus.ACTIVE,
    });
    const membershipRepo = createMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
    });
    const service = new MemberService(passThroughMembershipTransaction({
      leagueMemberships: membershipRepo,
      squads: createSquadRepo(),
      squadMemberships: createSquadMembershipRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    }));

    const updatedMembership = await service.changeRole({
      leagueId: 'league-1',
      targetUserId: 'user-2',
      newRole: LeagueRole.COMMISSIONER,
    });

    expect(membershipRepo.changeRole).toHaveBeenCalledWith(membership, LeagueRole.COMMISSIONER);
    expect(updatedMembership.role).toBe(LeagueRole.COMMISSIONER);
  });

  it('answers LEAGUE_MEMBER_INACTIVE when the member left after the read and before the role write', async () => {
    const membership = buildMembership({
      leagueId: 'league-1',
      userId: 'user-2',
      role: LeagueRole.MEMBER,
      status: LeagueMembershipStatus.ACTIVE,
    });
    const membershipRepo = createMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
      // The guarded write finds the membership no longer ACTIVE.
      changeRole: jest.fn().mockResolvedValue(null),
    });
    const service = new MemberService(passThroughMembershipTransaction({
      leagueMemberships: membershipRepo,
      squads: createSquadRepo(),
      squadMemberships: createSquadMembershipRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    }));

    await expect(service.changeRole({
      leagueId: 'league-1',
      targetUserId: 'user-2',
      newRole: LeagueRole.COMMISSIONER,
    })).rejects.toMatchObject({ code: 'LEAGUE_MEMBER_INACTIVE' });
  });

  it('rejects changing the role for a missing member', async () => {
    const service = new MemberService(passThroughMembershipTransaction({
      leagueMemberships: createMembershipRepo(),
      squads: createSquadRepo(),
      squadMemberships: createSquadMembershipRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    }));

    await expect(service.changeRole({
      leagueId: 'league-1',
      targetUserId: 'missing-user',
      newRole: LeagueRole.MEMBER,
    })).rejects.toMatchObject({ code: 'LEAGUE_MEMBER_NOT_FOUND', statusCode: 404 });
  });

  it('rejects changing the role for an inactive member', async () => {
    const membershipRepo = createMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({
        leagueId: 'league-1',
        userId: 'user-2',
        status: LeagueMembershipStatus.INACTIVE,
      })),
    });
    const service = new MemberService(passThroughMembershipTransaction({
      leagueMemberships: membershipRepo,
      squads: createSquadRepo(),
      squadMemberships: createSquadMembershipRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    }));

    await expect(service.changeRole({
      leagueId: 'league-1',
      targetUserId: 'user-2',
      newRole: LeagueRole.MEMBER,
    })).rejects.toMatchObject({
      code: 'LEAGUE_MEMBER_INACTIVE',
    });
  });

  it('rejects demoting the last active commissioner', async () => {
    const commissioner = buildMembership({
      leagueId: 'league-1',
      userId: 'user-1',
      role: LeagueRole.COMMISSIONER,
      status: LeagueMembershipStatus.ACTIVE,
    });
    const membershipRepo = createMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(commissioner),
      findByLeague: jest.fn().mockResolvedValue([commissioner]),
    });
    const service = new MemberService(passThroughMembershipTransaction({
      leagueMemberships: membershipRepo,
      squads: createSquadRepo(),
      squadMemberships: createSquadMembershipRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    }));

    await expect(service.changeRole({
      leagueId: 'league-1',
      targetUserId: 'user-1',
      newRole: LeagueRole.MEMBER,
    })).rejects.toMatchObject({
      code: 'LEAGUE_LAST_COMMISSIONER_REQUIRED',
    });
  });

  // #218 — was "…and deactivates the user when it was their last league". Removal no longer
  // touches the account, so the assertion that it did is gone and the one that it does not is here.
  it('removes an active member and leaves their user account active', async () => {
    const membership = buildMembership({
      id: 'membership-1',
      leagueId: 'league-1',
      userId: 'user-1',
      role: LeagueRole.MEMBER,
      status: LeagueMembershipStatus.ACTIVE,
    });
    const membershipRepo = createMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
      findByUser: jest.fn().mockResolvedValue([]),
    });
    const squadMembershipRepo = createSquadMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue({
        id: 'squad-membership-1',
        squadId: 'squad-1',
        leagueId: 'league-1',
        userId: 'user-1',
        status: SquadMembershipStatus.ACTIVE,
        joinedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      findBySquad: jest.fn().mockResolvedValue([]),
    });
    const squadRepo = createSquadRepo();
    const service = new MemberService(passThroughMembershipTransaction({
      leagueMemberships: membershipRepo,
      squads: squadRepo,
      squadMemberships: squadMembershipRepo,
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    }));

    await service.removeMember('league-1', 'user-1');

    expect(membershipRepo.inactivate).toHaveBeenCalledWith(membership);
    expect(squadMembershipRepo.inactivate).toHaveBeenCalledWith(expect.objectContaining({ id: 'squad-membership-1' }));
    expect(squadRepo.inactivateIfOwnerless).toHaveBeenCalledWith('squad-1');
    // The league and squad memberships end; the account does not. A commissioner removing a
    // member must not be able to stop them signing in — that is the user's own call, or a root
    // admin's. `findByUser` was the last-league check that gated the old cascade. The account
    // staying active is asserted against Postgres in league-squad-membership-invariant.integration.ts.
    expect(membershipRepo.findByUser).not.toHaveBeenCalled();
  });

  it('rejects removing the last active commissioner', async () => {
    const commissioner = buildMembership({
      leagueId: 'league-1',
      userId: 'user-1',
      role: LeagueRole.COMMISSIONER,
      status: LeagueMembershipStatus.ACTIVE,
    });
    const membershipRepo = createMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(commissioner),
      findByLeague: jest.fn().mockResolvedValue([commissioner]),
    });
    const service = new MemberService(passThroughMembershipTransaction({
      leagueMemberships: membershipRepo,
      squads: createSquadRepo(),
      squadMemberships: createSquadMembershipRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    }));

    await expect(service.removeMember('league-1', 'user-1')).rejects.toMatchObject({ code: 'LEAGUE_LAST_COMMISSIONER_REQUIRED', statusCode: 400 });
  });
});
