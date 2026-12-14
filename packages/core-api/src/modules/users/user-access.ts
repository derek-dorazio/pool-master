/**
 * Who may read or change one user account (access rule A6), stated once (#2825) and enforced in
 * two places: `UserService`, which every caller of a user operation goes through, and the route
 * scope `accountInPath`, so every `/users/:userId` route declares who may reach it (#3161).
 *
 * - READ / WRITE: the account's own user, or a root admin (`[ACCOUNT_OWNER, ROOT_ADMIN]`).
 * - OWN_ACCOUNT: the account's own user only (`[ACCOUNT_OWNER]`) — changing your password, leaving the site and coming
 *   back (#2415). A root admin uses the reset or status operation, which has a different subject.
 */
import type { FastifyRequest } from 'fastify';
import { AccessRole, ScopeKind, type AccessScope } from '../../plugins/route-access';
import type { ApiErrorCode } from '@poolmaster/shared/dto';
import { sendError } from '../../core/error-handler';
import { UserOperationError } from './user-errors';

/** Who is asking. Both fields come straight off the authenticated request. */
export interface UserWriteActor {
  userId: string;
  isRootAdmin: boolean;
}

export enum UserAccess {
  READ = 'READ',
  WRITE = 'WRITE',
  OWN_ACCOUNT = 'OWN_ACCOUNT',
}

const REFUSALS: Record<UserAccess, { message: string; code: ApiErrorCode }> = {
  [UserAccess.READ]: { message: 'You may only read your own account.', code: 'USER_READ_FORBIDDEN' },
  [UserAccess.WRITE]: { message: 'You may only change your own account.', code: 'USER_WRITE_FORBIDDEN' },
  [UserAccess.OWN_ACCOUNT]: {
    message: 'Only the account\'s own user may do this. A root admin resets a password or sets a status instead.',
    code: 'USER_WRITE_FORBIDDEN',
  },
};

/** `me` in a `:userId` path is the caller. Every other value is a user id the rules then check. */
const SELF = 'me';

/** The user a `:userId` path parameter names, for this actor. */
export function subjectOf(actor: UserWriteActor, userId: string): string {
  return userId === SELF ? actor.userId : userId;
}

/** Whether `actor` may have `access` to the account `targetUserId`. */
function mayAccessUser(access: UserAccess, actor: UserWriteActor, targetUserId: string): boolean {
  if (actor.userId === targetUserId) return true;
  return access !== UserAccess.OWN_ACCOUNT && actor.isRootAdmin;
}

/** The 403 `actor` gets for `access` to `targetUserId`, or `null` when it is allowed. */
export function userAccessRefusal(access: UserAccess, actor: UserWriteActor, targetUserId: string): UserOperationError | null {
  if (mayAccessUser(access, actor, targetUserId)) return null;
  const { message, code } = REFUSALS[access];
  return new UserOperationError(message, code, 403);
}

/** The actor of a request the auth guard admitted, or `null` with no session. */
export function userActorOf(request: FastifyRequest): UserWriteActor | null {
  const authUser = request.authUser;
  return authUser ? { userId: authUser.userId, isRootAdmin: authUser.isRootAdmin } : null;
}

/**
 * The access a route's roles grant: the account's own user alone, or a root admin too, who reads
 * with a GET and writes with any other method.
 */
function accessOfRoles(roles: readonly AccessRole[], method: string): UserAccess {
  if (!roles.includes(AccessRole.ROOT_ADMIN)) return UserAccess.OWN_ACCOUNT;
  return method === 'GET' || method === 'HEAD' ? UserAccess.READ : UserAccess.WRITE;
}

/**
 * The account a `/users/:userId` route's path names (#3161), for the `ACCOUNT_OWNER` role: 403
 * when the caller may not reach it with the access the route's roles grant. The guard has refused
 * a request with no session already; this answers 401 too if it ever runs without one. Every
 * rejection awaits `sendError`, as the league scopes do.
 */
export const accountInPath: AccessScope<ScopeKind.ACCOUNT> = {
  kind: ScopeKind.ACCOUNT,
  async authorize(roles, request, reply) {
    const access = accessOfRoles(roles, request.method);
    const logger = request.contextLogger ?? request.log;
    const actor = userActorOf(request);
    if (!actor) {
      logger.warn({ action: 'userPermission.unauthenticated', data: { access } }, 'Rejected user route without a session');
      await sendError(reply, 401, 'AUTH_SESSION_REQUIRED', 'Authenticated session required');
      return;
    }
    const { userId } = request.params as { userId?: string };
    if (userId === undefined) {
      throw new Error(`Account scope used on ${request.method} ${request.routeOptions.url ?? request.url}, which has no :userId`);
    }
    const targetUserId = subjectOf(actor, userId);
    const refusal = userAccessRefusal(access, actor, targetUserId);
    if (refusal) {
      logger.warn({
        action: 'userPermission.forbidden',
        data: { access, userId: targetUserId, actorUserId: actor.userId },
      }, 'Rejected user route by a caller who may not reach this account');
      await sendError(reply, refusal.statusCode, refusal.code, refusal.message);
    }
  },
};
