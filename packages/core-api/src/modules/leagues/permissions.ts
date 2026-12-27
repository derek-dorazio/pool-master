/**
 * The league and team scopes of route access (#3161, `plugins/route-access.ts`): where a
 * `LEAGUE_MEMBER`, `COMMISSIONER` or `SQUAD_ACTOR` role is checked. The model is
 * `rules/service-rules.md` §3 *Route Authorization*:
 *
 * - `leagueScope(membershipRepo, leagueOf)` — a league role. The resolver says where the league
 *   comes from: `leagueFromPath` (`:id`), `existingLeagueFromPath(leagueRepo)` (`:id`, 404 for a
 *   missing league), `leagueFromCodeInPath(findByCode)` (`:leagueCode`), `leagueOfContest(contestRepo)`
 *   or `leagueOfContestRow(contestRepo)` (`:contestId`). `LEAGUE_MEMBER` admits an active member of
 *   any role; `COMMISSIONER` an active commissioner.
 * - `squadInPath`, `callersSquadInLeague` and `invitationSquadInPath` — the `SQUAD_ACTOR` role:
 *   anything done on a team's behalf (#292). They decide access rule A7 for every team route and
 *   hand the handler the resolved actor (`requireSquadActor`, #2410).
 * - Acting for the caller's own team where the path names no team (entering or leaving a
 *   contest) needs only `LEAGUE_MEMBER`: every active league member holds an active squad
 *   membership (`domain-model-conventions-rules.md` §12), which the service reads.
 *
 * Root admins pass all of them (access rule A10), after the scope's own 404. Membership is read
 * per request, never from the access token (access rule A12). A `COMMISSIONER` route records
 * COMMISSIONER and the person on a job the request queues, whoever passes, a root admin included
 * (#1861).
 *
 * Every rejection **awaits** `sendError`. An async hook that sends without awaiting resolves
 * before the response has finished (the etag `onSend` hook makes it finish later), `reply.sent`
 * is still false, and Fastify runs the handler as well: the caller gets the 403 and the write
 * lands anyway. That is how the contest commissioner check behaved until #193.
 */

import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { isLeagueReadOnly, LEAGUE_READ_ONLY } from './league-read-only';
import { managesLeague } from './league-manager';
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
} from '@poolmaster/shared/domain';
import { sendError } from '../../core/error-handler';
import { requireAuthUser } from '../../plugins/auth-guard';
import { AccessRole, ScopeKind, type AccessScope } from '../../plugins/route-access';
import { actsAs } from '../../plugins/request-job-start';
import { SquadActorRole, type SquadActor } from '../squads/squad-actor';

declare module 'fastify' {
  interface FastifyRequest {
    /** Who is acting on the team, as the route's team scope resolved them (#2410); unset on other routes. */
    squadActor?: SquadActor;
  }
}

/**
 * The actor the team scope admitted (#2410). Throws when the route has no team scope: a wiring
 * mistake, answered 500 by the global error handler, never a request a service should run.
 */
export function requireSquadActor(request: FastifyRequest): SquadActor {
  if (!request.squadActor) {
    throw new Error(`No team scope resolved an actor for ${request.method} ${request.routeOptions.url ?? request.url}`);
  }
  return request.squadActor;
}

/** The scope a check runs in, named in its log actions. */
type Gate =
  | 'leagueMember'
  | 'commissioner'
  | 'squadInPath'
  | 'callersSquadInLeague'
  | 'invitationSquadInPath';

