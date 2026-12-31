import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type {
  ContestDeletes,
  ContestEntryStandingRepository,
  CupRepository,
  LeagueChampionshipYearRepository,
  LeagueMembershipRepository,
  SquadOwnerInvitationRepository,
  SquadMembershipRepository,
  SquadRepository,
  UserRepository,
} from '@poolmaster/shared/db';
import type { Squad, SquadMembershipStatus } from '@poolmaster/shared/domain';
import {
  isActiveSquadMembership,
  isActiveMembership,
  isActiveSquad,
  TeamIconKey,
} from '@poolmaster/shared/domain';
import type { SquadDto, SquadMembershipDto, SquadSummaryDto } from '@poolmaster/shared/dto';
import { takenKeyOf, UniqueKey } from '../../core/unique-key-taken';
import { toSquadDetailsDto, toSquadSummary, toSquadMembershipDto } from '../../mappers/squads.mapper';
import { activeSquadConflictError, SquadNotFoundError, SquadNameTakenError, SquadOperationError } from './errors';
import { chosenSquadName, createUnderDefaultSquadName, editSquadDetails } from './squad-name';
import {
  inactivateLeagueMemberUnit,
  requireCommissionerLeft,
} from '../leagues/member-lifecycle';
import { revokePendingOwnerInvitations, seatOwner } from './owner-membership';
import { squadChangeRefusal } from './squad-change-refusal';
import { squadDetailsOf, type SquadDetailsReads } from './squad-details';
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
  squads: Pick<SquadRepository, 'findById' | 'findWithSeatsById' | 'findAllWithSeatsOfLeague' | 'findAllOfLeague' | 'create' | 'editDetails' | 'activate' | 'inactivateIfOwnerless' | 'holdForDelete' | 'deleteHeld'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findBySquad' | 'findBySquadAndUser' | 'findByLeagueAndUser' | 'create' | 'reactivate' | 'reseat' | 'inactivate'>;
  leagueMemberships: Pick<LeagueMembershipRepository, 'findCommissioners' | 'lockLeague' | 'findByLeagueAndUser' | 'findByLeagueAndUsers' | 'inactivate'>;
  users: Pick<UserRepository, 'findById' | 'findByIds'>;
  standings: Pick<ContestEntryStandingRepository, 'countFinishedPlacesOfSquad'>;
  /** The squad's saved history, a closed year's and a crowned cup's, which keeps it from being deleted (#4017). */
  closedYears: Pick<LeagueChampionshipYearRepository, 'countSavedHistoryOfSquad'>;
  cups: Pick<CupRepository, 'countSavedStandingsOfSquad'>;
  /** The entries a deleted squad takes with it (#3997). */
  contestDeletes: Pick<ContestDeletes, 'lockEnteredBySquad' | 'deleteEntriesOfSquad'>;
  squadOwnerInvitations: Pick<SquadOwnerInvitationRepository, 'revokePendingBySquad'>;
  logger?: FastifyBaseLogger;
}

/** Owns squads: creation, reads, edits and membership. */
export class SquadService {
  private readonly squadRepo: Pick<SquadRepository, 'findById' | 'findWithSeatsById' | 'findAllWithSeatsOfLeague' | 'findAllOfLeague' | 'create' | 'editDetails' | 'activate' | 'inactivateIfOwnerless' | 'holdForDelete' | 'deleteHeld'>;
  private readonly squadMembershipRepo: Pick<SquadMembershipRepository, 'findBySquad' | 'findBySquadAndUser' | 'findByLeagueAndUser' | 'create' | 'reactivate' | 'reseat' | 'inactivate'>;
  private readonly leagueMembershipRepo: Pick<LeagueMembershipRepository, 'findCommissioners' | 'lockLeague' | 'findByLeagueAndUser' | 'inactivate'>;
  private readonly users: Pick<UserRepository, 'findById'>;
  private readonly standings: Pick<ContestEntryStandingRepository, 'countFinishedPlacesOfSquad'>;
  private readonly closedYears: SquadServiceDeps['closedYears'];
  private readonly cups: SquadServiceDeps['cups'];
  private readonly contestDeletes: SquadServiceDeps['contestDeletes'];
  private readonly detailsReads: SquadDetailsReads;
  private readonly ownerInvitationRepo: Pick<SquadOwnerInvitationRepository, 'revokePendingBySquad'>;
  private readonly logger?: FastifyBaseLogger;
  private readonly now: Clock;

