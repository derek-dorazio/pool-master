import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { JobTrigger, JobTriggerOrder, type PersonJobTrigger } from '@poolmaster/shared/domain';
import { WEBHOOK_START, type JobStarts } from '../core/job-start';
import { AccessRole, effectiveRoles } from './route-access';

declare module 'fastify' {
  interface FastifyRequest {
    /**
     * The role the route requires, as its permission gate set it (#1861): what a job the request
     * queues records, with the signed-in person.
     */
    jobTrigger?: PersonJobTrigger;
  }
}

/**
 * A permission gate admitted the request to a route that requires `trigger`'s role: a root admin
 * route ADMIN, a league's commissioner tools COMMISSIONER. A route behind both requires the
 * stronger, the one earlier in the trigger's order, whichever runs first. The role is the
 * route's, not the person's: a root admin using commissioner tools is a COMMISSIONER.
 */
export function actsAs(request: FastifyRequest, trigger: PersonJobTrigger): void {
  const current = request.jobTrigger;
  if (current === undefined || JobTriggerOrder.orderIndex[trigger] < JobTriggerOrder.orderIndex[current]) {
    request.jobTrigger = trigger;
  }
}

/**
 * Opens each request's job start (#1861): a job the request queues records the role its route
 * requires (`actsAs`) and the signed-in person, read when the job is queued, after the gates and
 * the auth guard have run. A member's own request queues no job of its own
 * (`rules/architecture-rules.md` §4 *Service Topology*); the upkeep it asks for, such as rebuilding a contest's stale board
 * once per contest, records SYSTEM. A provider's signed delivery (`WEBHOOK_SIGNED`) records
 * WEBHOOK. A request on an invite holder's route (registering against an invitation) records SYSTEM,
 * as a member's own does. Any other request with no one signed in says nothing, so a job it queued
 * would throw.
 *
 * Callback style for the same reason as the read memo: every later hook and the handler run
 * inside the scope.
 */
/** Upkeep a member's own request asks for. */
const SYSTEM_REQUEST_START = { trigger: JobTrigger.SYSTEM } as const;

function requestJobStartPlugin(fastify: FastifyInstance, options: { starts: Pick<JobStarts, 'runRequest'> }): void {
  fastify.addHook('onRequest', (request, _reply, done) => {
    options.starts.runRequest(
      () => {
        // A provider's signed delivery (the webhook receiver) starts its jobs as WEBHOOK (#3152).
        const access = request.routeOptions.config.access;
        if (access !== undefined && effectiveRoles(access).includes(AccessRole.WEBHOOK_SIGNED)) return WEBHOOK_START;
        // An invite holder's request (registering against an invitation) is a member's own: its
        // upkeep, such as the join's email to the commissioners, records SYSTEM (#3446).
        if (access !== undefined && effectiveRoles(access).includes(AccessRole.INVITE_HOLDER)) return SYSTEM_REQUEST_START;
        if (!request.authUser) return undefined;
        return request.jobTrigger === undefined
          ? SYSTEM_REQUEST_START
          : { trigger: request.jobTrigger, startedByUserId: request.authUser.userId };
      },
      done,
    );
  });
}

export const requestJobStart = fp(requestJobStartPlugin, {
  name: 'request-job-start',
  fastify: '5.x',
});
