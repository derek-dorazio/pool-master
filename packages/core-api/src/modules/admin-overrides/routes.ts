/**
 * Root admin override routes (#3281), mounted at /api/v1/admin-overrides: one override with what
 * each action it offers now would do, and those actions. An override is entered by its fact's own
 * route (a kickoff, a period score); these act on one after it exists. Root admin only.
 */
import type { FastifyInstance } from 'fastify';
// Registers ErrorEnvelope, which this module's error responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
// Registers the named components these routes $ref.
import '@poolmaster/shared/dto/admin-overrides.dto';
import { AdminOverrideSubject, type AdminOverrideSubjectRef } from '@poolmaster/shared/domain';
import type { AdminOverrideKeepTogetherRequest, AdminOverrideNoteRequest, AdminOverrideTogetherRequest } from '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { toAdminOverrideActionResponse, toAdminOverrideResponse, toAdminOverrideSubjectRowResponse, toAdminOverrideTogetherResponse, toStandingAdminOverridesResponse } from '../../mappers/admin-overrides.mapper';
import { requireAuthUser } from '../../plugins/auth-guard';
import { AccessRole } from '../../plugins/route-access';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import type { AdminOverrideActions } from './admin-override-actions';

export interface AdminOverridesModuleOptions {
  adminOverrideActions: AdminOverrideActions;
}

const OVERRIDE_PARAMS = {
  type: 'object',
  required: ['overrideId'],
  properties: { overrideId: { type: 'string', format: 'uuid', description: 'The override (AdminOverrideDto.id), as a finding about it or its value\'s source names it.' } },
} as const;

const SUBJECT_ROW_PARAMS = {
  type: 'object',
  required: ['subject', 'subjectId'],
  properties: {
    subject: { type: 'string', enum: Object.values(AdminOverrideSubject), description: 'The kind of row its overrides hang on (StandingAdminOverrideRowDto.subject).' },
    subjectId: { type: 'string', format: 'uuid', description: 'The row\'s id (StandingAdminOverrideRowDto.subjectId): the Game, the side\'s result, the field row or the Season.' },
  },
} as const;

const ROW_NOT_FOUND = '404 ADMIN_OVERRIDE_ROW_NOT_FOUND when the row has no override a root admin can act on now, or its kind has no fact a root admin overrides.';

const ROW_CHANGED = '409 ADMIN_OVERRIDE_ROW_CHANGED when the row\'s values that offer the action now are not exactly those named (the feed came to agree with one, or another admin acted, since the read): nothing changes, and the row is read again.';

type SubjectRowParams = { subject: AdminOverrideSubject; subjectId: string };

const rowOf = (params: SubjectRowParams): AdminOverrideSubjectRef => ({ subject: params.subject, subjectId: params.subjectId });

const NOT_OFFERED = '404 ADMIN_OVERRIDE_NOT_FOUND. 409 ADMIN_OVERRIDE_ACTION_NOT_OFFERED when the override does not offer the action now (getAdminOverride lists what it offers).';

