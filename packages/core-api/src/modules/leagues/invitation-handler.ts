/**
 * Invitation route handlers — email invites, invite links, and acceptance.
 */

import type { Clock } from '../../core/clock';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { InvitationService } from './invitation-service';
import { sendError } from '../../core/error-handler';
import type { UserRepository } from '@poolmaster/shared/db';
import type { AcceptInvitationRequest } from '@poolmaster/shared/dto';
import {
  mapLeagueInvitationListToDto,
  mapLeagueInvitationToDto,
  mapLeagueMembershipToDto,
} from '../../mappers/leagues-extra.mapper';

/**
 * The league invitation route handlers; each calls `InvitationService`. A refusal it throws
 * (`CodedError`) is not caught here: the app's error handler answers and logs it.
 */
export function createInvitationHandlers(
  invitationService: InvitationService,
  userRepo: Pick<UserRepository, 'findById'>,
  now: Clock,
) {
  return {
    getInvitationPreview,
    listInvitations,
    resendInvitation,
    sendInvitations,
    generateInviteLink,
    revokeInviteLink,
    acceptInvitation,
  };

  async function sendInvitations(
    request: FastifyRequest<{
      Params: { id: string };
      Body: { emails: string[]; message?: string };
    }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = request.contextLogger;
    logger.debug({
      action: 'leagueInvitationRoute.sendEmail.enter',
      data: {
        leagueId: request.params.id,
        userId: request.authUser?.userId ?? null,
        emailCount: request.body.emails.length,
        hasMessage: Boolean(request.body.message?.trim()),
      },
    }, 'Handling send league invitations request');
    const userId = request.authUser?.userId as string;
    const result = await invitationService.sendEmailInvitations({
      leagueId: request.params.id,
      emails: request.body.emails,
      invitedBy: userId,
      message: request.body.message,
    });
    logger.info({
      action: 'leagueInvitationRoute.sendEmail.success',
      data: {
        leagueId: request.params.id,
        userId,
        sentCount: result.sent.length,
        skippedDuplicateCount: result.skippedDuplicates.length,
        skippedMemberCount: result.skippedMembers.length,
      },
    }, 'Sent league invitations');
    const at = now();
    return reply.status(201).send({
      sent: result.sent.map(({ invitation, emailState }) => mapLeagueInvitationToDto(invitation, emailState, at)),
      skippedMembers: result.skippedMembers,
      skippedDuplicates: result.skippedDuplicates,
    });
  }

  async function listInvitations(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = request.contextLogger;
    logger.debug({
      action: 'leagueInvitationRoute.list.enter',
      data: { leagueId: request.params.id, userId: request.authUser?.userId ?? null },
    }, 'Handling list league invitations request');
    const outstanding = await invitationService.listOutstandingInvitations(request.params.id);
    logger.info({
      action: 'leagueInvitationRoute.list.success',
      data: { leagueId: request.params.id, invitationCount: outstanding.invitations.length },
    }, 'Listed league invitations');
    return reply.send(mapLeagueInvitationListToDto(outstanding));
  }

  async function resendInvitation(
    request: FastifyRequest<{ Params: { id: string; invitationId: string } }>,
  ) {
    const logger = request.contextLogger;
    const userId = request.authUser?.userId as string;
    logger.debug({
      action: 'leagueInvitationRoute.resend.enter',
      data: { leagueId: request.params.id, invitationId: request.params.invitationId, userId },
    }, 'Handling resend league invitation request');
    const { invitation, emailState } = await invitationService.resendEmailInvitation(
      request.params.id,
      request.params.invitationId,
      userId,
    );
    logger.info({
      action: 'leagueInvitationRoute.resend.success',
      data: { leagueId: request.params.id, invitationId: invitation.id },
    }, 'Resent league invitation');
    return { invitation: mapLeagueInvitationToDto(invitation, emailState, now()) };
  }

  async function generateInviteLink(
    request: FastifyRequest<{
      Params: { id: string };
      Body: { expiresInDays?: number; maxUses?: number };
    }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = request.contextLogger;
    logger.debug({
      action: 'leagueInvitationRoute.generateLink.enter',
      data: {
        leagueId: request.params.id,
        userId: request.authUser?.userId ?? null,
        expiresInDays: request.body.expiresInDays ?? null,
        maxUses: request.body.maxUses ?? 0,
      },
    }, 'Handling generate league invite link request');
    const userId = request.authUser?.userId as string;
    const invitation = await invitationService.generateInviteLink({
      leagueId: request.params.id,
      invitedBy: userId,
      expiresInDays: request.body.expiresInDays,
      maxUses: request.body.maxUses,
    });
    logger.info({
      action: 'leagueInvitationRoute.generateLink.success',
      data: {
        leagueId: request.params.id,
        invitationId: invitation.id,
        maxUses: invitation.maxUses,
      },
    }, 'Generated league invite link');
    return reply.status(201).send({ invitation: mapLeagueInvitationToDto(invitation, null, now()) });
  }

  async function revokeInviteLink(
    request: FastifyRequest<{ Params: { id: string; code: string } }>,
  ) {
    const logger = request.contextLogger;
    logger.debug({
      action: 'leagueInvitationRoute.revoke.enter',
      data: { leagueId: request.params.id, inviteCodeLength: request.params.code.length },
    }, 'Handling revoke league invite link request');
    await invitationService.revokeInviteLink(request.params.id, request.params.code);
    logger.info({
      action: 'leagueInvitationRoute.revoke.success',
      data: { leagueId: request.params.id },
    }, 'Revoked league invite link');
    return { success: true };
  }

  async function acceptInvitation(
    request: FastifyRequest<{ Body: AcceptInvitationRequest }>,
    reply: FastifyReply,
  ) {
    const logger = request.contextLogger;
    logger.debug({
      action: 'leagueInvitationRoute.accept.enter',
      data: { userId: request.authUser?.userId ?? null, inviteCodeLength: request.body.inviteCode.length },
    }, 'Handling accept invitation request');
    const userId = request.authUser?.userId;
    if (!userId) {
      logger.warn({
        action: 'leagueInvitationRoute.accept.unauthenticated',
      }, 'Rejected accept invitation request without authenticated session');
      return sendError(reply, 401, 'AUTH_SESSION_REQUIRED', 'Authenticated session required');
    }
    const joined = await invitationService.acceptInvitation(
      request.body.inviteCode,
      userId,
      { name: request.body.teamName, iconKey: request.body.teamIconKey },
    );
    logger.info({
      action: 'leagueInvitationRoute.accept.success',
      data: { userId, leagueId: joined.membership.leagueId },
    }, 'Accepted league invitation');
    // #202 step 3.4 — mapped, not sent raw. This used to `send({ membership })` with the
    // domain object and let the serializer decide what came out, which is the
    // "contract enforced only at runtime" pattern: the response was a
    // registered component with nothing type-checked against it.
    const member = await userRepo.findById(userId);
    if (!member) {
      return sendError(reply, 404, 'USER_NOT_FOUND', `User not found: ${userId}`);
    }
    reply.code(201);
    return { membership: mapLeagueMembershipToDto(joined.membership, member), league: { name: joined.league.name } };
  }

  async function getInvitationPreview(
    request: FastifyRequest<{ Params: { inviteCode: string } }>,
  ) {
    const logger = request.contextLogger;
    logger.debug({
      action: 'leagueInvitationRoute.preview.enter',
      data: { inviteCodeLength: request.params.inviteCode.length },
    }, 'Handling invitation preview request');
    const invitation = await invitationService.getInvitationPreview(request.params.inviteCode);
    logger.info({
      action: 'leagueInvitationRoute.preview.success',
      data: { leagueId: invitation.league.id, status: invitation.status },
    }, 'Loaded invitation preview');
    return { invitation };
  }
}
