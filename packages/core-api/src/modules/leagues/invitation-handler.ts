/**
 * Invitation route handlers — email invites, invite links, and acceptance.
 */

import type { Clock } from '../../core/clock';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { InvitationService, SendInvitationsResult } from './invitation-service';
import {
  AlreadyLeagueMemberError,
  InvitationInvalidError,
  InvitationNotFoundError,
} from './invitation-service';
import { sendError } from '../../core/error-handler';
import type { UserRepository } from '@poolmaster/shared/db';
import type { AcceptInvitationRequest } from '@poolmaster/shared/dto';
import { SquadNameTakenError, SquadOperationError } from '../squads/errors';
import type { LeagueInvitation } from '@poolmaster/shared/domain';
import {
  mapLeagueInvitationListToDto,
  mapLeagueInvitationToDto,
  mapLeagueMembershipToDto,
} from '../../mappers/leagues-extra.mapper';

/** The league invitation route handlers; each calls `InvitationService`. */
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
    let result: SendInvitationsResult;
    try {
      result = await invitationService.sendEmailInvitations({
        leagueId: request.params.id,
        emails: request.body.emails,
        invitedBy: userId,
        message: request.body.message,
      });
    } catch (err) {
      if (err instanceof InvitationInvalidError) {
        logger.warn({
          action: 'leagueInvitationRoute.sendEmail.invalid',
          data: { leagueId: request.params.id, userId, errorCode: err.code },
        }, 'Rejected send league invitations request');
        return sendError(reply, 400, err.code, err.message);
      }
      throw err;
    }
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
    reply: FastifyReply,
  ) {
    const logger = request.contextLogger;
    const userId = request.authUser?.userId as string;
    logger.debug({
      action: 'leagueInvitationRoute.resend.enter',
      data: { leagueId: request.params.id, invitationId: request.params.invitationId, userId },
    }, 'Handling resend league invitation request');
    try {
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
    } catch (err) {
      if (err instanceof InvitationNotFoundError) {
        logger.warn({
          action: 'leagueInvitationRoute.resend.notFound',
          data: { leagueId: request.params.id, invitationId: request.params.invitationId },
        }, 'Cannot resend missing league invitation');
        return sendError(reply, 404, 'LEAGUE_INVITATION_NOT_FOUND', err.message);
      }
      if (err instanceof InvitationInvalidError) {
        logger.warn({
          action: 'leagueInvitationRoute.resend.invalid',
          data: { leagueId: request.params.id, errorCode: err.code },
        }, 'Rejected league invitation resend');
        return sendError(reply, 409, err.code, err.message);
      }
      throw err;
    }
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
    let invitation: LeagueInvitation;
    try {
      invitation = await invitationService.generateInviteLink({
        leagueId: request.params.id,
        invitedBy: userId,
        expiresInDays: request.body.expiresInDays,
        maxUses: request.body.maxUses,
      });
    } catch (err) {
      if (err instanceof InvitationInvalidError) {
        logger.warn({
          action: 'leagueInvitationRoute.generateLink.invalid',
          data: { leagueId: request.params.id, userId, errorCode: err.code },
        }, 'Rejected generate league invite link request');
        return sendError(reply, 400, err.code, err.message);
      }
      throw err;
    }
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
    reply: FastifyReply,
  ) {
    const logger = request.contextLogger;
    logger.debug({
      action: 'leagueInvitationRoute.revoke.enter',
      data: { leagueId: request.params.id, inviteCodeLength: request.params.code.length },
    }, 'Handling revoke league invite link request');
    try {
      await invitationService.revokeInviteLink(request.params.id, request.params.code);
      logger.info({
        action: 'leagueInvitationRoute.revoke.success',
        data: { leagueId: request.params.id },
      }, 'Revoked league invite link');
      return { success: true };
    } catch (err) {
      if (err instanceof InvitationNotFoundError) {
        logger.warn({
          action: 'leagueInvitationRoute.revoke.notFound',
          data: { leagueId: request.params.id, inviteCodeLength: request.params.code.length },
        }, 'Cannot revoke missing league invitation');
        return sendError(reply, 404, 'LEAGUE_INVITATION_NOT_FOUND', err.message);
      }
      if (err instanceof InvitationInvalidError) {
        logger.warn({
          action: 'leagueInvitationRoute.revoke.notCancellable',
          data: { leagueId: request.params.id, code: err.code },
        }, 'Cannot cancel a settled league invitation');
        return sendError(reply, 409, err.code, err.message);
      }
      throw err;
    }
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
    let joined: Awaited<ReturnType<typeof invitationService.acceptInvitation>>;
    try {
      joined = await invitationService.acceptInvitation(
        request.body.inviteCode,
        userId,
        { name: request.body.teamName, iconKey: request.body.teamIconKey },
      );
      logger.info({
        action: 'leagueInvitationRoute.accept.success',
        data: { userId, leagueId: joined.membership.leagueId },
      }, 'Accepted league invitation');
    } catch (err) {
      if (err instanceof InvitationNotFoundError) {
        logger.warn({
          action: 'leagueInvitationRoute.accept.notFound',
          data: { userId, inviteCodeLength: request.body.inviteCode.length },
        }, 'Cannot accept missing invitation');
        return sendError(reply, 404, 'LEAGUE_INVITATION_NOT_FOUND', err.message);
      }
      if (err instanceof AlreadyLeagueMemberError) {
        logger.warn({
          action: 'leagueInvitationRoute.accept.alreadyMember',
          data: { userId, errorCode: err.code },
        }, 'Rejected league invitation acceptance by a current member');
        return sendError(reply, 400, err.code, err.message, err.details);
      }
      if (err instanceof InvitationInvalidError) {
        logger.warn({
          action: 'leagueInvitationRoute.accept.invalid',
          data: { userId, errorCode: err.code },
        }, 'Rejected league invitation acceptance');
        return sendError(reply, 400, err.code, err.message);
      }
      if (err instanceof SquadNameTakenError) {
        // Another team holds the chosen name: nothing was written, the join included (#3131).
        logger.warn({
          action: 'leagueInvitationRoute.accept.teamRefused',
          data: { userId, errorCode: err.code },
        }, 'Rejected league invitation acceptance for its team choice');
        return sendError(reply, err.statusCode, err.code, err.message, err.details);
      }
      if (err instanceof SquadOperationError && err.code === 'SQUAD_NAME_REQUIRED') {
        // The chosen team name is blank: nothing was written, the join included (#3131). Any other team refusal is not the joiner's choice and goes on to its own answer.
        logger.warn({
          action: 'leagueInvitationRoute.accept.teamRefused',
          data: { userId, errorCode: err.code },
        }, 'Rejected league invitation acceptance for its team choice');
        return sendError(reply, 400, err.code, err.message);
      }
      throw err;
    }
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
    reply: FastifyReply,
  ) {
    const logger = request.contextLogger;
    logger.debug({
      action: 'leagueInvitationRoute.preview.enter',
      data: { inviteCodeLength: request.params.inviteCode.length },
    }, 'Handling invitation preview request');
    try {
      const invitation = await invitationService.getInvitationPreview(request.params.inviteCode);
      logger.info({
        action: 'leagueInvitationRoute.preview.success',
        data: { leagueId: invitation.league.id, status: invitation.status },
      }, 'Loaded invitation preview');
      return { invitation };
    } catch (err) {
      if (err instanceof InvitationNotFoundError) {
        logger.warn({
          action: 'leagueInvitationRoute.preview.notFound',
          data: { inviteCodeLength: request.params.inviteCode.length },
        }, 'Cannot preview missing invitation');
        return sendError(reply, 404, 'LEAGUE_INVITATION_NOT_FOUND', err.message);
      }
      if (err instanceof InvitationInvalidError) {
        logger.warn({
          action: 'leagueInvitationRoute.preview.invalid',
          data: { errorCode: err.code },
        }, 'Rejected invitation preview');
        return sendError(reply, 400, err.code, err.message);
      }
      throw err;
    }
  }
}
