import type { FastifyInstance } from 'fastify';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto/squads.dto';
import '@poolmaster/shared/dto/team-owner-invitations.dto';
// Registers ErrorEnvelope and SuccessResponse, which this module's routes $ref (#192).
import '@poolmaster/shared/dto';
import type { LeagueRepository, SquadMembershipRepository, SquadOwnerInvitationRepository, SquadRepository } from '@poolmaster/shared/db';
import { createSquadHandlers } from './handler';
import { createSquadOwnerInvitationHandlers } from './owner-invitation-handler';
import type { SquadOwnerInvitationService } from './owner-invitation-service';
import type { SquadService } from './service';
import {
  callersSquadInLeague,
  invitationSquadInPath,
  leagueFromPath,
  leagueScope,
  requireWritableLeague,
  squadInPath,
  type LeagueScopedModuleOptions,
} from '../leagues/permissions';
import { AccessRole, RequestLimitProfile, type RouteAccess } from '../../plugins/route-access';

export interface SquadsModuleOptions extends LeagueScopedModuleOptions {
  squadService: SquadService;
  squadOwnerInvitationService: SquadOwnerInvitationService;
  /** The league, squad and invitation a route's path names, for its access scope and the inactive-league refusal. */
  leagues: Pick<LeagueRepository, 'findById'>;
  squads: Pick<SquadRepository, 'findById'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findBySquadAndUser' | 'findByLeagueAndUser'>;
  squadOwnerInvitations: Pick<SquadOwnerInvitationRepository, 'findById'>;
}