function loggerOf(request: FastifyRequest) {
  return request.contextLogger;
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
 * (`isLeagueReadOnly`), whoever asks. It runs after the route's access check (a route `preHandler`), so a
 * caller who may not act at all is told that first. A league the resolver cannot find, or a caller with no session, is left to the handler.
 */
export function requireWritableLeague(leagues: Pick<LeagueRepository, 'findById'>, leagueOf: LeagueResolver): preHandlerAsyncHookHandler {
  return async function checkWritableLeague(request, reply): Promise<void> {
    // A caller with no session is the handler's or access check's to refuse, with 401, first.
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
 * The league named by the route's `:id`, for routes nested under `/leagues/:id`. Each such route's
 * schema requires the param, so its absence means the scope is used on the wrong route: a 500.
 */
export const leagueFromPath: LeagueResolver = (request) => {
  const leagueId = paramOf(request, 'id');
  if (!leagueId) {
    return Promise.reject(new Error(`League scope used on ${request.method} ${request.routeOptions.url ?? request.url}, which has no :id`));
  }
  return Promise.resolve(leagueId);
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

/**
 * The league named by the route's `:leagueCode` (#2825), found by the league service's own code
 * lookup, refused with 404 `LEAGUE_NOT_FOUND` when no league has it — for the bookmarkable
 * `/league/<leagueCode>` read, so it is gated like the read by id.
 */
export function leagueFromCodeInPath(findByCode: (leagueCode: string) => Promise<{ id: string } | null>): LeagueResolver {
  return async (request, reply) => {
    const leagueCode = paramOf(request, 'leagueCode');
    // As `leagueFromPath`: the route's schema requires the param.
    if (!leagueCode) {
      throw new Error(`League code scope used on ${request.method} ${request.routeOptions.url ?? request.url}, which has no :leagueCode`);
    }
    const league = await findByCode(leagueCode);
    if (!league) {
      loggerOf(request).warn({
        action: 'leaguePermission.leagueFromCodeInPath.leagueNotFound',
        data: { leagueCode, userId: request.authUser?.userId ?? null },
      }, 'Rejected league permission check for an unknown league code');
      await sendError(reply, 404, 'LEAGUE_NOT_FOUND', 'League not found');
      return null;
    }
    return league.id;
  };
}

/** The league that owns the contest named by the route's `:contestId`. */
export function leagueOfContest(contestRepo: ContestRepository): LeagueResolver {
  return leagueOfContestRead((contestId) => contestRepo.findById(contestId));
}

/**
 * The same league, read from the contest's own row alone (#2089): for a route whose handler needs
 * no more of the contest, such as a leaderboard poll answered from its kept board, so the
 * contest's Season, sport and covered slots are not read for the check.
 */
export function leagueOfContestRow(contestRepo: ContestRepository): LeagueResolver {
  return leagueOfContestRead((contestId) => contestRepo.findHeadById(contestId));
}

function leagueOfContestRead(read: (contestId: string) => Promise<{ leagueId: string } | null>): LeagueResolver {
  return async (request, reply) => {
    const logger = loggerOf(request);
    const contestId = paramOf(request, 'contestId');
    // As `leagueFromPath`: the route's schema requires the param.
    if (!contestId) {
      throw new Error(`Contest scope used on ${request.method} ${request.routeOptions.url ?? request.url}, which has no :contestId`);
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
 * The steps every league scope starts with: a session (401), the league (the resolver's 400/404),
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
  membership: { leagueId: string; userId: string; role: LeagueRole; status: LeagueMembershipStatus },
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<boolean> {
  // The membership is active (`loadActiveMembership`) and the root admin has already passed; the role decides (#2894).
  if (managesLeague({ isRootAdmin: false }, membership)) {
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
 * The league scope (#3161): `LEAGUE_MEMBER` admits an active member, of any role, of the league
 * `leagueOf` resolves (browsing contests, leaderboards, other squads and members); `COMMISSIONER`
 * an active commissioner (league administration). Root admins pass both. 401 unauthenticated, the
 * resolver's 400/404, 403 not-a-member, inactive or not-a-commissioner.
 */
/** A route module with a league access scope: who is a member of the league its routes name. */
export interface LeagueScopedModuleOptions {
  leagueMemberships: LeagueMembershipRepository;
}

export function leagueScope(membershipRepo: LeagueMembershipRepository, leagueOf: LeagueResolver): AccessScope<ScopeKind.LEAGUE> {
  return {
    kind: ScopeKind.LEAGUE,
    async authorize(roles, request, reply) {
      const commissionerOnly = !roles.includes(AccessRole.LEAGUE_MEMBER);
      const gate: Gate = commissionerOnly ? 'commissioner' : 'leagueMember';
      // A job the request queues records the role the route requires, whoever passes (#1861).
      if (commissionerOnly) actsAs(request, JobTrigger.COMMISSIONER);
      const access = await resolveLeagueAccess(gate, membershipRepo, leagueOf, request, reply);
      if (access === null || access === 'root-admin') {
        return;
      }
      if (commissionerOnly) {
        await rejectNonCommissioner(gate, access, request, reply);
        return;
      }
      loggerOf(request).debug({
        action: 'leaguePermission.leagueMember.success',
        data: { leagueId: access.leagueId, userId: access.userId, role: access.role },
      }, 'Granted league-member access');
    },
  };
}

/**
 * The team in the path (#292): anything done on a squad's behalf — renaming it, adding or removing an
 * owner, inviting or replacing a co-owner. For routes under `/leagues/:id/squads/:squadId`.
 *
 * Admits an active owner of the squad (squad membership and ownership are the same thing), an
 * active commissioner of its league acting on a member's behalf (access rule A7), or a root admin
 * (A10). Both memberships must be ACTIVE: an inactive squad membership survives leaving a league.
 *
 * 401 unauthenticated, 400 missing ids, 404 a squad that is not in the path's league, 403
 * not-a-member, inactive, or not an owner of this squad.
 */
export function squadInPath(
  squadRepo: SquadRepository,
  squadMembershipRepo: SquadMembershipRepository,
  membershipRepo: LeagueMembershipRepository,
): AccessScope<ScopeKind.SQUAD> {
  const leagueOfSquad: LeagueResolver = async (request, reply) => {
    const leagueId = await leagueFromPath(request, reply);
    if (!leagueId) {
      return null;
    }
    const squadId = paramOf(request, 'squadId');
    if (!squadId) {
      throw new Error(`Squad scope used on ${request.method} ${request.routeOptions.url ?? request.url}, which has no :squadId`);
    }
    const squad = await squadRepo.findById(squadId);
    if (!squad || squad.leagueId !== leagueId) {
      loggerOf(request).warn({
        action: 'leaguePermission.squadInPath.squadNotFound',
        data: { leagueId, squadId, userId: request.authUser?.userId ?? null },
      }, 'Rejected squad permission check for a squad outside the league');
      await sendError(reply, 404, 'SQUAD_NOT_FOUND', `Squad not found: ${squadId}`);
      return null;
    }
    return leagueId;
  };

  return { kind: ScopeKind.SQUAD, authorize: async function checkSquadInPath(_roles, request, reply): Promise<void> {
    const logger = loggerOf(request);
    const access = await resolveLeagueAccess('squadInPath', membershipRepo, leagueOfSquad, request, reply);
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
        action: 'leaguePermission.squadInPath.commissionerBypass',
        data: { leagueId: access.leagueId, squadId, userId: access.userId },
      }, 'Granted squad action to the league commissioner');
      request.squadActor = { role: SquadActorRole.COMMISSIONER, userId: access.userId };
      return;
    }
    const squadMembership = await squadMembershipRepo.findBySquadAndUser(squadId, access.userId);
    if (!squadMembership || squadMembership.status !== SquadMembershipStatus.ACTIVE) {
      logger.warn({
        action: 'leaguePermission.squadInPath.denied',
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
      action: 'leaguePermission.squadInPath.success',
      data: { leagueId: access.leagueId, squadId, userId: access.userId },
    }, 'Granted squad action to an active owner');
    request.squadActor = { role: SquadActorRole.OWNER, userId: access.userId, squadId };
  } };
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
 * The caller's own team in the path's league, for league routes that name no team (#2410): the
 * co-owner invitations list, which shows a commissioner or root admin every team's and an owner
 * their own team's.
 */
export function callersSquadInLeague(
  squadMembershipRepo: SquadMembershipRepository,
  membershipRepo: LeagueMembershipRepository,
): AccessScope<ScopeKind.SQUAD> {
  return { kind: ScopeKind.SQUAD, authorize: async function checkCallersSquadInLeague(_roles, request, reply): Promise<void> {
    await resolveSquadActorInLeague('callersSquadInLeague', membershipRepo, squadMembershipRepo, leagueFromPath, request, reply);
  } };
}

/**
 * The team of a co-owner invitation in the path (`/leagues/:id/squads/owner-invitations/
 * :invitationId`, #2410): access rule A7 for the invitation's team. 404
 * `SQUAD_OWNER_INVITATION_NOT_FOUND` for an invitation not in the path's league, 403
 * `SQUAD_OWNER_SCOPE_FORBIDDEN` for an owner of another team; otherwise as
 * `callersSquadInLeague`.
 */
export function invitationSquadInPath(
  invitationRepo: Pick<SquadOwnerInvitationRepository, 'findById'>,
  squadMembershipRepo: SquadMembershipRepository,
  membershipRepo: LeagueMembershipRepository,
): AccessScope<ScopeKind.SQUAD> {
  return { kind: ScopeKind.SQUAD, authorize: async function checkInvitationSquadInPath(_roles, request, reply): Promise<void> {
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
      'invitationSquadInPath', membershipRepo, squadMembershipRepo, leagueOfInvitation, request, reply,
    );
    if (actor?.role === SquadActorRole.OWNER && actor.squadId !== invitation.squadId) {
      loggerOf(request).warn({
        action: 'leaguePermission.invitationSquadInPath.otherTeam',
        data: { squadId: actor.squadId, invitationSquadId: invitation.squadId, userId: actor.userId },
      }, 'Rejected an owner managing another team\'s co-owner invitation');
      request.squadActor = undefined;
      await sendError(reply, 403, 'SQUAD_OWNER_SCOPE_FORBIDDEN', 'You may only manage your own co-owners');
    }
  } };
}

