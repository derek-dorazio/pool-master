import { expect } from '@jest/globals';
import {
  LeagueMembershipStatus,
  LeagueRole,
  SquadMembershipStatus,
  SquadOwnerInvitationStatus,
  TeamIconKey,
  type League,
  type Squad,
  type User,
  SquadStatus,
} from '@poolmaster/shared/domain';
import { SquadNotFoundError, SquadOperationError } from '../../../packages/core-api/src/modules/squads/errors';
import { SquadService } from '../../../packages/core-api/src/modules/squads/service';
import { inMemoryLeagueWorld, type InMemoryLeagueWorld } from '../../support/in-memory-league-world';
import type { ContestEntryStandingRepository } from '@poolmaster/shared/db';
import { commissionerActor, ownerActor, rootAdminActor } from '../../support/squad-actors';
import { expectDefined } from '../../support/expect-defined';
import { UniqueKey } from '../../../packages/core-api/src/core/unique-key-taken';
import { takenKeyError } from '../../support/unique-key-taken';

/**
 * Team use cases — list, read, create, rename and re-icon, inactivate, add and remove owners —
 * against the in-memory league world. Each asserts what the league holds afterwards (who owns
 * which team, who is still a league member, what the team is called), not which repository
 * calls were made. Permanently deleting a team runs a Prisma transaction: here its order of
 * writes against a recording client, and its effect against Postgres in the integration suite.
 */

interface TwoTeamLeague {
  world: InMemoryLeagueWorld;
  league: League;
  commissioner: User;
  commissionerSquad: Squad;
  owner: User;
  ownerSquad: Squad;
  service: SquadService;
}

/** A league with a commissioner on their own team and one member who owns a team alone. */
/**
 * Another add of the same owner, sent at the same moment, commits `seatOf(this add's seat)` first:
 * this add's insert is refused at the one-seat-per-league key, and its transaction rolls back
 * with the other's seat in place.
 */
function otherAddSeatsFirst(
  world: InMemoryLeagueWorld,
  seatOf: (seat: Parameters<InMemoryLeagueWorld['squadMemberships']['create']>[0]) => Parameters<InMemoryLeagueWorld['squadMemberships']['create']>[0],
): void {
  const create = world.squadMemberships.create.bind(world.squadMemberships);
  const run = world.transaction.run.bind(world.transaction);
  let otherSeat: Parameters<typeof create>[0] | undefined;
  jest.spyOn(world.squadMemberships, 'create').mockImplementationOnce(async (seat) => {
    otherSeat = seatOf(seat);
    throw await takenKeyError(UniqueKey.SQUAD_MEMBERSHIP);
  });
  jest.spyOn(world.transaction, 'run').mockImplementationOnce(async (work, jobsOf) => run(work, jobsOf).catch(async (error: unknown) => {
    if (otherSeat) await create(otherSeat);
    throw error;
  }));
}

function leagueWithTwoTeams(standings: Pick<ContestEntryStandingRepository, 'countFinishedPlacesOfSquad'> = { countFinishedPlacesOfSquad: async () => 0 }): TwoTeamLeague {
  const world = inMemoryLeagueWorld();
  const league = world.addLeague({ name: 'Office Pool', leagueCode: 'OFFICE' });
  const commissioner = world.addUser({ firstName: 'Casey', lastName: 'Commish' });
  const owner = world.addUser({ firstName: 'Olive', lastName: 'Owner' });
  const { squad: commissionerSquad } = world.addMember({ league, user: commissioner, role: LeagueRole.COMMISSIONER });
  const { squad: ownerSquad } = world.addMember({ league, user: owner });
  const service = new SquadService({ now: () => new Date(),
    squads: world.squads,
    squadMemberships: world.squadMemberships,
    membershipTransaction: world.transaction,
    leagueMemberships: world.memberships,
    users: world.users,
    standings,
  });
  return { world, league, commissioner, commissionerSquad, owner, ownerSquad, service };
}

function ownersOf(world: InMemoryLeagueWorld, squadId: string): string[] {
  return world.tables.squadMemberships
    .where((row) => row.squadId === squadId && row.status === SquadMembershipStatus.ACTIVE)
    .map((row) => row.userId)
    .sort();
}

