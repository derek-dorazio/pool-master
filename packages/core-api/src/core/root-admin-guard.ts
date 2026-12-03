/**
 * The write permission on shared catalog objects (#236): a route-level `onRequest` hook
 * that lets a request through only when the caller's user row says they are a root admin
 * (access rule A10, read per request since #2407). Reads of the same objects mostly need only a
 * signed-in user; the catalog reads only an admin screen makes (the participant list, #1348) take
 * this guard too. One guard for every such route, rather than a check per handler.
 *
 * `onRequest`, not `preHandler`: Fastify validates params and body between the two, so a
 * preHandler guard would answer a malformed request from a non-admin with 400 — telling
 * them the operation's shape — instead of 403, as the `/admin` routes these writes came
 * from did. The global auth guard is itself a preHandler, so `authUser` is not set yet
 * here: the guard verifies the token itself, with the same helpers. The auth guard still
 * runs afterwards and applies its own checks (the CSRF check on cookie sessions).
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import { JobTrigger } from '@poolmaster/shared/domain';
import { readRequestAccessToken, verifyAccessToken, withRootAdminFlag, type AccessTokenClaims } from '../plugins/auth-guard';
import { actsAs } from '../plugins/request-job-start';
import { readJwtSecret } from './config';
import { sendError } from './error-handler';

export async function requireRootAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const accessToken = readRequestAccessToken(request);
  if (!accessToken) {
    await sendError(reply, 401, 'AUTH_SESSION_REQUIRED', 'Authenticated session required');
    return;
  }
  let claims: AccessTokenClaims;
  try {
    claims = verifyAccessToken(accessToken, readJwtSecret());
  } catch {
    await sendError(reply, 401, 'AUTH_ACCESS_TOKEN_INVALID', 'Invalid or expired access token');
    return;
  }
  const user = await withRootAdminFlag(claims, request.server.authUserReads);
  if (user === null) {
    await sendError(reply, 401, 'AUTH_ACCESS_TOKEN_INVALID', 'Invalid or expired access token');
    return;
  }
  if (user.isRootAdmin) {
    // A job this route queues records ADMIN and the admin (#1861).
    actsAs(request, JobTrigger.ADMIN);
    return;
  }
  (request.contextLogger ?? request.log).warn(
    { action: 'rootAdmin.route.forbidden', data: { method: request.method, route: request.routeOptions.url } },
    'Rejected a root-admin route from a caller who is not a root admin',
  );
  await sendError(reply, 403, 'ROOT_ADMIN_ACCESS_REQUIRED', 'Root-admin access is required');
}
