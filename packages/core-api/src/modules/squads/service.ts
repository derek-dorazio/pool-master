import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type {
  ContestEntryStandingRepository,
  LeagueMembershipRepository,
  MembershipTransaction,
  MembershipRepositories,
  SquadMembershipRepository,
  SquadRepository,
  UserRepository,
} from '@poolmaster/shared/db';
import {
  isActiveSquad,
  LeagueMembershipStatus,
  SquadMembershipStatus,
  TeamIconKey,
  type Squad,
  type SquadMembership,
} from '@poolmaster/shared/domain';
import type { SquadDto, SquadMembershipDto } from '@poolmaster/shared/dto';
import { forgetReads, ReadMemoKey } from '../../core/request-read-memo';
import { takenKeyOf, UniqueKey } from '../../core/unique-key-taken';
import { toSquadDetailsDto, toSquadMembershipDto } from '../../mappers/squads.mapper';
import { activeSquadConflictError, SquadNotFoundError, SquadOperationError, squadNameTakenError } from './errors';
import { chosenSquadName, createUnderDefaultSquadName, editSquadDetails } from './squad-name';
import {
  inactivateLeagueMemberUnit,
  requireCommissionerLeft,
} from '../leagues/member-lifecycle';
import { revokePendingOwnerInvitations, seatOwner } from './owner-membership';
import type { SquadActor } from './squad-actor';

/**
 * #202 step 3.4 — `SquadViewerContext` is gone. It threaded
 * `{ userId, isRootAdmin, teamRelationship }` through every read and write in this file so
 * that `toSquadDto` could stamp the viewer's relationship onto each squad. Access rule A8
 * removed those fields from `SquadDto`.
 *
 * #2410 — who may read or manage a team (access rules A4 and A7) is the route gates' decision
 * alone (`modules/leagues/permissions.ts`). The methods here take the actor a gate resolved and
 * keep only business rules: the team is in the league, the people are active members.
 */

interface CreateSquadInput {
  name?: string;
  iconKey?: TeamIconKey;
}

interface UpdateSquadInput {
  name?: string;
  iconKey?: TeamIconKey;
}

export interface SquadServiceDeps {
  now: Clock;
  squads: SquadRepository;
  squadMemberships: SquadMembershipRepository;
  leagueMemberships: LeagueMembershipRepository;
  users: UserRepository;
  standings: Pick<ContestEntryStandingRepository, 'countFinishedPlacesOfSquad'>;
  membershipTransaction: MembershipTransaction;
  logger?: FastifyBaseLogger;
}

/** Owns squads: creation, reads, edits and membership. */
export class SquadService {
  private readonly squadRepo: SquadRepository;
  private readonly squadMembershipRepo: SquadMembershipRepository;
  private readonly leagueMembershipRepo: LeagueMembershipRepository;
  private readonly users: UserRepository;
  private readonly standings: Pick<ContestEntryStandingRepository, 'countFinishedPlacesOfSquad'>;
  private readonly membershipTransaction: MembershipTransaction;
  private readonly logger?: FastifyBaseLogger;
  private readonly now: Clock;

  constructor(deps: SquadServiceDeps) {
    this.now = deps.now;
    this.squadRepo = deps.squads;
    this.squadMembershipRepo = deps.squadMemberships;
    this.leagueMembershipRepo = deps.leagueMemberships;
    this.users = deps.users;
    this.standings = deps.standings;
    this.membershipTransaction = deps.membershipTransaction;
    this.logger = deps.logger;
  }

  async listSquads(leagueId: string, userId: string): Promise<SquadDto[]> {
    this.logger?.debug({
      action: 'squad.list.enter',
      data: { leagueId, userId },
    }, 'Listing squads');

    const result = (await this.squadRepo.findDetailsByLeague(leagueId)).map(toSquadDetailsDto);
    this.logger?.info({
      action: 'squad.list.success',
      data: { leagueId, userId, squadCount: result.length },
    }, 'Listed squads');
    return result;
  }

