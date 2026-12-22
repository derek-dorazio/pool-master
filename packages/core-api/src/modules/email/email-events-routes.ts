/**
 * The SNS endpoint for SES delivery events (#844 slice 4):
 *   POST /ses-events — public; the SNS signature and the topic are its whole authority
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { SnsMessage } from '@poolmaster/shared/dto';
// Registers ErrorEnvelope and SuccessResponse, which this module's responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
import '@poolmaster/shared/dto/common.dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
// Registers the named components this module's routes $ref (#192); the verifier reads its schema.
import { SnsMessageSchema } from '@poolmaster/shared/dto/email-events.dto';
import { sendError } from '../../core/error-handler';
import { leavingTheProcess } from '../../core/outbound';
import type { EmailDeliveryEvents } from './email-delivery-events';
import { isSnsUrl, SNS_FETCH_TIMEOUT_MS, type SnsMessageVerifier } from './sns-message-verifier';
import { AccessRole, type DeliveryVerifier } from '../../plugins/route-access';

export interface EmailEventsModuleOptions {
  deliveryEvents: EmailDeliveryEvents;
  verifier: SnsMessageVerifier;
  /** The SNS topic SES publishes this environment's events to; unset where SES events are off. */
  topicArn: string | undefined;
  /** Visits the SubscribeURL of a verified subscription confirmation. */
  confirmSubscription: (subscribeUrl: string) => Promise<void>;
}

export function emailEventsModule(fastify: FastifyInstance, opts: EmailEventsModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  // SNS posts its JSON as text/plain; within this module, read it as JSON.
  fastify.addContentTypeParser('text/plain', { parseAs: 'string' }, (_request, body, done) => {
    try {
      done(null, JSON.parse(body as string));
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  const { confirmSubscription } = opts;
  const fromSesEventsTopic = snsDeliveryVerifier(opts);

  fastify.post<{ Body: SnsMessage }>('/ses-events', {
    // #844 — posted by Amazon SNS: the signature and this environment's topic are its whole authority.
    access: { roles: [AccessRole.WEBHOOK_SIGNED], verify: fromSesEventsTopic },
    // A subscription confirmation visits SNS, which a unit of work refuses (#3005); a delivery
    // event's writes open their own unit in `EmailDeliveryEvents.record`.
    config: { unitOfWork: 'own' },
    schema: {
      tags: ['Email'],
      summary: 'Receive an SES delivery event from SNS',
      description:
        'Public; called by Amazon SNS, never by the app. The message must come from this environment\'s SES events topic and carry a valid SNS signature from a certificate on the sns.<region>.amazonaws.com host of the topic\'s region, and be at most an hour old, or the answer is 403 EMAIL_EVENT_UNVERIFIED. A subscription confirmation is confirmed. A notification carries one SES event: a delivery marks the email DELIVERED; a permanent bounce marks it BOUNCED and a complaint COMPLAINED, and both stop the app from emailing that address again; a rejection marks it FAILED. A transient bounce changes nothing. An event for an email this environment did not send changes no email\'s status, though a permanent bounce or complaint still stops the app from emailing that address. Both still answer 200, so SNS does not retry them.',
      operationId: 'receiveSesEvent',
      body: schemaRef('SnsMessage'),
      response: {
        200: schemaRef('SuccessResponse'),
        400: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
  }, async (request: FastifyRequest<{ Body: SnsMessage }>, reply: FastifyReply) => {
    const logger = request.contextLogger;
    const message = request.body;
    switch (message.Type) {
      case 'SubscriptionConfirmation': {
        if (!message.SubscribeURL || !isSnsUrl(message.SubscribeURL)) {
          return sendError(reply, 403, 'EMAIL_EVENT_UNVERIFIED', 'The subscription confirmation has no SNS subscribe URL.');
        }
        await confirmSubscription(message.SubscribeURL);
        logger.info({ action: 'email.deliveryEvent.subscribed', data: { topicArn: message.TopicArn } }, 'Confirmed the SES events subscription');
        break;
      }
      case 'UnsubscribeConfirmation':
        logger.warn({ action: 'email.deliveryEvent.unsubscribed', data: { topicArn: message.TopicArn } }, 'SNS reports the SES events subscription was removed');
        break;
      case 'Notification':
        await opts.deliveryEvents.record(message.Message, logger);
        break;
    }
    return reply.status(200).send({ success: true });
  });
}

/**
 * Admits only a message signed by SNS for this environment's SES events topic. A body that is not
 * an SNS message carries no signature, so it is refused the same way, before its shape is checked.
 */
function snsDeliveryVerifier(opts: Pick<EmailEventsModuleOptions, 'topicArn' | 'verifier'>): DeliveryVerifier {
  return {
    async verify(request: FastifyRequest, reply: FastifyReply): Promise<void> {
      const parsed = SnsMessageSchema.safeParse(request.body);
      const message = parsed.success ? parsed.data : undefined;
      if (opts.topicArn && message?.TopicArn === opts.topicArn && await opts.verifier.verify(message)) return;
      const logger = request.contextLogger;
      logger.warn({
        action: 'email.deliveryEvent.unverified',
        data: { type: message?.Type ?? null, topicArn: message?.TopicArn ?? null, configured: Boolean(opts.topicArn) },
      }, 'Refused an SNS message that is not from this environment\'s SES events topic');
      await sendError(reply, 403, 'EMAIL_EVENT_UNVERIFIED', 'This message is not from the SES events topic.');
    },
  };
}

/**
 * Confirms an SNS subscription by visiting its subscribe URL. Leaves the process, so it is refused
 * inside a unit of work (#3005); the route that calls it opens none. `fetchUrl` is the transport.
 */
export function visitSubscribeUrl(subscribeUrl: string, fetchUrl: typeof fetch = fetch): Promise<void> {
  return leavingTheProcess('sns.confirmSubscription', async () => {
    const response = await fetchUrl(subscribeUrl, { signal: AbortSignal.timeout(SNS_FETCH_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`Confirming the SNS subscription answered ${String(response.status)}`);
  });
}
