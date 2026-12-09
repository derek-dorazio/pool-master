/**
 * League-scoped authorization gates: the `preHandler`s that decide who may reach a route inside a
 * league. The model is `rules/service-rules.md` §3 *Route Authorization*:
 *
 * - `requireMemberOfLeague(membershipRepo, leagueOf)` — read-only access within a league. The
 *   resolver says where the league comes from: `leagueFromPath` (`:id`),
 *   `existingLeagueFromPath(leagueRepo)` (`:id`, 404 for a missing league) or
 *   `leagueOfContest(contestRepo)` (`:contestId`). One rule, one name (#292).
 * - `requireCommissioner` / `requireCommissionerForContest` — league administration.
 * - `requireMemberOfSquad` — anything done on a squad's behalf (#292); with
 *   `requireSquadActorInLeague` and `requireManagerOfInvitationSquad` they decide access rule A7
 *   for every team route and hand the handler the resolved actor (`requireSquadActor`, #2410).
 * - `requireOwnSquad(…, leagueOf)` — acting for the caller's own squad in the resolved league,
 *   where the path names no squad (#458).
 *
 * Root admins bypass all of them (access rule A10). Membership is read per request, never from
 * the access token (access rule A12). The commissioner gates name the role their routes require,
 * so a job the request queues records COMMISSIONER and the person, whoever passes, a root admin
 * included (#1861).
 *
 * Every rejection **awaits** `sendError`. An async hook that sends without awaiting resolves
 * before the response has finished (the etag `onSend` hook makes it finish later), `reply.sent`
 * is still false, and Fastify runs the handler as well: the caller gets the 403 and the write
 * lands anyway. That is how `requireCommissionerForContest` behaved until #193.
 */

import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { isLeagueReadOnly, LEAGUE_READ_ONLY } from './league-read-only';
import type {
  ContestRepository,
  LeagueMembershipRepository,
  LeagueRepository,
  SquadMembershipRepository,
  SquadOwnerInvitationRepository,
  SquadRepository,
} from '@poolmaster/shared/db';
import {
  JobTrigger,
  LeagueMembershipStatus,
  LeagueRole,
  SquadMembershipStatus,
  type PersonJobTrigger,
} from '@poolmaster/shared/domain';
import { sendError } from '../../core/error-handler';
import { requireAuthUser } from '../../plugins/auth-guard';
import { actsAs } from '../../plugins/request-job-start';
import { SquadActorRole, type SquadActor } from '../squads/squad-actor';

declare module 'fastify' {
  interface FastifyRequest {
    /** Who is acting on the team, as a team gate resolved them (#2410); unset on other routes. */
    squadActor?: SquadActor;
  }
}

/**
 * The actor a team gate admitted (#2410). Throws when the route has no team gate: a wiring
 * mistake, answered 500 by the global error handler, never a request a service should run.
 */
export function requireSquadActor(request: FastifyRequest): SquadActor {
  if (!request.squadActor) {
    throw new Error(`No team gate resolved an actor for ${request.method} ${request.routeOptions.url ?? request.url}`);
  }
  return request.squadActor;
}

type Gate =
  | 'requireMemberOfLeague'
  | 'requireCommissioner'
  | 'requireCommissionerForContest'
  | 'requireMemberOfSquad'
  | 'requireSquadActorInLeague'
  | 'requireManagerOfInvitationSquad'
  | 'requireOwnSquad';

/**
 * The role each gate's routes require, as a job the request queues records it (#1861): the
 * commissioner gates' routes are a league's commissioner tools. The member gates name none: a
 * member's own action queues no job of its own.
 */
const GATE_JOB_TRIGGERS: Record<Gate, PersonJobTrigger | null> = {
  requireMemberOfLeague: null,
  requireCommissioner: JobTrigger.COMMISSIONER,
  requireCommissionerForContest: JobTrigger.COMMISSIONER,
  requireMemberOfSquad: null,
  requireSquadActorInLeague: null,
  requireManagerOfInvitationSquad: null,
  requireOwnSquad: null,
};

function loggerOf(request: FastifyRequest) {
  return request.contextLogger ?? request.log;
}

function isRootAdmin(request: FastifyRequest) {
  return request.authUser?.isRootAdmin === true;
}

function paramOf(request: FastifyRequest, name: string): string | undefined {
  return (request.params as Record<string, string | undefined>)[name];
}

/**
 * Maps a request to the id of the league it acts in. Sends the rejection and returns `null` when
 * it cannot — a missing path parameter, or a resource that does not exist.
 */
