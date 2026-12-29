/**
 * MemberService — role management and member lifecycle operations.
 */

import type { FastifyBaseLogger } from 'fastify';
import type {
  LeagueMembershipRepository,
  SquadMembershipRepository,
  SquadOwnerInvitationRepository,
  SquadRepository,
} from '@poolmaster/shared/db';
import type { LeagueMembership, LeagueRole as LeagueRoleType } from '@poolmaster/shared/domain';
import { isActiveMembership, LeagueRole } from '@poolmaster/shared/domain';
import {
  inactivateLeagueMemberUnit,
  requireCommissionerLeft,
} from './member-lifecycle';
import { revokePendingOwnerInvitations } from '../squads/owner-membership';
import { takesRoleChange } from './league-manager';
import type { ApiErrorCode } from '@poolmaster/contract';

export interface ChangeRoleInput {
  leagueId: string;
  targetUserId: string;
  newRole: LeagueRoleType;
}

export interface MemberServiceDeps {
  leagueMemberships: Pick<LeagueMembershipRepository, 'findCommissioners' | 'lockLeague' | 'findByLeagueAndUser' | 'changeRole' | 'inactivate'>;
  /** Removing a member ends their seat, and their team and its invitations when they were its last owner. */
  squads: Pick<SquadRepository, 'inactivateIfOwnerless'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findByLeagueAndUser' | 'inactivate'>;
  squadOwnerInvitations: Pick<SquadOwnerInvitationRepository, 'revokePendingBySquad'>;
  logger?: FastifyBaseLogger;
}

/** Owns league membership: roles and a member's lifecycle. */
export class MemberService {
  private readonly membershipRepo: Pick<LeagueMembershipRepository, 'findCommissioners' | 'lockLeague' | 'findByLeagueAndUser' | 'changeRole' | 'inactivate'>;
  private readonly squadRepo: Pick<SquadRepository, 'inactivateIfOwnerless'>;
  private readonly squadMembershipRepo: Pick<SquadMembershipRepository, 'findByLeagueAndUser' | 'inactivate'>;
  private readonly ownerInvitationRepo: Pick<SquadOwnerInvitationRepository, 'revokePendingBySquad'>;
  private readonly logger?: FastifyBaseLogger;

  constructor(deps: MemberServiceDeps) {
    this.membershipRepo = deps.leagueMemberships;
    this.squadRepo = deps.squads;
    this.squadMembershipRepo = deps.squadMemberships;
    this.ownerInvitationRepo = deps.squadOwnerInvitations;
    this.logger = deps.logger;
  }

  /** Changes a member's role. */
  async changeRole(input: ChangeRoleInput): Promise<LeagueMembership> {
    this.logger?.debug({
      action: 'leagueMember.changeRole.enter',
      data: {
        leagueId: input.leagueId,
        targetUserId: input.targetUserId,
        newRole: input.newRole,
      },
    }, 'Changing league member role');
    const membership = await this.membershipRepo.findByLeagueAndUser(
      input.leagueId,
      input.targetUserId,
    );
    if (!membership) {
      this.logger?.warn({
        action: 'leagueMember.changeRole.notFound',
        data: {
          leagueId: input.leagueId,
          targetUserId: input.targetUserId,
        },
      }, 'Cannot change role for missing league member');
      throw new MemberNotFoundError(input.targetUserId, input.leagueId);
    }
    // The seat's own flags decide (#3134): the screen offers only what this write takes.
    if (!takesRoleChange(membership, input.newRole)) {
      const inactive = !isActiveMembership(membership);
      this.logger?.warn({
        action: inactive ? 'leagueMember.changeRole.inactive' : 'leagueMember.changeRole.unchanged',
        data: {
          leagueId: input.leagueId,
          targetUserId: input.targetUserId,
          status: membership.status,
          role: membership.role,
          newRole: input.newRole,
        },
      }, inactive ? 'Cannot change role for inactive league member' : 'League member already has that role');
      throw inactive
        ? new MemberOperationError('Cannot change the role of an inactive league member', 'LEAGUE_MEMBER_INACTIVE')
        : new MemberOperationError('The member already has that role', 'LEAGUE_MEMBER_ROLE_UNCHANGED');
    }
    // Read before the lock, which is safe: a stale read can only add a check the lock then
    // settles, and a promotion never needs one.
    const demotesCommissioner = membership.role === LeagueRole.COMMISSIONER && input.newRole !== LeagueRole.COMMISSIONER;
    if (demotesCommissioner) {
      await requireCommissionerLeft({
        leagueId: input.leagueId,
        leavingUserIds: [membership.userId],
        leagueMemberships: this.membershipRepo,
        logger: this.logger,
      });
    }
    // Only while still ACTIVE, behind the league's membership lock (#3503): a leave or removal
    // that won since the read above ends the membership first, and the role is not written.
    const updatedMembership = await this.membershipRepo.changeRole(membership, input.newRole);
    if (!updatedMembership) {
      this.logger?.warn({
        action: 'leagueMember.changeRole.inactive',
        data: { leagueId: input.leagueId, targetUserId: input.targetUserId, newRole: input.newRole, reason: 'inactivated_meanwhile' },
      }, 'Cannot change role for a league member who left meanwhile');
      throw new MemberOperationError('Cannot change the role of an inactive league member', 'LEAGUE_MEMBER_INACTIVE');
    }
    this.logger?.info({
      action: 'leagueMember.changeRole.success',
      data: {
        leagueId: input.leagueId,
        targetUserId: input.targetUserId,
        newRole: input.newRole,
      },
    }, 'Changed league member role');
    return updatedMembership;
  }

