import { LeagueMembershipCache } from '../../../packages/core-api/src/core/league-membership-cache';
import { LeagueService } from '../../../packages/core-api/src/modules/leagues/service';
import type {
  ContestRepository,
  LeagueMembershipRepository,
  LeagueRepository,
  SquadMembershipRepository,
  SquadRepository,
} from '@poolmaster/shared/db';
import { LeagueStatus, EventEmailDelivery, LeagueFeatureSwitch, LeagueIconKey, LeagueMembershipStatus, LeaguePlan, LeagueRole, SquadMembershipStatus, SquadStatus } from '@poolmaster/shared/domain';
import { buildLeague, buildMembership, buildUser } from '../../factories';
import {
  fakeLeagueMembershipRepo,
  fakeLeagueRepo,
  fakeSquadMembershipRepo,
  fakeLeagueCupSettingsWriter,
  fakeSquadRepo,
  fakeUserRepo,
  withPassThroughJoins as passThroughJoins,
} from '../../support/repo-fakes';
import { ALL_CONTESTS_PROFILE, InMemoryChampionshipProfiles, InMemoryPointsProfiles, passThroughCupSettings, STANDARD_PROFILE } from '../../support/points-profiles';
import { UniqueKey } from '../../../packages/core-api/src/core/unique-key-taken';
import { takenKeyError } from '../../support/unique-key-taken';
import { mockFn } from '../../support/mock-fn';

/** A membership cache of the test's own, as the app's composition root builds one (#3004). */
const leagueMembershipCache = new LeagueMembershipCache(30_000, () => new Date());

/** The league service's deps with pass-through joins and the platform profiles. */
function withPassThroughJoins<D extends Parameters<typeof passThroughJoins>[0]>(deps: D) {
  const pointsProfiles = new InMemoryPointsProfiles();
  return { ...passThroughJoins(deps), pointsProfiles, championshipProfiles: new InMemoryChampionshipProfiles(), cupSettings: passThroughCupSettings(fakeLeagueCupSettingsWriter(), pointsProfiles) };
}