  async getSquad(leagueId: string, squadId: string, userId: string): Promise<SquadDto> {
    this.logger?.debug({
      action: 'squad.get.enter',
      data: { leagueId, squadId, userId },
    }, 'Loading squad');
    const squad = await this.getSquadDetails(leagueId, squadId);
    this.logger?.info({
      action: 'squad.get.success',
      data: { leagueId, squadId, userId },
    }, 'Loaded squad');
    return squad;
  }

  async createSquad(leagueId: string, userId: string, input: CreateSquadInput): Promise<SquadDto> {
    this.logger?.debug({
      action: 'squad.create.enter',
      data: { leagueId, userId, hasName: Boolean(input.name?.trim()), iconKey: input.iconKey ?? null },
    }, 'Creating squad');
    await this.requireActiveLeagueMembership(this.leagueMembershipRepo, leagueId, userId);
    await this.ensureUserCanJoinLeagueSquad(leagueId, userId);

    const user = await this.requireUser(userId);
    // #202: team names are unique per league. A name the user typed is refused at the database's
    // key when taken (below, #3151); the default name must not be able to block them, so a taken
    // default name moves to the next one (#3158).
    const requestedName = input.name?.trim();
    // One transaction (#2628): a failed owner write, such as a double submit's second insert,
    // leaves no team behind with no owner holding its name.
    const squad = await this.membershipTransaction.run(async (repos) => {
      const createNamed = (name: string) => repos.squads.create({
        leagueId,
        createdBy: userId,
        name,
        iconKey: input.iconKey ?? TeamIconKey.CAPTAIN_SMILE_FIELD,
      });
      const created = requestedName ? await createNamed(requestedName) : await createUnderDefaultSquadName(user, createNamed);
      await seatOwner({
        leagueId,
        squadId: created.id,
        userId,
        now: this.now(),
        existingSeat: null,
        ifTeamInactive: 'ACTIVATE',
        squadRepo: repos.squads,
        squadMembershipRepo: repos.squadMemberships,
      });
      return created;
    }).catch((error: unknown) => {
      // The name is taken, by an earlier team or one sent at the same moment, or the member's one
      // team per league is (#2869, #3151).
      const taken = takenKeyOf(error);
      if (taken === UniqueKey.SQUAD_NAME && requestedName) throw squadNameTakenError(requestedName);
      if (taken === UniqueKey.SQUAD_MEMBERSHIP) throw activeSquadConflictError();
      throw error;
    });

    const squadDto = await this.getSquadDetails(leagueId, squad.id);
    this.logger?.info({
      action: 'squad.create.success',
      data: { leagueId, squadId: squad.id, userId },
    }, 'Created squad');
    return squadDto;
  }

  async updateSquad(
    leagueId: string,
    squadId: string,
    actor: SquadActor,
    input: UpdateSquadInput,
  ): Promise<SquadDto> {
    const { userId } = actor;
    this.logger?.debug({
      action: 'squad.update.enter',
      data: {
        leagueId,
        squadId,
        userId,
        updates: {
          nameChanged: input.name !== undefined,
          iconChanged: input.iconKey !== undefined,
        },
      },
    }, 'Updating squad');
    await this.requireLeagueScopedSquad(leagueId, squadId);
    await editSquadDetails(this.squadRepo, squadId, { name: chosenSquadName(input.name), iconKey: input.iconKey });
    const squad = await this.getSquadDetails(leagueId, squadId);
    this.logger?.info({
      action: 'squad.update.success',
      data: { leagueId, squadId, userId },
    }, 'Updated squad');
    return squad;
  }

