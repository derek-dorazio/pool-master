import {
  LeagueMembershipStatus,
  SquadMembershipStatus,
  TeamIconKey,
} from '../../../packages/shared/domain';
import type {
  LeagueMembershipRepository,
  SquadMembershipRepository,
  SquadRepository,
  SquadWithSeats,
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
} from '../../support/repo-fakes';
import { mockFn } from '../../support/mock-fn';
import { LeagueRole, type LeagueMembership, type Squad, type SquadMembership, type User } from '../../../packages/shared/domain';
import { commissionerActor, ownerActor } from '../../support/squad-actors';
import { takenKeyError } from '../../support/unique-key-taken';
import { UniqueKey } from '../../../packages/core-api/src/core/unique-key-taken';
import { SquadStatus } from '@poolmaster/shared/domain';
import { NO_CONTESTS_ENTERED } from '../../support/contest-deletes';
import { NO_SAVED_HISTORY } from '../../support/open-championship-years';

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

/** A squad as `findWithSeatsById` returns it: the row with its seats (#1165). */
function withSeats(squad: Squad, seats: SquadMembership[] = []): SquadWithSeats {
  return { ...squad, seats };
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
  const userFindByIds = jest.fn();
  const userRepo = fakeUserRepo({ findById: userFindById, findByIds: userFindByIds });

  beforeEach(() => {
    jest.resetAllMocks();
    userFindByIds.mockResolvedValue([]);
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
      findWithSeatsById: jest.fn().mockResolvedValue(withSeats({
        id: 'squad-1',
        leagueId: 'league-1',
        createdBy: 'user-1',
        name: "Derek Dorazio",
        iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
        status: SquadStatus.ACTIVE,
        createdAt: new Date('2026-04-07T00:00:00Z'),
        updatedAt: new Date('2026-04-07T00:00:00Z'),
      }, [{
        id: 'squad-membership-1',
        squadId: 'squad-1',
        leagueId: 'league-1',
        userId: 'user-1',
        status: SquadMembershipStatus.ACTIVE,
        joinedAt: new Date('2026-04-07T00:00:00Z'),
        createdAt: new Date('2026-04-07T00:00:00Z'),
        updatedAt: new Date('2026-04-07T00:00:00Z'),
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
    userFindByIds.mockResolvedValue([buildUser({ id: 'user-1', firstName: 'Derek', lastName: 'Dorazio' })]);

    const service = new SquadService({ ...NO_SAVED_HISTORY, contestDeletes: NO_CONTESTS_ENTERED, now: () => new Date(),
      squads: squadRepo,
      squadMemberships: squadMembershipRepo,
      leagueMemberships: leagueMembershipRepo,
      users: userRepo,
      standings: fakeContestEntryStandingRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    });

    const result = await service.createSquad('league-1', 'user-1', {});

    expect(squadRepo.create).toHaveBeenCalledWith(expect.objectContaining({ name: "Derek Dorazio" }));
    expect(squadMembershipRepo.create).toHaveBeenCalled();
    expect(result.name).toBe("Derek Dorazio");
    expect(result.iconKey).toBe(TeamIconKey.CAPTAIN_SMILE_FIELD);
    expect(result.memberCount).toBe(1);
  });

  it('rejects creating a second active squad in the same league', async () => {
    const service = new SquadService({ ...NO_SAVED_HISTORY, contestDeletes: NO_CONTESTS_ENTERED, now: () => new Date(),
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
    });

    await expect(service.createSquad('league-1', 'user-1', {})).rejects.toThrow(
      new SquadOperationError('User already belongs to a squad in this league', 'SQUAD_MEMBERSHIP_CONFLICT'),
    );
  });

  it('lists a league\'s squads with no viewer fields on them', async () => {
    const squadRepo = createSquadRepo({
      findAllWithSeatsOfLeague: jest.fn().mockResolvedValue([withSeats({
        id: 'squad-1',
        leagueId: 'league-1',
        createdBy: 'user-2',
        name: 'Ace Squad',
        iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
        status: SquadStatus.ACTIVE,
        createdAt: new Date('2026-04-07T00:00:00Z'),
        updatedAt: new Date('2026-04-07T00:00:00Z'),
      }, [{
        id: 'membership-2',
        squadId: 'squad-1',
        leagueId: 'league-1',
        userId: 'user-2',
        status: SquadMembershipStatus.ACTIVE,
        joinedAt: new Date('2026-04-07T00:00:00Z'),
        createdAt: new Date('2026-04-07T00:00:00Z'),
        updatedAt: new Date('2026-04-07T00:00:00Z'),
      }])]),
    });
    userFindByIds.mockResolvedValue([buildUser({ id: 'user-2', firstName: 'Fran', lastName: 'Lane' })]);
    const squadMembershipRepo = createSquadMembershipRepo();
    const leagueMembershipRepo = createLeagueMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(null),
    });

    const service = new SquadService({ ...NO_SAVED_HISTORY, contestDeletes: NO_CONTESTS_ENTERED, now: () => new Date(),
      squads: squadRepo,
      squadMemberships: squadMembershipRepo,
      leagueMemberships: leagueMembershipRepo,
      users: userRepo,
      standings: fakeContestEntryStandingRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    });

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

  // #1165, #3997 — the team list and a team page read their squads with their seats, the owners'
  // accounts and the owners' league roles, each once, rather than once per team.
  describe('reading squads with their owners', () => {
    const seat = (squadId: string, userId: string, status: SquadMembershipStatus = SquadMembershipStatus.ACTIVE): SquadMembership => ({
      id: `membership-${userId}`,
      squadId,
      leagueId: 'league-1',
      userId,
      status,
      joinedAt: new Date('2026-04-07T00:00:00Z'),
      createdAt: new Date('2026-04-07T00:00:00Z'),
      updatedAt: new Date('2026-04-07T00:00:00Z'),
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
    const inLeague = (userId: string, role: LeagueRole, status: LeagueMembershipStatus = LeagueMembershipStatus.ACTIVE) =>
      ({ ...baseMembership, id: `league-membership-${userId}`, userId, role, status });

    /** A service over the league's squads, the accounts seated on them and their memberships of the league. */
    function reading(squads: SquadWithSeats[], leagueMemberships: LeagueMembership[] = []) {
      const squadRepo = createSquadRepo({
        findAllWithSeatsOfLeague: jest.fn().mockResolvedValue(squads),
        findAllOfLeague: jest.fn().mockResolvedValue(squads),
        findWithSeatsById: jest.fn().mockResolvedValue(squads[0] ?? null),
      });
      const squadMembershipRepo = createSquadMembershipRepo();
      const leagueMembershipRepo = createLeagueMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(baseMembership),
        findByLeagueAndUsers: jest.fn().mockResolvedValue(leagueMemberships),
      });
      userFindByIds.mockImplementation(async (ids: readonly string[]) => ids.map((id) => buildUser({ id, firstName: 'Owner', lastName: id })));
      const service = new SquadService({ ...NO_SAVED_HISTORY, contestDeletes: NO_CONTESTS_ENTERED, now: () => new Date(),
        squads: squadRepo,
        squadMemberships: squadMembershipRepo,
        leagueMemberships: leagueMembershipRepo,
        users: userRepo,
        standings: fakeContestEntryStandingRepo(),
        squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
      });
      return { service, squadRepo, squadMembershipRepo, leagueMembershipRepo };
    }

    it('names every squad of the league by id and name, an inactive one too, without reading any owner', async () => {
      const { service, squadRepo } = reading([withSeats(squadRow('squad-1')), withSeats({ ...squadRow('squad-2'), status: SquadStatus.INACTIVE })]);

      await expect(service.listSquadNames('league-1')).resolves.toEqual([
        { id: 'squad-1', name: 'Team squad-1' },
        { id: 'squad-2', name: 'Team squad-2' },
      ]);
      expect(squadRepo.findAllWithSeatsOfLeague).not.toHaveBeenCalled();
      expect(userFindByIds).not.toHaveBeenCalled();
    });

    it('lists every team with its owners from one read of the teams, one of the accounts and one of the league roles, however many teams there are', async () => {
      const { service, squadRepo, squadMembershipRepo, leagueMembershipRepo } = reading([
        withSeats(squadRow('squad-1'), [seat('squad-1', 'user-1'), seat('squad-1', 'user-2')]),
        withSeats(squadRow('squad-2'), [seat('squad-2', 'user-3')]),
        withSeats(squadRow('squad-3')),
      ]);

      const result = await service.listSquads('league-1', 'user-1');

      expect(squadRepo.findAllWithSeatsOfLeague).toHaveBeenCalledTimes(1);
      expect(squadRepo.findAllWithSeatsOfLeague).toHaveBeenCalledWith('league-1');
      expect(userFindByIds.mock.calls).toEqual([[['user-1', 'user-2', 'user-3']]]);
      expect(leagueMembershipRepo.findByLeagueAndUsers).toHaveBeenCalledTimes(1);
      expect(leagueMembershipRepo.findByLeagueAndUsers).toHaveBeenCalledWith('league-1', ['user-1', 'user-2', 'user-3']);
      expect(squadRepo.findById).not.toHaveBeenCalled();
      expect(squadMembershipRepo.findBySquad).not.toHaveBeenCalled();
      expect(userRepo.findActiveByLeague).not.toHaveBeenCalled();
      expect(result.map((squad) => [squad.id, squad.memberCount, squad.members.map((member) => member.userId)])).toEqual([
        ['squad-1', 2, ['user-1', 'user-2']],
        ['squad-2', 1, ['user-3']],
        ['squad-3', 0, []],
      ]);
      expect(result[0]?.members[0]?.user).toEqual({ id: 'user-1', name: 'Owner user-1' });
    });

    it('carries each owner\'s league role onto the team, null for an owner with no membership in the league (#1202)', async () => {
      const { service } = reading(
        [withSeats(squadRow('squad-1'), [seat('squad-1', 'user-1')]), withSeats(squadRow('squad-2'), [seat('squad-2', 'user-2')]), withSeats(squadRow('squad-3'), [seat('squad-3', 'user-3')])],
        [inLeague('user-2', LeagueRole.MEMBER), inLeague('user-1', LeagueRole.COMMISSIONER)],
      );

      const result = await service.listSquads('league-1', 'user-1');

      expect(result.map((squad) => squad.members.map((member) => [member.userId, member.leagueRole]))).toEqual([
        [['user-1', LeagueRole.COMMISSIONER]],
        [['user-2', LeagueRole.MEMBER]],
        [['user-3', null]],
      ]);
    });

    it('says a team has a commissioner when one of its owners is an active commissioner of the league, not for a member, an ended commissioner seat or a team with no owner (#4390)', async () => {
      const { service } = reading(
        [
          withSeats(squadRow('squad-1'), [seat('squad-1', 'user-1'), seat('squad-1', 'user-2')]),
          withSeats(squadRow('squad-2'), [seat('squad-2', 'user-3')]),
          withSeats(squadRow('squad-3'), [seat('squad-3', 'user-4')]),
          withSeats(squadRow('squad-4')),
        ],
        [
          inLeague('user-1', LeagueRole.MEMBER),
          inLeague('user-2', LeagueRole.COMMISSIONER),
          inLeague('user-3', LeagueRole.MEMBER),
          inLeague('user-4', LeagueRole.COMMISSIONER, LeagueMembershipStatus.INACTIVE),
        ],
      );

      const result = await service.listSquads('league-1', 'user-1');

      expect(result.map((squad) => [squad.id, squad.hasCommissioner])).toEqual([['squad-1', true], ['squad-2', false], ['squad-3', false], ['squad-4', false]]);
    });

    it('says which role change each owner\'s league seat takes: promote an active member, demote an active commissioner, neither for a seat that left or is missing (#3134)', async () => {
      const { service } = reading(
        ['1', '2', '3', '4'].map((n) => withSeats(squadRow(`squad-${n}`), [seat(`squad-${n}`, `user-${n}`)])),
        [inLeague('user-1', LeagueRole.COMMISSIONER), inLeague('user-2', LeagueRole.MEMBER), inLeague('user-3', LeagueRole.MEMBER, LeagueMembershipStatus.INACTIVE)],
      );

      const result = await service.listSquads('league-1', 'user-1');

      expect(result.map((squad) => squad.members.map((member) => [member.userId, member.canPromote, member.canDemote]))).toEqual([
        [['user-1', false, true]],
        [['user-2', true, false]],
        [['user-3', false, false]],
        [['user-4', false, false]],
      ]);
    });

    it('returns one team with its owners from a single read of the team', async () => {
      const { service, squadRepo } = reading([withSeats(squadRow('squad-2'), [seat('squad-2', 'user-3')])]);

      const result = await service.getSquad('league-1', 'squad-2', 'user-1');

      expect(squadRepo.findWithSeatsById).toHaveBeenCalledTimes(1);
      expect(squadRepo.findById).not.toHaveBeenCalled();
      expect(userRepo.findActiveByLeague).not.toHaveBeenCalled();
      expect(result.id).toBe('squad-2');
      expect(result.members.map((member) => member.user.id)).toEqual(['user-3']);
    });

    it('fails, naming the seat and the account, when a seat\'s account is not there', async () => {
      const { service } = reading([withSeats(squadRow('squad-2'), [seat('squad-2', 'user-3')])]);
      userFindByIds.mockResolvedValue([]);

      await expect(service.getSquad('league-1', 'squad-2', 'user-1')).rejects.toThrow('Squad membership membership-user-3 names user user-3, who is not there.');
    });

    it('answers not found for a team that belongs to another league', async () => {
      const { service } = reading([withSeats(squadRow('squad-9', 'league-2'))]);

      await expect(service.getSquad('league-1', 'squad-9', 'user-1')).rejects.toMatchObject({ code: 'SQUAD_NOT_FOUND' });
    });

    it('answers not found for a team that does not exist', async () => {
      const { service } = reading([]);

      await expect(service.getSquad('league-1', 'missing', 'user-1')).rejects.toMatchObject({ code: 'SQUAD_NOT_FOUND' });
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

    const service = new SquadService({ ...NO_SAVED_HISTORY, contestDeletes: NO_CONTESTS_ENTERED, now: () => new Date(),
      squads: squadRepo,
      squadMemberships: squadMembershipRepo,
      leagueMemberships: leagueMembershipRepo,
      users: userRepo,
      standings: fakeContestEntryStandingRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    });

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

    function primeRepos(options: { targetRole?: 'MEMBER' | 'COMMISSIONER'; commissioners?: unknown[] } = {}) {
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
        findCommissioners: jest.fn().mockResolvedValue(options.commissioners ?? [commissionerMembership]),
        inactivate: jest.fn().mockResolvedValue(targetLeagueMembership),
      });

      userFindById.mockResolvedValue(
        buildUser({ id: 'co-owner-1', firstName: 'Fran', lastName: 'Lane' }),
      );

      return {
        squadRepo,
        squadMembershipRepo,
        leagueMembershipRepo,
        service: new SquadService({ ...NO_SAVED_HISTORY, contestDeletes: NO_CONTESTS_ENTERED, now: () => new Date(),
          squads: squadRepo,
          squadMemberships: squadMembershipRepo,
          leagueMemberships: leagueMembershipRepo,
          users: userRepo,
          standings: fakeContestEntryStandingRepo(),
          squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
        }),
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
        commissioners: [commissionerOnly],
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
      findWithSeatsById: jest.fn().mockResolvedValue(withSeats({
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

    const service = new SquadService({ ...NO_SAVED_HISTORY, contestDeletes: NO_CONTESTS_ENTERED, now: () => new Date(),
      squads: squadRepo,
      squadMemberships: squadMembershipRepo,
      leagueMemberships: leagueMembershipRepo,
      users: userRepo,
      standings: fakeContestEntryStandingRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    });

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

    it('rejects a user-chosen name another squad in the league already holds with SQUAD_NAME_TAKEN naming the field name, from the repository\'s taken name key', async () => {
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

      const service = new SquadService({ ...NO_SAVED_HISTORY, contestDeletes: NO_CONTESTS_ENTERED, now: () => new Date(),
        squads: squadRepo,
        squadMemberships: squadMembershipRepo,
        leagueMemberships: leagueMembershipRepo,
        users: userRepo,
        standings: fakeContestEntryStandingRepo(),
        squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
      });

      await expect(
        service.createSquad('league-1', 'user-1', { name: 'Existing Team' }),
      ).rejects.toMatchObject({ statusCode: 400, code: 'SQUAD_NAME_TAKEN', details: { field: 'name' } });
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
        findWithSeatsById: jest.fn().mockResolvedValue(withSeats(buildSquadRow({ name: "Derek Dorazio 2" }))),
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

      const service = new SquadService({ ...NO_SAVED_HISTORY, contestDeletes: NO_CONTESTS_ENTERED, now: () => new Date(),
        squads: squadRepo,
        squadMemberships: squadMembershipRepo,
        leagueMemberships: leagueMembershipRepo,
        users: userRepo,
        standings: fakeContestEntryStandingRepo(),
        squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
      });

      await service.createSquad('league-1', 'user-1', {});

      expect(create.mock.calls.map(([row]) => row.name)).toEqual(["Derek Dorazio", "Derek Dorazio 2"]);
    });

    it('rejects renaming a squad onto a name another squad holds with SQUAD_NAME_TAKEN naming the field name, from the repository\'s taken name key', async () => {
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

      const service = new SquadService({ ...NO_SAVED_HISTORY, contestDeletes: NO_CONTESTS_ENTERED, now: () => new Date(),
        squads: squadRepo,
        squadMemberships: squadMembershipRepo,
        leagueMemberships: leagueMembershipRepo,
        users: userRepo,
        standings: fakeContestEntryStandingRepo(),
        squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
      });

      await expect(
        service.updateSquad('league-1', 'squad-1', ownerActor('user-1', 'squad-1'), { name: 'Existing Team' }),
      ).rejects.toMatchObject({ statusCode: 400, code: 'SQUAD_NAME_TAKEN', details: { field: 'name' } });
    });

    it('allows a squad to keep its own name on update', async () => {
      // The database's key never refuses a row its own name, so a no-op rename goes through.
      const squadRepo = createSquadRepo({
        findById: jest.fn().mockResolvedValue(buildSquadRow()),
        editDetails: jest.fn().mockResolvedValue(buildSquadRow()),
        findWithSeatsById: jest.fn().mockResolvedValue(withSeats(buildSquadRow())),
      });
      const squadMembershipRepo = createSquadMembershipRepo({
        findBySquad: jest.fn().mockResolvedValue([]),
      });
      const leagueMembershipRepo = createLeagueMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue({ ...baseMembership, role: 'COMMISSIONER' }),
      });

      const service = new SquadService({ ...NO_SAVED_HISTORY, contestDeletes: NO_CONTESTS_ENTERED, now: () => new Date(),
        squads: squadRepo,
        squadMemberships: squadMembershipRepo,
        leagueMemberships: leagueMembershipRepo,
        users: userRepo,
        standings: fakeContestEntryStandingRepo(),
        squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
      });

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
      findWithSeatsById: jest.fn().mockResolvedValue(withSeats({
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
    const service = new SquadService({ ...NO_SAVED_HISTORY, contestDeletes: NO_CONTESTS_ENTERED, now: () => new Date(),
      squads: squadRepo,
      squadMemberships: squadMembershipRepo,
      leagueMemberships: leagueMembershipRepo,
      users: userRepo,
      standings: fakeContestEntryStandingRepo(),
      squadOwnerInvitations: fakeSquadOwnerInvitationRepo(),
    });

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
