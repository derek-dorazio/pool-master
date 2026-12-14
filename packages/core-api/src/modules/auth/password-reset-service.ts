/**
 * Password recovery by email (#847).
 *
 * A person who forgot their password asks for a link by email or username, and the link sets a
 * new one. The link is the whole authority, so it is a random 256-bit token stored only as its
 * SHA-256, usable once, live for 10 minutes, and cancelled by a newer request or any password
 * change. SHA-256 is enough because the token has 256 bits of entropy; bcrypt is for
 * low-entropy secrets like passwords.
 *
 * The request never says whether an account matched: the handler answers before this service
 * looks anything up, and every outcome here (sent, no match, over the per-account limit, send
 * failed) is only logged.
 */

import type { Clock } from '../../core/clock';
import bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import type { UserRepository } from '@poolmaster/shared/db';
import { updateUser } from '../../adapters';
import { PASSWORD_RESET_LINK_MINUTES, type ApiErrorCode } from '@poolmaster/shared/dto';
import { EmailSubjectKind, EmailMessageStatus, EmailTemplateKey, PasswordResetLinkOutcome, type User } from '@poolmaster/shared/domain';
import { emailRecipientOf, type EmailService } from '../email';
import { cancelOpenPasswordResetTokens, revokeUserSessions } from '../users/user-lifecycle';
import { forgettingReads, ReadMemoKey } from '../../core/request-read-memo';
import { readPerMinuteLimit, SlidingWindowRateLimiter } from '../../core/sliding-window-rate-limiter';
import { PasswordChangedNotifier } from './password-changed-notifier';

/** Reset emails one account may be sent per hour. Over it the request still answers 202. */
const RESET_EMAILS_PER_ACCOUNT_PER_HOUR = 3;
/** An account's reset rows older than this are deleted on its next request. */
const RESET_ROW_RETENTION_DAYS = 30;
/**
 * Per client address, per minute, per core-api task. The token's entropy, not this limit, is
 * what stops guessing, so a per-task ceiling (doubled with two tasks) is enough. Override with
 * `PASSWORD_RESET_REQUESTS_PER_MIN` and `PASSWORD_RESET_CONFIRMS_PER_MIN`, remembering they are
 * per process.
 */
const DEFAULT_REQUESTS_PER_MINUTE = 5;
const DEFAULT_CONFIRMS_PER_MINUTE = 10;
export const BCRYPT_ROUNDS = 12;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

class PasswordResetError extends Error {
  constructor(
    message: string,
    public readonly code: ApiErrorCode,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = 'PasswordResetError';
  }
}

export interface PasswordResetServiceDeps {
  users: UserRepository;
  prisma: PrismaClient;
  email: EmailService;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
  now: Clock;
  requestsPerMinute?: number;
  confirmsPerMinute?: number;
}

/** Owns password recovery: the reset link, its token and setting the new password. */
export class PasswordResetService {
  private readonly now: Clock;
  private readonly requestLimiter: SlidingWindowRateLimiter;
  private readonly confirmLimiter: SlidingWindowRateLimiter;
  private readonly passwordChanged: PasswordChangedNotifier;

  constructor(private readonly deps: PasswordResetServiceDeps) {
    this.now = deps.now;
    this.passwordChanged = new PasswordChangedNotifier(
      deps.users,
      deps.email,
      deps.appBaseUrl,
      deps.logger,
    );
    this.requestLimiter = new SlidingWindowRateLimiter(
      deps.requestsPerMinute
        ?? readPerMinuteLimit('PASSWORD_RESET_REQUESTS_PER_MIN', DEFAULT_REQUESTS_PER_MINUTE),
      MINUTE_MS,
      this.now,
    );
    this.confirmLimiter = new SlidingWindowRateLimiter(
      deps.confirmsPerMinute
        ?? readPerMinuteLimit('PASSWORD_RESET_CONFIRMS_PER_MIN', DEFAULT_CONFIRMS_PER_MINUTE),
      MINUTE_MS,
      this.now,
    );
  }

