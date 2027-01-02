/**
 * Activity module (#1819) — one grid over every background job. Mounted at /api/v1/activity. One
 * job opened, and its items, are `job-routes.ts`.
 * Root admin only.
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ActivityJobParams, ActivityJobResponse, ActivityJobRetryResponse, ActivityListQuery, ActivityListResponse } from '@poolmaster/shared/dto';
// Registers ErrorEnvelope, which this module's error responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto/activity.dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { toActivityJobDto } from '../../mappers';
import { ActivityView } from '@poolmaster/shared/domain';
import type { ActivityService } from './activity-service';
import { AccessRole, RequestLimitProfile } from '../../plugins/route-access';
import { requireAuthUser } from '../../plugins/auth-guard';
import type { JobStarter } from '../background-jobs/background-job-queue';

export interface ActivityModuleOptions {
  activity: ActivityService;
  /** Queues a job's failed items, or a FAILED job, again and wakes the runner (#2432): the retry route starts it (#3152). */
  jobs: Pick<JobStarter, 'requeueFailed'>;
}

export function activityModule(fastify: FastifyInstance, opts: ActivityModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const envelope = schemaRef('ErrorEnvelope');

  fastify.get('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Activity'],
      summary: 'List background jobs for the Activity grid',
      description: 'Every background job queued inside a window (syncs, emails, settlements, releases and the rest), narrowed to a sport league or an event, newest first. The grid filters by kind and status itself. '
        + 'By default (`view` ATTENTION) it answers only what a root admin acts on: any FAILED job, every sync, and every job a person started; `view=ALL` answers every job. '
        + 'Nothing pages the result; the filters narrow it. `to` defaults to now; `from` to 24 hours before it, or to 30 days before it (every job kept) when a sportLeagueId or sportEventId narrows the read. '
        + 'A `from` after `to` answers 422 ACTIVITY_WINDOW_INVALID. A league\'s activity is its own jobs and the jobs on any of its events. Each sync job names the sync runs it ran; read one with getProviderSyncRun.',
      operationId: 'listActivity',
      querystring: schemaRef('ActivityListQuery'),
      response: { 200: schemaRef('ActivityListResponse'), 400: envelope, 401: envelope, 403: envelope, 422: envelope, 429: envelope },
    },
    handler: async (request: FastifyRequest<{ Querystring: ActivityListQuery }>): Promise<ActivityListResponse> => {
      const { sportLeagueId, sportEventId, from, to, view = ActivityView.ATTENTION } = request.query;
      const filters = {
        sportLeagueId,
        sportEventId,
        from: from === undefined ? undefined : new Date(from),
        to: to === undefined ? undefined : new Date(to),
      };
      const jobs = view === ActivityView.ALL ? await opts.activity.list(filters) : await opts.activity.listAttention(filters);
      return { view, jobs: jobs.map(toActivityJobDto) };
    },
  });

  fastify.post('/jobs/:jobId/retry', {
    // A root admin retries a job or two by hand, not hundreds; each queues a job.
    access: { roles: [AccessRole.ROOT_ADMIN], limit: RequestLimitProfile.SENSITIVE },
    schema: {
      tags: ['Activity'],
      summary: 'Run a background job, or its failed items, again',
      description: 'Runs again what a job did not do, and nothing it did. A job with failed items (it ended COMPLETED_WITH_ITEM_ERRORS, or FAILED with not one item done) runs those items again on the same job (#4495): each is due now with its tries reset, the job is RUNNING until they end, and it then ends again by how all its items stand. Its items that are done are not run again, and none is added or dropped. '
        + 'Any other FAILED job is queued again whole (#2432): due now, its tries reset so it gets the runner\'s automatic retries once more, with its own payload, trigger and starter unchanged. '
        + 'A last error stays until the next try. Answers the job as its Activity row, and as `consequence` what the retry did, which getActivityJob offers beforehand as retryConsequence; canRetry on a row says whether this route takes it. One item alone: retryActivityJobItem. '
        + 'Any other job, one still running included, answers 409 ACTIVITY_JOB_NOT_FAILED, and one that does not exist 404 ACTIVITY_JOB_NOT_FOUND.',
      operationId: 'retryActivityJob',
      params: schemaRef('ActivityJobParams'),
      response: { 200: schemaRef('ActivityJobRetryResponse'), 401: envelope, 403: envelope, 404: envelope, 409: envelope, 429: envelope },
    },
    handler: async (request: FastifyRequest<{ Params: ActivityJobParams }>): Promise<ActivityJobRetryResponse> => {
      const { row: retried, consequence } = await opts.activity.retried(request.params.jobId, await opts.jobs.requeueFailed(request.params.jobId));
      request.log.info(
        { action: 'activity.job.retried', data: { jobId: retried.job.id, type: retried.job.type, consequence, userId: request.authUser?.userId ?? null } },
        'A root admin ran a background job, or its failed items, again',
      );
      return { job: toActivityJobDto(retried), consequence };
    },
  });

  fastify.post('/jobs/:jobId/close', {
    // A root admin closes a failure or two by hand, not hundreds.
    access: { roles: [AccessRole.ROOT_ADMIN], limit: RequestLimitProfile.SENSITIVE },
    schema: {
      tags: ['Activity'],
      summary: 'Close a failed background job without running it again',
      description: 'Closes a job that FAILED, or ended COMPLETED_WITH_ITEM_ERRORS (#3309, #4495): its failure is known and needs nothing more, so it leaves Findings. The job becomes CLOSED, which is final, and records the root admin who closed it and when; nothing runs, and its items stay as they ended. '
        + 'The job answers as its Activity row; canClose on a row says whether this route takes it. '
        + 'Any other job answers 409 ACTIVITY_JOB_NOT_FAILED, and one that does not exist 404 ACTIVITY_JOB_NOT_FOUND.',
      operationId: 'closeActivityJob',
      params: schemaRef('ActivityJobParams'),
      response: { 200: schemaRef('ActivityJobResponse'), 401: envelope, 403: envelope, 404: envelope, 409: envelope, 429: envelope },
    },
    handler: async (request: FastifyRequest<{ Params: ActivityJobParams }>): Promise<ActivityJobResponse> => {
      const closed = await opts.activity.close(request.params.jobId, requireAuthUser(request).userId);
      request.log.info(
        { action: 'activity.job.closed', data: { jobId: closed.job.id, type: closed.job.type, userId: requireAuthUser(request).userId } },
        'A root admin closed a failed background job without running it again',
      );
      return { job: toActivityJobDto(closed) };
    },
  });
}
