/**
 * The root admin's Notifications page (#1870), mounted at /api/v1/platform/emails:
 *   GET  /                                  — every system email with its sends of the last 30 days
 *   GET  /:templateKey/latest-send          — the latest send that still keeps its content
 *   POST /:templateKey/latest-send/send-to-me — a copy of that send to the calling admin
 * An email's On/Off status is changed with the EMAIL_CONFIG settings update.
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  SystemEmailLatestSendResponse,
  SystemEmailListResponse,
  SystemEmailResendResponse,
} from '@poolmaster/shared/dto';
import { EmailTemplateKey } from '@poolmaster/shared/domain';
// Registers ErrorEnvelope, which this module's error responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto/system-emails.dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { requireAuthUser } from '../../plugins/auth-guard';
import { toSystemEmailDto, toSystemEmailLatestSendDto, toSystemEmailResendDto } from '../../mappers';
import type { SystemEmailAdminService } from './system-email-admin-service';
import type { SystemEmailTemplateKey } from './system-email-templates';
import { AccessRole } from '../../plugins/route-access';

const NOT_SENT = ' 404 SYSTEM_EMAIL_NOT_SENT when no send of the email in the last 30 days still keeps its content: never sent, '
  + 'content cleared 7 days after sending, or an email that carries a secret (a password reset) and keeps none.';

const TEMPLATE_PARAMS = {
  type: 'object',
  required: ['templateKey'],
  properties: { templateKey: { type: 'string', enum: Object.values(EmailTemplateKey) } },
};

type TemplateParams = { Params: { templateKey: SystemEmailTemplateKey } };

function errors(...statuses: number[]) {
  const envelope = schemaRef('ErrorEnvelope');
  return Object.fromEntries(statuses.map((status) => [status, envelope]));
}

export interface SystemEmailModuleOptions {
  systemEmails: SystemEmailAdminService;
}

export function systemEmailModule(fastify: FastifyInstance, opts: SystemEmailModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);
  const tags = ['Platform'];
  const { systemEmails } = opts;

  fastify.get('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags,
      summary: 'List the system emails',
      description: 'Every system email, one per template key, with its plan feature, its On/Off status, how many were sent in the last 30 days, '
        + 'and when the last send and the newest send a preview can show went. Root admin only.',
      operationId: 'listSystemEmails',
      response: { 200: schemaRef('SystemEmailListResponse'), ...errors(401, 403) },
    },
    handler: async (): Promise<SystemEmailListResponse> => ({
      emails: (await systemEmails.list()).map(toSystemEmailDto),
    }),
  });

  fastify.get('/:templateKey/latest-send', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags,
      summary: 'Get a system email\'s latest send',
      description: 'The newest send of the email whose subject and HTML the outbox still keeps, exactly as it went, with its recipient masked. '
        + 'Root admin only.' + NOT_SENT,
      operationId: 'getSystemEmailLatestSend',
      params: TEMPLATE_PARAMS,
      response: { 200: schemaRef('SystemEmailLatestSendResponse'), ...errors(400, 401, 403, 404) },
    },
    handler: async (request: FastifyRequest<TemplateParams>): Promise<SystemEmailLatestSendResponse> => (
      toSystemEmailLatestSendDto(await systemEmails.latestSend(request.params.templateKey))
    ),
  });

  fastify.post('/:templateKey/latest-send/send-to-me', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags,
      summary: 'Send me a system email\'s latest send',
      description: 'Queues a copy of the latest send (same sender, subject and HTML) to the calling root admin\'s own address through the outbox, '
        + 'a new email each press. It obeys "Send system email", the email\'s own switch, "Only send to" and the suppression list, '
        + 'and answers QUEUED or SKIPPED with the reason. Root admin only.' + NOT_SENT,
      operationId: 'sendSystemEmailLatestSendToMe',
      params: TEMPLATE_PARAMS,
      response: { 200: schemaRef('SystemEmailResendResponse'), ...errors(400, 401, 403, 404) },
    },
    handler: async (request: FastifyRequest<TemplateParams>): Promise<SystemEmailResendResponse> => (
      toSystemEmailResendDto(await systemEmails.sendLatestTo(request.params.templateKey, requireAuthUser(request).userId))
    ),
  });
}