  /**
   * Inactivate a squad. **Commissioner or root admin only (#219)**, which its route's
   * `COMMISSIONER` access decides (#2410).
   *
   * It used to be open to the squad's owners too. #218 made that
   * consequential rather than merely generous: inactivating a squad ends its owners' league
   * memberships, so a sole owner could remove themselves from the league by inactivating their own
   * team — a destructive, non-obvious side effect of a button on their own team page.
   *
   * Inviting or removing a co-owner stays owner-accessible, because that is plainly the owner's
   * business. Ending a team, and with it somebody's league membership, is league administration.
   */
  async inactivateSquad(
    leagueId: string,
    squadId: string,
    userId: string,
  ): Promise<SquadDto> {
    this.logger?.debug({
      action: 'squad.inactivate.enter',
      data: { leagueId, squadId, userId },
    }, 'Inactivating squad');
    const squad = await this.requireLeagueScopedSquad(leagueId, squadId);
    if (!isActiveSquad(squad)) {
      this.logger?.warn({
        action: 'squad.inactivate.alreadyInactive',
        data: { leagueId, squadId, userId },
      }, 'Squad already inactive');
      return this.getSquadDetails(leagueId, squadId);
    }

    // One transaction, so the team, every owner's memberships and its invitations end together.
    // Sequential: an interactive transaction runs one statement at a time.
    await this.membershipTransaction.run(async (repos) => {
      // The owners are read behind the league's row lock, which every co-owner invitation takes
      // too: an owner seated just before is ended with the rest, and one invited just after waits
      // and finds the team inactive (#3024).
      await repos.leagueMemberships.lockLeague(leagueId);
      const activeMemberships = await repos.squadMemberships.findBySquad(squadId);
      // Ending the team ends every owner's league membership, so it must not take the league's
      // last active commissioner with it (#218).
      await requireCommissionerLeft({
        leagueId,
        leavingUserIds: activeMemberships.map((owner) => owner.userId),
        leagueMemberships: repos.leagueMemberships,
        logger: this.logger,
      });
      for (const membership of activeMemberships) {
        await inactivateLeagueMemberUnit({
          leagueId,
          userId: membership.userId,
          membershipRepo: repos.leagueMemberships,
          squadRepo: repos.squads,
          squadMembershipRepo: repos.squadMemberships,
          whenLastOwnerLeaves: 'INACTIVATE_TEAM',
          logger: this.logger,
        });
      }

      // Also a team with no owner left to end: one handed on and not yet accepted.
      await repos.squads.inactivateIfOwnerless(squadId);

      await revokePendingOwnerInvitations({
        leagueId,
        squadId,
        ownerInvitationRepo: repos.squadOwnerInvitations,
        logger: this.logger,
      });
    });

    const squadDto = await this.getSquadDetails(leagueId, squadId);
    this.logger?.info({
      action: 'squad.inactivate.success',
      data: { leagueId, squadId, userId },
    }, 'Inactivated squad');
    return squadDto;
  }

  async addOwner(
    leagueId: string,
    squadId: string,
    actor: SquadActor,
    targetUserId: string,
  ): Promise<SquadMembershipDto> {
    const actorUserId = actor.userId;
    this.logger?.debug({
      action: 'squad.addOwner.enter',
      data: { leagueId, squadId, actorUserId, targetUserId },
    }, 'Adding squad owner');
    const squad = await this.requireLeagueScopedSquad(leagueId, squadId);

    // One transaction, behind the league's membership lock, which every league membership write
    // takes (#3503): the target's membership is read fresh behind it, so a member who left the
    // league a moment ago, on this task or another, is refused rather than seated again, and a
    // leave sent after this waits and then ends the seat this wrote.
    const seatOrAnswer = () => this.membershipTransaction.run(async (repos) => {
      await repos.leagueMemberships.lockLeague(leagueId);
      await this.requireActiveLeagueMembership(repos.leagueMemberships, leagueId, targetUserId);
      const existing = await repos.squadMemberships.findByLeagueAndUser(leagueId, targetUserId);
      if (existing) return this.answerExistingSeat(repos, squad, existing, actorUserId);
      const created = await seatOwner({
        leagueId,
        squadId,
        userId: targetUserId,
        now: this.now(),
        existingSeat: null,
        ifTeamInactive: 'ACTIVATE',
        squadRepo: repos.squads,
        squadMembershipRepo: repos.squadMemberships,
      });
      // A new seat is never lost to a guarded move: only a moved seat can be.
      if (!created) throw new Error(`Seating ${targetUserId} on squad ${squadId} answered no seat.`);
      this.logger?.info({
        action: 'squad.addOwner.success',
        data: { leagueId, squadId, actorUserId, targetUserId },
      }, 'Added squad owner');
      return created;
    });
    const seat = await seatOrAnswer().catch(async (error: unknown) => {
      if (takenKeyOf(error) !== UniqueKey.SQUAD_MEMBERSHIP) throw error;
      // The same add sent at the same moment seated them first (#2869). Once a seat can be read,
      // one more run finds it and answers exactly as a repeat does; with none, nothing is retried.
      if (!(await this.squadMembershipRepo.findByLeagueAndUser(leagueId, targetUserId))) throw error;
      return seatOrAnswer();
    });
    return this.loadSquadMembershipDto(seat);
  }