export type LeagueResolver = (request: FastifyRequest, reply: FastifyReply) => Promise<string | null>;

/**
 * Write gate (#2692): refuses a write in an inactive league with LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE
 * (`isLeagueReadOnly`), whoever asks. Put it after the route's access gate, so a caller who may
 * not act at all is told that first. A league the resolver cannot find, or a caller with no session, is left to the handler.
 */
export function requireWritableLeague(leagues: Pick<LeagueRepository, 'findById'>, leagueOf: LeagueResolver): preHandlerAsyncHookHandler {
  return async function checkWritableLeague(request, reply): Promise<void> {
    // A caller with no session is the handler's or access gate's to refuse, with 401, first.
    if (!request.authUser) return;
    const leagueId = await leagueOf(request, reply);
    if (leagueId === null) return;
    const league = await leagues.findById(leagueId);
    if (league === null || !isLeagueReadOnly(league)) return;
    loggerOf(request).warn({
      action: 'leaguePermission.requireWritableLeague.readOnly',
      data: { leagueId, userId: request.authUser.userId, route: request.routeOptions.url ?? null },
    }, 'Refused a write in an inactive league');
    await sendError(reply, LEAGUE_READ_ONLY.statusCode, LEAGUE_READ_ONLY.code, LEAGUE_READ_ONLY.message);
  };
}

/**
 * The path's league, for a self-service route with no access gate (leaving a league): resolved only
 * when the caller is one of its active members, so `requireWritableLeague` tells a member the league
 * is read-only and leaves anyone else to the handler's own refusal (#2817).
 */
export function leagueOfCallerMembership(membershipRepo: Pick<LeagueMembershipRepository, 'findByLeagueAndUser'>): LeagueResolver {
  return async (request, reply) => {
    const leagueId = await leagueFromPath(request, reply);
    const userId = request.authUser?.userId;
    if (leagueId === null || userId === undefined) return null;
    const membership = await membershipRepo.findByLeagueAndUser(leagueId, userId);
    return membership?.status === LeagueMembershipStatus.ACTIVE ? leagueId : null;
  };
}

/** The league named by the route's `:id`, for routes nested under `/leagues/:id`. */
export const leagueFromPath: LeagueResolver = async (request, reply) => {
  const leagueId = paramOf(request, 'id');
  if (!leagueId) {
    loggerOf(request).warn({
      action: 'leaguePermission.leagueFromPath.missingLeagueId',
      data: { userId: request.authUser?.userId ?? null },
    }, 'Rejected league permission check without league id');
    await sendError(reply, 400, 'LEAGUE_ID_REQUIRED', 'League id is required');
    return null;
  }
  return leagueId;
};

/**
 * The league named by the route's `:id`, refused with 404 `LEAGUE_NOT_FOUND` when no such league
 * exists — for a route that reads the league itself, so a deleted league answers 404 to everyone
 * rather than a membership 403 to all but root admins.
 */
export function existingLeagueFromPath(leagueRepo: LeagueRepository): LeagueResolver {
  return async (request, reply) => {
    const leagueId = await leagueFromPath(request, reply);
    if (!leagueId) {
      return null;
    }
    const league = await leagueRepo.findById(leagueId);
    if (!league) {
      loggerOf(request).warn({
        action: 'leaguePermission.existingLeagueFromPath.leagueNotFound',
        data: { leagueId, userId: request.authUser?.userId ?? null },
      }, 'Rejected league permission check for missing league');
      await sendError(reply, 404, 'LEAGUE_NOT_FOUND', 'League not found');
      return null;
    }
    return leagueId;
  };
}

/** The league that owns the contest named by the route's `:contestId`. */
export function leagueOfContest(contestRepo: ContestRepository): LeagueResolver {
  return leagueOfContestRead((contestId) => contestRepo.findById(contestId));
}

/**
 * The same league, read from the contest's own row alone (#2089): for a route whose handler needs
 * no more of the contest, such as a leaderboard poll answered from its stored board, so the
 * contest's Season, sport and covered slots are not read for the check.
 */
export function leagueOfContestRow(contestRepo: ContestRepository): LeagueResolver {
  return leagueOfContestRead((contestId) => contestRepo.findHeadById(contestId));
}