export function squadsModule(fastify: FastifyInstance, opts: SquadsModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const {
    squads: squadRepo,
    squadMemberships: squadMembershipRepo,
    squadOwnerInvitations: squadOwnerInvitationRepo,
    leagueMemberships: leagueMembershipRepo,
    leagues: leagueRepo,
  } = opts;
  const handler = createSquadHandlers(opts.squadService);
  const ownerInvitationHandler = createSquadOwnerInvitationHandlers(opts.squadOwnerInvitationService);

  // #292 — every route here declares its access (rules/service-rules.md §3 *Route Authorization*).
  // Reading the league's squads needs league membership; acting for a squad needs to own it, or
  // to be its league's commissioner (access rule A7). The team scopes alone decide A7 and hand the
  // handler the resolved actor (#2410); the services keep only business rules.
  const leagueMember: { readonly access: RouteAccess } = { access: { roles: [AccessRole.LEAGUE_MEMBER], scope: leagueScope(leagueMembershipRepo, leagueFromPath) } };
  const squadMember: { readonly access: RouteAccess } = {
    access: { roles: [AccessRole.SQUAD_ACTOR], scope: squadInPath(squadRepo, squadMembershipRepo, leagueMembershipRepo) },
  };
  // Sends an email to the address its caller names.
  const squadMemberInviting: { readonly access: RouteAccess } = { access: { ...squadMember.access, limit: RequestLimitProfile.MAIL_TRIGGER } };
  const commissioner: { readonly access: RouteAccess } = { access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(leagueMembershipRepo, leagueFromPath) } };
  // Making or changing a team is refused in an inactive league (#2692).
  const writableLeague = requireWritableLeague(leagueRepo, leagueFromPath);
  const writingLeagueMember = { ...leagueMember, preHandler: writableLeague };
  const writingSquadMember = { ...squadMember, preHandler: writableLeague };
  const squadActorInLeague: { readonly access: RouteAccess } = {
    access: { roles: [AccessRole.SQUAD_ACTOR], scope: callersSquadInLeague(squadMembershipRepo, leagueMembershipRepo) },
  };
  const managerOfInvitationSquad: { readonly access: RouteAccess } = {
    access: { roles: [AccessRole.SQUAD_ACTOR], scope: invitationSquadInPath(squadOwnerInvitationRepo, squadMembershipRepo, leagueMembershipRepo) },
  };

  fastify.get('/', {
    ...leagueMember,
    schema: {
      tags: ['Squads'],
      summary: 'List squads in a league',
      description:
        'Returns every squad in the league, active and inactive, each with its active owners: the Teams page and Manage teams. Whether a squad has a commissioner is worked out from the owners already on its row, so it loads nothing more. A page about one squad reads getLeagueSquad instead. Don\'t use for: one squad\'s page (getLeagueSquad), or a list to pick a squad from (listLeagueSquadNames).',
      operationId: 'listLeagueSquads',
      response: {
        200: schemaRef('SquadListResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handler.listSquads,
  });

  fastify.get('/names', {
    ...leagueMember,
    schema: {
      tags: ['Squads'],
      summary: 'List a league\'s squads by name',
      description:
        'Returns the id and name of every squad in the league, active and inactive, oldest first: what a team picker offers, as on the team history pages. An inactive squad keeps its history, so it is listed. Don\'t use for: a squad\'s owners, status or icon (listLeagueSquads for the Teams page, getLeagueSquad for one squad).',
      operationId: 'listLeagueSquadNames',
      response: {
        200: schemaRef('SquadNameListResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handler.listSquadNames,
  });

  fastify.post('/', {
    ...writingLeagueMember,
    schema: {
      tags: ['Squads'],
      summary: 'Create a squad in a league',
      description:
        'Creates a squad in the target league for commissioner or member-managed squad participation. 409 SQUAD_NAME_TAKEN when another team in the league holds the name, its `details` a `SquadNameRefusalDetails` naming the field `name`.',
      operationId: 'createLeagueSquad',
      body: schemaRef('CreateSquadRequest'),
      response: {
        201: schemaRef('SquadResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handler.createSquad,
  });

  fastify.get('/:squadId', {
    ...leagueMember,
    schema: {
      tags: ['Squads'],
      summary: 'Get squad details',
      description:
        'Returns one squad with its active owners, each with its user. A team page reads this rather than the whole team list. Don\'t use for: the Teams page or Manage teams (listLeagueSquads).',
      operationId: 'getLeagueSquad',
      response: {
        200: schemaRef('SquadResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handler.getSquad,
  });

  fastify.patch('/:squadId', {
    ...writingSquadMember,
    schema: {
      tags: ['Squads'],
      summary: 'Update squad details',
      description:
        'Updates mutable squad fields such as naming and presentation detail for an active squad owner, league commissioner, or root admin. 409 SQUAD_NAME_TAKEN when another team in the league holds the name, its `details` a `SquadNameRefusalDetails` naming the field `name`. 409 SQUAD_INACTIVE for an inactive team, which its `changeRefusal` says first. 409 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE for an inactive league.',
      operationId: 'updateLeagueSquad',
      body: schemaRef('UpdateSquadRequest'),
      response: {
        200: schemaRef('SquadResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
        422: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handler.updateSquad,
  });

  fastify.post('/:squadId/inactivate', {
    ...commissioner,
    preHandler: writableLeague,
    schema: {
      tags: ['Squads'],
      summary: 'Inactivate a squad',
      description:
        'Inactivates the target squad, preserves its history, removes its active owners from the league, and revokes its pending co-owner invitations so an old invite cannot revive it. Refused with LEAGUE_LAST_COMMISSIONER_REQUIRED when the squad\'s owners are every active commissioner the league has. It does NOT touch their user accounts — they can still sign in, and a commissioner can invite them back, which restores their original squad (#218). 409 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE for an inactive league.\n\n**League commissioners and root admins only (#219).** Squad owners may invite and remove co-owners on their own squad, but ending a squad also ends its owners\' league memberships, so it is league administration rather than squad management.',
      operationId: 'inactivateLeagueSquad',
      response: {
        200: schemaRef('SquadResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handler.inactivateSquad,
  });

  fastify.delete('/:squadId', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    noScreen: { decision: '#4268', why: 'No screen deletes a team for good; a root admin clears one out of a test site by calling the API.' },
    schema: {
      tags: ['Squads'],
      summary: 'Permanently delete an inactive squad',
      description:
        'Permanently deletes an inactive squad and cascades related squad-owned data. Root admins only. Refused with 409 SQUAD_DELETE_REQUIRES_INACTIVE for an active squad, and with 409 SQUAD_DELETE_HAS_RESULTS for a squad with a place in a finished contest, or named by a closed championship year or a crowned cup, whose results they keep. A squad that only entered a contest of a closed year counts.',
      operationId: 'deleteLeagueSquad',
      response: {
        200: schemaRef('SuccessResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handler.deleteSquad,
  });

  fastify.delete('/:squadId/members/:userId', {
    ...writingSquadMember,
    schema: {
      tags: ['Squads'],
      summary: 'Remove a squad owner',
      description:
        'Removes the owner relationship between the target user and squad. The backend blocks removal of the final active owner and requires squad inactivation instead. 409 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE for an inactive league.',
      operationId: 'removeSquadOwner',
      response: {
        200: schemaRef('SquadMembershipResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handler.removeOwner,
  });

  fastify.get('/owner-invitations', {
    ...squadActorInLeague,
    schema: {
      tags: ['Squads'],
      summary: 'List co-owner invitations for a league',
      description:
        'Returns pending and historical co-owner invitations: every team\'s to a league commissioner or root admin, and an active squad owner their own team\'s. 403 `SQUAD_OWNER_REQUIRED` for a league member who owns no active squad. `sendRefusal` says beforehand why no more invitation emails can be sent today.',
      operationId: 'listSquadOwnerInvitations',
      response: {
        200: schemaRef('TeamOwnerInvitationListResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    handler: ownerInvitationHandler.listOwnerInvitations,
  });

  fastify.post('/:squadId/owner-invitations', {
    ...squadMemberInviting,
    schema: {
      tags: ['Squads'],
      summary: 'Invite a co-owner by email',
      description:
        'Invites an email address to co-own a squad and emails it the link to accept. The invitation is PENDING until it is accepted, whether or not the address has an account. A current league member\'s address is refused with 409 `SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT`. An inactive league refuses with 409 `LEAGUE_INACTIVE`. 409 `LEAGUE_INVITATION_DAILY_LIMIT_REACHED` (details: InvitationDailyLimitDetails) when it would take the league past the invitation emails it may send in a US Eastern day, league and co-owner invitations together. Active squad owners, league commissioners, and root admins may start this flow.',
      operationId: 'createSquadOwnerInvitation',
      body: schemaRef('CreateSquadOwnerInvitationRequest'),
      response: {
        201: schemaRef('TeamOwnerInvitationResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    handler: ownerInvitationHandler.inviteOwner,
  });

  fastify.post('/:squadId/owners/:userId/replace', {
    ...squadMemberInviting,
    schema: {
      tags: ['Squads'],
      summary: 'Replace an active squad owner',
      description:
        'Guided replacement flow that removes the selected current owner (ending their squad and league membership, as removing an owner does) and invites the replacement\'s email address as `createSquadOwnerInvitation` does: PENDING until accepted through the emailed link. Refused when the owner being replaced is the league\'s last active commissioner, and in an inactive league (409 `LEAGUE_INACTIVE`). 409 `LEAGUE_INVITATION_DAILY_LIMIT_REACHED` (details: InvitationDailyLimitDetails) when it would take the league past the invitation emails it may send in a US Eastern day, league and co-owner invitations together; the owner then keeps their seat. A squad owner may replace a co-owner; a league commissioner or root admin may also replace a squad\'s only owner, and the squad stays active for the replacement.',
      operationId: 'replaceSquadOwner',
      body: schemaRef('ReplaceSquadOwnerRequest'),
      response: {
        201: schemaRef('TeamOwnerInvitationResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    handler: ownerInvitationHandler.replaceOwner,
  });

  fastify.delete('/owner-invitations/:invitationId', {
    ...managerOfInvitationSquad,
    schema: {
      tags: ['Squads'],
      summary: 'Revoke a pending co-owner invitation',
      description:
        'Revokes a pending co-owner invitation so it can no longer be accepted. A league commissioner or root admin may revoke any of the league\'s; an active squad owner only their own team\'s (403 `SQUAD_OWNER_SCOPE_FORBIDDEN` for another team\'s, 404 `SQUAD_OWNER_INVITATION_NOT_FOUND` for one not in the league).',
      operationId: 'revokeSquadOwnerInvitation',
      response: {
        200: schemaRef('TeamOwnerInvitationResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    handler: ownerInvitationHandler.revokeOwnerInvitation,
  });
}
