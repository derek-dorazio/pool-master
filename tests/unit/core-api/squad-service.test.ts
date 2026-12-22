import {
  LeagueMembershipStatus,
  SquadMembershipStatus,
  TeamIconKey,
} from '../../../packages/shared/domain';
import type {
  LeagueMembershipRepository,
  SquadDetails,
  SquadMembershipRepository,
  SquadRepository,
} from '../../../packages/shared/db';
import { SquadOperationError } from '../../../packages/core-api/src/modules/squads/errors';
import { SquadService } from '../../../packages/core-api/src/modules/squads/service';
import {
  fakeContestEntryStandingRepo,
  fakeLeagueMembershipRepo,
  fakeSquadMembershipRepo,
  fakeSquadOwnerInvitationRepo,
  fakeSquadRepo,
  fakeUserRepo,
  passThroughMembershipTransaction,
} from '../../support/repo-fakes';
import { mockFn } from '../../support/mock-fn';
import { LeagueRole, type Squad, type SquadMembership, type User } from '../../../packages/shared/domain';
import { commissionerActor, ownerActor } from '../../support/squad-actors';
import { takenKeyError } from '../../support/unique-key-taken';
import { UniqueKey } from '../../../packages/core-api/src/core/unique-key-taken';
import { SquadStatus } from '@poolmaster/shared/domain';

/**
 * #202 step 3.4 — members come off `UserRepository` now, not a raw `prisma.user` select of
 * three columns, because the squad edge embeds the canonical `UserDto`.
 */
function buildUser(overrides: Partial<User> & { id: string }): User {
  return {
    email: `${overrides.id}@example.com`,
    username: overrides.id,
    firstName: 'Member',
    lastName: 'User',
    status: 'ACTIVE',
    isRootAdmin: false,
    createdAt: new Date('2026-04-07T00:00:00Z'),
    updatedAt: new Date('2026-04-07T00:00:00Z'),
    ...overrides,
  };
}

/** A squad as `findDetailsById` returns it: the row with its owners (#1165). */
function squadDetails(
  squad: Squad,
  members: Array<{ membership: SquadMembership; user: User }> = [],
  leagueRole: LeagueRole | null = LeagueRole.MEMBER,
  leagueMembershipStatus: LeagueMembershipStatus | null = leagueRole === null ? null : LeagueMembershipStatus.ACTIVE,
): SquadDetails {
  return { ...squad, members: members.map((member) => ({ ...member, leagueRole, leagueMembershipStatus })) };
}

