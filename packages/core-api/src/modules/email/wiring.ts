/**
 * Builds the app's email outbox (#844): the email service that records each email and the
 * sender that sends them, over one transport and one table. index.ts starts the sender's timer;
 * the integration app starts none, but a queued email still wakes the sender, so it is sent.
 */

import { systemClock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { EmailConfig } from '@poolmaster/shared/dto';
import type { EmailMessageDelivery, EmailMessageRepository, EmailOptOutRepository, EmailSuppressionRepository, EmailTemplateDefinitionReader, UserRepository } from '@poolmaster/shared/db';
import type { Credential, Deployment, SmtpLogin } from '../../core/config';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { EmailDeliveryEvents } from './email-delivery-events';
import { EmailMessageRetention } from './email-message-retention';
import { EmailPreferencesService } from './email-preferences-service';
import { EmailSender, type EmailSenderTuning } from './email-sender';
import { createEmailService, type EmailService } from './email-service';
import { EmailTestService, type EmailTestServiceOptions } from './email-test-service';
import { SystemEmailAdminService } from './system-email-admin-service';
import { createMailDeliveryProvider, mailDeliveryConfig } from './mail-delivery';
import { UnsubscribeTokens } from './unsubscribe-tokens';

export interface EmailOutbox {
  email: EmailService;
  sender: EmailSender;
  /** Records what SES reports after it accepts an email. */
  deliveryEvents: EmailDeliveryEvents;
  /** Which categories of email each user gets, and the unsubscribe their links lead to. */
  preferences: EmailPreferencesService;
  /** The root admin's test email from the Email settings. */
  test: EmailTestService;
  /** The nightly cleanup's step that deletes emails past their retention period. */
  retention: EmailMessageRetention;
  /** The root admin's Notifications page: every email's recent sends, its latest send, a copy to the admin. */
  systemEmails: SystemEmailAdminService;
}

/** The ports the outbox reads and writes, named as the composition root names them (#3004). */
export interface EmailPorts {
  /** What each system email is (#4441). */
  readonly emailTemplateDefinitions: EmailTemplateDefinitionReader;
  readonly emailMessages: Pick<EmailMessageRepository, 'clearContentCreatedBetween' | 'countRecordedByLeagueSince' | 'deleteBatchCreatedBefore' | 'findById' | 'findLatestSentWithContent' | 'findLatestStateByInvitations' | 'findLeaguesTold' | 'findTold' | 'record' | 'recordDeliveryOutcome' | 'recordMany' | 'summarizeSentSince'>;
  readonly emailOptOuts: EmailOptOutRepository;
  readonly emailSuppressions: EmailSuppressionRepository;
  readonly users: Pick<UserRepository, 'findById'>;
}

/** The outbox's part of the system config. */
export interface EmailOutboxTuning {
  sender: EmailSenderTuning;
  /** How a root admin's test email waits for its first try. */
  test: EmailTestServiceOptions['settle'];
  /** What the nightly cleanup deletes of the outbox's rows. */
  retention: { keptDays: number; deleteBatchSize: number };
}

export function createEmailOutbox(options: {
  ports: EmailPorts;
  /** The sender's side of the outbox, handed on to the sender and nothing else. */
  delivery: EmailMessageDelivery;
  /** The unit of work a root admin's test email is recorded in: the composition root's, over the app's client. */
  unitOfWork: EmailTestServiceOptions['unitOfWork'];
  readConfig: () => EmailConfig;
  planEntitlements: Pick<PlanEntitlementsService, 'forPlan' | 'featureStartsAt'>;
  /** Where this runs: how mail goes out, and the address its links open. */
  deployment: Pick<Deployment, 'environment' | 'appBaseUrl' | 'mail'>;
  logger?: FastifyBaseLogger;
  /**
   * False on an API-only task (#1186): a queued email waits for the worker's sender rather than
   * waking this task's, which never starts. True unless set.
   */
  wakesSender?: boolean;
  tuning: EmailOutboxTuning;
  /** Signs the links that stop an email. */
  jwtSecret: Credential;
  /** The mail server's sign-in, used where the emails go out by SMTP; null for one that takes none. */
  smtpLogin: SmtpLogin | null;
}): EmailOutbox {
  const { deployment } = options;
  const mailConfig = mailDeliveryConfig(deployment.mail, options.tuning.sender.sendLimitMs, options.smtpLogin);
  const transport = createMailDeliveryProvider(mailConfig, options.logger);
  const { emailMessages: messages, emailSuppressions: suppressions, emailOptOuts: optOuts, emailTemplateDefinitions, users } = options.ports;
  const unsubscribeTokens = new UnsubscribeTokens(options.jwtSecret);
  const sender = new EmailSender({ now: systemClock,
    emailTemplateDefinitions,
    delivery: options.delivery,
    messages,
    transport,
    readConfig: options.readConfig,
    logger: options.logger,
    tuning: options.tuning.sender,
  });
  const wakesSender = options.wakesSender ?? true;
  const email = createEmailService(options.ports, { now: systemClock,
    unsubscribe: { tokens: unsubscribeTokens, appBaseUrl: deployment.appBaseUrl },
    providerName: transport.providerName,
    readConfig: options.readConfig,
    planEntitlements: options.planEntitlements,
    senderAddress: mailConfig.fromEmail,
    onQueued: wakesSender ? () => { sender.wake(); } : undefined,
    logger: options.logger,
  });
  const deliveryEvents = new EmailDeliveryEvents({ messages, suppressions, unitOfWork: options.unitOfWork, logger: options.logger });
  const preferences = new EmailPreferencesService({
    users,
    optOuts,
    suppressions,
    tokens: unsubscribeTokens,
    logger: options.logger,
  });
  const test = new EmailTestService({ now: systemClock,
    email,
    sender: wakesSender ? sender : undefined,
    messages,
    users,
    environment: deployment.environment,
    settle: options.tuning.test,
    unitOfWork: options.unitOfWork,
  });
  const retention = new EmailMessageRetention(messages, options.tuning.retention.keptDays, options.tuning.retention.deleteBatchSize);
  const systemEmails = new SystemEmailAdminService({ now: systemClock,
    emailTemplateDefinitions,
    messages,
    users,
    email,
    planEntitlements: options.planEntitlements,
    readConfig: options.readConfig,
  });
  return { email, sender, deliveryEvents, preferences, test, retention, systemEmails };
}