  constructor(deps: SquadServiceDeps) {
    this.now = deps.now;
    this.squadRepo = deps.squads;
    this.squadMembershipRepo = deps.squadMemberships;
    this.leagueMembershipRepo = deps.leagueMemberships;
    this.users = deps.users;
    this.standings = deps.standings;
    this.closedYears = deps.closedYears;
    this.cups = deps.cups;
    this.contestDeletes = deps.contestDeletes;
    this.detailsReads = { users: deps.users, leagueMemberships: deps.leagueMemberships };
    this.ownerInvitationRepo = deps.squadOwnerInvitations;
    this.logger = deps.logger;
  }

  /**
   * Every squad of a league, active or not, each with its active owners, for the Teams page and Manage
   * teams.
   * Don't use for: a page about one squad (`getSquad`), or a list to pick a squad from
   * (`listSquadNames`).
   */
  async listSquads(leagueId: string, userId: string): Promise<SquadDto[]> {
    this.logger?.debug({
      action: 'squad.list.enter',
      data: { leagueId, userId },
    }, 'Listing squads');

    const squads = await this.squadRepo.findAllWithSeatsOfLeague(leagueId);
    const result = (await squadDetailsOf(leagueId, squads, this.detailsReads)).map(toSquadDetailsDto);
    this.logger?.info({
      action: 'squad.list.success',
      data: { leagueId, userId, squadCount: result.length },
    }, 'Listed squads');
    return result;
  }

  /**
   * Every squad of a league by id and name, active or not, oldest first: what a team picker offers.
   * Don't use for: a squad's owners, status or icon. Use `listSquads` or `getSquad`.
   */
  async listSquadNames(leagueId: string): Promise<SquadSummaryDto[]> {
    return (await this.squadRepo.findAllOfLeague(leagueId)).map(toSquadSummary);
  }

  /**
   * One squad with its active owners, for that team's page. 404 when it is not in the league.
   * Don't use for: a league's squads together. Use `listSquads`.
   */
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