  /**
   * Adding an owner who already has a seat in the league: a seat on another team is refused, an
   * active seat on this team is the answer as it stands, and an inactive one is reactivated with
   * its team.
   */
  private async answerExistingSeat(
    repos: Pick<MembershipRepositories, 'squads' | 'squadMemberships'>,
    squad: Squad,
    existing: SquadMembership,
    actorUserId: string,
  ): Promise<SquadMembership> {
    const { leagueId, id: squadId } = squad;
    const targetUserId = existing.userId;
    if (existing.squadId !== squadId) {
      this.logger?.warn({
        action: 'squad.addOwner.conflict',
        data: { leagueId, squadId, actorUserId, targetUserId, existingSquadId: existing.squadId },
      }, 'Cannot add owner who already belongs to another squad');
      throw new SquadOperationError(
        'That user is already a member of this league',
        'SQUAD_MEMBERSHIP_CONFLICT',
      );
    }

    if (existing.status === SquadMembershipStatus.ACTIVE) {
      this.logger?.info({
        action: 'squad.addOwner.alreadyActive',
        data: { leagueId, squadId, actorUserId, targetUserId },
      }, 'Owner already active in squad');
      return existing;
    }

    // Only while still INACTIVE: of the same owner added twice at once, the second finds them
    // seated and answers as an add of an active owner does.
    const reactivated = await seatOwner({
      leagueId,
      squadId,
      userId: targetUserId,
      now: this.now(),
      existingSeat: existing,
      ifTeamInactive: 'ACTIVATE',
      squadRepo: repos.squads,
      squadMembershipRepo: repos.squadMemberships,
    });
    if (!reactivated) {
      const current = await repos.squadMemberships.findBySquadAndUser(squadId, targetUserId);
      if (current?.status !== SquadMembershipStatus.ACTIVE) {
        throw new Error(`Squad membership ${existing.id} is neither INACTIVE nor ACTIVE after a reactivation lost.`);
      }
      return current;
    }
    this.logger?.info({
      action: 'squad.addOwner.reactivated',
      data: { leagueId, squadId, actorUserId, targetUserId },
    }, 'Reactivated historical squad owner');
    return reactivated;
  }

