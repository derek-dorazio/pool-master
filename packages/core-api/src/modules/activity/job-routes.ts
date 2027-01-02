/**
 * One background job a root admin opened (#4495), and its items. Mounted at
 * /api/v1/activity/jobs beside the grid's routes (`routes.ts`). Root admin only.
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ActivityJobDetailResponse, ActivityJobItemListResponse, ActivityJobItemParams, ActivityJobParams, ActivityJobRetryResponse } from '@poolmaster/shared/dto';
// Registers ErrorEnvelope, which this module's error responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
import { ActivityJobItemListResponseSchema } from '@poolmaster/shared/dto/activity.dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { listResponseRef } from '@poolmaster/shared/dto/summary-detail';
import { typedRoutes } from '../../core/typed-routes';
import { toActivityJobDetailDto, toActivityJobDto, toActivityJobItemDto } from '../../mappers';
import { requireAuthUser } from '../../plugins/auth-guard';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { AccessRole, RequestLimitProfile } from '../../plugins/route-access';
import type { JobStarter } from '../background-jobs/background-job-queue';
import type { ActivityService } from './activity-service';

export interface ActivityJobModuleOptions {
  activity: Pick<ActivityService, 'get' | 'listItemsNotDone' | 'listItemsDone' | 'retriedItem'>;
  /** Queues one failed item again and wakes the runner: the retry route starts it (#3152). */
  jobs: Pick<JobStarter, 'requeueFailedItem'>;
}

export function activityJobModule(fastify: FastifyInstance, opts: ActivityJobModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const envelope = schemaRef('ErrorEnvelope');
  const routes = typedRoutes(fastify);

  routes.get('/:jobId', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Activity'],
      summary: 'Get one background job',
      description: 'Purpose: what one background job did, how its items stand, and what running it again would do, for a root admin who opened it from Activity or Findings. Returns: `ActivityJobDetailDto`. '
        + 'Don\'t use for: many jobs (use `listActivity`, or `listFindings` for those that need a root admin); the items themselves (use `listActivityJobItemsNotDone` or `listActivityJobItemsDone`). '
        + 'A job that does not exist answers 404 ACTIVITY_JOB_NOT_FOUND.',
      operationId: 'getActivityJob',
      params: schemaRef('ActivityJobParams'),
      response: { 200: schemaRef('ActivityJobDetailResponse'), 401: envelope, 403: envelope, 404: envelope, 429: envelope },
    },
    handler: async (request: FastifyRequest<{ Params: ActivityJobParams }>): Promise<ActivityJobDetailResponse> =>
      ({ job: toActivityJobDetailDto(await opts.activity.get(request.params.jobId)) }),
  });

  routes.get('/:jobId/items/not-done', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Activity'],
      summary: 'List one background job\'s items that are not done',
      description: 'The items with work left: the failed ones first, then the running and the waiting, each group by name. Every one is answered: nothing pages it, and a job type that could list more than a few thousand items is to be split, not paged here. The items that are done: listActivityJobItemsDone. A job that lists no items answers none, and one that does not exist 404 ACTIVITY_JOB_NOT_FOUND. Root admin only.',
      operationId: 'listActivityJobItemsNotDone',
      params: schemaRef('ActivityJobParams'),
      response: { 200: listResponseRef(ActivityJobItemListResponseSchema), 401: envelope, 403: envelope, 404: envelope, 429: envelope },
    },
    handler: async (request: FastifyRequest<{ Params: ActivityJobParams }>): Promise<ActivityJobItemListResponse> =>
      ({ items: (await opts.activity.listItemsNotDone(request.params.jobId)).map(toActivityJobItemDto) }),
  });

  routes.get('/:jobId/items/done', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Activity'],
      summary: 'List one background job\'s items that are done',
      description: 'The items that did their work, by name, each with when and how many rows it changed. Apart from the items not done, which is what a root admin opens a job for: listActivityJobItemsNotDone. A job that lists no items answers none, and one that does not exist 404 ACTIVITY_JOB_NOT_FOUND. Root admin only.',
      operationId: 'listActivityJobItemsDone',
      params: schemaRef('ActivityJobParams'),
      response: { 200: listResponseRef(ActivityJobItemListResponseSchema), 401: envelope, 403: envelope, 404: envelope, 429: envelope },
    },
    handler: async (request: FastifyRequest<{ Params: ActivityJobParams }>): Promise<ActivityJobItemListResponse> =>
      ({ items: (await opts.activity.listItemsDone(request.params.jobId)).map(toActivityJobItemDto) }),
  });

  routes.post('/:jobId/items/:itemId/retry', {
    // A root admin retries an item or two by hand, not hundreds; retryActivityJob runs them all.
    access: { roles: [AccessRole.ROOT_ADMIN], limit: RequestLimitProfile.SENSITIVE },
    schema: {
      tags: ['Activity'],
      summary: 'Run one failed item of a background job again',
      description: 'Runs one failed item again on the same job (#4495): due now with its tries reset. No other item runs, a failed one included; the job is RUNNING until this one ends, and it then ends again by how all its items stand. Answers the job as its Activity row, and what the retry did. '
        + 'Don\'t use for: every failed item of the job (use `retryActivityJob`). '
        + 'An item that is not FAILED, or whose job is running or closed, answers 409 ACTIVITY_JOB_ITEM_NOT_FAILED, and one the job does not have 404 ACTIVITY_JOB_ITEM_NOT_FOUND. canRetry on an item says whether this route takes it.',
      operationId: 'retryActivityJobItem',
      params: schemaRef('ActivityJobItemParams'),
      response: { 200: schemaRef('ActivityJobRetryResponse'), 401: envelope, 403: envelope, 404: envelope, 409: envelope, 429: envelope },
    },
    handler: async (request: FastifyRequest<{ Params: ActivityJobItemParams }>): Promise<ActivityJobRetryResponse> => {
      const { itemId } = request.params;
      const { row, consequence } = await opts.activity.retriedItem(itemId, await opts.jobs.requeueFailedItem(request.params));
      request.log.info(
        { action: 'activity.jobItem.retried', data: { jobId: row.job.id, itemId, type: row.job.type, userId: requireAuthUser(request).userId } },
        'A root admin ran one failed item of a background job again',
      );
      return { job: toActivityJobDto(row), consequence };
    },
  });
}
