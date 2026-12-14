/**
 * Activity module (#1819) — one grid over every background job. Mounted at /api/v1/activity.
 * Root admin only.
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ActivityJobParams, ActivityJobResponse, ActivityListQuery, ActivityListResponse } from '@poolmaster/shared/dto';
// Registers ErrorEnvelope, which this module's error responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto/activity.dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { toActivityJobDto } from '../../mappers';
import type { ActivityService } from './activity-service';
import { AccessRole } from '../../plugins/route-access';

export interface ActivityModuleOptions {
  activity: ActivityService;
}

/** Retries one address may ask for a minute, below the root admin routes' own limit. */
export const ACTIVITY_RETRIES_PER_MINUTE = 20;

export function activityModule(fastify: FastifyInstance, opts: ActivityModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const envelope = schemaRef('ErrorEnvelope');

  fastify.get('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Activity'],
      summary: 'List background jobs for the Activity grid',
      description: 'Every background job queued inside a window (syncs, emails, settlements, releases and the rest), narrowed to a sport league or an event, newest first. The grid filters by kind and status itself. '
        + 'Nothing pages the result; the filters narrow it. `to` defaults to now; `from` to 24 hours before it, or to 30 days before it (every job kept) when a sportLeagueId or sportEventId narrows the read. '
        + 'A `from` after `to` answers 400 ACTIVITY_WINDOW_INVALID. A league\'s activity is its own jobs and the jobs on any of its events. Each sync job names the sync runs it ran; read one with getProviderSyncRun.',
      operationId: 'listActivity',
      querystring: schemaRef('ActivityListQuery'),
      response: { 200: schemaRef('ActivityListResponse'), 400: envelope, 401: envelope, 403: envelope, 429: envelope },
    },
    handler: async (request: FastifyRequest<{ Querystring: ActivityListQuery }>): Promise<ActivityListResponse> => {
      const { sportLeagueId, sportEventId, from, to } = request.query;
      const jobs = await opts.activity.list({
        sportLeagueId,
        sportEventId,
        from: from === undefined ? undefined : new Date(from),
        to: to === undefined ? undefined : new Date(to),
      });
      return { jobs: jobs.map(toActivityJobDto) };
    },
  });

  fastify.post('/jobs/:jobId/retry', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Activity'],
      summary: 'Run a failed background job again',
      description: 'Queues a FAILED job again (#2432): due now, its tries reset so it gets the runner\'s automatic retries once more, with its own payload, trigger and starter unchanged. '
        + 'Its last error stays until its next try. Every job type may be run again, as the runner already re-runs a failed try with the same payload. The job answers as its Activity row; canRetry on a row says whether this route takes it. '
        + 'A job that is not FAILED answers 409 ACTIVITY_JOB_NOT_FAILED, and one that does not exist 404 ACTIVITY_JOB_NOT_FOUND.',
      operationId: 'retryActivityJob',
      params: schemaRef('ActivityJobParams'),
      response: { 200: schemaRef('ActivityJobResponse'), 401: envelope, 403: envelope, 404: envelope, 409: envelope, 429: envelope },
    },
    // A root admin retries a job or two by hand, not hundreds; each queues a job.
    config: { rateLimit: { max: ACTIVITY_RETRIES_PER_MINUTE, timeWindow: 60_000 } },
    handler: async (request: FastifyRequest<{ Params: ActivityJobParams }>): Promise<ActivityJobResponse> => {
      const retried = await opts.activity.retry(request.params.jobId);
      request.log.info(
        { action: 'activity.job.retried', data: { jobId: retried.job.id, type: retried.job.type, userId: request.authUser?.userId ?? null } },
        'A root admin queued a failed background job again',
      );
      return { job: toActivityJobDto(retried) };
    },
  });
}