  async removeOwner(
    leagueId: string,
    squadId: string,
    actor: SquadActor,
    targetUserId: string,
  ): Promise<SquadMembershipDto> {
    const actorUserId = actor.userId;
    this.logger?.debug({
      action: 'squad.removeOwner.enter',
      data: { leagueId, squadId, actorUserId, targetUserId },
    }, 'Removing squad owner');
    await this.requireLeagueScopedSquad(leagueId, squadId);
    const membership = await this.squadMembershipRepo.findBySquadAndUser(squadId, targetUserId);
    if (!membership || membership.status !== SquadMembershipStatus.ACTIVE) {
      this.logger?.warn({
        action: 'squad.removeOwner.notFound',
        data: { leagueId, squadId, actorUserId, targetUserId },
      }, 'Cannot remove missing active squad owner');
      throw new SquadNotFoundError(`Active squad membership not found for user ${targetUserId}`);
    }

    const activeMemberships = (await this.squadMembershipRepo.findBySquad(squadId)).filter(
      (item) => item.status === SquadMembershipStatus.ACTIVE,
    );
    if (activeMemberships.length <= 1) {
      this.logger?.warn({
        action: 'squad.removeOwner.requiresMultipleOwners',
        data: { leagueId, squadId, actorUserId, targetUserId },
      }, 'Rejected remove owner because the team only has one active owner');
      throw new SquadOperationError(
        'The only active owner cannot be removed. Inactivate instead.',
        'SQUAD_OWNER_REMOVE_REQUIRES_MULTIPLE_OWNERS',
      );
    }

    /*
     * #218 — removing a co-owner from a squad also ends their LEAGUE membership.
     *
     * The repo owner's decision: "This should also remove the league membership as well. If the
     * desire is to have a new team, they can be re-invited by the commissioner to create a new
     * team." Before this, the squad membership went INACTIVE and the league membership stayed
     * ACTIVE — leaving a league member with no squad, who therefore vanished from every surface
     * that lists people in the league while keeping league access.
     *
     * It routes through the shared unit rather than writing both rows here, so squad-owner
     * removal, league-member removal and squad inactivation all end a membership the same way.
     * That unit no longer touches the user's account, so the invitee can still sign in and
     * accept a re-invitation — which restores their original squad, contest history intact.
     */
    await this.membershipTransaction.run(async (repos) => {
      await requireCommissionerLeft({
        leagueId,
        leavingUserIds: [targetUserId],
        leagueMemberships: repos.leagueMemberships,
        logger: this.logger,
      });
      return inactivateLeagueMemberUnit({
        leagueId,
        userId: targetUserId,
        membershipRepo: repos.leagueMemberships,
        squadRepo: repos.squads,
        squadMembershipRepo: repos.squadMemberships,
        whenLastOwnerLeaves: 'INACTIVATE_TEAM',
        logger: this.logger,
      });
    });

    const updated = await this.squadMembershipRepo.findBySquadAndUser(squadId, targetUserId);
    if (!updated) {
      throw new SquadNotFoundError(
        `Squad membership vanished while removing user ${targetUserId}`,
      );
    }

    const membershipDto = await this.loadSquadMembershipDto(updated);
    this.logger?.info({
      action: 'squad.removeOwner.success',
      data: { leagueId, squadId, actorUserId, targetUserId },
    }, 'Removed squad owner and ended their league membership');
    return membershipDto;
  }

  async deleteInactiveSquad(
    leagueId: string,
    squadId: string,
    userId: string,
  ): Promise<void> {
    this.logger?.debug({
      action: 'squad.delete.enter',
      data: { leagueId, squadId, userId },
    }, 'Deleting inactive squad');
    const squad = await this.requireLeagueScopedSquad(leagueId, squadId);
    if (isActiveSquad(squad)) {
      this.logger?.warn({
        action: 'squad.delete.requiresInactive',
        data: { leagueId, squadId, userId },
      }, 'Rejected squad delete because team is still active');
      throw new SquadOperationError(
        `${squad.name} must already be inactive before it can be permanently deleted.`,
        'SQUAD_DELETE_REQUIRES_INACTIVE',
      );
    }

    // The contests' row locks come before any entry is touched, the order a random draw takes
    // them in, so a delete racing a draw waits for it instead of deadlocking (#646).
    await this.squadRepo.lockEnteredContests(squadId);
    // A place in a finished contest is a cup's and a championship year's input (#841): the team
    // that earned it stays, inactive, so no past standing loses a finisher.
    const finishedPlaces = await this.standings.countFinishedPlacesOfSquad(squadId);
    if (finishedPlaces > 0) {
      this.logger?.warn({
        action: 'squad.delete.hasResults',
        data: { leagueId, squadId, userId, finishedPlaces },
      }, 'Rejected squad delete because the team has places in finished contests');
      throw new SquadOperationError(
        `${squad.name} has finished contests behind it, so it stays in the league's results. It can stay inactive instead.`,
        'SQUAD_DELETE_HAS_RESULTS',
      );
    }
    // Read again behind the team's row lock: an owner seated since the check above keeps it (#3024).
    if (!(await this.squadRepo.deleteSquadCascade(squadId))) {
      this.logger?.warn({
        action: 'squad.delete.activatedMeanwhile',
        data: { leagueId, squadId, userId },
      }, 'Rejected squad delete because an owner was seated on the team meanwhile');
      throw new SquadOperationError(
        `${squad.name} must already be inactive before it can be permanently deleted.`,
        'SQUAD_DELETE_REQUIRES_INACTIVE',
      );
    }
    forgetReads(ReadMemoKey.squad);
    forgetReads(ReadMemoKey.squadMembership);

    this.logger?.info({
      action: 'squad.delete.success',
      data: { leagueId, squadId, userId },
    }, 'Deleted inactive squad');
  }

