/**
 * The "your password was changed" email (#848). It tells a
 * person whose account was taken over that something happened, so it goes after a reset by link
 * and after an own password change, but not after a root admin's reset, which already involves
 * a person.
 *
 * Written to the outbox in the password change's own unit of work, and sent after it commits: a
 * delivery that fails never undoes the change. A failure to write it throws, so the change rolls
 * back with it and the person is told (#3646): on Postgres a failed write inside the transaction
 * aborts it, so catching one would answer success for a password never changed.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { UserRepository } from '@poolmaster/shared/db';
import { NO_EMAIL_SUBJECT, EmailMessageStatus, EmailTemplateKey } from '@poolmaster/shared/domain';
import { emailRecipientOf, type EmailService } from '../email';

export class PasswordChangedNotifier {
  constructor(
    private readonly users: Pick<UserRepository, 'findById'>,
    private readonly email: EmailService,
    private readonly appBaseUrl: string,
    private readonly logger?: FastifyBaseLogger,
  ) {}

  /**
   * Queues the email that tells a person their password changed, in the change's own unit of work:
   * after a reset by link and after an own password change. Queues nothing for a user who no longer
   * exists.
   */
  async notify(userId: string, changedAt: Date): Promise<void> {
    const user = await this.users.findById(userId);
    if (!user) return;
    const email = await this.email.send(EmailTemplateKey.PASSWORD_CHANGED, {
      to: emailRecipientOf(user),
      // Sent once, by the change itself: nothing to record it against.
      about: NO_EMAIL_SUBJECT,
      data: {
        firstName: user.firstName,
        username: user.username,
        changedAt,
        forgotPasswordUrl: `${this.appBaseUrl}/forgot-password`,
      },
    });
    if (email.status === EmailMessageStatus.SKIPPED) {
      this.logger?.warn({
        action: 'authService.passwordChanged.emailSkipped',
        data: { userId, reason: email.skipReason },
      }, 'Password changed email skipped by email settings or the allow list');
      return;
    }
    this.logger?.info({
      action: 'authService.passwordChanged.emailQueued',
      data: { userId },
    }, 'Queued password changed email');
  }
}
