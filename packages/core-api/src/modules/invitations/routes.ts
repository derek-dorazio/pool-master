/**
 * Invitations module — non-league-scoped invitation preview and acceptance.
 *
 * Users accepting an invite only have the code, not the league ID,
 * so this endpoint lives outside the /leagues/:id prefix.
 */

import { systemClock } from '../../core/clock';
import type { FastifyInstance } from 'fastify';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
// Registers the named components these routes $ref (#192). The DTOs live in
// leagues.dto.ts -- DTO ownership does not follow route-module boundaries.
import '@poolmaster/shared/dto/leagues.dto';
// Registers ErrorEnvelope, which this module's error responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
import type { UserRepository } from '@poolmaster/shared/db';
import type { InvitationService } from '../leagues/invitation-service';
import { createInvitationHandlers } from '../leagues/invitation-handler';
import { AccessRole } from '../../plugins/route-access';

export interface InvitationsModuleOptions {
  invitationService: InvitationService;
  users: Pick<UserRepository, 'findById'>;
}

export function invitationsModule(fastify: FastifyInstance, opts: InvitationsModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const handlers = createInvitationHandlers(opts.invitationService, opts.users, systemClock);

  fastify.get('/:inviteCode', {
    // Holding the invite code is the permission: it previews the league an invite joins.
    access: { roles: [AccessRole.INVITE_HOLDER] },
    schema: {
      tags: ['Invitations'],
      summary: 'Preview a league invitation by invite code',
      description:
        'Returns the minimal league identity and invitation state needed to render the public `/invite/<inviteCode>` entry flow before or after authentication.',
      operationId: 'getInvitationPreview',
      response: {
        200: schemaRef('InvitationPreviewResponse'),
        400: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handlers.getInvitationPreview,
  });

  fastify.post('/accept', {
    access: { roles: [AccessRole.SIGNED_IN] },
    schema: {
      tags: ['Invitations'],
      summary: 'Accept a league invitation using an invite code',
      description:
        'Accepts an invitation for the authenticated user and creates or reactivates a MEMBER membership in the target league. An email invitation can be accepted only by the account whose email it was sent to (403 `LEAGUE_INVITATION_EMAIL_MISMATCH`); an invite link can be used by anyone holding it. An inactive league refuses with 409 `LEAGUE_INACTIVE`. Someone already in the league is refused with 409 `LEAGUE_ALREADY_MEMBER`, its `details` a `LeagueMemberRefusalDetails` offering GO_TO_LEAGUE. The joiner may send their team\'s name and icon (`teamName`, `teamIconKey`); the membership, the team and that name and icon are written in one transaction, so a name another team in the league holds (409 `SQUAD_NAME_TAKEN`, its `details` a `SquadNameRefusalDetails` naming the field `teamName`) or a blank one (422 `SQUAD_NAME_REQUIRED`) refuses the whole join and nothing is written. The answer is the membership and the name of the league joined.',
      operationId: 'acceptInvitation',
      body: schemaRef('AcceptInvitationRequest'),
      response: {
        201: schemaRef('AcceptInvitationResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
        422: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handlers.acceptInvitation,
  });
}
