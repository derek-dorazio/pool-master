/**
 * Member management route handlers — role changes and member lifecycle.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ChangeLeagueMemberRoleRequest } from '@poolmaster/shared/dto';
import type { MemberService } from './member-service';
import type { MemberDirectoryService } from './member-directory-service';
import { mapLeagueMembershipToDto } from '../../mappers';
import { sendError } from '../../core/error-handler';
import type { UserRepository } from '@poolmaster/shared/db';

/** The league member route handlers; each calls `MemberService`. */
export function createMemberHandlers(
  memberService: MemberService,
  memberDirectoryService: MemberDirectoryService,
  userRepo: UserRepository,
) {
  return {
    listMembers,
    changeRole,
    removeMember,
    leaveLeague,
  };

  async function listMembers(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = request.contextLogger ?? request.log;
    logger.debug({
      action: 'leagueMemberRoute.list.enter',
      data: { leagueId: request.params.id },
    }, 'Handling list league members request');
    const members = await memberDirectoryService.listMembers(request.params.id);
    logger.info({
      action: 'leagueMemberRoute.list.success',
      data: { leagueId: request.params.id, memberCount: members.length },
    }, 'Listed league members');
    return reply.send({ members });
  }

  async function changeRole(
    request: FastifyRequest<{
      Params: { id: string; uid: string };
      Body: ChangeLeagueMemberRoleRequest;
    }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = request.contextLogger ?? request.log;
    logger.debug({
      action: 'leagueMemberRoute.changeRole.enter',
      data: { leagueId: request.params.id, targetUserId: request.params.uid, newRole: request.body.role },
    }, 'Handling change league member role request');
    const membership = await memberService.changeRole({
      leagueId: request.params.id,
      targetUserId: request.params.uid,
      newRole: request.body.role,
    });
    logger.info({
      action: 'leagueMemberRoute.changeRole.success',
      data: { leagueId: request.params.id, targetUserId: request.params.uid, newRole: request.body.role },
    }, 'Changed league member role');
    // The edge embeds the member (#202 step 3.4), so the changed membership is returned
    // with the user it belongs to rather than with three of their columns flattened on.
    const member = await userRepo.findById(membership.userId);
    if (!member) {
      return sendError(reply, 404, 'USER_NOT_FOUND', `User not found: ${membership.userId}`);
    }
    return reply.send({ membership: mapLeagueMembershipToDto(membership, member) });
  }

  async function removeMember(
    request: FastifyRequest<{ Params: { id: string; uid: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = request.contextLogger ?? request.log;
    logger.debug({
      action: 'leagueMemberRoute.remove.enter',
      data: { leagueId: request.params.id, targetUserId: request.params.uid },
    }, 'Handling remove league member request');
    await memberService.removeMember(request.params.id, request.params.uid);
    logger.info({
      action: 'leagueMemberRoute.remove.success',
      data: { leagueId: request.params.id, targetUserId: request.params.uid },
    }, 'Removed league member');
    return reply.send({ success: true });
  }

  async function leaveLeague(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = request.contextLogger ?? request.log;
    logger.debug({
      action: 'leagueMemberRoute.leave.enter',
      data: { leagueId: request.params.id, userId: request.authUser?.userId ?? null },
    }, 'Handling leave league request');
    const userId = request.authUser?.userId;
    if (!userId) {
      logger.warn({
        action: 'leagueMemberRoute.leave.unauthenticated',
      }, 'Rejected leave league request without authenticated session');
      return sendError(reply, 401, 'AUTH_SESSION_REQUIRED', 'Authenticated session required');
    }

    await memberService.removeMember(request.params.id, userId);
    logger.info({
      action: 'leagueMemberRoute.leave.success',
      data: { leagueId: request.params.id, userId },
    }, 'Left league');
    return reply.send({ success: true });
  }
}
