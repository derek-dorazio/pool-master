/**
 * The "your email address was changed" email and its undo link (#903 A5).
 *
 * When an account's email changes, the old address hears about it, as it is the one place
 * someone who took the account over can't read. A password reset can't be its "wasn't you?" link:
 * a reset goes to the account's address, which is now the new one. So the email carries its own
 * link, which puts the old address back, replaces the password with a random one nobody knows
 * (whoever changed the address knew the old one) and signs the account out everywhere; the person
 * then sets a new password through the usual reset, which now reaches them.
 *
 * The link is a random 256-bit token stored only as its SHA-256, like a reset link, usable once
 * and live for 7 days. Using one cancels the account's links from later changes, so whoever made
 * a later change can't undo the undo; a link from an earlier change still works, so changing the
 * address twice can't shut the first owner out.
 *
 * The change, its undo link and the queued email to the old address are one transaction (#2680):
 * when any of them cannot be written, none is, and the caller gets the error with the old address
 * still in place. An address that never told its old owner would defeat the guard.
 */

import type { Clock } from '../../core/clock';
import bcrypt from 'bcryptjs';
import { randomBytes, randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import type { EmailChangeTransaction, UserRepository } from '@poolmaster/shared/db';
import { EMAIL_CHANGE_UNDO_LINK_DAYS, type ApiErrorCode } from '@poolmaster/shared/dto';
import { EmailSubjectKind, EmailMessageStatus, EmailTemplateKey, type User } from '@poolmaster/shared/domain';
import { emailRecipientOf, type EmailChangedBy, type EmailService } from '../email';
import { cancelOpenPasswordResetTokens, revokeUserSessions } from '../users/user-lifecycle';
import { forgettingReads, ReadMemoKey } from '../../core/request-read-memo';
import { updateUser, updateUsersWhere } from '../../adapters';
import { readPerMinuteLimit, SlidingWindowRateLimiter } from '../../core/sliding-window-rate-limiter';
import { BCRYPT_ROUNDS, hashResetToken } from './password-reset-service';

/** An account's undo rows older than this are deleted on its next email change. */
const UNDO_ROW_RETENTION_DAYS = 30;
/**
 * Per client address, per minute, per core-api task. As with reset links, the token's entropy is
 * what stops guessing. Override with `EMAIL_CHANGE_UNDOS_PER_MIN`.
 */
const DEFAULT_UNDOS_PER_MINUTE = 10;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

class EmailChangeUndoError extends Error {
  constructor(
    message: string,
    public readonly code: ApiErrorCode,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = 'EmailChangeUndoError';
  }
}

export interface EmailChange {
  /** The account before the change. */
  user: User;
  /** What the account's profile becomes, its new address included (and its username, when the save changes it), already normalised. */
  updates: { email: string; firstName: string; lastName: string; username?: string };
  changedBy: EmailChangedBy;
  changedAt: Date;
}

export interface EmailChangeUndoServiceDeps {
  users: Pick<UserRepository, 'findHolderOtherThan'>;
  prisma: PrismaClient;
  /** The change, its undo link and its notice's outbox write, in one transaction (#2680). */
  emailChanges: EmailChangeTransaction;
  email: Pick<EmailService, 'sendMany'>;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
  now: Clock;
  undosPerMinute?: number;
}

/** Owns the email-changed notice to the old address and its undo link. */
export class EmailChangeUndoService {
  private readonly now: Clock;
  private readonly undoLimiter: SlidingWindowRateLimiter;

  constructor(private readonly deps: EmailChangeUndoServiceDeps) {
    this.now = deps.now;
    this.undoLimiter = new SlidingWindowRateLimiter(
      deps.undosPerMinute ?? readPerMinuteLimit('EMAIL_CHANGE_UNDOS_PER_MIN', DEFAULT_UNDOS_PER_MINUTE),
      MINUTE_MS,
      this.now,
    );
  }

  /**
   * Changes the account's profile to `change.updates`, issues an undo link and queues it to the old
   * address, all in one transaction (#2680). A failed write throws, and nothing is changed.
   * Answers the account after the change.
   */
  async changeEmail(change: EmailChange): Promise<User> {
    const { user, updates, changedBy, changedAt } = change;
    const oldEmail = user.email;
    const token = randomBytes(32).toString('base64url');
    // Chosen here, so the email can be about the link before the link is written.
    const undoTokenId = randomUUID();
    let updated: User | undefined;
    const [email] = await this.deps.email.sendMany(EmailTemplateKey.EMAIL_CHANGED, [{
      to: { ...emailRecipientOf(user), email: oldEmail },
      about: { kind: EmailSubjectKind.EMAIL_CHANGE_UNDO_TOKEN, emailChangeUndoTokenId: undoTokenId },
      data: {
        firstName: updates.firstName,
        username: user.username,
        newEmail: updates.email,
        changedAt,
        changedBy,
        undoUrl: buildUndoUrl(this.deps.appBaseUrl, token),
        undoDays: EMAIL_CHANGE_UNDO_LINK_DAYS,
      },
    }], (records) => this.deps.emailChanges.run(async ({ users, undoTokens, emails }) => {
      updated = await users.update(user.id, updates);
      await undoTokens.issue({
        id: undoTokenId,
        userId: user.id,
        tokenHash: hashResetToken(token),
        oldEmail,
        expiresAt: new Date(changedAt.getTime() + EMAIL_CHANGE_UNDO_LINK_DAYS * DAY_MS),
        createdAt: changedAt,
        pruneBefore: new Date(changedAt.getTime() - UNDO_ROW_RETENTION_DAYS * DAY_MS),
      });
      return emails.recordMany(records);
    }));
    // sendMany writes through its record step whenever it has an email to record; if it ever
    // returned early instead, the address would be unchanged with no error, so that fails here.
    if (updated === undefined) throw new Error(`Recorded no email change for user ${user.id}`);
    if (email.status === EmailMessageStatus.SKIPPED) {
      this.deps.logger?.warn({
        action: 'userService.emailChanged.emailSkipped',
        data: { userId: user.id, reason: email.skipReason },
      }, 'Email changed email skipped by email settings or the allow list');
    } else {
      this.deps.logger?.info({
        action: 'userService.emailChanged.emailQueued',
        data: { userId: user.id, changedBy },
      }, 'Queued email changed email to the old address');
    }
    return updated;
  }

  /** Throws `EMAIL_CHANGE_UNDO_RATE_LIMITED` when this address has tried too many links. */
  assertUndoAllowed(clientAddress: string): void {
    if (this.undoLimiter.hit(clientAddress).allowed) return;
    this.deps.logger?.warn({
      action: 'authService.emailChangeUndo.rateLimited',
    }, 'Rejected email change undo: too many from this address');
    throw new EmailChangeUndoError('Too many tries. Wait a minute and try again.', 'EMAIL_CHANGE_UNDO_RATE_LIMITED', 429);
  }

  /**
   * Puts back the address a live link was sent to, replaces the password with a random one, cancels
   * the links from later changes and the open reset links, and signs the account out everywhere,
   * in one transaction. Unknown, used, cancelled and expired links are one answer,
   * `EMAIL_CHANGE_UNDO_LINK_INVALID`.
   * Due: a link's expiry has not come; and the links issued at or after this one, which it cancels.
   */
  async undo(token: string): Promise<void> {
    const tokenHash = hashResetToken(token);
    const now = this.now();
    const live = { tokenHash, usedAt: null, cancelledAt: null, expiresAt: { gt: now } };
    const link = await this.deps.prisma.emailChangeUndoToken.findFirst({
      where: live,
      select: { userId: true, oldEmail: true },
    });
    if (!link) this.rejectDeadLink();
    // Login takes an email or a username, so the address must be neither for any other account.
    if (await this.deps.users.findHolderOtherThan(link.oldEmail, link.userId)) this.rejectTakenAddress(link.userId);
    // Hashed before the transaction, as bcrypt is slow. Not a null hash: a reset treats an account
    // without one as passwordless and sends nothing.
    const unknownPasswordHash = await bcrypt.hash(randomBytes(32).toString('base64url'), BCRYPT_ROUNDS);

    let undone: boolean;
    try {
      undone = await forgettingReads(ReadMemoKey.user, () => this.deps.prisma.$transaction(async (tx) => {
        // The claim and the check are one statement, so two clicks at once cannot both win.
        const claimed = await tx.emailChangeUndoToken.updateMany({ where: live, data: { usedAt: now } });
        if (claimed.count !== 1) return false;
        const { createdAt } = await tx.emailChangeUndoToken.findUniqueOrThrow({ where: { tokenHash }, select: { createdAt: true } });
        await tx.emailChangeUndoToken.updateMany({
          where: { userId: link.userId, usedAt: null, cancelledAt: null, createdAt: { gte: createdAt } },
          data: { cancelledAt: now },
        });
        await updateUser(tx, link.userId, { email: link.oldEmail });
        // An account that signs in without a password stays without one.
        await updateUsersWhere(tx, { id: link.userId, passwordHash: { not: null } }, { passwordHash: unknownPasswordHash });
        await cancelOpenPasswordResetTokens(tx, link.userId, now);
        await revokeUserSessions(tx, link.userId, this.now());
        return true;
      }));
    } catch (err) {
      // Another account took the address between the check above and this write.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') this.rejectTakenAddress(link.userId);
      throw err;
    }
    if (!undone) this.rejectDeadLink();
    this.deps.logger?.info({
      action: 'authService.emailChangeUndo.confirmed',
      data: { userId: link.userId },
    }, 'Put back the old email address, replaced the password and signed the account out everywhere');
  }

  private rejectTakenAddress(userId: string): never {
    this.deps.logger?.warn({
      action: 'authService.emailChangeUndo.addressTaken',
      data: { userId },
    }, 'Rejected email change undo: another account has the old address now');
    throw new EmailChangeUndoError(
      'Another account uses that email address now, so it can\'t be put back.',
      'EMAIL_CHANGE_UNDO_ADDRESS_TAKEN',
      409,
    );
  }

  private rejectDeadLink(): never {
    this.deps.logger?.warn({
      action: 'authService.emailChangeUndo.linkInvalid',
    }, 'Rejected email change undo with a dead link');
    throw new EmailChangeUndoError(
      'This link has expired or has already been used.',
      'EMAIL_CHANGE_UNDO_LINK_INVALID',
      400,
    );
  }
}

/** The token rides in the URL fragment, as a reset link's does, so it stays out of server logs. */
function buildUndoUrl(appBaseUrl: string, token: string): string {
  return `${appBaseUrl}/undo-email-change#token=${token}`;
}