  /**
   * Gives a league member with no team a new one that they own, under the name they chose or a
   * default built from their own name. All or nothing.
   */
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
    // One unit of work (#2628), the request's: a failed owner write, such as a double submit's
    // second insert, leaves no team behind with no owner holding its name.
    const createSeated = async (): Promise<Squad> => {
      const createNamed = (name: string) => this.squadRepo.create({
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
        squadRepo: this.squadRepo,
        squadMembershipRepo: this.squadMembershipRepo,
      });
      return created;
    };
    const squad = await createSeated().catch((error: unknown) => {
      // The name is taken, by an earlier team or one sent at the same moment, or the member's one
      // team per league is (#2869, #3151).
      const taken = takenKeyOf(error);
      if (taken === UniqueKey.SQUAD_NAME && requestedName) throw new SquadNameTakenError(requestedName, 'name');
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

  /** Changes an active team's name or icon, for one of its owners, a commissioner or a root admin. */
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
    const team = await this.requireLeagueScopedSquad(leagueId, squadId);
    const refusal = squadChangeRefusal(team);
    if (refusal !== null) {
      this.logger?.warn({
        action: 'squad.update.refused',
        data: { leagueId, squadId, userId, refusal },
      }, 'Rejected squad update because the team takes no changes');
      throw new SquadOperationError(`${team.name} is inactive, so its name and icon cannot change.`, refusal);
    }
    await editSquadDetails(this.squadRepo, squadId, { name: chosenSquadName(input.name), iconKey: input.iconKey }, 'name');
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

    // The team, every owner's memberships and its invitations end together, in the request's one
    // unit of work. Sequential: a transaction runs one statement at a time.
    // The owners are read behind the league's row lock, which every co-owner invitation takes
    // too: an owner seated just before is ended with the rest, and one invited just after waits
    // and finds the team inactive (#3024).
    await this.leagueMembershipRepo.lockLeague(leagueId);
    const activeMemberships = await this.squadMembershipRepo.findBySquad(squadId);
    // Ending the team ends every owner's league membership, so it must not take the league's
    // last active commissioner with it (#218).
    await requireCommissionerLeft({
      leagueId,
      leavingUserIds: activeMemberships.map((owner) => owner.userId),
      leagueMemberships: this.leagueMembershipRepo,
      logger: this.logger,
    });
    for (const membership of activeMemberships) {
      await inactivateLeagueMemberUnit({
        leagueId,
        userId: membership.userId,
        membershipRepo: this.leagueMembershipRepo,
        squadRepo: this.squadRepo,
        squadMembershipRepo: this.squadMembershipRepo,
        whenLastOwnerLeaves: 'INACTIVATE_TEAM',
        logger: this.logger,
      });
    }

    // Also a team with no owner left to end: one handed on and not yet accepted.
    await this.squadRepo.inactivateIfOwnerless(squadId);

    await revokePendingOwnerInvitations({
      leagueId,
      squadId,
      ownerInvitationRepo: this.ownerInvitationRepo,
      logger: this.logger,
    });

    const squadDto = await this.getSquadDetails(leagueId, squadId);
    this.logger?.info({
      action: 'squad.inactivate.success',
      data: { leagueId, squadId, userId },
    }, 'Inactivated squad');
    return squadDto;
  }

  /**
   * Takes a co-owner off a team and ends their league membership with it; they can be invited
   * again. Refused for the team's only owner, whose team is inactivated instead.
   */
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
    if (!isActiveSquadMembership(membership)) {
      this.logger?.warn({
        action: 'squad.removeOwner.notFound',
        data: { leagueId, squadId, actorUserId, targetUserId },
      }, 'Cannot remove missing active squad owner');
      throw new SquadNotFoundError(`Active squad membership not found for user ${targetUserId}`);
    }

    const activeMemberships = await this.squadMembershipRepo.findBySquad(squadId);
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
    await requireCommissionerLeft({
      leagueId,
      leavingUserIds: [targetUserId],
      leagueMemberships: this.leagueMembershipRepo,
      logger: this.logger,
    });
    await inactivateLeagueMemberUnit({
      leagueId,
      userId: targetUserId,
      membershipRepo: this.leagueMembershipRepo,
      squadRepo: this.squadRepo,
      squadMembershipRepo: this.squadMembershipRepo,
      whenLastOwnerLeaves: 'INACTIVATE_TEAM',
      logger: this.logger,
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

  /**
   * Permanently deletes a team and its entries, for a root admin. Refused while the team is active,
   * or when it placed in a finished contest or a closed championship year or crowned cup names it,
   * which past standings need. Being inactive says nothing about history: a team goes inactive when
   * its last owner leaves, whatever it played.
   */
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

    // Behind the team's row lock, held until the delete commits: an owner seated since the check
    // above keeps it (#3024).
    if (!(await this.squadRepo.holdForDelete(squadId))) {
      this.logger?.warn({
        action: 'squad.delete.activatedMeanwhile',
        data: { leagueId, squadId, userId },
      }, 'Rejected squad delete because an owner was seated on the team meanwhile');
      throw new SquadOperationError(
        `${squad.name} must already be inactive before it can be permanently deleted.`,
        'SQUAD_DELETE_REQUIRES_INACTIVE',
      );
    }
    // Then its contests' row locks, before any entry is touched, the order a random draw takes them
    // in, so a delete racing a draw waits for it instead of deadlocking (#646).
    await this.contestDeletes.lockEnteredBySquad(squadId);
    // A place in a finished contest is a cup's and a championship year's input (#841): the team
    // that earned it stays, inactive, so no past standing loses a finisher. So does a team any
    // closed year or crowned cup names, one that only entered a contest there included (#4017).
    const finishedPlaces = await this.standings.countFinishedPlacesOfSquad(squadId);
    const savedHistory = await this.closedYears.countSavedHistoryOfSquad(squadId) + await this.cups.countSavedStandingsOfSquad(squadId);
    if (finishedPlaces > 0 || savedHistory > 0) {
      this.logger?.warn({
        action: 'squad.delete.hasResults',
        data: { leagueId, squadId, userId, finishedPlaces, savedHistory },
      }, 'Rejected squad delete because the team has results or saved history');
      throw new SquadOperationError(
        `${squad.name} has finished contests behind it, so it stays in the league's results. It can stay inactive instead.`,
        'SQUAD_DELETE_HAS_RESULTS',
      );
    }
    await this.contestDeletes.deleteEntriesOfSquad(squadId);
    await this.squadRepo.deleteHeld(squadId);

    this.logger?.info({
      action: 'squad.delete.success',
      data: { leagueId, squadId, userId },
    }, 'Deleted inactive squad');
  }

  /** The squad with its owners (#1165), or 404 when it is not this league's. */
  private async getSquadDetails(leagueId: string, squadId: string): Promise<SquadDto> {
    const squad = await this.squadRepo.findWithSeatsById(squadId);
    if (!squad || squad.leagueId !== leagueId) {
      this.logger?.warn({
        action: 'squad.details.notFound',
        data: { leagueId, squadId },
      }, 'Requested squad was not found in league scope');
      throw new SquadNotFoundError(`Squad not found: ${squadId}`);
    }
    const [details] = await squadDetailsOf(leagueId, [squad], this.detailsReads);
    if (details === undefined) throw new Error(`Squad ${squadId} was read and answered no details.`);
    return toSquadDetailsDto(details);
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
    if (!isActiveMembership(membership)) {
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
    if (isActiveSquadMembership(existing)) {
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