function createLeagueMembershipRepo(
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

describe('SquadService', () => {
  const baseMembership = {
    id: 'league-membership-1',
    leagueId: 'league-1',
    userId: 'user-1',
    role: 'MEMBER' as const,
    status: LeagueMembershipStatus.ACTIVE,
    joinedAt: new Date('2026-04-07T00:00:00Z'),
    createdAt: new Date('2026-04-07T00:00:00Z'),
    updatedAt: new Date('2026-04-07T00:00:00Z'),
  };

  const userFindById = jest.fn();
  const userRepo = fakeUserRepo({ findById: userFindById });

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('creates a squad with a default name and creator membership', async () => {
    const squadRepo = createSquadRepo({
      create: jest.fn().mockResolvedValue({
        id: 'squad-1',
        leagueId: 'league-1',
        createdBy: 'user-1',
        name: "Derek Dorazio",
        iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
        status: SquadStatus.ACTIVE,
        createdAt: new Date('2026-04-07T00:00:00Z'),
        updatedAt: new Date('2026-04-07T00:00:00Z'),
      }),
      findDetailsById: jest.fn().mockResolvedValue(squadDetails({
        id: 'squad-1',
        leagueId: 'league-1',
        createdBy: 'user-1',
        name: "Derek Dorazio",
        iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
        status: SquadStatus.ACTIVE,
        createdAt: new Date('2026-04-07T00:00:00Z'),
        updatedAt: new Date('2026-04-07T00:00:00Z'),
      }, [{
        membership: {
          id: 'squad-membership-1',
          squadId: 'squad-1',
          leagueId: 'league-1',
          userId: 'user-1',
          status: SquadMembershipStatus.ACTIVE,
          joinedAt: new Date('2026-04-07T00:00:00Z'),
          createdAt: new Date('2026-04-07T00:00:00Z'),
          updatedAt: new Date('2026-04-07T00:00:00Z'),
        },
        user: buildUser({ id: 'user-1', firstName: 'Derek', lastName: 'Dorazio' }),
      }])),
    });
    const squadMembershipRepo = createSquadMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({
        id: 'squad-membership-1',
        squadId: 'squad-1',
        leagueId: 'league-1',
        userId: 'user-1',
        status: SquadMembershipStatus.ACTIVE,
        joinedAt: new Date('2026-04-07T00:00:00Z'),
        createdAt: new Date('2026-04-07T00:00:00Z'),
        updatedAt: new Date('2026-04-07T00:00:00Z'),
      }),
    });
    const leagueMembershipRepo = createLeagueMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(baseMembership),
    });
    userFindById.mockResolvedValue(buildUser({ id: 'user-1', firstName: 'Derek', lastName: 'Dorazio' }));

    const service = new SquadService(passThroughMembershipTransaction({ now: () => new Date(),
      squads: squadRepo,
      squadMemberships: squadMembershipRepo,
      leagueMemberships: leagueMembershipRepo,
      users: userRepo,
      standings: fakeContestEntryStandingRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    }));

    const result = await service.createSquad('league-1', 'user-1', {});

    expect(squadRepo.create).toHaveBeenCalledWith(expect.objectContaining({ name: "Derek Dorazio" }));
    expect(squadMembershipRepo.create).toHaveBeenCalled();
    expect(result.name).toBe("Derek Dorazio");
    expect(result.iconKey).toBe(TeamIconKey.CAPTAIN_SMILE_FIELD);
    expect(result.memberCount).toBe(1);
  });

  it('leaves no team behind when its owner write fails, because the team and its owner are written in one transaction', async () => {
    // The service's own repositories refuse writes: a write outside the transaction would land.
    const outsideTransaction = jest.fn().mockRejectedValue(new Error('written outside the transaction'));
    const committedSquads: string[] = [];
    const staged: string[] = [];
    const txSquads = createSquadRepo({
      create: jest.fn().mockImplementation(async (squad: { name: string }) => {
        staged.push(squad.name);
        return { id: 'squad-1', ...squad, createdAt: new Date(), updatedAt: new Date() };
      }),
    });
    const txMemberships = createSquadMembershipRepo({
      create: jest.fn().mockRejectedValue(new Error('owner insert hit the one-team-per-member key')),
    });
    const service = new SquadService({ now: () => new Date(),
      squads: createSquadRepo({ create: outsideTransaction }),
      squadMemberships: createSquadMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(null),
        create: outsideTransaction,
      }),
      leagueMemberships: createLeagueMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(baseMembership),
      }),
      users: userRepo,
      standings: fakeContestEntryStandingRepo(),
      membershipTransaction: {
        run: async (work) => {
          staged.length = 0;
          const result = await work({
            leagueMemberships: createLeagueMembershipRepo(),
            squads: txSquads,
            squadMemberships: txMemberships,
            squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
          });
          committedSquads.push(...staged);
          return result;
        },
      },
    });
    userFindById.mockResolvedValue(buildUser({ id: 'user-1', firstName: 'Derek', lastName: 'Dorazio' }));

    await expect(service.createSquad('league-1', 'user-1', { name: 'Second Tab Team' }))
      .rejects.toThrow('owner insert hit the one-team-per-member key');

    expect(outsideTransaction).not.toHaveBeenCalled();
    expect(committedSquads).toEqual([]);
  });

  it('rejects creating a second active squad in the same league', async () => {
    const service = new SquadService(passThroughMembershipTransaction({ now: () => new Date(),
      squads: createSquadRepo(),
      squadMemberships: createSquadMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue({
          id: 'existing-membership',
          squadId: 'squad-1',
          leagueId: 'league-1',
          userId: 'user-1',
          status: SquadMembershipStatus.ACTIVE,
          joinedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      }),
      leagueMemberships: createLeagueMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(baseMembership),
      }),
      users: userRepo,
      standings: fakeContestEntryStandingRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    }));

    await expect(service.createSquad('league-1', 'user-1', {})).rejects.toThrow(
      new SquadOperationError('User already belongs to a squad in this league', 'SQUAD_MEMBERSHIP_CONFLICT'),
    );
  });

  it('lists a league\'s squads with no viewer fields on them', async () => {
    const squadRepo = createSquadRepo({
      findDetailsByLeague: jest.fn().mockResolvedValue([squadDetails({
        id: 'squad-1',
        leagueId: 'league-1',
        createdBy: 'user-2',
        name: 'Ace Squad',
        iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
        status: SquadStatus.ACTIVE,
        createdAt: new Date('2026-04-07T00:00:00Z'),
        updatedAt: new Date('2026-04-07T00:00:00Z'),
      }, [{
        membership: {
          id: 'membership-2',
          squadId: 'squad-1',
          leagueId: 'league-1',
          userId: 'user-2',
          status: SquadMembershipStatus.ACTIVE,
          joinedAt: new Date('2026-04-07T00:00:00Z'),
          createdAt: new Date('2026-04-07T00:00:00Z'),
          updatedAt: new Date('2026-04-07T00:00:00Z'),
        },
        user: buildUser({ id: 'user-2', firstName: 'Fran', lastName: 'Lane' }),
      }])]),
    });
    const squadMembershipRepo = createSquadMembershipRepo();
    const leagueMembershipRepo = createLeagueMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(null),
    });

    const service = new SquadService(passThroughMembershipTransaction({ now: () => new Date(),
      squads: squadRepo,
      squadMemberships: squadMembershipRepo,
      leagueMemberships: leagueMembershipRepo,
      users: userRepo,
      standings: fakeContestEntryStandingRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    }));

    const result = await service.listSquads('league-1', 'root-admin-1');

    expect(result).toHaveLength(1);
    expect(result[0]?.id).toBe('squad-1');
    // #202 step 3.4 — asserted as an absence, because that is the rule. Under A8 the squad
    // is a value of the entity: `teamRelationship` and `isRootAdmin` used to make it a
    // function of who asked, and this caller is precisely the one that had to invent values
    // for them.
    expect(result[0]).not.toHaveProperty('teamRelationship');
    expect(result[0]).not.toHaveProperty('isRootAdmin');
  });

  // #1165 — the team list and a team page each read their squads with owners in one
  // repository call, rather than the squad, its memberships and every league user per team.
  describe('reading squads with their owners', () => {
    const owner = (squadId: string, userId: string, status: SquadMembershipStatus = SquadMembershipStatus.ACTIVE) => ({
      membership: {
        id: `membership-${userId}`,
        squadId,
        leagueId: 'league-1',
        userId,
        status,
        joinedAt: new Date('2026-04-07T00:00:00Z'),
        createdAt: new Date('2026-04-07T00:00:00Z'),
        updatedAt: new Date('2026-04-07T00:00:00Z'),
      },
      user: buildUser({ id: userId, firstName: 'Owner', lastName: userId }),
    });
    const squadRow = (id: string, leagueId = 'league-1'): Squad => ({
      id,
      leagueId,
      createdBy: 'user-1',
      name: `Team ${id}`,
      iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
      status: SquadStatus.ACTIVE,
      createdAt: new Date('2026-04-07T00:00:00Z'),
      updatedAt: new Date('2026-04-07T00:00:00Z'),
    });

    function buildService(squadRepo: SquadRepository, squadMembershipRepo = createSquadMembershipRepo()) {
      return new SquadService(passThroughMembershipTransaction({ now: () => new Date(),
        squads: squadRepo,
        squadMemberships: squadMembershipRepo,
        leagueMemberships: createLeagueMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue(baseMembership),
        }),
        users: userRepo,
        standings: fakeContestEntryStandingRepo(),
        squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
      }));
    }

    it('lists every team with its owners from one repository read, however many teams there are', async () => {
      const squadRepo = createSquadRepo({
        findDetailsByLeague: jest.fn().mockResolvedValue([
          squadDetails(squadRow('squad-1'), [owner('squad-1', 'user-1'), owner('squad-1', 'user-2', SquadMembershipStatus.INACTIVE)]),
          squadDetails(squadRow('squad-2'), [owner('squad-2', 'user-3')]),
          squadDetails(squadRow('squad-3')),
        ]),
      });
      const squadMembershipRepo = createSquadMembershipRepo();

      const result = await buildService(squadRepo, squadMembershipRepo).listSquads('league-1', 'user-1');

      expect(squadRepo.findDetailsByLeague).toHaveBeenCalledTimes(1);
      expect(squadRepo.findDetailsByLeague).toHaveBeenCalledWith('league-1');
      expect(squadRepo.findById).not.toHaveBeenCalled();
      expect(squadMembershipRepo.findBySquad).not.toHaveBeenCalled();
      expect(userRepo.findActiveByLeague).not.toHaveBeenCalled();
      expect(result.map((squad) => [squad.id, squad.memberCount, squad.members.map((member) => member.userId)])).toEqual([
        ['squad-1', 1, ['user-1', 'user-2']],
        ['squad-2', 1, ['user-3']],
        ['squad-3', 0, []],
      ]);
      expect(result[0]?.members[0]?.user).toEqual({ id: 'user-1', name: 'Owner user-1' });
    });

    it('carries each owner\'s league role onto the team, null for an owner with no membership in the league (#1202)', async () => {
      const squadRepo = createSquadRepo({
        findDetailsByLeague: jest.fn().mockResolvedValue([
          squadDetails(squadRow('squad-1'), [owner('squad-1', 'user-1')], LeagueRole.COMMISSIONER),
          squadDetails(squadRow('squad-2'), [owner('squad-2', 'user-2')], LeagueRole.MEMBER),
          squadDetails(squadRow('squad-3'), [owner('squad-3', 'user-3')], null),
        ]),
      });

      const result = await buildService(squadRepo, createSquadMembershipRepo()).listSquads('league-1', 'user-1');

      expect(result.map((squad) => squad.members.map((member) => [member.userId, member.leagueRole]))).toEqual([
        [['user-1', LeagueRole.COMMISSIONER]],
        [['user-2', LeagueRole.MEMBER]],
        [['user-3', null]],
      ]);
    });

    it('says which role change each owner\'s league seat takes: promote an active member, demote an active commissioner, neither for a seat that left or is missing (#3134)', async () => {
      const squadRepo = createSquadRepo({
        findDetailsByLeague: jest.fn().mockResolvedValue([
          squadDetails(squadRow('squad-1'), [owner('squad-1', 'user-1')], LeagueRole.COMMISSIONER),
          squadDetails(squadRow('squad-2'), [owner('squad-2', 'user-2')], LeagueRole.MEMBER),
          squadDetails(squadRow('squad-3'), [owner('squad-3', 'user-3')], LeagueRole.MEMBER, LeagueMembershipStatus.INACTIVE),
          squadDetails(squadRow('squad-4'), [owner('squad-4', 'user-4')], null),
        ]),
      });

      const result = await buildService(squadRepo, createSquadMembershipRepo()).listSquads('league-1', 'user-1');

      expect(result.map((squad) => squad.members.map((member) => [member.userId, member.canPromote, member.canDemote]))).toEqual([
        [['user-1', false, true]],
        [['user-2', true, false]],
        [['user-3', false, false]],
        [['user-4', false, false]],
      ]);
    });

    it('returns one team with its owners from a single read', async () => {
      const squadRepo = createSquadRepo({
        findDetailsById: jest.fn().mockResolvedValue(squadDetails(squadRow('squad-2'), [owner('squad-2', 'user-3')])),
      });

      const result = await buildService(squadRepo).getSquad('league-1', 'squad-2', 'user-1');

      expect(squadRepo.findDetailsById).toHaveBeenCalledTimes(1);
      expect(squadRepo.findById).not.toHaveBeenCalled();
      expect(userRepo.findActiveByLeague).not.toHaveBeenCalled();
      expect(result.id).toBe('squad-2');
      expect(result.members.map((member) => member.user.id)).toEqual(['user-3']);
    });

    it('answers not found for a team that belongs to another league', async () => {
      const squadRepo = createSquadRepo({
        findDetailsById: jest.fn().mockResolvedValue(squadDetails(squadRow('squad-9', 'league-2'))),
      });

      await expect(buildService(squadRepo).getSquad('league-1', 'squad-9', 'user-1'))
        .rejects.toMatchObject({ code: 'SQUAD_NOT_FOUND' });
    });

    it('answers not found for a team that does not exist', async () => {
      const squadRepo = createSquadRepo({ findDetailsById: jest.fn().mockResolvedValue(null) });

      await expect(buildService(squadRepo).getSquad('league-1', 'missing', 'user-1'))
        .rejects.toMatchObject({ code: 'SQUAD_NOT_FOUND' });
    });
  });

  it('rejects removing the last active owner and requires team inactivation instead', async () => {
    const squadRepo = createSquadRepo({
      findById: jest.fn().mockResolvedValue({
        id: 'squad-1',
        leagueId: 'league-1',
        createdBy: 'user-1',
        name: 'Ace Squad',
        iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
        status: SquadStatus.ACTIVE,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    });
    const squadMembershipRepo = createSquadMembershipRepo({
      findBySquadAndUser: jest
        .fn()
        .mockResolvedValueOnce({
          id: 'actor-membership',
          squadId: 'squad-1',
          leagueId: 'league-1',
          userId: 'user-1',
          status: SquadMembershipStatus.ACTIVE,
          joinedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .mockResolvedValueOnce({
          id: 'target-membership',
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
          id: 'target-membership',
          squadId: 'squad-1',
          leagueId: 'league-1',
          userId: 'user-1',
          status: SquadMembershipStatus.ACTIVE,
          joinedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]),
    });
    const leagueMembershipRepo = createLeagueMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(baseMembership),
    });
    userFindById.mockResolvedValue(buildUser({ id: 'user-1', firstName: 'Derek', lastName: 'Dorazio' }));

    const service = new SquadService(passThroughMembershipTransaction({ now: () => new Date(),
      squads: squadRepo,
      squadMemberships: squadMembershipRepo,
      leagueMemberships: leagueMembershipRepo,
      users: userRepo,
      standings: fakeContestEntryStandingRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    }));

    await expect(service.removeOwner('league-1', 'squad-1', ownerActor('user-1', 'squad-1'), 'user-1')).rejects.toThrow(
      new SquadOperationError(
        'The only active owner cannot be removed. Inactivate instead.',
        'SQUAD_OWNER_REMOVE_REQUIRES_MULTIPLE_OWNERS',
      ),
    );

    expect(squadMembershipRepo.reactivate).not.toHaveBeenCalled();
    expect(squadRepo.activate).not.toHaveBeenCalled();
  });

  /**
   * #218 — removing a squad co-owner also ends their LEAGUE membership.
   *
   * Before this, the squad membership went INACTIVE and the league membership stayed ACTIVE,
   * leaving a league member with no squad. Since every member has exactly one squad, they
   * disappeared from every surface that lists people in the league while keeping league access.
   */
  describe('removeOwner ends the league membership too (#218)', () => {
    function squadMemberships(userIds: string[]) {
      return userIds.map((userId, index) => ({
        id: `squad-membership-${index + 1}`,
        squadId: 'squad-1',
        leagueId: 'league-1',
        userId,
        status: SquadMembershipStatus.ACTIVE,
        joinedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      }));
    }

    function primeRepos(options: { targetRole?: 'MEMBER' | 'COMMISSIONER'; leagueMemberships?: unknown[] } = {}) {
      const owners = squadMemberships(['commissioner-1', 'co-owner-1']);
      const target = owners[1];

      const squadRepo = createSquadRepo({
        findById: jest.fn().mockResolvedValue({
          id: 'squad-1',
          leagueId: 'league-1',
          createdBy: 'commissioner-1',
          name: 'Shared Team',
          iconKey: 'CAPTAIN_SMILE_FIELD',
          status: SquadStatus.ACTIVE,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
        inactivateIfOwnerless: jest.fn().mockResolvedValue(false),
      });
      const squadMembershipRepo = createSquadMembershipRepo({
        findBySquadAndUser: jest.fn().mockResolvedValue(target),
        findByLeagueAndUser: jest.fn().mockResolvedValue(target),
        findBySquad: jest.fn().mockResolvedValue(owners),
        inactivate: jest.fn().mockResolvedValue({
          seat: { ...target, status: SquadMembershipStatus.INACTIVE },
          squadStatus: SquadStatus.ACTIVE,
        }),
      });

      const targetLeagueMembership = {
        ...baseMembership,
        id: 'league-membership-co-owner',
        userId: 'co-owner-1',
        role: options.targetRole ?? ('MEMBER' as const),
      };
      const commissionerMembership = {
        ...baseMembership,
        id: 'league-membership-commissioner',
        userId: 'commissioner-1',
        role: 'COMMISSIONER' as const,
      };
      const leagueMembershipRepo = createLeagueMembershipRepo({
        findByLeagueAndUser: jest.fn().mockImplementation(async (_leagueId, userId) =>
          userId === 'co-owner-1' ? targetLeagueMembership : commissionerMembership),
        findByLeague: jest.fn().mockResolvedValue(
          options.leagueMemberships ?? [commissionerMembership, targetLeagueMembership],
        ),
        inactivate: jest.fn().mockResolvedValue(targetLeagueMembership),
      });

      userFindById.mockResolvedValue(
        buildUser({ id: 'co-owner-1', firstName: 'Fran', lastName: 'Lane' }),
      );

      return {
        squadRepo,
        squadMembershipRepo,
        leagueMembershipRepo,
        service: new SquadService(passThroughMembershipTransaction({ now: () => new Date(),
          squads: squadRepo,
          squadMemberships: squadMembershipRepo,
          leagueMemberships: leagueMembershipRepo,
          users: userRepo,
          standings: fakeContestEntryStandingRepo(),
          squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
        })),
      };
    }

    it('ends both the squad membership and the league membership', async () => {
      const { service, squadMembershipRepo, leagueMembershipRepo } = primeRepos();

      await service.removeOwner('league-1', 'squad-1', commissionerActor('commissioner-1'), 'co-owner-1');

      expect(squadMembershipRepo.inactivate).toHaveBeenCalledWith(expect.objectContaining({ id: 'squad-membership-2', squadId: 'squad-1' }));
      expect(leagueMembershipRepo.inactivate).toHaveBeenCalledWith(expect.objectContaining({ id: 'league-membership-co-owner', leagueId: 'league-1' }));
    });

    it('leaves the removed owner\'s user account active so they can be re-invited', async () => {
      const { service } = primeRepos();

      await service.removeOwner('league-1', 'squad-1', commissionerActor('commissioner-1'), 'co-owner-1');

      // The whole point of routing through the shared unit after #218 stripped its account
      // cascade: a commissioner removing someone from a team cannot stop them signing in, so the
      // re-invite flow the repo owner described actually works.
      expect(userRepo.moveStatus).not.toHaveBeenCalled();
    });

    it('refuses to remove a co-owner who is the league\'s last active commissioner', async () => {
      const commissionerOnly = {
        ...baseMembership,
        id: 'league-membership-co-owner',
        userId: 'co-owner-1',
        role: 'COMMISSIONER' as const,
      };
      const { service, squadMembershipRepo, leagueMembershipRepo } = primeRepos({
        targetRole: 'COMMISSIONER',
        leagueMemberships: [commissionerOnly],
      });

      // A co-owner can be the league's last commissioner while sitting on somebody else's squad.
      // Ending their league membership would leave the league with nobody who can administer it,
      // which is why the rule had to be shared rather than left in MemberService.
      await expect(
        service.removeOwner('league-1', 'squad-1', ownerActor('co-owner-1', 'squad-1'), 'co-owner-1'),
      ).rejects.toMatchObject({ code: 'LEAGUE_LAST_COMMISSIONER_REQUIRED' });

      expect(squadMembershipRepo.inactivate).not.toHaveBeenCalled();
      expect(leagueMembershipRepo.inactivate).not.toHaveBeenCalled();
    });
  });

  it('allows a commissioner to update another team in the same league', async () => {
    const squadRepo = createSquadRepo({
      findById: jest.fn().mockResolvedValue({
        id: 'squad-1',
        leagueId: 'league-1',
        createdBy: 'user-2',
        name: 'Original Team',
        iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
        status: SquadStatus.ACTIVE,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      editDetails: jest.fn().mockResolvedValue({
        id: 'squad-1',
        leagueId: 'league-1',
        createdBy: 'user-2',
        name: 'Updated Team',
        iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
        status: SquadStatus.ACTIVE,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      findDetailsById: jest.fn().mockResolvedValue(squadDetails({
        id: 'squad-1',
        leagueId: 'league-1',
        createdBy: 'user-2',
        name: 'Updated Team',
        iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
        status: SquadStatus.ACTIVE,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    });
    const squadMembershipRepo = createSquadMembershipRepo();
    const leagueMembershipRepo = createLeagueMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue({
        ...baseMembership,
        role: 'COMMISSIONER',
      }),
    });

    const service = new SquadService(passThroughMembershipTransaction({ now: () => new Date(),
      squads: squadRepo,
      squadMemberships: squadMembershipRepo,
      leagueMemberships: leagueMembershipRepo,
      users: userRepo,
      standings: fakeContestEntryStandingRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    }));

    await service.updateSquad('league-1', 'squad-1', commissionerActor('user-1'), { name: 'Updated Team' });

    expect(squadRepo.editDetails).toHaveBeenCalledWith('squad-1', { name: 'Updated Team' });
  });

  // #202 — squad names are unique within a league (@@unique([leagueId, name])). These four
  // cases cover the split: a name the user typed is rejected on collision, a default name
  // they did not choose is disambiguated instead of blocking them.
  describe('squad name uniqueness within a league', () => {
    function buildSquadRow(overrides: Record<string, unknown> = {}) {
      return {
        id: 'squad-1',
        leagueId: 'league-1',
        createdBy: 'user-1',
        name: 'Existing Team',
        iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
        status: SquadStatus.ACTIVE,
        createdAt: new Date('2026-04-07T00:00:00Z'),
        updatedAt: new Date('2026-04-07T00:00:00Z'),
        ...overrides,
      };
    }

    it('rejects a user-chosen name another squad in the league already holds with SQUAD_NAME_TAKEN, from the repository\'s taken name key', async () => {
      const squadRepo = createSquadRepo({
        create: jest.fn().mockRejectedValue(await takenKeyError(UniqueKey.SQUAD_NAME)),
      });
      const squadMembershipRepo = createSquadMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(null),
      });
      const leagueMembershipRepo = createLeagueMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(baseMembership),
      });
      userFindById.mockResolvedValue(buildUser({ id: 'user-1', firstName: 'Derek', lastName: 'Dorazio' }));

      const service = new SquadService(passThroughMembershipTransaction({ now: () => new Date(),
        squads: squadRepo,
        squadMemberships: squadMembershipRepo,
        leagueMemberships: leagueMembershipRepo,
        users: userRepo,
        standings: fakeContestEntryStandingRepo(),
        squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
      }));

      await expect(
        service.createSquad('league-1', 'user-1', { name: 'Existing Team' }),
      ).rejects.toMatchObject({ code: 'SQUAD_NAME_TAKEN' });
      expect(squadRepo.create).toHaveBeenCalledTimes(1);
    });

    it('creates the team under the next default name when the league\'s name key refuses the first, rather than blocking the create', async () => {
      // Two members of one league who share a name would otherwise both want
      // "Derek Dorazio". The second must still get a squad.
      const create = jest.fn<ReturnType<SquadRepository['create']>, Parameters<SquadRepository['create']>>()
        .mockRejectedValueOnce(await takenKeyError(UniqueKey.SQUAD_NAME))
        .mockResolvedValueOnce(buildSquadRow({ name: "Derek Dorazio 2" }));
      const squadRepo = createSquadRepo({
        create,
        findDetailsById: jest.fn().mockResolvedValue(squadDetails(buildSquadRow({ name: "Derek Dorazio 2" }))),
      });
      const squadMembershipRepo = createSquadMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(null),
        findBySquad: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({
          id: 'squad-membership-1',
          squadId: 'squad-1',
          leagueId: 'league-1',
          userId: 'user-1',
          status: SquadMembershipStatus.ACTIVE,
          joinedAt: new Date('2026-04-07T00:00:00Z'),
          createdAt: new Date('2026-04-07T00:00:00Z'),
          updatedAt: new Date('2026-04-07T00:00:00Z'),
        }),
      });
      const leagueMembershipRepo = createLeagueMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(baseMembership),
      });
      userFindById.mockResolvedValue(buildUser({ id: 'user-1', firstName: 'Derek', lastName: 'Dorazio' }));

      const service = new SquadService(passThroughMembershipTransaction({ now: () => new Date(),
        squads: squadRepo,
        squadMemberships: squadMembershipRepo,
        leagueMemberships: leagueMembershipRepo,
        users: userRepo,
        standings: fakeContestEntryStandingRepo(),
        squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
      }));

      await service.createSquad('league-1', 'user-1', {});

      expect(create.mock.calls.map(([row]) => row.name)).toEqual(["Derek Dorazio", "Derek Dorazio 2"]);
    });

    it('rejects renaming a squad onto a name another squad holds with SQUAD_NAME_TAKEN, from the repository\'s taken name key', async () => {
      const squadRepo = createSquadRepo({
        findById: jest.fn().mockResolvedValue(buildSquadRow({ name: 'Original Team' })),
        editDetails: jest.fn().mockRejectedValue(await takenKeyError(UniqueKey.SQUAD_NAME)),
      });
      const squadMembershipRepo = createSquadMembershipRepo({
        findBySquad: jest.fn().mockResolvedValue([]),
      });
      const leagueMembershipRepo = createLeagueMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue({ ...baseMembership, role: 'COMMISSIONER' }),
      });

      const service = new SquadService(passThroughMembershipTransaction({ now: () => new Date(),
        squads: squadRepo,
        squadMemberships: squadMembershipRepo,
        leagueMemberships: leagueMembershipRepo,
        users: userRepo,
        standings: fakeContestEntryStandingRepo(),
        squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
      }));

      await expect(
        service.updateSquad('league-1', 'squad-1', ownerActor('user-1', 'squad-1'), { name: 'Existing Team' }),
      ).rejects.toMatchObject({ code: 'SQUAD_NAME_TAKEN' });
    });

    it('allows a squad to keep its own name on update', async () => {
      // The database's key never refuses a row its own name, so a no-op rename goes through.
      const squadRepo = createSquadRepo({
        findById: jest.fn().mockResolvedValue(buildSquadRow()),
        editDetails: jest.fn().mockResolvedValue(buildSquadRow()),
        findDetailsById: jest.fn().mockResolvedValue(squadDetails(buildSquadRow())),
      });
      const squadMembershipRepo = createSquadMembershipRepo({
        findBySquad: jest.fn().mockResolvedValue([]),
      });
      const leagueMembershipRepo = createLeagueMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue({ ...baseMembership, role: 'COMMISSIONER' }),
      });

      const service = new SquadService(passThroughMembershipTransaction({ now: () => new Date(),
        squads: squadRepo,
        squadMemberships: squadMembershipRepo,
        leagueMemberships: leagueMembershipRepo,
        users: userRepo,
        standings: fakeContestEntryStandingRepo(),
        squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
      }));

      await service.updateSquad('league-1', 'squad-1', ownerActor('user-1', 'squad-1'), { name: 'Existing Team' });

      expect(squadRepo.editDetails).toHaveBeenCalledWith('squad-1', { name: 'Existing Team' });
    });
  });

  // #218 — was "…and inactivates users with no other leagues". Inactivating a squad ends its
  // owners' league memberships, but no longer their accounts.
  it('inactivates a team and removes its active owners from the league, leaving their accounts active', async () => {
    let archivedTeamReads = 0;
    const findByIdMock = jest.fn().mockImplementation(async () => {
      archivedTeamReads += 1;
      return {
        id: 'squad-1',
        leagueId: 'league-1',
        createdBy: 'user-1',
        name: 'Shared Team',
        iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
        status: archivedTeamReads <= 2 ? SquadStatus.ACTIVE : SquadStatus.INACTIVE,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
    });
    const squadRepo = createSquadRepo({
      findById: findByIdMock,
      inactivateIfOwnerless: jest.fn().mockResolvedValue(true),
      findDetailsById: jest.fn().mockResolvedValue(squadDetails({
        id: 'squad-1',
        leagueId: 'league-1',
        createdBy: 'user-1',
        name: 'Shared Team',
        iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
        status: SquadStatus.INACTIVE,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
      create: jest.fn(),
    });
    const activeTeamMemberships = [
      {
        id: 'membership-1',
        squadId: 'squad-1',
        leagueId: 'league-1',
        userId: 'user-1',
        status: SquadMembershipStatus.ACTIVE,
        joinedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: 'membership-2',
        squadId: 'squad-1',
        leagueId: 'league-1',
        userId: 'user-2',
        status: SquadMembershipStatus.ACTIVE,
        joinedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];
    const squadMembershipRepo = createSquadMembershipRepo({
      findByLeagueAndUser: jest
        .fn()
        .mockResolvedValueOnce(activeTeamMemberships[0])
        .mockResolvedValueOnce(activeTeamMemberships[1]),
      findBySquad: jest
        .fn()
        .mockResolvedValueOnce(activeTeamMemberships)
        .mockResolvedValueOnce([activeTeamMemberships[1]])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]),
      inactivate: mockFn<SquadMembershipRepository['inactivate']>(async (seat) => ({
        seat: {
          id: seat.id,
          squadId: 'squad-1',
          leagueId: 'league-1',
          userId: seat.id === 'membership-1' ? 'user-1' : 'user-2',
          status: SquadMembershipStatus.INACTIVE,
          joinedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        squadStatus: SquadStatus.ACTIVE,
      })),
      create: jest.fn(),
    });
    const leagueMembershipRepo = createLeagueMembershipRepo({
      findByLeagueAndUser: jest
        .fn()
        .mockResolvedValueOnce({
          ...baseMembership,
          role: 'COMMISSIONER',
        })
        .mockResolvedValueOnce({
          ...baseMembership,
          userId: 'user-1',
          role: 'MEMBER',
        })
        .mockResolvedValueOnce({
          ...baseMembership,
          userId: 'user-2',
          role: 'MEMBER',
        }),
      findByUser: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]),
    });
    const service = new SquadService(passThroughMembershipTransaction({ now: () => new Date(),
      squads: squadRepo,
      squadMemberships: squadMembershipRepo,
      leagueMemberships: leagueMembershipRepo,
      users: userRepo,
      standings: fakeContestEntryStandingRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    }));

    await service.inactivateSquad('league-1', 'squad-1', 'user-1');

    expect(squadRepo.inactivateIfOwnerless).toHaveBeenCalledWith('squad-1');
    expect(squadMembershipRepo.inactivate).toHaveBeenCalledWith(expect.objectContaining({ id: 'membership-1' }));
    expect(squadMembershipRepo.inactivate).toHaveBeenCalledWith(expect.objectContaining({ id: 'membership-2' }));
    expect(leagueMembershipRepo.inactivate).toHaveBeenCalledWith(expect.objectContaining({ id: baseMembership.id, leagueId: baseMembership.leagueId }));
    expect(squadRepo.create).not.toHaveBeenCalled();
    // No account writes: two owners lose their league membership and both keep a usable login.
    expect(userRepo.moveStatus).not.toHaveBeenCalled();
  });
});
