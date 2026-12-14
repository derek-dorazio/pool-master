/**
 * Invitations module — non-league-scoped invitation preview and acceptance.
 *
 * Users accepting an invite only have the code, not the league ID,
 * so this endpoint lives outside the /leagues/:id prefix.
 */

import { leagueMembershipCache } from '../../core/wiring';
import { systemClock } from '../../core/clock';
import type { FastifyInstance } from 'fastify';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
// Registers the named components these routes $ref (#192). The DTOs live in
// leagues.dto.ts -- DTO ownership does not follow route-module boundaries.
import '@poolmaster/shared/dto/leagues.dto';
// Registers ErrorEnvelope, which this module's error responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
import {
  PrismaContestRepository,
  PrismaInvitationEmailTransaction,
  PrismaLeagueRepository,
  PrismaLeagueMembershipRepository,
  PrismaLeagueInvitationRepository,
  PrismaUserRepository,
  PrismaLeagueJoinTransaction,
  PrismaSquadMembershipRepository,
} from '../../adapters';
import { InvitationService } from '../leagues/invitation-service';
import { createInvitationHandlers } from '../leagues/invitation-handler';
import { getAppPrisma } from '../../core/prisma-context';
import { readApplicationBaseUrl, type MailModuleOptions } from '../email';
import type { MemberJoinedModuleOptions } from '../notifications/member-joined-notices';
import { AccessRole } from '../../plugins/route-access';

export function invitationsModule(fastify: FastifyInstance, opts: MailModuleOptions & MemberJoinedModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const prisma = getAppPrisma(fastify);
  const userRepo = new PrismaUserRepository(prisma);
  const leagueRepo = new PrismaLeagueRepository(prisma);
  const membershipRepo = new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache);
  const invitationRepo = new PrismaLeagueInvitationRepository(prisma);
  const email = opts.email;
  const appBaseUrl = readApplicationBaseUrl(process.env);

  const invitationService = new InvitationService({ now: systemClock,
    invitations: invitationRepo,
    memberships: membershipRepo,
    leagues: leagueRepo,
    joins: new PrismaLeagueJoinTransaction(prisma, leagueMembershipCache),
    users: userRepo,
    contests: new PrismaContestRepository(prisma),
    memberJoined: opts.memberJoined,
    squadMemberships: new PrismaSquadMembershipRepository(prisma),
    logger: fastify.log,
    email,
    invitationEmails: new PrismaInvitationEmailTransaction(prisma),
    appBaseUrl,
  });
  const handlers = createInvitationHandlers(invitationService, userRepo, systemClock);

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
        'Accepts an invitation for the authenticated user and creates or reactivates a MEMBER membership in the target league. An email invitation can be accepted only by the account whose email it was sent to (400 `LEAGUE_INVITATION_EMAIL_MISMATCH`); an invite link can be used by anyone holding it. An inactive league refuses with 400 `LEAGUE_INACTIVE`. The joiner may send their team\'s name and icon (`teamName`, `teamIconKey`); the membership, the team and that name and icon are written in one transaction, so a name another team in the league holds (400 `SQUAD_NAME_TAKEN`) or a blank one (400 `SQUAD_NAME_REQUIRED`) refuses the whole join and nothing is written.',
      operationId: 'acceptInvitation',
      body: schemaRef('AcceptInvitationRequest'),
      response: {
        201: schemaRef('LeagueMembershipResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handlers.acceptInvitation,
  });
}