function leagueOfContestRead(read: (contestId: string) => Promise<{ leagueId: string } | null>): LeagueResolver {
  return async (request, reply) => {
    const logger = loggerOf(request);
    const contestId = paramOf(request, 'contestId');
    if (!contestId) {
      logger.warn({
        action: 'leaguePermission.leagueOfContest.missingContestId',
        data: { userId: request.authUser?.userId ?? null },
      }, 'Rejected contest-scoped permission check without contest id');
      await sendError(reply, 400, 'CONTEST_ID_REQUIRED', 'Contest id is required');
      return null;
    }
    const contest = await read(contestId);
    if (!contest) {
      logger.warn({
        action: 'leaguePermission.leagueOfContest.contestNotFound',
        data: { contestId, userId: request.authUser?.userId ?? null },
      }, 'Rejected contest-scoped permission check for missing contest');
      await sendError(reply, 404, 'CONTEST_NOT_FOUND', 'Contest not found');
      return null;
    }
    return contest.leagueId;
  };
}

/** The signed-in caller's id, or a 401 sent and `null`. */
async function requireSession(gate: Gate, request: FastifyRequest, reply: FastifyReply) {
  const userId = request.authUser?.userId;
  if (!userId) {
    loggerOf(request).warn({
      action: `leaguePermission.${gate}.unauthenticated`,
      data: { params: request.params ?? null },
    }, 'Rejected league permission check without authenticated session');
    await sendError(reply, 401, 'AUTH_SESSION_REQUIRED', 'Authenticated session required');
    return null;
  }
  return userId;
}

/** The caller's ACTIVE membership of the league, or a 403 sent and `null`. */
async function loadActiveMembership(
  gate: Gate,
  membershipRepo: LeagueMembershipRepository,
  leagueId: string,
  userId: string,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  const logger = loggerOf(request);
  const membership = await membershipRepo.findByLeagueAndUser(leagueId, userId);
  if (!membership) {
    logger.warn({
      action: `leaguePermission.${gate}.missingMembership`,
      data: { leagueId, userId },
    }, 'Rejected league permission check for missing membership');
    await sendError(
      reply,
      403,
      'LEAGUE_MEMBERSHIP_REQUIRED',
      'You must be an active member of this league to perform this action',
    );
    return null;
  }
  if (membership.status !== LeagueMembershipStatus.ACTIVE) {
    logger.warn({
      action: `leaguePermission.${gate}.inactiveMembership`,
      data: { leagueId, userId, status: membership.status },
    }, 'Rejected league permission check for inactive membership');
    await sendError(
      reply,
      403,
      'LEAGUE_MEMBERSHIP_INACTIVE',
      'Your membership in this league is inactive',
    );
    return null;
  }
  return membership;
}

/**
 * The steps every league gate starts with: a session (401), the league (the resolver's 400/404),
 * then the root-admin bypass. Returns `'root-admin'`, `null` when a rejection was sent, or the
 * caller's ACTIVE league membership (403 otherwise).
 */
async function resolveLeagueAccess(
  gate: Gate,
  membershipRepo: LeagueMembershipRepository,
  leagueOf: LeagueResolver,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  const jobTrigger = GATE_JOB_TRIGGERS[gate];
  if (jobTrigger !== null) actsAs(request, jobTrigger);
  const logger = loggerOf(request);
  logger.debug({
    action: `leaguePermission.${gate}.enter`,
    data: { params: request.params ?? null },
  }, 'Checking league permission');
  const userId = await requireSession(gate, request, reply);
  if (!userId) {
    return null;
  }
  const leagueId = await leagueOf(request, reply);
  if (!leagueId) {
    return null;
  }
  if (isRootAdmin(request)) {
    logger.debug({
      action: `leaguePermission.${gate}.rootAdminBypass`,
      data: { leagueId, userId },
    }, 'Granted league permission via root-admin override');
    return 'root-admin' as const;
  }
  return loadActiveMembership(gate, membershipRepo, leagueId, userId, request, reply);
}

