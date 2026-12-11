import type {
  LeagueMembershipRepository,
  SquadMembershipRepository,
  SquadRepository,
} from '@poolmaster/shared/db';
import {
  LeagueMembershipStatus,
  LeagueRole,
  SquadMembershipStatus,
  TeamIconKey,
} from '@poolmaster/shared/domain';
import { inactivateLeagueMemberUnit } from '../../../packages/core-api/src/modules/leagues/member-lifecycle';
import { deactivateSquadMembershipForLeagueMember } from '../../../packages/core-api/src/modules/squads/owner-membership';
import { ensureDefaultSquadForLeagueMember } from '../../../packages/core-api/src/modules/squads/default-squad';
import { buildMembership, buildUser } from '../../factories';
import {
  fakeLeagueMembershipRepo,
  fakeSquadMembershipRepo,
  fakeSquadRepo,
} from '../../support/repo-fakes';
import { fakeLogger } from '../../support/fake-logger';

function createMembershipRepo(
  overrides: Partial<LeagueMembershipRepository> = {},
): LeagueMembershipRepository {
  return fakeLeagueMembershipRepo({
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

function createOwner() {
  return buildUser({ id: 'user-1', firstName: 'Casey', lastName: 'Jones' });
}

describe('league member lifecycle helpers', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('creates a default squad and ownership membership for a new league member', async () => {
    const squadRepo = createSquadRepo({
      create: jest.fn().mockResolvedValue({
        id: 'squad-1',
        leagueId: 'league-1',
        createdBy: 'user-1',
        name: "Casey Jones",
        iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    });
    const squadMembershipRepo = createSquadMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue(undefined),
    });
    const squad = await ensureDefaultSquadForLeagueMember({ now: new Date(),
      leagueId: 'league-1',
      userId: 'user-1',
      squadRepo,
      squadMembershipRepo,
      owner: createOwner(),
    });

    expect(squadRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      leagueId: 'league-1',
      createdBy: 'user-1',
      isActive: true,
    }));
    expect(squadMembershipRepo.create).toHaveBeenCalled();
    expect(squad.id).toBe('squad-1');
  });

  it('reactivates an existing squad membership and squad when history exists', async () => {
    const squadRepo = createSquadRepo({
      findById: jest.fn()
        .mockResolvedValueOnce({
          id: 'squad-1',
          leagueId: 'league-1',
          createdBy: 'user-1',
          name: "Casey Jones",
          iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
          isActive: false,
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .mockResolvedValueOnce({
          id: 'squad-1',
          leagueId: 'league-1',
          createdBy: 'user-1',
          name: "Casey Jones",
          iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
    });
    const squadMembershipRepo = createSquadMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue({
        id: 'squad-membership-1',
        squadId: 'squad-1',
        leagueId: 'league-1',
        userId: 'user-1',
        status: SquadMembershipStatus.INACTIVE,
        joinedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    });

    const squad = await ensureDefaultSquadForLeagueMember({ now: new Date(),
      leagueId: 'league-1',
      userId: 'user-1',
      squadRepo,
      squadMembershipRepo,
      owner: createOwner(),
    });

    expect(squadRepo.activate).toHaveBeenCalledWith('squad-1');
    expect(squadMembershipRepo.reactivate).toHaveBeenCalledWith('squad-membership-1', expect.any(Date));
    expect(squad.id).toBe('squad-1');
  });

  it('deactivates a squad membership, inactivates the squad when the last owner leaves, and returns its id', async () => {
    const squadRepo = createSquadRepo({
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

    const inactivatedSquadId = await deactivateSquadMembershipForLeagueMember({
      leagueId: 'league-1',
      userId: 'user-1',
      squadRepo,
      squadMembershipRepo,
    });

    expect(squadMembershipRepo.inactivate).toHaveBeenCalledWith('squad-membership-1');
    expect(squadRepo.inactivate).toHaveBeenCalledWith('squad-1');
    expect(inactivatedSquadId).toBe('squad-1');
  });

  it('skips a member with no squad membership or an inactive one, writing nothing and logging why', async () => {
    const logger = fakeLogger();
    const inactive = { id: 'squad-membership-1', squadId: 'squad-1', status: SquadMembershipStatus.INACTIVE };
    const squadMembershipRepo = createSquadMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(inactive),
    });
    const input = { leagueId: 'league-1', userId: 'user-1', squadRepo: createSquadRepo(), squadMembershipRepo, logger };

    await expect(deactivateSquadMembershipForLeagueMember(input)).resolves.toBeNull();
    await expect(deactivateSquadMembershipForLeagueMember(input)).resolves.toBeNull();

    expect(squadMembershipRepo.inactivate).not.toHaveBeenCalled();
    expect(logger.warn.mock.calls.map(([entry]) => entry)).toMatchObject([{ data: { reason: 'membership_missing' } }, { data: { reason: 'status:INACTIVE' } }]);
  });

  /**
   * #218 — these two cases replace "deactivates the user account when their final active league
   * membership is removed" and "preserves the user account when other active league memberships
   * remain". Both asserted the cascade that is now gone: the unit no longer looks at whether this
   * was the user's last league, and no longer writes `user.isActive` or revokes refresh tokens.
   */
  it('ends the league and squad membership, reports the team it inactivated, and leaves the user account alone', async () => {
    const membershipRepo = createMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({
        id: 'membership-1',
        leagueId: 'league-1',
        userId: 'user-1',
        role: LeagueRole.MEMBER,
        status: LeagueMembershipStatus.ACTIVE,
      })),
    });
    const squadRepo = createSquadRepo({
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

    const result = await inactivateLeagueMemberUnit({
      leagueId: 'league-1',
      userId: 'user-1',
      membershipRepo,
      squadRepo,
      squadMembershipRepo,
    });

    expect(membershipRepo.inactivate).toHaveBeenCalledWith('membership-1');
    expect(squadMembershipRepo.inactivate).toHaveBeenCalledWith('squad-membership-1');
    expect(result).toEqual({ inactivatedSquadId: 'squad-1' });
    // The account guarantee is structural now, not conditional: the unit takes no Prisma client,
    // so it has no way to write `user.isActive` or revoke a token. That is the point — a
    // commissioner ending a membership cannot lock someone out of the product.
  });

  it('does not ask whether this was the user\'s last league, because it no longer matters', async () => {
    const membershipRepo = createMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({
        id: 'membership-1',
        leagueId: 'league-1',
        userId: 'user-1',
        status: LeagueMembershipStatus.ACTIVE,
      })),
    });

    await inactivateLeagueMemberUnit({
      leagueId: 'league-1',
      userId: 'user-1',
      membershipRepo,
    });

    // `findByUser` was the last-league check that gated account deactivation. Asserting it is
    // never called is how this test proves the branch is gone rather than merely unreached.
    expect(membershipRepo.findByUser).not.toHaveBeenCalled();
  });

  it.each([
    ['has no membership in the league', null],
    ['already left the league', { status: LeagueMembershipStatus.INACTIVE }],
  ])('skips a member who %s, writing nothing and inactivating no team', async (_case, membership) => {
    const membershipRepo = createMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(membership === null ? null : buildMembership({
        id: 'membership-1',
        leagueId: 'league-1',
        userId: 'user-1',
        role: LeagueRole.MEMBER,
        ...membership,
      })),
    });

    const result = await inactivateLeagueMemberUnit({ leagueId: 'league-1', userId: 'user-1', membershipRepo });

    expect(membershipRepo.inactivate).not.toHaveBeenCalled();
    expect(result).toEqual({ inactivatedSquadId: null });
  });

  it('skips a member another removal ended after the read, inactivating no team and logging why', async () => {
    const logger = fakeLogger();
    const membershipRepo = createMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1', status: LeagueMembershipStatus.ACTIVE })),
      inactivate: jest.fn().mockResolvedValue(null),
    });
    const squadMembershipRepo = createSquadMembershipRepo();

    const result = await inactivateLeagueMemberUnit({ leagueId: 'league-1', userId: 'user-1', membershipRepo, squadRepo: createSquadRepo(), squadMembershipRepo, logger });

    expect(result).toEqual({ inactivatedSquadId: null });
    expect(squadMembershipRepo.findByLeagueAndUser).not.toHaveBeenCalled();
    expect(logger.warn.mock.calls.map(([entry]) => entry)).toMatchObject([{ data: { reason: 'inactivated_meanwhile' } }]);
  });

  it('skips a squad owner another removal ended after the read, inactivating no team and logging why', async () => {
    const logger = fakeLogger();
    const squadRepo = createSquadRepo();
    const squadMembershipRepo = createSquadMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue({ id: 'squad-membership-1', squadId: 'squad-1', status: SquadMembershipStatus.ACTIVE }),
      inactivate: jest.fn().mockResolvedValue(null),
    });

    await expect(deactivateSquadMembershipForLeagueMember({ leagueId: 'league-1', userId: 'user-1', squadRepo, squadMembershipRepo, logger })).resolves.toBeNull();

    expect(squadRepo.inactivate).not.toHaveBeenCalled();
    expect(logger.warn.mock.calls.map(([entry]) => entry)).toMatchObject([{ data: { reason: 'inactivated_meanwhile' } }]);
  });
});