export function adminOverridesModule(fastify: FastifyInstance, opts: AdminOverridesModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const envelope = schemaRef('ErrorEnvelope');
  const errors = (...statuses: number[]) =>
    Object.fromEntries([401, 403, 429, ...statuses].map((status) => [status, envelope]));

  fastify.get('/standing', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Admin overrides'],
      summary: 'List standing root admin overrides',
      description: 'Every row with a standing override (OPEN or KEPT_OVER_FEED) of any fact in every league, one row per Game side, Game, field row or Season however many of its values are held, in the order of each row\'s oldest entry: what a root admin holds by hand. getAdminOverrideSubjectRow reads a row with what each value offers, and removeAdminOverrideSubjectRow and keepAdminOverrideSubjectRow act on it together. Each override names its league and event, what its fact holds now, what the feed last said against it, the latest sync run that raised a finding about it and its open finding. getAdminOverride reads one with the actions it offers. Read in a fixed number of queries, however many overrides.',
      operationId: 'listStandingAdminOverrides',
      response: { 200: schemaRef('StandingAdminOverridesResponse'), ...errors() },
    },
  }, async (_request, reply) => reply.send(toStandingAdminOverridesResponse(await opts.adminOverrideActions.listStanding())));

  fastify.get<{ Params: SubjectRowParams }>('/subjects/:subject/:subjectId', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Admin overrides'],
      summary: 'Get a row of root admin overrides',
      description: 'One of our rows a root admin acts on together (#3284 slices 7+8): a Game side (its period scores and final score), a Game (its kickoff), a field row (its ranking, seed, odds and status) or a Season. Every override of the row that offers something now, each as getAdminOverride reads it with its open finding: its standing overrides (only the values still held) and its fills the feed replaced while their finding is open. For Remove and for Keep, the values each takes together: what the confirm names, and the ids the action is sent. The same for every kind of row. Read in a fixed number of queries, and a stated few more for each value. ' + ROW_NOT_FOUND,
      operationId: 'getAdminOverrideSubjectRow',
      params: SUBJECT_ROW_PARAMS,
      response: { 200: schemaRef('AdminOverrideSubjectRowResponse'), ...errors(400, 404) },
    },
  }, async (request, reply) => reply.send(toAdminOverrideSubjectRowResponse(await opts.adminOverrideActions.subjectRow(rowOf(request.params)))));

  fastify.post<{ Params: SubjectRowParams; Body: AdminOverrideTogetherRequest }>('/subjects/:subject/:subjectId/removal', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Admin overrides'],
      summary: 'Remove a row\'s overrides together',
      description: 'Removes the row\'s overrides its read named for REMOVE_OVERRIDE (together[].adminOverrideIds), each as removeAdminOverride removes one, all or none: one Sync now of the event for every value whose feed value comes back by its sync, and one automatic Re-settle per settled slot however many values changed. Answers what it did to each and the Re-settles queued. ' + ROW_NOT_FOUND + ' ' + ROW_CHANGED + ' 409 ADMIN_OVERRIDE_YEAR_CLOSED when every contest its settled slot reaches is in a closed championship year.',
      operationId: 'removeAdminOverrideSubjectRow',
      params: SUBJECT_ROW_PARAMS,
      body: schemaRef('AdminOverrideTogetherRequest'),
      response: { 200: schemaRef('AdminOverrideTogetherResponse'), ...errors(400, 404, 409, 422) },
    },
  }, async (request, reply) => {
    const { userId, email } = requireAuthUser(request);
    return reply.send(toAdminOverrideTogetherResponse(await opts.adminOverrideActions.removeTogether(rowOf(request.params), request.body.adminOverrideIds, { userId, email })));
  });

  fastify.post<{ Params: SubjectRowParams; Body: AdminOverrideKeepTogetherRequest }>('/subjects/:subject/:subjectId/keep', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Admin overrides'],
      summary: 'Keep a row\'s corrections over the feed together',
      description: 'Keeps the row\'s corrections its read named for KEEP_OVERRIDE (together[].adminOverrideIds) over the feed values held against them, each as keepAdminOverride keeps one, with the one note, all or none. Answers what it did to each. ' + ROW_NOT_FOUND + ' ' + ROW_CHANGED,
      operationId: 'keepAdminOverrideSubjectRow',
      params: SUBJECT_ROW_PARAMS,
      body: schemaRef('AdminOverrideKeepTogetherRequest'),
      response: { 200: schemaRef('AdminOverrideTogetherResponse'), ...errors(400, 404, 409) },
    },
  }, async (request, reply) => reply.send(toAdminOverrideTogetherResponse(await opts.adminOverrideActions.keepTogether(rowOf(request.params), request.body.adminOverrideIds, { userId: requireAuthUser(request).userId, note: request.body.note }))));

  fastify.get<{ Params: { overrideId: string } }>('/:overrideId', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Admin overrides'],
      summary: 'Get a root admin override',
      description: 'One override of a fact the feed also writes: what its fact holds now, what the feed last said against it, and each action it offers now with what that action would do, which a confirm shows before the action is taken. A standing override offers REMOVE_OVERRIDE, and KEEP_OVERRIDE while it is an open correction the feed disagrees with; a fill the feed replaced offers PUT_VALUE_BACK (only for a fact a root admin may correct) and ACKNOWLEDGE_REPLACED_FILL while its finding is open. Read in a fixed number of queries. 404 ADMIN_OVERRIDE_NOT_FOUND.',
      operationId: 'getAdminOverride',
      params: OVERRIDE_PARAMS,
      response: { 200: schemaRef('AdminOverrideResponse'), ...errors(404) },
    },
  }, async (request, reply) => reply.send(toAdminOverrideResponse(await opts.adminOverrideActions.get(request.params.overrideId))));

  fastify.post<{ Params: { overrideId: string } }>('/:overrideId/removal', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Admin overrides'],
      summary: 'Remove a root admin override',
      description: 'Removes a standing override, as its REMOVE_OVERRIDE consequence says (removal): CLEARS_VALUE, a fill\'s value is cleared and the feed\'s next run writes whatever it states; SYNCS_FEED, a correction\'s value stays until the feed\'s sync writes the feed\'s, and that sync is queued here as Sync now queues it, offered only while Sync now would run it; WRITES_HELD_FEED_VALUE, where the event\'s sync would not run, the feed\'s value the correction held out is written now as that feed\'s value and its automatic Re-settle queued; WRITES_UNSTATED_VALUE, a correction holding out no feed value of a fact a row always holds (a field row\'s status), the fact\'s unstated value is written now and the feed\'s sync queued too while it would run (#3510). Any other correction whose event\'s sync would not run and that holds no feed value is not offered removal. The override closes carrying what it held, and its open FEED_DISAGREES_WITH_OVERRIDE finding resolves. Answers what it did. ' + NOT_OFFERED + ' 409 ADMIN_OVERRIDE_YEAR_CLOSED when every contest its settled slot reaches is in a closed championship year.',
      operationId: 'removeAdminOverride',
      params: OVERRIDE_PARAMS,
      response: { 200: schemaRef('AdminOverrideActionResponse'), ...errors(404, 409, 422) },
    },
  }, async (request, reply) => {
    const { userId, email } = requireAuthUser(request);
    return reply.send(toAdminOverrideActionResponse(await opts.adminOverrideActions.remove(request.params.overrideId, { userId, email })));
  });

  fastify.post<{ Params: { overrideId: string }; Body: AdminOverrideNoteRequest }>('/:overrideId/keep', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Admin overrides'],
      summary: 'Keep a correction over the feed',
      description: 'Keeps an open correction over the feed value held against it, with a note: that value is recorded as the one decided against, the override becomes KEPT_OVER_FEED and its FEED_DISAGREES_WITH_OVERRIDE finding resolves. The sync stays quiet until the feed sends another value, which opens it again. ' + NOT_OFFERED,
      operationId: 'keepAdminOverride',
      params: OVERRIDE_PARAMS,
      body: schemaRef('AdminOverrideNoteRequest'),
      response: { 200: schemaRef('AdminOverrideActionResponse'), ...errors(400, 404, 409) },
    },
  }, async (request, reply) => reply.send(toAdminOverrideActionResponse(await opts.adminOverrideActions.keep(request.params.overrideId, { userId: requireAuthUser(request).userId, note: request.body.note }))));

  fastify.post<{ Params: { overrideId: string }; Body: AdminOverrideNoteRequest }>('/:overrideId/put-back', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Admin overrides'],
      summary: 'Put a replaced fill\'s value back',
      description: 'Writes the value of a fill the feed replaced back over the feed\'s, as a new correction with the note, and resolves the fill\'s ADMIN_FILL_REPLACED finding. Offered only for a fact a root admin may correct, while that finding is open, nothing stands on the value and it differs from what the fact holds. ' + NOT_OFFERED,
      operationId: 'putBackAdminOverrideValue',
      params: OVERRIDE_PARAMS,
      body: schemaRef('AdminOverrideNoteRequest'),
      response: { 200: schemaRef('AdminOverrideActionResponse'), ...errors(400, 404, 409) },
    },
  }, async (request, reply) => reply.send(toAdminOverrideActionResponse(await opts.adminOverrideActions.putBack(request.params.overrideId, { userId: requireAuthUser(request).userId, note: request.body.note }))));

  fastify.post<{ Params: { overrideId: string } }>('/:overrideId/acknowledgement', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Admin overrides'],
      summary: 'Acknowledge a replaced fill',
      description: 'Acknowledges that the feed replaced a fill: its ADMIN_FILL_REPLACED finding resolves in the root admin\'s name and the feed\'s value stays. ' + NOT_OFFERED,
      operationId: 'acknowledgeAdminOverrideReplaced',
      params: OVERRIDE_PARAMS,
      response: { 200: schemaRef('AdminOverrideActionResponse'), ...errors(404, 409) },
    },
  }, async (request, reply) => reply.send(toAdminOverrideActionResponse(await opts.adminOverrideActions.acknowledge(request.params.overrideId, { userId: requireAuthUser(request).userId }))));
}