async function rejectNonCommissioner(
  gate: Gate,
  membership: { leagueId: string; userId: string; role: LeagueRole },
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<boolean> {
  if (membership.role === LeagueRole.COMMISSIONER) {
    loggerOf(request).debug({
      action: `leaguePermission.${gate}.success`,
      data: { leagueId: membership.leagueId, userId: membership.userId },
    }, 'Granted commissioner-only action');
    return false;
  }
  loggerOf(request).warn({
    action: `leaguePermission.${gate}.denied`,
    data: { leagueId: membership.leagueId, userId: membership.userId, role: membership.role },
  }, 'Rejected commissioner-only action');
  await sendError(reply, 403, 'LEAGUE_PERMISSION_DENIED', 'You do not have permission for this action');
  return true;
}

/**
 * League-member gate: the read-only half of the league access model. Browsing contests,
 * leaderboards, other squads and members requires being an active member, of any role, of the
 * league `leagueOf` resolves (root admins bypass). 401 unauthenticated, the resolver's 400/404,
 * 403 not-a-member or inactive.
 */
export function requireMemberOfLeague(
  membershipRepo: LeagueMembershipRepository,
  leagueOf: LeagueResolver,
): preHandlerAsyncHookHandler {
  return async function checkMemberOfLeague(request, reply): Promise<void> {
    const access = await resolveLeagueAccess('requireMemberOfLeague', membershipRepo, leagueOf, request, reply);
    if (access === null || access === 'root-admin') {
      return;
    }
    loggerOf(request).debug({
      action: 'leaguePermission.requireMemberOfLeague.success',
      data: { leagueId: access.leagueId, userId: access.userId, role: access.role },
    }, 'Granted league-member access');
  };
}

/** Commissioner gate for routes carrying the league id as `:id`. */
export function requireCommissioner(
  membershipRepo: LeagueMembershipRepository,
): preHandlerAsyncHookHandler {
  return async function checkCommissioner(request, reply): Promise<void> {
    const access = await resolveLeagueAccess('requireCommissioner', membershipRepo, leagueFromPath, request, reply);
    if (access === null || access === 'root-admin') {
      return;
    }
    await rejectNonCommissioner('requireCommissioner', access, request, reply);
  };
}

/**
 * Commissioner gate for routes reached by `:contestId`: resolves the contest's league, then
 * asserts the caller is an active commissioner there (root admins bypass). 401 unauthenticated,
 * 404 contest-not-found, 403 not-a-member or not-a-commissioner.
 */
export function requireCommissionerForContest(
  contestRepo: ContestRepository,
  membershipRepo: LeagueMembershipRepository,
): preHandlerAsyncHookHandler {
  const leagueOf = leagueOfContest(contestRepo);
  return async function checkContestCommissioner(request, reply): Promise<void> {
    const access = await resolveLeagueAccess('requireCommissionerForContest', membershipRepo, leagueOf, request, reply);
    if (access === null || access === 'root-admin') {
      return;
    }
    await rejectNonCommissioner('requireCommissionerForContest', access, request, reply);
  };
}

/**
 * Squad gate (#292): anything done on a squad's behalf — renaming it, adding or removing an
 * owner, inviting or replacing a co-owner. For routes under `/leagues/:id/squads/:squadId`.
 *
 * Admits an active owner of the squad (squad membership and ownership are the same thing), an
 * active commissioner of its league acting on a member's behalf (access rule A7), or a root admin
 * (A10). Both memberships must be ACTIVE: an inactive squad membership survives leaving a league.
 *
 * 401 unauthenticated, 400 missing ids, 404 a squad that is not in the path's league, 403
 * not-a-member, inactive, or not an owner of this squad.
 */
export function requireMemberOfSquad(
  squadRepo: SquadRepository,
  squadMembershipRepo: SquadMembershipRepository,
  membershipRepo: LeagueMembershipRepository,
): preHandlerAsyncHookHandler {
  const leagueOfSquad: LeagueResolver = async (request, reply) => {
    const leagueId = await leagueFromPath(request, reply);
    if (!leagueId) {
      return null;
    }
    const squadId = paramOf(request, 'squadId');
    if (!squadId) {
      await sendError(reply, 400, 'SQUAD_ID_REQUIRED', 'Squad id is required');
      return null;
    }
    const squad = await squadRepo.findById(squadId);
    if (!squad || squad.leagueId !== leagueId) {
      loggerOf(request).warn({
        action: 'leaguePermission.requireMemberOfSquad.squadNotFound',
        data: { leagueId, squadId, userId: request.authUser?.userId ?? null },
      }, 'Rejected squad permission check for a squad outside the league');
      await sendError(reply, 404, 'SQUAD_NOT_FOUND', `Squad not found: ${squadId}`);
      return null;
    }
    return leagueId;
  };

  return async function checkMemberOfSquad(request, reply): Promise<void> {
    const logger = loggerOf(request);
    const access = await resolveLeagueAccess('requireMemberOfSquad', membershipRepo, leagueOfSquad, request, reply);
    if (access === null) {
      return;
    }
    if (access === 'root-admin') {
      request.squadActor = { role: SquadActorRole.ROOT_ADMIN, userId: requireAuthUser(request).userId };
      return;
    }
    const squadId = paramOf(request, 'squadId') as string;
    if (access.role === LeagueRole.COMMISSIONER) {
      logger.debug({
        action: 'leaguePermission.requireMemberOfSquad.commissionerBypass',
        data: { leagueId: access.leagueId, squadId, userId: access.userId },
      }, 'Granted squad action to the league commissioner');
      request.squadActor = { role: SquadActorRole.COMMISSIONER, userId: access.userId };
      return;
    }
    const squadMembership = await squadMembershipRepo.findBySquadAndUser(squadId, access.userId);
    if (!squadMembership || squadMembership.status !== SquadMembershipStatus.ACTIVE) {
      logger.warn({
        action: 'leaguePermission.requireMemberOfSquad.denied',
        data: {
          leagueId: access.leagueId,
          squadId,
          userId: access.userId,
          reason: squadMembership ? `status:${squadMembership.status}` : 'membership_missing',
        },
      }, 'Rejected squad action for a caller who does not own the squad');
      await sendError(
        reply,
        403,
        'SQUAD_OWNER_REQUIRED',
        'Only an active owner can do this',
      );
      return;
    }
    logger.debug({
      action: 'leaguePermission.requireMemberOfSquad.success',
      data: { leagueId: access.leagueId, squadId, userId: access.userId },
    }, 'Granted squad action to an active owner');
    request.squadActor = { role: SquadActorRole.OWNER, userId: access.userId, squadId };
  };
}

/**
 * The team actor in the league `leagueOf` resolves, where the path names no team (#2410): a root
 * admin, an active commissioner, or an active member who owns an active team there, which is the
 * team they act for. Sets `request.squadActor`, or sends the rejection and returns `null`: 401,
 * the resolver's 400/404, 403 not-a-member or inactive, 403 `SQUAD_OWNER_REQUIRED` for a member
 * who owns no active team.
 */
async function resolveSquadActorInLeague(
  gate: Gate,
  membershipRepo: LeagueMembershipRepository,
  squadMembershipRepo: SquadMembershipRepository,
  leagueOf: LeagueResolver,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<SquadActor | null> {
  const access = await resolveLeagueAccess(gate, membershipRepo, leagueOf, request, reply);
  if (access === null) {
    return null;
  }
  if (access === 'root-admin') {
    request.squadActor = { role: SquadActorRole.ROOT_ADMIN, userId: requireAuthUser(request).userId };
    return request.squadActor;
  }
  if (access.role === LeagueRole.COMMISSIONER) {
    request.squadActor = { role: SquadActorRole.COMMISSIONER, userId: access.userId };
    return request.squadActor;
  }
  const squadMembership = await squadMembershipRepo.findByLeagueAndUser(access.leagueId, access.userId);
  if (!squadMembership || squadMembership.status !== SquadMembershipStatus.ACTIVE) {
    loggerOf(request).warn({
      action: `leaguePermission.${gate}.notAnOwner`,
      data: {
        leagueId: access.leagueId,
        userId: access.userId,
        reason: squadMembership ? `status:${squadMembership.status}` : 'membership_missing',
      },
    }, 'Rejected team action for a member who owns no active team');
    await sendError(reply, 403, 'SQUAD_OWNER_REQUIRED', 'You must be an active owner of a team in this league');
    return null;
  }
  request.squadActor = { role: SquadActorRole.OWNER, userId: access.userId, squadId: squadMembership.squadId };
  return request.squadActor;
}

/**
 * Team-actor gate for league routes that name no team (#2410): the co-owner invitations list,
 * which shows a commissioner or root admin every team's and an owner their own team's.
 */
export function requireSquadActorInLeague(
  squadMembershipRepo: SquadMembershipRepository,
  membershipRepo: LeagueMembershipRepository,
): preHandlerAsyncHookHandler {
  return async function checkSquadActorInLeague(request, reply): Promise<void> {
    await resolveSquadActorInLeague('requireSquadActorInLeague', membershipRepo, squadMembershipRepo, leagueFromPath, request, reply);
  };
}

/**
 * Team gate for a route reached by a co-owner invitation (`/leagues/:id/squads/owner-invitations/
 * :invitationId`, #2410): access rule A7 for the invitation's team. 404
 * `SQUAD_OWNER_INVITATION_NOT_FOUND` for an invitation not in the path's league, 403
 * `SQUAD_OWNER_SCOPE_FORBIDDEN` for an owner of another team; otherwise as
 * `requireSquadActorInLeague`.
 */
export function requireManagerOfInvitationSquad(
  invitationRepo: Pick<SquadOwnerInvitationRepository, 'findById'>,
  squadMembershipRepo: SquadMembershipRepository,
  membershipRepo: LeagueMembershipRepository,
): preHandlerAsyncHookHandler {
  return async function checkManagerOfInvitationSquad(request, reply): Promise<void> {
    // Per request: the invitation's team, which the resolver below reads.
    const invitation = { squadId: null as string | null };
    const leagueOfInvitation: LeagueResolver = async (req, rep) => {
      const leagueId = await leagueFromPath(req, rep);
      if (!leagueId) {
        return null;
      }
      const invitationId = paramOf(req, 'invitationId');
      const found = invitationId ? await invitationRepo.findById(invitationId) : null;
      if (!found || found.leagueId !== leagueId) {
        await sendError(rep, 404, 'SQUAD_OWNER_INVITATION_NOT_FOUND', `Co-owner invitation not found: ${invitationId ?? ''}`);
        return null;
      }
      invitation.squadId = found.squadId;
      return leagueId;
    };
    const actor = await resolveSquadActorInLeague(
      'requireManagerOfInvitationSquad', membershipRepo, squadMembershipRepo, leagueOfInvitation, request, reply,
    );
    if (actor?.role === SquadActorRole.OWNER && actor.squadId !== invitation.squadId) {
      loggerOf(request).warn({
        action: 'leaguePermission.requireManagerOfInvitationSquad.otherTeam',
        data: { squadId: actor.squadId, invitationSquadId: invitation.squadId, userId: actor.userId },
      }, 'Rejected an owner managing another team\'s co-owner invitation');
      request.squadActor = undefined;
      await sendError(reply, 403, 'SQUAD_OWNER_SCOPE_FORBIDDEN', 'You may only manage your own co-owners');
    }
  };
}

/**
 * Own-squad gate (#458): acting for the caller's own squad in the league `leagueOf` resolves, on
 * routes whose path names no squad — entering a contest as `/contests/:contestId/entries/me`, or
 * withdrawing one of the team's entries as `/contests/:contestId/entries/:entryId`. The squad is the caller's squad membership in that league, so there is no
 * commissioner bypass: a commissioner acts here for their own team like anyone else.
 *
 * Root admins bypass (A10); what they may then do is the service's call. 401 unauthenticated, the
 * resolver's 400/404, 403 not-a-member or inactive (`LEAGUE_MEMBERSHIP_*`), 403
 * `SQUAD_MEMBERSHIP_REQUIRED` for a caller with no team in the league, 403
 * `SQUAD_MEMBERSHIP_INACTIVE` for one whose team membership has ended.
 */
export function requireOwnSquad(
  membershipRepo: LeagueMembershipRepository,
  squadMembershipRepo: SquadMembershipRepository,
  leagueOf: LeagueResolver,
): preHandlerAsyncHookHandler {
  return async function checkOwnSquad(request, reply): Promise<void> {
    const logger = loggerOf(request);
    const access = await resolveLeagueAccess('requireOwnSquad', membershipRepo, leagueOf, request, reply);
    if (access === null || access === 'root-admin') {
      return;
    }
    const squadMembership = await squadMembershipRepo.findByLeagueAndUser(access.leagueId, access.userId);
    if (!squadMembership) {
      logger.warn({
        action: 'leaguePermission.requireOwnSquad.missingSquadMembership',
        data: { leagueId: access.leagueId, userId: access.userId },
      }, 'Rejected own-squad action for a caller with no team in the league');
      await sendError(
        reply,
        403,
        'SQUAD_MEMBERSHIP_REQUIRED',
        'You must be an active member of this league to do this',
      );
      return;
    }
    if (squadMembership.status !== SquadMembershipStatus.ACTIVE) {
      logger.warn({
        action: 'leaguePermission.requireOwnSquad.inactiveSquadMembership',
        data: {
          leagueId: access.leagueId,
          squadId: squadMembership.squadId,
          userId: access.userId,
          status: squadMembership.status,
        },
      }, 'Rejected own-squad action for a caller whose team membership has ended');
      await sendError(reply, 403, 'SQUAD_MEMBERSHIP_INACTIVE', 'Your membership in this league has ended');
      return;
    }
    logger.debug({
      action: 'leaguePermission.requireOwnSquad.success',
      data: { leagueId: access.leagueId, squadId: squadMembership.squadId, userId: access.userId },
    }, 'Granted own-squad action to an active owner');
  };
}