  /** Removes a member from the league by inactivating the membership. */
  async removeMember(leagueId: string, userId: string): Promise<void> {
    this.logger?.debug({
      action: 'leagueMember.remove.enter',
      data: { leagueId, userId },
    }, 'Removing league member');
    const membership = await this.membershipRepo.findByLeagueAndUser(leagueId, userId);
    if (!membership) {
      this.logger?.warn({
        action: 'leagueMember.remove.notFound',
        data: { leagueId, userId },
      }, 'Cannot remove missing league member');
      throw new MemberNotFoundError(userId, leagueId);
    }
    if (!isActiveMembership(membership)) {
      this.logger?.warn({
        action: 'leagueMember.remove.alreadyInactive',
        data: { leagueId, userId, status: membership.status },
      }, 'Cannot remove inactive league member');
      throw new MemberOperationError('Member is already inactive', 'LEAGUE_MEMBER_ALREADY_INACTIVE');
    }
    // The membership, the seat, the team and its invitations end together, in the request's one unit of work.
    if (membership.role === LeagueRole.COMMISSIONER) {
      await requireCommissionerLeft({
        leagueId,
        leavingUserIds: [membership.userId],
        leagueMemberships: this.membershipRepo,
        logger: this.logger,
      });
    }
    const { inactivatedSquadId } = await inactivateLeagueMemberUnit({
      leagueId,
      userId,
      membershipRepo: this.membershipRepo,
      squadRepo: this.squadRepo,
      squadMembershipRepo: this.squadMembershipRepo,
      whenLastOwnerLeaves: 'INACTIVATE_TEAM',
      logger: this.logger,
    });
    if (inactivatedSquadId) {
      await revokePendingOwnerInvitations({
        leagueId,
        squadId: inactivatedSquadId,
        ownerInvitationRepo: this.ownerInvitationRepo,
        logger: this.logger,
      });
    }
    this.logger?.info({
      action: 'leagueMember.remove.success',
      data: { leagueId, userId },
    }, 'Removed league member');
  }
}

class MemberNotFoundError extends Error {
  readonly code: ApiErrorCode = 'LEAGUE_MEMBER_NOT_FOUND';
  readonly statusCode = 404;

  constructor(userId: string, leagueId: string) {
    super(`Member ${userId} not found in league ${leagueId}`);
    this.name = 'MemberNotFoundError';
  }
}

class MemberOperationError extends Error {
  code: ApiErrorCode;
  readonly statusCode = 400;

  constructor(reason: string, code: ApiErrorCode) {
    super(reason);
    this.name = 'MemberOperationError';
    this.code = code;
  }
}