  /** Throws `PASSWORD_RESET_RATE_LIMITED` when this address has asked for too many links. */
  assertRequestAllowed(clientAddress: string): void {
    this.assertAddressAllowed(this.requestLimiter, clientAddress, 'request');
  }

  /** Throws `PASSWORD_RESET_RATE_LIMITED` when this address has tried too many links. */
  assertConfirmAllowed(clientAddress: string): void {
    this.assertAddressAllowed(this.confirmLimiter, clientAddress, 'confirm');
  }

  /**
   * Issues a link and emails it, when `identifier` (already trimmed and lower-cased by the DTO)
   * names an account with a password that is under its hourly limit. Never throws for any of
   * those outcomes and never reports which one happened, so the caller can answer the same way
   * for all of them.
   */
  async requestReset(identifier: string): Promise<void> {
    const logger = this.deps.logger;
    try {
      const user = await this.deps.users.findByIdentifier(identifier);
      if (!user) {
        logger?.warn({
          action: 'authService.passwordReset.unmatched',
        }, 'Password reset requested for no matching account');
        return;
      }
      await this.sendResetLink(user);
    } catch (err) {
      // The caller has already been answered; a failure here only ever reaches the log.
      logger?.error({
        action: 'authService.passwordReset.requestFailed',
        err,
      }, 'Password reset request failed after the reply');
    }
  }

  /**
   * Issues a link to `user` and emails it, unless the account signs in without a password or is
   * over its hourly limit (#849: also how a root admin resets a password). Says which happened,
   * and logs it; a person asking on sign in is never told.
   * Due: the account's hourly send limit counts the links issued in the last hour; retention deletes its links past the kept days.
   */
  async sendResetLink(user: User): Promise<PasswordResetLinkOutcome> {
    const logger = this.deps.logger;
    const credentials = await this.deps.prisma.user.findUnique({
      where: { id: user.id },
      select: { passwordHash: true },
    });
    if (!credentials?.passwordHash) {
      logger?.warn({
        action: 'authService.passwordReset.passwordless',
        data: { userId: user.id },
      }, 'Password reset requested for an account that signs in without a password');
      return PasswordResetLinkOutcome.NO_PASSWORD;
    }

    const now = this.now();
    const issuedThisHour = await this.deps.prisma.passwordResetToken.count({
      where: { userId: user.id, createdAt: { gt: new Date(now.getTime() - HOUR_MS) } },
    });
    if (issuedThisHour >= RESET_EMAILS_PER_ACCOUNT_PER_HOUR) {
      logger?.warn({
        action: 'authService.passwordReset.accountRateLimited',
        data: { userId: user.id, issuedThisHour },
      }, 'Password reset not sent: account is over its hourly limit');
      return PasswordResetLinkOutcome.ACCOUNT_RATE_LIMITED;
    }

    const token = randomBytes(32).toString('base64url');
    const issued = await this.deps.prisma.$transaction(async (tx) => {
      await tx.passwordResetToken.deleteMany({
        where: {
          userId: user.id,
          createdAt: { lt: new Date(now.getTime() - RESET_ROW_RETENTION_DAYS * DAY_MS) },
        },
      });
      // One live link per account: a new request cancels the earlier ones.
      await cancelOpenPasswordResetTokens(tx, user.id, now);
      return tx.passwordResetToken.create({
        select: { id: true },
        data: {
          userId: user.id,
          tokenHash: hashResetToken(token),
          expiresAt: new Date(now.getTime() + PASSWORD_RESET_LINK_MINUTES * MINUTE_MS),
          createdAt: now,
        },
      });
    });
    logger?.info({
      action: 'authService.passwordReset.requested',
      data: { userId: user.id },
    }, 'Issued password reset link');

    // Queuing wakes the sender, so the email goes out at once; the link is dead in 10 minutes.
    const email = await this.deps.email.send(EmailTemplateKey.PASSWORD_RESET, {
      to: emailRecipientOf(user),
      about: { kind: EmailSubjectKind.PASSWORD_RESET_TOKEN, passwordResetTokenId: issued.id },
      data: {
        firstName: user.firstName,
        username: user.username,
        resetUrl: buildResetUrl(this.deps.appBaseUrl, token),
        expiresInMinutes: PASSWORD_RESET_LINK_MINUTES,
      },
    });
    if (email.status === EmailMessageStatus.SKIPPED) {
      logger?.warn({
        action: 'authService.passwordReset.emailSkipped',
        data: { userId: user.id, reason: email.skipReason },
      }, 'Password reset email skipped by email settings or the allow list');
      return PasswordResetLinkOutcome.EMAIL_SKIPPED;
    }
    logger?.info({
      action: 'authService.passwordReset.emailQueued',
      data: { userId: user.id },
    }, 'Queued password reset email');
    return PasswordResetLinkOutcome.SENT;
  }