async function rejectionCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SquadOperationError) {
      return error.code;
    }
    // The last-commissioner refusal is the league module's own error, read by its code.
    if (error instanceof Error && 'code' in error && error.code === 'LEAGUE_LAST_COMMISSIONER_REQUIRED') {
      return error.code;
    }
    if (error instanceof SquadNotFoundError) {
      return 'SQUAD_NOT_FOUND';
    }
    throw error;
  }
  throw new Error('expected the operation to be rejected');
}

/** Seeds a league member with no team at all, the only state in which creating a team succeeds. */
function addMemberWithoutTeam(world: InMemoryLeagueWorld, league: League, user: User) {
  return world.tables.memberships.insert({
    leagueId: league.id,
    userId: user.id,
    role: LeagueRole.MEMBER,
    status: LeagueMembershipStatus.ACTIVE,
    joinedAt: new Date('2026-09-01T00:00:00.000Z'),
  });
}

describe('Team use cases', () => {
  describe('listing and reading teams', () => {
    it('lists every team in the league, inactive ones included, each with its owners and active owner count', async () => {
      const { world, league, owner, ownerSquad, commissioner, service } = leagueWithTwoTeams();
      world.tables.squads.patch(ownerSquad.id, { status: SquadStatus.INACTIVE });

      const squads = await service.listSquads(league.id, commissioner.id);

      expect(squads.map((squad) => squad.id).sort()).toEqual(
        world.tables.squads.where(() => true).map((squad) => squad.id).sort(),
      );
      const listed = expectDefined(squads.find((squad) => squad.id === ownerSquad.id));
      expect(listed.status).toBe(SquadStatus.INACTIVE);
      expect(listed.memberCount).toBe(1);
      expect(listed.members.map((member) => member.user.id)).toEqual([owner.id]);
    });

    it('reads one team for a league member, counting only its active owners', async () => {
      const { world, league, owner, ownerSquad, commissioner, service } = leagueWithTwoTeams();
      const former = world.addUser({ firstName: 'Fran', lastName: 'Former' });
      world.addMember({ league, user: former, squadId: ownerSquad.id });
      const formerMembership = expectDefined(world.squadMembershipOf(league.id, former.id));
      world.tables.squadMemberships.patch(formerMembership.id, { status: SquadMembershipStatus.INACTIVE });

      const squad = await service.getSquad(league.id, ownerSquad.id, commissioner.id);

      expect(squad.name).toBe(ownerSquad.name);
      expect(squad.memberCount).toBe(1);
      expect(squad.members.map((member) => member.user.id).sort()).toEqual([former.id, owner.id].sort());
    });

    it('reports a team from another league as not found rather than reading it through this league', async () => {
      const { world, league, commissioner, service } = leagueWithTwoTeams();
      const otherLeague = world.addLeague();
      const stranger = world.addUser();
      const { squad: foreignSquad } = world.addMember({ league: otherLeague, user: stranger });

      await expect(rejectionCode(service.getSquad(league.id, foreignSquad.id, commissioner.id))).resolves.toBe('SQUAD_NOT_FOUND');
    });
  });

  describe('creating a team', () => {
    it('creates a team under the trimmed chosen name and icon, owned by its creator alone', async () => {
      const { world, league, service } = leagueWithTwoTeams();
      const newcomer = world.addUser({ firstName: 'Nia', lastName: 'New' });
      addMemberWithoutTeam(world, league, newcomer);

      const squad = await service.createSquad(league.id, newcomer.id, {
        name: '  Birdie Hunters  ',
        iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
      });

      expect(squad.name).toBe('Birdie Hunters');
      expect(squad.status).toBe(SquadStatus.ACTIVE);
      expect(ownersOf(world, squad.id)).toEqual([newcomer.id]);
      expect(world.tables.squads.get(squad.id)?.createdBy).toBe(newcomer.id);
    });

    it('names a team after its creator when no name is given, and gives it the default icon', async () => {
      const { world, league, service } = leagueWithTwoTeams();
      const newcomer = world.addUser({ firstName: 'Nia', lastName: 'New' });
      addMemberWithoutTeam(world, league, newcomer);

      const squad = await service.createSquad(league.id, newcomer.id, { name: '   ' });

      expect(squad.name).toBe("Nia New");
      expect(squad.iconKey).toBe(TeamIconKey.CAPTAIN_SMILE_FIELD);
    });

    it('refuses a second team for a member who already owns an active one', async () => {
      const { league, owner, service } = leagueWithTwoTeams();

      await expect(rejectionCode(service.createSquad(league.id, owner.id, { name: 'Second Team' }))).resolves.toBe('SQUAD_MEMBERSHIP_CONFLICT');
    });

    it('fails as a fault (a 500), creating no team, for an active league member whose team membership has ended', async () => {
      const { world, league, owner, service } = leagueWithTwoTeams();
      const ownership = expectDefined(world.squadMembershipOf(league.id, owner.id));
      world.tables.squadMemberships.patch(ownership.id, { status: SquadMembershipStatus.INACTIVE });

      await expect(service.createSquad(league.id, owner.id, { name: 'Fresh Start' })).rejects.toThrow(/holds an ended squad membership/);
      expect(world.tables.squads.where((squad) => squad.name === 'Fresh Start')).toEqual([]);
    });

    it('refuses to create a team for someone who is not a league member', async () => {
      const { world, league, service } = leagueWithTwoTeams();
      const outsider = world.addUser();

      await expect(rejectionCode(service.createSquad(league.id, outsider.id, {}))).resolves.toBe('LEAGUE_MEMBERSHIP_REQUIRED');
    });

    it('refuses a chosen name that an inactive team in the league still holds', async () => {
      const { world, league, ownerSquad, service } = leagueWithTwoTeams();
      world.tables.squads.patch(ownerSquad.id, { status: SquadStatus.INACTIVE });
      const newcomer = world.addUser();
      addMemberWithoutTeam(world, league, newcomer);

      await expect(rejectionCode(service.createSquad(league.id, newcomer.id, { name: ownerSquad.name }))).resolves.toBe('SQUAD_NAME_TAKEN');
    });

    it.each([
      ['squad', UniqueKey.SQUAD_NAME, 'SQUAD_NAME_TAKEN'],
      ['squadMembership', UniqueKey.SQUAD_MEMBERSHIP, 'SQUAD_MEMBERSHIP_CONFLICT'],
    ] as const)('answers a create sent at the same moment as another whose %s write lost %s with %s, as the check does', async (table, key, code) => {
      const { world, league, service } = leagueWithTwoTeams();
      const newcomer = world.addUser();
      addMemberWithoutTeam(world, league, newcomer);
      const repository = table === 'squad' ? world.squads : world.squadMemberships;
      jest.spyOn(repository, 'create').mockRejectedValueOnce(await takenKeyError(key));

      await expect(rejectionCode(service.createSquad(league.id, newcomer.id, { name: 'Racing Team' }))).resolves.toBe(code);
    });

    it('lets any other failure of the team write go on as it was', async () => {
      const { world, league, service } = leagueWithTwoTeams();
      const newcomer = world.addUser();
      addMemberWithoutTeam(world, league, newcomer);
      jest.spyOn(world.squads, 'create').mockRejectedValueOnce(new Error('database unavailable'));

      await expect(service.createSquad(league.id, newcomer.id, { name: 'Racing Team' })).rejects.toThrow('database unavailable');
    });
  });

  describe('renaming and re-iconing a team', () => {
    it('lets an owner rename their team, trimming the new name and keeping the icon', async () => {
      const { world, league, owner, ownerSquad, service } = leagueWithTwoTeams();

      const squad = await service.updateSquad(league.id, ownerSquad.id, ownerActor(owner.id, ownerSquad.id), { name: '  Eagle Eyes ' });

      expect(squad.name).toBe('Eagle Eyes');
      expect(world.tables.squads.get(ownerSquad.id)?.iconKey).toBe(ownerSquad.iconKey);
    });

    it('lets an owner change only the icon, leaving the name as it was', async () => {
      const { world, league, owner, ownerSquad, service } = leagueWithTwoTeams();
      const otherIcon = expectDefined(Object.values(TeamIconKey).find((key) => key !== ownerSquad.iconKey));

      await service.updateSquad(league.id, ownerSquad.id, ownerActor(owner.id, ownerSquad.id), { iconKey: otherIcon });

      expect(world.tables.squads.get(ownerSquad.id)).toMatchObject({ name: ownerSquad.name, iconKey: otherIcon });
    });

    it('refuses a name that is only spaces, leaving the team\'s name unchanged', async () => {
      const { world, league, owner, ownerSquad, service } = leagueWithTwoTeams();

      await expect(rejectionCode(service.updateSquad(league.id, ownerSquad.id, ownerActor(owner.id, ownerSquad.id), { name: '   ' }))).resolves.toBe('SQUAD_NAME_REQUIRED');
      expect(world.tables.squads.get(ownerSquad.id)?.name).toBe(ownerSquad.name);
    });

    it('lets a root admin who is not in the league rename a team', async () => {
      const { world, league, ownerSquad, service } = leagueWithTwoTeams();
      const admin = world.addUser({ isRootAdmin: true });

      await service.updateSquad(league.id, ownerSquad.id, rootAdminActor(admin.id), { name: 'Renamed By Admin' });

      expect(world.tables.squads.get(ownerSquad.id)?.name).toBe('Renamed By Admin');
    });

    it('reports a rename of a team from another league as not found, even for a root admin', async () => {
      const { world, league, service } = leagueWithTwoTeams();
      const otherLeague = world.addLeague();
      const { squad: foreignSquad } = world.addMember({ league: otherLeague, user: world.addUser() });
      const admin = world.addUser({ isRootAdmin: true });

      await expect(rejectionCode(service.updateSquad(league.id, foreignSquad.id, rootAdminActor(admin.id), { name: 'X' }))).resolves.toBe('SQUAD_NOT_FOUND');
    });
  });

  describe('inactivating a team', () => {
    it('ends the team and every active owner\'s league membership when a commissioner inactivates it', async () => {
      const { world, league, commissioner, owner, ownerSquad, service } = leagueWithTwoTeams();
      const coOwner = world.addUser();
      world.addMember({ league, user: coOwner, squadId: ownerSquad.id });

      const squad = await service.inactivateSquad(league.id, ownerSquad.id, commissioner.id);

      expect(squad.status).toBe(SquadStatus.INACTIVE);
      expect(world.tables.squads.get(ownerSquad.id)?.status).toBe(SquadStatus.INACTIVE);
      expect(ownersOf(world, ownerSquad.id)).toEqual([]);
      expect(world.membershipOf(league.id, owner.id)?.status).toBe(LeagueMembershipStatus.INACTIVE);
      expect(world.membershipOf(league.id, coOwner.id)?.status).toBe(LeagueMembershipStatus.INACTIVE);
      expect(world.membershipOf(league.id, commissioner.id)?.status).toBe(LeagueMembershipStatus.ACTIVE);
    });

    it('revokes the team\'s pending co-owner invitations, so accepting an old invite cannot revive the team', async () => {
      const { world, league, commissioner, owner, ownerSquad, commissionerSquad, service } = leagueWithTwoTeams();
      const invite = (squadId: string, status: SquadOwnerInvitationStatus, code: string) =>
        world.tables.ownerInvitations.insert({
          leagueId: league.id,
          squadId,
          email: `${code}@example.com`,
          inviteCode: code,
          status,
          invitedBy: owner.id,
          expiresAt: new Date(Date.now() + 86_400_000),
        });
      const pending = invite(ownerSquad.id, SquadOwnerInvitationStatus.PENDING, 'pending1');
      const accepted = invite(ownerSquad.id, SquadOwnerInvitationStatus.ACCEPTED, 'accepted1');
      const otherTeamPending = invite(commissionerSquad.id, SquadOwnerInvitationStatus.PENDING, 'pending2');

      await service.inactivateSquad(league.id, ownerSquad.id, commissioner.id);

      expect(world.tables.ownerInvitations.get(pending.id)?.status).toBe(SquadOwnerInvitationStatus.REVOKED);
      expect(world.tables.ownerInvitations.get(accepted.id)?.status).toBe(SquadOwnerInvitationStatus.ACCEPTED);
      expect(world.tables.ownerInvitations.get(otherTeamPending.id)?.status).toBe(SquadOwnerInvitationStatus.PENDING);
    });

    it('returns an already inactive team unchanged instead of failing', async () => {
      const { world, league, commissioner, ownerSquad, service } = leagueWithTwoTeams();
      world.tables.squads.patch(ownerSquad.id, { status: SquadStatus.INACTIVE });

      const squad = await service.inactivateSquad(league.id, ownerSquad.id, commissioner.id);

      expect(squad.status).toBe(SquadStatus.INACTIVE);
    });

    it('lets a root admin who is not in the league inactivate a team', async () => {
      const { world, league, owner, ownerSquad, service } = leagueWithTwoTeams();
      const admin = world.addUser({ isRootAdmin: true });

      await service.inactivateSquad(league.id, ownerSquad.id, admin.id);

      expect(world.membershipOf(league.id, owner.id)?.status).toBe(LeagueMembershipStatus.INACTIVE);
    });

    it('refuses to let the league\'s only commissioner inactivate their own team, which would leave nobody to run the league', async () => {
      const { world, league, commissioner, commissionerSquad, service } = leagueWithTwoTeams();

      await expect(rejectionCode(service.inactivateSquad(league.id, commissionerSquad.id, commissioner.id))).resolves.toBe('LEAGUE_LAST_COMMISSIONER_REQUIRED');
      expect(world.tables.squads.get(commissionerSquad.id)?.status).toBe(SquadStatus.ACTIVE);
      expect(world.membershipOf(league.id, commissioner.id)?.status).toBe(LeagueMembershipStatus.ACTIVE);
    });

    it('refuses to let a root admin inactivate the team of the league\'s only commissioner', async () => {
      const { world, league, commissioner, commissionerSquad, service } = leagueWithTwoTeams();
      const admin = world.addUser({ isRootAdmin: true });

      await expect(rejectionCode(service.inactivateSquad(league.id, commissionerSquad.id, admin.id))).resolves.toBe('LEAGUE_LAST_COMMISSIONER_REQUIRED');
      expect(world.membershipOf(league.id, commissioner.id)?.status).toBe(LeagueMembershipStatus.ACTIVE);
    });

    it('refuses to inactivate a team whose co-owners are every active commissioner the league has', async () => {
      const { world, league, commissioner, commissionerSquad, service } = leagueWithTwoTeams();
      const coCommissioner = world.addUser();
      world.addMember({ league, user: coCommissioner, role: LeagueRole.COMMISSIONER, squadId: commissionerSquad.id });

      await expect(rejectionCode(service.inactivateSquad(league.id, commissionerSquad.id, commissioner.id))).resolves.toBe('LEAGUE_LAST_COMMISSIONER_REQUIRED');
      expect(world.membershipOf(league.id, coCommissioner.id)?.status).toBe(LeagueMembershipStatus.ACTIVE);
    });

    it('lets a commissioner inactivate their own team when another active commissioner remains', async () => {
      const { world, league, commissioner, commissionerSquad, service } = leagueWithTwoTeams();
      world.addMember({ league, user: world.addUser(), role: LeagueRole.COMMISSIONER });

      await service.inactivateSquad(league.id, commissionerSquad.id, commissioner.id);

      expect(world.tables.squads.get(commissionerSquad.id)?.status).toBe(SquadStatus.INACTIVE);
      expect(world.membershipOf(league.id, commissioner.id)?.status).toBe(LeagueMembershipStatus.INACTIVE);
    });

    it('leaves the team, every owner\'s memberships and its pending invitations untouched when revoking the invitations fails', async () => {
      const { world, league, commissioner, owner, ownerSquad, service } = leagueWithTwoTeams();
      const coOwner = world.addUser();
      world.addMember({ league, user: coOwner, squadId: ownerSquad.id });
      const pending = world.tables.ownerInvitations.insert({
        leagueId: league.id,
        squadId: ownerSquad.id,
        email: 'pending@example.com',
        inviteCode: 'pending1',
        status: SquadOwnerInvitationStatus.PENDING,
        invitedBy: owner.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      });
      jest.spyOn(world.ownerInvitations, 'revokePendingBySquad').mockRejectedValue(new Error('database unavailable'));

      await expect(service.inactivateSquad(league.id, ownerSquad.id, commissioner.id)).rejects.toThrow('database unavailable');

      expect(world.tables.squads.get(ownerSquad.id)?.status).toBe(SquadStatus.ACTIVE);
      expect(ownersOf(world, ownerSquad.id)).toEqual([owner.id, coOwner.id].sort());
      expect(world.membershipOf(league.id, owner.id)?.status).toBe(LeagueMembershipStatus.ACTIVE);
      expect(world.membershipOf(league.id, coOwner.id)?.status).toBe(LeagueMembershipStatus.ACTIVE);
      expect(world.tables.ownerInvitations.get(pending.id)?.status).toBe(SquadOwnerInvitationStatus.PENDING);
    });
  });

  describe('adding a team owner directly', () => {
    it('refuses to add a league member who already owns another team', async () => {
      const { league, commissioner, owner, commissionerSquad, service } = leagueWithTwoTeams();

      await expect(rejectionCode(service.addOwner(league.id, commissionerSquad.id, commissionerActor(commissioner.id), owner.id))).resolves.toBe('SQUAD_MEMBERSHIP_CONFLICT');
    });

    it('returns the existing ownership unchanged when the user already owns the team', async () => {
      const { world, league, commissioner, owner, ownerSquad, service } = leagueWithTwoTeams();

      const membership = await service.addOwner(league.id, ownerSquad.id, commissionerActor(commissioner.id), owner.id);

      expect(membership.status).toBe(SquadMembershipStatus.ACTIVE);
      expect(ownersOf(world, ownerSquad.id)).toEqual([owner.id]);
    });

    it('makes a league member with no team an owner of the team', async () => {
      const { world, league, owner, ownerSquad, service } = leagueWithTwoTeams();
      const newcomer = world.addUser();
      addMemberWithoutTeam(world, league, newcomer);

      const membership = await service.addOwner(league.id, ownerSquad.id, ownerActor(owner.id, ownerSquad.id), newcomer.id);

      expect(membership.user.id).toBe(newcomer.id);
      expect(ownersOf(world, ownerSquad.id)).toEqual([owner.id, newcomer.id].sort());
    });

    it('restores a former owner of the team and reactivates the team if it had been inactivated', async () => {
      const { world, league, commissioner, ownerSquad, owner, service } = leagueWithTwoTeams();
      const ownership = expectDefined(world.squadMembershipOf(league.id, owner.id));
      world.tables.squadMemberships.patch(ownership.id, { status: SquadMembershipStatus.INACTIVE });
      world.tables.squads.patch(ownerSquad.id, { status: SquadStatus.INACTIVE });

      await service.addOwner(league.id, ownerSquad.id, commissionerActor(commissioner.id), owner.id);

      expect(ownersOf(world, ownerSquad.id)).toEqual([owner.id]);
      expect(world.tables.squads.get(ownerSquad.id)?.status).toBe(SquadStatus.ACTIVE);
    });

    it('refuses to add someone who is not an active league member', async () => {
      const { world, league, commissioner, ownerSquad, service } = leagueWithTwoTeams();
      const outsider = world.addUser();

      await expect(rejectionCode(service.addOwner(league.id, ownerSquad.id, commissionerActor(commissioner.id), outsider.id))).resolves.toBe('LEAGUE_MEMBERSHIP_REQUIRED');
    });

    it('answers an add sent at the same moment as another that seated the owner first with that ownership, as a repeat does', async () => {
      const { world, league, owner, ownerSquad, service } = leagueWithTwoTeams();
      const newcomer = world.addUser();
      addMemberWithoutTeam(world, league, newcomer);
      // The other request's seat lands between this one's check and its write.
      otherAddSeatsFirst(world, (seat) => seat);

      const membership = await service.addOwner(league.id, ownerSquad.id, ownerActor(owner.id, ownerSquad.id), newcomer.id);

      expect(membership.user.id).toBe(newcomer.id);
      expect(ownersOf(world, ownerSquad.id)).toEqual([owner.id, newcomer.id].sort());
    });

    it('refuses an add that lost the seat to the same owner seated on another team at the same moment with SQUAD_MEMBERSHIP_CONFLICT', async () => {
      const { world, league, owner, ownerSquad, commissioner, commissionerSquad, service } = leagueWithTwoTeams();
      const newcomer = world.addUser();
      addMemberWithoutTeam(world, league, newcomer);
      otherAddSeatsFirst(world, (seat) => ({ ...seat, squadId: commissionerSquad.id }));

      await expect(rejectionCode(service.addOwner(league.id, ownerSquad.id, ownerActor(owner.id, ownerSquad.id), newcomer.id))).resolves.toBe('SQUAD_MEMBERSHIP_CONFLICT');
      expect(ownersOf(world, commissionerSquad.id)).toEqual([commissioner.id, newcomer.id].sort());
    });

    it('lets a lost seat go on as it was when no seat can be read afterwards, rather than trying again', async () => {
      const { world, league, owner, ownerSquad, service } = leagueWithTwoTeams();
      const newcomer = world.addUser();
      addMemberWithoutTeam(world, league, newcomer);
      const lost = await takenKeyError(UniqueKey.SQUAD_MEMBERSHIP);
      const create = jest.spyOn(world.squadMemberships, 'create').mockRejectedValue(lost);

      await expect(service.addOwner(league.id, ownerSquad.id, ownerActor(owner.id, ownerSquad.id), newcomer.id)).rejects.toBe(lost);
      expect(create).toHaveBeenCalledTimes(1);
    });

    /** A league member whose old seat on the owner's team reads INACTIVE. */
    function formerCoOwner() {
      const setup = leagueWithTwoTeams();
      const former = setup.world.addUser();
      setup.world.addMember({ league: setup.league, user: former, squadId: setup.ownerSquad.id });
      const seat = expectDefined(setup.world.tables.squadMemberships.where((row) => row.userId === former.id)[0]);
      setup.world.tables.squadMemberships.patch(seat.id, { status: SquadMembershipStatus.INACTIVE });
      return { ...setup, former, seat };
    }

    it('answers the seat as it stands when another request reactivated the same owner between this add\'s read and its write', async () => {
      const { world, league, owner, ownerSquad, service, former } = formerCoOwner();
      const reactivate = world.squadMemberships.reactivate.bind(world.squadMemberships);
      jest.spyOn(world.squadMemberships, 'reactivate').mockImplementationOnce(async (seat, joinedAt) => {
        const moved = await reactivate(seat, joinedAt);
        return { ...moved, seat: null };
      });

      const membership = await service.addOwner(league.id, ownerSquad.id, ownerActor(owner.id, ownerSquad.id), former.id);

      expect(membership.user.id).toBe(former.id);
      expect(ownersOf(world, ownerSquad.id)).toEqual([owner.id, former.id].sort());
    });

    it('fails as a server error when a reactivation finds the seat neither inactive nor active', async () => {
      const { world, league, owner, ownerSquad, service, former } = formerCoOwner();
      jest.spyOn(world.squadMemberships, 'reactivate').mockResolvedValueOnce({ seat: null, squadStatus: SquadStatus.ACTIVE });

      await expect(service.addOwner(league.id, ownerSquad.id, ownerActor(owner.id, ownerSquad.id), former.id)).rejects.toThrow('neither INACTIVE nor ACTIVE');
    });

    it('lets any other failure of the owner write go on as it was', async () => {
      const { world, league, owner, ownerSquad, service } = leagueWithTwoTeams();
      const newcomer = world.addUser();
      addMemberWithoutTeam(world, league, newcomer);
      jest.spyOn(world.squadMemberships, 'create').mockRejectedValueOnce(new Error('database unavailable'));

      await expect(service.addOwner(league.id, ownerSquad.id, ownerActor(owner.id, ownerSquad.id), newcomer.id)).rejects.toThrow('database unavailable');
    });
  });

  describe('removing a team owner', () => {
    it('removes a co-owner from the team and the league while the remaining owner keeps the team', async () => {
      const { world, league, owner, ownerSquad, service } = leagueWithTwoTeams();
      const coOwner = world.addUser();
      world.addMember({ league, user: coOwner, squadId: ownerSquad.id });

      const membership = await service.removeOwner(league.id, ownerSquad.id, ownerActor(owner.id, ownerSquad.id), coOwner.id);

      expect(membership.status).toBe(SquadMembershipStatus.INACTIVE);
      expect(ownersOf(world, ownerSquad.id)).toEqual([owner.id]);
      expect(world.tables.squads.get(ownerSquad.id)?.status).toBe(SquadStatus.ACTIVE);
      expect(world.membershipOf(league.id, coOwner.id)?.status).toBe(LeagueMembershipStatus.INACTIVE);
    });

    it('keeps a co-owner on the team and in the league when ending their team membership fails part way', async () => {
      const { world, league, owner, ownerSquad, service } = leagueWithTwoTeams();
      const coOwner = world.addUser();
      world.addMember({ league, user: coOwner, squadId: ownerSquad.id });
      jest.spyOn(world.squadMemberships, 'inactivate').mockRejectedValue(new Error('database unavailable'));

      await expect(service.removeOwner(league.id, ownerSquad.id, ownerActor(owner.id, ownerSquad.id), coOwner.id)).rejects.toThrow('database unavailable');

      expect(ownersOf(world, ownerSquad.id)).toEqual([owner.id, coOwner.id].sort());
      expect(world.membershipOf(league.id, coOwner.id)?.status).toBe(LeagueMembershipStatus.ACTIVE);
    });

    it('reports removing someone who does not own the team as not found', async () => {
      const { league, commissioner, owner, commissionerSquad, service } = leagueWithTwoTeams();

      await expect(rejectionCode(service.removeOwner(league.id, commissionerSquad.id, commissionerActor(commissioner.id), owner.id))).resolves.toBe('SQUAD_NOT_FOUND');
    });

    it('reports removing an owner whose ownership already ended as not found', async () => {
      const { world, league, owner, ownerSquad, service } = leagueWithTwoTeams();
      const former = world.addUser();
      world.addMember({ league, user: former, squadId: ownerSquad.id });
      const ownership = expectDefined(world.squadMembershipOf(league.id, former.id));
      world.tables.squadMemberships.patch(ownership.id, { status: SquadMembershipStatus.INACTIVE });

      await expect(rejectionCode(service.removeOwner(league.id, ownerSquad.id, ownerActor(owner.id, ownerSquad.id), former.id))).resolves.toBe('SQUAD_NOT_FOUND');
    });

  });

  describe('permanently deleting a team', () => {
    it('refuses to delete a team that is still active, so a live team is never wiped', async () => {
      const { world, league, ownerSquad, service } = leagueWithTwoTeams();
      const admin = world.addUser({ isRootAdmin: true });

      await expect(rejectionCode(service.deleteInactiveSquad(league.id, ownerSquad.id, admin.id))).resolves.toBe('SQUAD_DELETE_REQUIRES_INACTIVE');
      expect(world.tables.squads.get(ownerSquad.id)).not.toBeNull();
    });

    it('reports deleting a team from another league as not found', async () => {
      const { world, league, service } = leagueWithTwoTeams();
      const otherLeague = world.addLeague();
      const { squad: foreignSquad } = world.addMember({ league: otherLeague, user: world.addUser() });
      world.tables.squads.patch(foreignSquad.id, { status: SquadStatus.INACTIVE });

      await expect(rejectionCode(service.deleteInactiveSquad(league.id, foreignSquad.id, 'admin'))).resolves.toBe('SQUAD_NOT_FOUND');
    });

    it('locks the team\'s contests before counting its finished places, then deletes the team through its one cascade write', async () => {
      const order: string[] = [];
      const standings = { countFinishedPlacesOfSquad: jest.fn(async (_squadId: string) => { order.push('count'); return 0; }) };
      const { world, league, ownerSquad, service } = leagueWithTwoTeams(standings);
      world.tables.squads.patch(ownerSquad.id, { status: SquadStatus.INACTIVE });
      const lock = jest.spyOn(world.squads, 'lockEnteredContests').mockImplementation(async () => { order.push('lock'); });
      const cascade = jest.spyOn(world.squads, 'deleteSquadCascade').mockImplementation(async () => { order.push('delete'); return true; });

      await service.deleteInactiveSquad(league.id, ownerSquad.id, 'admin');

      expect(order).toEqual(['lock', 'count', 'delete']);
      expect(lock).toHaveBeenCalledWith(ownerSquad.id);
      expect(standings.countFinishedPlacesOfSquad).toHaveBeenCalledWith(ownerSquad.id);
      expect(cascade).toHaveBeenCalledWith(ownerSquad.id);
    });

    it('keeps a team that has places in finished contests, refusing with SQUAD_DELETE_HAS_RESULTS and deleting nothing', async () => {
      const { world, league, ownerSquad, service } = leagueWithTwoTeams({ countFinishedPlacesOfSquad: async () => 2 });
      world.tables.squads.patch(ownerSquad.id, { status: SquadStatus.INACTIVE });
      const cascade = jest.spyOn(world.squads, 'deleteSquadCascade').mockResolvedValue(false);

      await expect(rejectionCode(service.deleteInactiveSquad(league.id, ownerSquad.id, 'admin'))).resolves.toBe('SQUAD_DELETE_HAS_RESULTS');
      expect(cascade).not.toHaveBeenCalled();
      expect(world.tables.squads.get(ownerSquad.id)).not.toBeNull();
    });

    it('refuses with SQUAD_DELETE_REQUIRES_INACTIVE when the team is active behind its lock, an owner seated since the check', async () => {
      const { world, league, ownerSquad, service } = leagueWithTwoTeams();
      world.tables.squads.patch(ownerSquad.id, { status: SquadStatus.INACTIVE });
      jest.spyOn(world.squads, 'deleteSquadCascade').mockResolvedValue(false);

      await expect(rejectionCode(service.deleteInactiveSquad(league.id, ownerSquad.id, 'admin'))).resolves.toBe('SQUAD_DELETE_REQUIRES_INACTIVE');
    });
  });
});