  /** The squad with its owners, in one read (#1165), or 404 when it is not this league's. */
  private async getSquadDetails(leagueId: string, squadId: string): Promise<SquadDto> {
    const squad = await this.squadRepo.findDetailsById(squadId);
    if (!squad || squad.leagueId !== leagueId) {
      this.logger?.warn({
        action: 'squad.details.notFound',
        data: { leagueId, squadId },
      }, 'Requested squad was not found in league scope');
      throw new SquadNotFoundError(`Squad not found: ${squadId}`);
    }
    return toSquadDetailsDto(squad);
  }

  private async loadSquadMembershipDto(membership: {
    id: string;
    squadId: string;
    leagueId: string;
    userId: string;
    status: SquadMembershipStatus;
    joinedAt: Date;
    createdAt: Date;
    updatedAt: Date;
  }): Promise<SquadMembershipDto> {
    const user = await this.requireUser(membership.userId);
    return toSquadMembershipDto(membership, user);
  }

  private async requireLeagueScopedSquad(leagueId: string, squadId: string) {
    const squad = await this.squadRepo.findById(squadId);
    if (!squad || squad.leagueId !== leagueId) {
      this.logger?.warn({
        action: 'squad.requireScoped.notFound',
        data: { leagueId, squadId },
      }, 'Requested squad was not found in league scope');
      throw new SquadNotFoundError(`Squad not found: ${squadId}`);
    }
    return squad;
  }

  private async requireActiveLeagueMembership(memberships: Pick<LeagueMembershipRepository, 'findByLeagueAndUser'>, leagueId: string, userId: string) {
    const membership = await memberships.findByLeagueAndUser(leagueId, userId);
    if (!membership || membership.status !== LeagueMembershipStatus.ACTIVE) {
      this.logger?.warn({
        action: 'squad.requireLeagueMembership.missing',
        data: {
          leagueId,
          userId,
          reason: membership ? `status:${membership.status}` : 'membership_missing',
        },
      }, 'Rejected squad action for non-active league member');
      throw new SquadOperationError(
        'You must be an active league member to do this',
        'LEAGUE_MEMBERSHIP_REQUIRED',
      );
    }
    return membership;
  }

  /**
   * A team of one's own is refused while one is held. An active league member always holds an
   * active squad membership (`domain-model-conventions-rules.md` §12), and a membership that has
   * ended ends both rows, so the caller here (an active member) never holds an ended one.
   */
  private async ensureUserCanJoinLeagueSquad(leagueId: string, userId: string): Promise<void> {
    const existing = await this.squadMembershipRepo.findByLeagueAndUser(leagueId, userId);
    if (existing && existing.status === SquadMembershipStatus.ACTIVE) {
      this.logger?.warn({
        action: 'squad.ensureJoinable.activeConflict',
        data: { leagueId, userId, squadId: existing.squadId },
      }, 'Rejected squad creation because user already belongs to an active squad');
      throw activeSquadConflictError();
    }
    if (existing) {
      throw new Error(`Active league member ${userId} holds an ended squad membership in league ${leagueId}.`);
    }
  }

  private async requireUser(userId: string) {
    const user = await this.users.findById(userId);
    if (!user) {
      this.logger?.warn({
        action: 'squad.requireUser.notFound',
        data: { userId },
      }, 'Cannot resolve squad owner user');
      throw new SquadOperationError(`User not found: ${userId}`, 'USER_NOT_FOUND');
    }
    return user;
  }
}