  /**
   * Sets a new password with a live link, then cancels the account's other links and signs it
   * out everywhere, all in one transaction. Unknown, used, cancelled and expired links are one
   * answer, `PASSWORD_RESET_LINK_INVALID`: telling them apart helps nobody and leaks a little.
   * Due: a link's expiry has not come.
   */
  async confirmReset(token: string, newPassword: string, confirmNewPassword: string): Promise<void> {
    if (newPassword !== confirmNewPassword) {
      throw new PasswordResetError(
        'New password confirmation does not match.',
        'PASSWORD_CONFIRMATION_MISMATCH',
        400,
      );
    }
    const tokenHash = hashResetToken(token);
    const now = this.now();
    // A cheap look before the costly hash, so dead links do not pay for bcrypt. The conditional
    // claim below is still what guards the race.
    const live = await this.deps.prisma.passwordResetToken.findUnique({
      where: { tokenHash, usedAt: null, cancelledAt: null, expiresAt: { gt: now } },
      select: { id: true },
    });
    if (!live) this.rejectDeadLink();
    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);

    const userId = await forgettingReads(ReadMemoKey.user, () => this.deps.prisma.$transaction(async (tx) => {
      // The claim and the check are one statement, so two clicks at once cannot both win.
      const claimed = await tx.passwordResetToken.updateMany({
        where: { tokenHash, usedAt: null, cancelledAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) return null;
      const { userId: claimedUserId } = await tx.passwordResetToken.findUniqueOrThrow({
        where: { tokenHash },
        select: { userId: true },
      });
      await updateUser(tx, claimedUserId, { passwordHash });
      await cancelOpenPasswordResetTokens(tx, claimedUserId, now);
      await revokeUserSessions(tx, claimedUserId, this.now());
      return claimedUserId;
    }));

    if (!userId) this.rejectDeadLink();
    this.deps.logger?.info({
      action: 'authService.passwordReset.confirmed',
      data: { userId },
    }, 'Reset password with a reset link and signed the account out everywhere');
    await this.passwordChanged.notify(userId, now);
  }

  private rejectDeadLink(): never {
    this.deps.logger?.warn({
      action: 'authService.passwordReset.linkInvalid',
    }, 'Rejected password reset with a dead link');
    throw new PasswordResetError(
      'This reset link has expired or has already been used.',
      'PASSWORD_RESET_LINK_INVALID',
      400,
    );
  }

  private assertAddressAllowed(
    limiter: SlidingWindowRateLimiter,
    clientAddress: string,
    step: 'request' | 'confirm',
  ): void {
    const { allowed } = limiter.hit(clientAddress);
    if (allowed) return;
    this.deps.logger?.warn({
      action: 'authService.passwordReset.rateLimited',
      data: { step },
    }, 'Rejected password reset call: too many from this address');
    throw new PasswordResetError(
      'Too many tries. Wait a minute and try again.',
      'PASSWORD_RESET_RATE_LIMITED',
      429,
    );
  }
}

/** The stored form of a reset token: SHA-256, hex. */
export function hashResetToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * The token rides in the URL fragment, which browsers never send to a server, so it stays out of
 * CloudFront and API logs and out of `Referer` headers.
 */
function buildResetUrl(appBaseUrl: string, token: string): string {
  return `${appBaseUrl}/reset-password#token=${token}`;
}