function createMockLeagueRepo(overrides: Partial<LeagueRepository> = {}): LeagueRepository {
  return fakeLeagueRepo({
    create: mockFn<LeagueRepository['create']>(async (input) => ({
      status: LeagueStatus.ACTIVE,
      platformPointsProfileId: STANDARD_PROFILE.id,
      platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id,
      hallOfLameVisible: true,
      plan: LeaguePlan.PREMIUM,
      planRenewsAt: new Date('2027-04-24T12:00:00.000Z'),
      eventEmailDelivery: EventEmailDelivery.PER_EVENT,
      championshipSwitch: LeagueFeatureSwitch.ON,
      cupsSwitch: LeagueFeatureSwitch.ON,
      ...input,
      id: 'new-league-id',
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
    ...overrides,
  });
}

function createMockMembershipRepo(
  overrides: Partial<LeagueMembershipRepository> = {},
): LeagueMembershipRepository {
  return fakeLeagueMembershipRepo({
    create: mockFn<LeagueMembershipRepository['create']>(async (input) => ({
      ...input,
      status: LeagueMembershipStatus.ACTIVE,
      id: 'new-membership-id',
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
    ...overrides,
  });
}

function createMockSquadRepo(overrides: Partial<SquadRepository> = {}): SquadRepository {
  return fakeSquadRepo({
    create: mockFn<SquadRepository['create']>(async (input) => ({
      ...input,
      status: SquadStatus.ACTIVE,
      id: 'new-squad-id',
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
    ...overrides,
  });
}

function createMockSquadMembershipRepo(
  overrides: Partial<SquadMembershipRepository> = {},
): SquadMembershipRepository {
  return fakeSquadMembershipRepo({
    create: mockFn<SquadMembershipRepository['create']>(async (input) => ({
      seat: {
        ...input,
        status: SquadMembershipStatus.ACTIVE,
        id: 'new-squad-membership-id',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      squadStatus: SquadStatus.ACTIVE,
    })),
    ...overrides,
  });
}

function createProvisioningUsers() {
  return fakeUserRepo({
    findById: jest.fn().mockResolvedValue(buildUser({ firstName: 'User', lastName: 'One' })),
  });
}


/** The active contests of each league, by league id: none unless the test gives some. */
function countingContests(counts: ReadonlyMap<string, number> = new Map()): Pick<ContestRepository, 'countActiveByLeagues'> {
  return { countActiveByLeagues: jest.fn().mockResolvedValue(new Map(counts)) };
}

/** The service's deps with pass-through joins and, unless the test gives them, no active contests to count. */
function leagueDeps<D extends Parameters<typeof withPassThroughJoins>[0] & { contests?: Pick<ContestRepository, 'countActiveByLeagues'> }>(deps: D) {
  return { ...withPassThroughJoins(deps), contests: deps.contests ?? countingContests(), now: () => new Date(), membershipCache: leagueMembershipCache };
}

describe('LeagueService', () => {
  describe('createLeague', () => {
    it('creates a league and a COMMISSIONER membership', async () => {
      const leagueRepo = createMockLeagueRepo({
        findByCode: jest.fn().mockResolvedValue(null),
      });
      const membershipRepo = createMockMembershipRepo();
      const squadRepo = createMockSquadRepo();
      const squadMembershipRepo = createMockSquadMembershipRepo();
      const service = new LeagueService(leagueDeps({
        leagues: leagueRepo,
        memberships: membershipRepo,
        squads: squadRepo,
        squadMemberships: squadMembershipRepo,
        users: createProvisioningUsers(),
      }));
      const result = await service.createLeague({
        createdBy: 'user-1',
        name: 'My League',
        leagueCode: 'MYLEAGUE',
      });
      expect(leagueRepo.create).toHaveBeenCalledTimes(1);
      expect(membershipRepo.create).toHaveBeenCalledTimes(1);
      expect(membershipRepo.create).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ role: LeagueRole.COMMISSIONER, userId: 'user-1' }),
      );
      expect(squadRepo.create).toHaveBeenCalledTimes(1);
      expect(squadMembershipRepo.create).toHaveBeenCalledTimes(1);
      expect(result.league.id).toBe('new-league-id');
      expect(result.league.leagueCode).toBe('MYLEAGUE');
      expect(leagueRepo.findByCode).toHaveBeenCalledWith('MYLEAGUE');
    });

    it('creates the league with the trophy icon and its cup named after it, leaving its status to the repository', async () => {
      const leagueRepo = createMockLeagueRepo();
      const membershipRepo = createMockMembershipRepo();
      const service = new LeagueService(leagueDeps({
        leagues: leagueRepo,
        memberships: membershipRepo,
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo(),
        users: createProvisioningUsers(),
      }));
      await service.createLeague({
        createdBy: 'user-1',
        name: 'My League',
        leagueCode: 'MYLEAGUE',
      });
      expect(leagueRepo.create).toHaveBeenNthCalledWith(
        1,
        { leagueCode: 'MYLEAGUE', name: 'My League', description: undefined, iconKey: LeagueIconKey.TROPHY, cupName: 'My League Cup' },
      );
    });

    it('rejects duplicate league codes', async () => {
      const leagueRepo = createMockLeagueRepo({
        findByCode: jest.fn().mockResolvedValue(buildLeague({ leagueCode: 'MYLEAGUE' })),
      });
      const membershipRepo = createMockMembershipRepo();
      const service = new LeagueService(leagueDeps({
        leagues: leagueRepo,
        memberships: membershipRepo,
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo(),
        users: createProvisioningUsers(),
      }));

      await expect(
        service.createLeague({
          createdBy: 'user-1',
          name: 'My League',
          leagueCode: 'MYLEAGUE',
        }),
      ).rejects.toMatchObject({
        code: 'LEAGUE_CODE_CONFLICT',
        statusCode: 409,
      });

      expect(leagueRepo.create).not.toHaveBeenCalled();
      expect(membershipRepo.create).not.toHaveBeenCalled();
    });

    it('answers a create sent at the same moment as another that took the code first with 409 LEAGUE_CODE_CONFLICT, as the check does', async () => {
      const service = new LeagueService(leagueDeps({
        leagues: createMockLeagueRepo({ create: jest.fn().mockRejectedValue(await takenKeyError(UniqueKey.LEAGUE_CODE)) }),
        memberships: createMockMembershipRepo(),
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo(),
        users: createProvisioningUsers(),
      }));

      await expect(service.createLeague({ createdBy: 'user-1', name: 'My League', leagueCode: 'MYLEAGUE' }))
        .rejects.toMatchObject({ code: 'LEAGUE_CODE_CONFLICT', statusCode: 409 });
    });

    it('lets any other failure of the league write go on as it was', async () => {
      const down = new Error('database down');
      const service = new LeagueService(leagueDeps({
        leagues: createMockLeagueRepo({ create: jest.fn().mockRejectedValue(down) }),
        memberships: createMockMembershipRepo(),
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo(),
        users: createProvisioningUsers(),
      }));

      await expect(service.createLeague({ createdBy: 'user-1', name: 'My League', leagueCode: 'MYLEAGUE' })).rejects.toBe(down);
    });
  });

  /**
   * #202 — `listLeagues`, the collapse of `listLeagues` + `adminListLeagues`.
   *
   * These cases migrated from `admin-league-service.test.ts` with the code they cover
   * (`rules/testing-rules.md` §1D): the composition they assert — filters handed to the port,
   * counts joined onto the right league, no count query for an empty result — did not change,
   * only its home did.
   */
  describe('listLeagues', () => {
    function createService(options: {
      leagueRepo?: LeagueRepository;
      membershipRepo?: LeagueMembershipRepository;
      contests?: Pick<ContestRepository, 'countActiveByLeagues'>;
    } = {}) {
      return new LeagueService(leagueDeps({
        leagues: options.leagueRepo ?? createMockLeagueRepo(),
        memberships: options.membershipRepo ?? createMockMembershipRepo(),
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo(),
        contests: options.contests ?? countingContests(),
        users: fakeUserRepo(),
      }));
    }

    it('joins member and active-contest counts onto the right leagues', async () => {
      const leagueRepo = createMockLeagueRepo({
        findByUser: jest.fn().mockResolvedValue([
          buildLeague({ id: 'league-1', name: 'First' }),
          buildLeague({ id: 'league-2', name: 'Second' }),
        ]),
      });
      const membershipRepo = createMockMembershipRepo({
        countActiveByLeagues: jest.fn().mockResolvedValue(new Map([['league-1', 4]])),
        findByUser: jest.fn().mockResolvedValue([]),
      });

      const rows = await createService({
        leagueRepo,
        membershipRepo,
        contests: countingContests(new Map([['league-2', 7]])),
      }).listLeagues({ userId: 'user-1' });

      expect(membershipRepo.countActiveByLeagues).toHaveBeenCalledWith(['league-1', 'league-2']);
      // Counts land on their own league, and a league absent from a count map reads 0
      // rather than undefined.
      expect(rows).toEqual([
        expect.objectContaining({ memberCount: 4, activeContestCount: 0 }),
        expect.objectContaining({ memberCount: 0, activeContestCount: 7 }),
      ]);
    });

    it('counts the member-scoped list too, which used to report every league as empty', async () => {
      const leagueRepo = createMockLeagueRepo({
        findByUser: jest.fn().mockResolvedValue([buildLeague({ id: 'league-1' })]),
      });
      const membershipRepo = createMockMembershipRepo({
        countActiveByLeagues: jest.fn().mockResolvedValue(new Map([['league-1', 9]])),
        findByUser: jest.fn().mockResolvedValue([]),
      });

      const [row] = await createService({
        leagueRepo,
        membershipRepo,
        contests: countingContests(new Map([['league-1', 2]])),
      }).listLeagues({ userId: 'user-1' });

      // The defect the collapse fixed: the member list called the mapper with no counts, so
      // every league it returned reported memberCount 0 and activeContestCount 0 while the
      // root-admin list reported the truth. One operation cannot hold both answers.
      expect(row).toEqual(
        expect.objectContaining({ memberCount: 9, activeContestCount: 2 }),
      );
    });

    it('issues a fixed number of reads however many leagues the user belongs to', async () => {
      // #202 — the guard against the N+1 returning, migrated here with `findByUser` (§1D).
      // Three memberships used to mean three `findById` calls on top of the membership read;
      // the scoped list is one league read plus one membership read, whatever the count.
      const leagues = ['league-1', 'league-2', 'league-3'].map((id) => buildLeague({ id }));
      const leagueRepo = createMockLeagueRepo({
        findByUser: jest.fn().mockResolvedValue(leagues),
      });
      const membershipRepo = createMockMembershipRepo({
        findByUser: jest.fn().mockResolvedValue(
          leagues.map((league) => buildMembership({ leagueId: league.id, userId: 'user-1' })),
        ),
        countActiveByLeagues: jest.fn().mockResolvedValue(new Map()),
      });

      const rows = await createService({ leagueRepo, membershipRepo }).listLeagues({
        userId: 'user-1',
      });

      expect(rows).toHaveLength(3);
      expect(leagueRepo.findByUser).toHaveBeenCalledTimes(1);
      expect(membershipRepo.findByUser).toHaveBeenCalledTimes(1);
      expect(leagueRepo.findById).not.toHaveBeenCalled();
      // And each league keeps its own membership, which is what the pairing is for.
      expect(rows.map((row) => row.membership?.leagueId)).toEqual([
        'league-1',
        'league-2',
        'league-3',
      ]);
    });

    it('does not query counts when no leagues matched', async () => {
      const membershipRepo = createMockMembershipRepo({
        findByUser: jest.fn().mockResolvedValue([]),
      });
      const contests = countingContests();

      await expect(
        createService({ membershipRepo, contests }).listLeagues({ userId: 'user-1' }),
      ).resolves.toEqual([]);

      // An empty `in` list would scan, so both counts are skipped entirely.
      expect(membershipRepo.countActiveByLeagues).not.toHaveBeenCalled();
      expect(contests.countActiveByLeagues).not.toHaveBeenCalled();
    });

    it('attaches the viewer\'s own membership to each league, and null where none was read beside it', async () => {
      const leagueRepo = createMockLeagueRepo({
        findByUser: jest.fn().mockResolvedValue([
          buildLeague({ id: 'league-mine' }),
          buildLeague({ id: 'league-theirs' }),
        ]),
      });
      const membershipRepo = createMockMembershipRepo({
        findByUser: jest.fn().mockResolvedValue([
          buildMembership({ id: 'membership-1', leagueId: 'league-mine', userId: 'user-1' }),
        ]),
        countActiveByLeagues: jest.fn().mockResolvedValue(new Map()),
      });

      const rows = await createService({ leagueRepo, membershipRepo }).listLeagues({
        userId: 'user-1',
      });

      // A8's one exception is a SET of the viewer's memberships beside the leagues, so a
      // league whose membership was not among them gets null, never an invented relationship.
      expect(rows[0]?.membership?.id).toBe('membership-1');
      expect(rows[1]?.membership).toBeNull();
    });

    it('returns leagues carrying no viewer context on the league itself (A8)', async () => {
      const leagueRepo = createMockLeagueRepo({
        findByUser: jest.fn().mockResolvedValue([buildLeague({ id: 'league-1' })]),
      });

      const [row] = await createService({ leagueRepo }).listLeagues({
        userId: 'user-1',
      });

      // The admin list used to hard-code `isRootAdmin: true`, `memberType: null` and an
      // all-false `leagueRelationship` on every row: a caller having to INVENT values for
      // three fields is what proved they were never properties of the league.
      expect(row.league.id).toBe('league-1');
      expect(row.league).not.toHaveProperty('isRootAdmin');
      expect(row.league).not.toHaveProperty('memberType');
      expect(row.league).not.toHaveProperty('leagueRelationship');
    });
  });

  describe('inactivateLeague', () => {
    it('marks an active league inactive', async () => {
      const existingLeague = buildLeague({
        id: 'league-1',
        status: LeagueStatus.ACTIVE,
      });
      const leagueRepo = createMockLeagueRepo({
        findById: jest.fn().mockResolvedValue(existingLeague),
      });
      const service = new LeagueService(leagueDeps({ leagues: leagueRepo, memberships: createMockMembershipRepo(), users: fakeUserRepo() }));

      await service.inactivateLeague('league-1');

      expect(leagueRepo.inactivate).toHaveBeenCalledWith('league-1');
    });

    it('rejects inactivation when the league is already inactive', async () => {
      const leagueRepo = createMockLeagueRepo({
        findById: jest.fn().mockResolvedValue(buildLeague({
          id: 'league-1',
          status: LeagueStatus.INACTIVE,
        })),
      });
      const service = new LeagueService(leagueDeps({ leagues: leagueRepo, memberships: createMockMembershipRepo(), users: fakeUserRepo() }));

      await expect(service.inactivateLeague('league-1')).rejects.toMatchObject({
        code: 'LEAGUE_ALREADY_INACTIVE',
        statusCode: 400,
      });
    });
  });

  describe('activateLeague', () => {
    it('pool-master-4uq: marks an inactive league active', async () => {
      const existingLeague = buildLeague({
        id: 'league-1',
        status: LeagueStatus.INACTIVE,
      });
      const leagueRepo = createMockLeagueRepo({
        findById: jest.fn().mockResolvedValue(existingLeague),
      });
      const service = new LeagueService(leagueDeps({ leagues: leagueRepo, memberships: createMockMembershipRepo(), users: fakeUserRepo() }));

      await service.activateLeague('league-1');

      expect(leagueRepo.activate).toHaveBeenCalledWith('league-1');
    });

    it('pool-master-4uq: rejects activation when the league is already active', async () => {
      const leagueRepo = createMockLeagueRepo({
        findById: jest.fn().mockResolvedValue(buildLeague({
          id: 'league-1',
          status: LeagueStatus.ACTIVE,
        })),
      });
      const service = new LeagueService(leagueDeps({ leagues: leagueRepo, memberships: createMockMembershipRepo(), users: fakeUserRepo() }));

      await expect(service.activateLeague('league-1')).rejects.toMatchObject({
        code: 'LEAGUE_ALREADY_ACTIVE',
        statusCode: 400,
      });
    });
  });

  describe('updateLeagueDetails', () => {
    it('saves name, description and icon of an active league in a single repository write', async () => {
      const leagueRepo = createMockLeagueRepo({
        findById: jest.fn().mockResolvedValue(buildLeague({
          id: 'league-1',
          status: LeagueStatus.ACTIVE,
        })),
      });
      const service = new LeagueService(leagueDeps({ leagues: leagueRepo, memberships: createMockMembershipRepo(), users: fakeUserRepo() }));

      await service.updateLeagueDetails('league-1', {
        name: 'Updated League',
        description: 'Updated description',
        iconKey: LeagueIconKey.SOCCER_BALL,
      });

      expect(leagueRepo.replaceDetails).toHaveBeenCalledTimes(1);
      expect(leagueRepo.replaceDetails).toHaveBeenCalledWith('league-1', {
        name: 'Updated League',
        description: 'Updated description',
        iconKey: LeagueIconKey.SOCCER_BALL,
      });
    });

    it('rejects details updates once a league is inactive', async () => {
      const leagueRepo = createMockLeagueRepo({
        findById: jest.fn().mockResolvedValue(buildLeague({
          id: 'league-1',
          status: LeagueStatus.INACTIVE,
        })),
      });
      const service = new LeagueService(leagueDeps({ leagues: leagueRepo, memberships: createMockMembershipRepo(), users: fakeUserRepo() }));

      await expect(
        service.updateLeagueDetails('league-1', {
          name: 'Updated League',
          description: 'Updated description',
          iconKey: LeagueIconKey.SOCCER_BALL,
        }),
      ).rejects.toMatchObject({
        code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE',
        statusCode: 400,
      });
    });
  });

  describe('deleteInactiveLeague', () => {
    it('rejects deleting an active league', async () => {
      const leagueRepo = createMockLeagueRepo({
        findById: jest.fn().mockResolvedValue(buildLeague({
          id: 'league-1',
          leagueCode: 'ACTIVE1',
          status: LeagueStatus.ACTIVE,
        })),
      });
      const service = new LeagueService(leagueDeps({
        leagues: leagueRepo,
        memberships: createMockMembershipRepo(),
        users: fakeUserRepo(),
      }));

      await expect(service.deleteInactiveLeague('league-1', 'ACTIVE1')).rejects.toMatchObject({
        code: 'LEAGUE_DELETE_REQUIRES_INACTIVE',
        statusCode: 400,
      });
    });

    it('rejects deleting when the confirmation code does not match', async () => {
      const leagueRepo = createMockLeagueRepo({
        findById: jest.fn().mockResolvedValue(buildLeague({
          id: 'league-1',
          leagueCode: 'RIGHT123',
          status: LeagueStatus.INACTIVE,
        })),
      });
      const service = new LeagueService(leagueDeps({
        leagues: leagueRepo,
        memberships: createMockMembershipRepo(),
        users: fakeUserRepo(),
      }));

      await expect(service.deleteInactiveLeague('league-1', 'WRONG123')).rejects.toMatchObject({
        code: 'LEAGUE_DELETE_CONFIRMATION_MISMATCH',
        statusCode: 400,
      });
    });

    const inactive = () => createMockLeagueRepo({
      findById: jest.fn().mockResolvedValue(buildLeague({ id: 'league-1', leagueCode: 'GONE123', status: LeagueStatus.INACTIVE })),
    });

    it('deletes a confirmed inactive league through its one cascade write, inside the membership cache\'s write, and forgets the league\'s members', async () => {
      const leagues = inactive();
      const writing = jest.spyOn(leagueMembershipCache, 'writing');
      const forgetLeague = jest.spyOn(leagueMembershipCache, 'forgetLeague');
      const service = new LeagueService(leagueDeps({ leagues, memberships: createMockMembershipRepo(), users: fakeUserRepo() }));

      await service.deleteInactiveLeague('league-1', 'GONE123');

      expect(leagues.deleteLeagueCascade).toHaveBeenCalledWith('league-1');
      expect(writing).toHaveBeenCalledTimes(1);
      expect(forgetLeague).toHaveBeenCalledWith('league-1');
      writing.mockRestore();
      forgetLeague.mockRestore();
    });

    it('refuses with LEAGUE_DELETE_REQUIRES_INACTIVE, keeping the league\'s members known, when the league was activated before its row was locked', async () => {
      const leagues = inactive();
      leagues.deleteLeagueCascade = jest.fn().mockResolvedValue(false);
      const forgetLeague = jest.spyOn(leagueMembershipCache, 'forgetLeague');
      const service = new LeagueService(leagueDeps({ leagues, memberships: createMockMembershipRepo(), users: fakeUserRepo() }));

      await expect(service.deleteInactiveLeague('league-1', 'GONE123')).rejects.toMatchObject({ code: 'LEAGUE_DELETE_REQUIRES_INACTIVE' });

      expect(forgetLeague).not.toHaveBeenCalled();
      forgetLeague.mockRestore();
    });

    it('answers LEAGUE_NOT_FOUND when another delete removed the league before its row was locked', async () => {
      const leagues = inactive();
      leagues.deleteLeagueCascade = jest.fn().mockResolvedValue(false);
      leagues.findById = jest.fn()
        .mockResolvedValueOnce(buildLeague({ id: 'league-1', leagueCode: 'GONE123', status: LeagueStatus.INACTIVE }))
        .mockResolvedValue(null);
      const service = new LeagueService(leagueDeps({ leagues, memberships: createMockMembershipRepo(), users: fakeUserRepo() }));

      await expect(service.deleteInactiveLeague('league-1', 'GONE123')).rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
    });
  });

  describe('getLeagueForViewer', () => {
    it('reads the league and only the viewer\'s own membership row, never the league\'s member list', async () => {
      const league = buildLeague({ id: 'league-1' });
      const membership = buildMembership({ leagueId: 'league-1', userId: 'user-1' });
      const findByLeague = jest.fn();
      const findByLeagueAndUser = jest.fn().mockResolvedValue(membership);
      const service = new LeagueService(leagueDeps({
        leagues: createMockLeagueRepo({ findById: jest.fn().mockResolvedValue(league) }),
        memberships: createMockMembershipRepo({ findByLeague, findByLeagueAndUser }),
        users: fakeUserRepo(),
      }));

      const result = await service.getLeagueForViewer('league-1', 'user-1');

      expect(result).toEqual({ league, membership });
      expect(findByLeagueAndUser).toHaveBeenCalledWith('league-1', 'user-1');
      expect(findByLeague).not.toHaveBeenCalled();
    });

    it('returns null for a missing league without looking up a membership', async () => {
      const findByLeagueAndUser = jest.fn();
      const service = new LeagueService(leagueDeps({
        leagues: createMockLeagueRepo(),
        memberships: createMockMembershipRepo({ findByLeagueAndUser }),
        users: fakeUserRepo(),
      }));

      await expect(service.getLeagueForViewer('missing', 'user-1')).resolves.toBeNull();
      expect(findByLeagueAndUser).not.toHaveBeenCalled();
    });
  });
});
