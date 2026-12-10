/**
 * #847 — the parts of password recovery that need no database: the per-address limits, the
 * reply-before-lookup order of the request handler, the reset email, and that a failure after
 * the reply never reaches the caller. Link issue, claim, expiry and cancel run against Postgres
 * in tests/integration/core-api/password-reset.integration.ts.
 */
import { expect } from '@jest/globals';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { readPerMinuteLimit, SlidingWindowRateLimiter } from '../../../packages/core-api/src/core/sliding-window-rate-limiter';
import {
  PasswordResetService,
} from '../../../packages/core-api/src/modules/auth/password-reset-service';
import { EmailChangeUndoService } from '../../../packages/core-api/src/modules/auth/email-change-undo-service';
import { AuthService } from '../../../packages/core-api/src/modules/auth/auth-service';
import { SignInRateLimit } from '../../../packages/core-api/src/modules/auth/sign-in-rate-limit';
import { createAuthHandlers } from '../../../packages/core-api/src/modules/auth/handler';
import {
  EMAIL_SETTINGS,
  EmailService,
  renderSystemEmailTemplate,
} from '../../../packages/core-api/src/modules/email';
import { PASSWORD_RESET_LINK_MINUTES, type EmailConfig, type PasswordResetRequest } from '../../../packages/shared/dto';
import { PasswordChangedNotifier } from '../../../packages/core-api/src/modules/auth/password-changed-notifier';
import { inMemoryEmailMessages, inMemoryEmailOptOuts, inMemoryEmailSuppressions } from '../../support/in-memory-email-messages';
import { TEST_UNSUBSCRIBE, TEST_PLAN_ENTITLEMENTS } from '../../support/email-service';
import { AuthProvider, EmailSubjectKind, type User } from '../../../packages/shared/domain';
import { fakeUserRepo } from '../../support/repo-fakes';
import { asPrismaClient } from '../../support/prisma-double';
import { fakeLogger } from '../../support/fake-logger';
import { stubInstance } from '../../support/stub-instance';
import { asFastifyReply, asFastifyRequest } from '../../support/fastify-doubles';

const USER: User = {
  id: 'user-1',
  email: 'riley@example.com',
  username: 'riley',
  firstName: 'Riley',
  lastName: 'Reset',
  status: 'ACTIVE',
  isRootAdmin: false,
  authProvider: AuthProvider.EMAIL,
  createdAt: new Date('2026-04-21T00:00:00.000Z'),
  updatedAt: new Date('2026-04-21T00:00:00.000Z'),
};

function buildService(overrides: {
  recordEmail?: jest.Mock;
  emailConfig?: EmailConfig;
  limits?: { requestsPerMinute?: number; confirmsPerMinute?: number };
  now?: () => Date;
  user?: User | null;
  issuedThisHour?: number;
  liveLink?: boolean;
  claimed?: number;
} = {}) {
  const tx = {
    passwordResetToken: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      updateMany: jest.fn().mockResolvedValue({ count: overrides.claimed ?? 0 }),
      create: jest.fn().mockResolvedValue({ id: 'reset-1' }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ userId: USER.id }),
    },
    user: { update: jest.fn().mockResolvedValue({}) },
    refreshToken: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue({ passwordHash: 'stored-hash' }) },
    passwordResetToken: {
      count: jest.fn().mockResolvedValue(overrides.issuedThisHour ?? 0),
      findUnique: jest.fn().mockResolvedValue(overrides.liveLink ? { id: 'reset-1' } : null),
    },
    $transaction: jest.fn().mockImplementation(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  };
  const outbox = inMemoryEmailMessages();
  if (overrides.recordEmail) outbox.record = overrides.recordEmail;
  const logger = fakeLogger();
  const service = new PasswordResetService({
    users: fakeUserRepo({ findByIdentifier: jest.fn().mockResolvedValue(overrides.user === undefined ? USER : overrides.user), findById: jest.fn().mockResolvedValue(USER) }),
    prisma: asPrismaClient(prisma),
    email: new EmailService({
      messages: outbox,
      suppressions: inMemoryEmailSuppressions(),
      optOuts: inMemoryEmailOptOuts(),
      unsubscribe: TEST_UNSUBSCRIBE,
      providerName: 'smtp',
      readConfig: () => overrides.emailConfig ?? EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' }),
      planEntitlements: TEST_PLAN_ENTITLEMENTS,
      senderAddress: 'noreply@poolmaster.test',
    }),
    appBaseUrl: 'https://app.example.test',
    logger,
    now: overrides.now,
    ...overrides.limits,
  });
  return { service, prisma, tx, outbox, logger };
}

describe('SlidingWindowRateLimiter', () => {
  it('allows hits up to the limit inside the window and refuses the next one', () => {
    const limiter = new SlidingWindowRateLimiter(2, 60_000, () => 1_000);

    expect(limiter.hit('a').allowed).toBe(true);
    expect(limiter.hit('a').allowed).toBe(true);
    expect(limiter.hit('a')).toEqual({ allowed: false, count: 2 });
  });

  it('counts each key on its own', () => {
    const limiter = new SlidingWindowRateLimiter(1, 60_000, () => 1_000);

    expect(limiter.hit('a').allowed).toBe(true);
    expect(limiter.hit('b').allowed).toBe(true);
  });

  it('lets a refused key back in once its oldest hit leaves the window', () => {
    let now = 1_000;
    const limiter = new SlidingWindowRateLimiter(1, 60_000, () => now);
    limiter.hit('a');
    expect(limiter.hit('a').allowed).toBe(false);

    now += 60_000;

    expect(limiter.hit('a').allowed).toBe(true);
  });
});

describe('SlidingWindowRateLimiter defaults and idle keys', () => {
  it('counts against a one-minute window on the real clock when given only a limit', () => {
    const limiter = new SlidingWindowRateLimiter(1);

    expect(limiter.hit('a').allowed).toBe(true);
    expect(limiter.hit('a').allowed).toBe(false);
  });

  it('forgets keys with no hit inside the window once a thousand are held, keeping the ones still in it', () => {
    let now = 0;
    const limiter = new SlidingWindowRateLimiter(1, 60_000, () => now);
    for (let key = 0; key < 999; key += 1) limiter.hit(`idle-${String(key)}`);
    now = 30_000;
    limiter.hit('recent');
    now = 61_000;

    limiter.hit('fresh');

    const held = limiter['windows'];
    expect([...held.keys()].sort()).toEqual(['fresh', 'recent']);
  });
});

describe('PasswordResetService address limits', () => {
  it('refuses the sixth reset request from one address in a minute with PASSWORD_RESET_RATE_LIMITED 429', () => {
    const { service } = buildService({ now: () => new Date('2026-10-22T12:00:00.000Z') });
    for (let attempt = 0; attempt < 5; attempt += 1) service.assertRequestAllowed('203.0.113.7');

    let refusal: unknown;
    try {
      service.assertRequestAllowed('203.0.113.7');
    } catch (err) {
      refusal = err;
    }
    expect(refusal).toMatchObject({ code: 'PASSWORD_RESET_RATE_LIMITED', statusCode: 429 });
    expect(() => service.assertRequestAllowed('198.51.100.1')).not.toThrow();
  });

  it('refuses the eleventh confirm from one address in a minute', () => {
    const { service } = buildService({ now: () => new Date('2026-10-22T12:00:00.000Z') });
    for (let attempt = 0; attempt < 10; attempt += 1) service.assertConfirmAllowed('203.0.113.7');

    expect(() => service.assertConfirmAllowed('203.0.113.7')).toThrow(expect.objectContaining({ statusCode: 429 }));
  });
});

describe('PasswordResetService.requestReset', () => {
  it('queues the reset email for the account, about its link, with the link in the body', async () => {
    const { service, outbox } = buildService();

    await service.requestReset('riley@example.com');

    expect(outbox.rows).toHaveLength(1);
    expect(outbox.rows[0]).toMatchObject({
      templateKey: 'PASSWORD_RESET',
      status: 'QUEUED',
      recipientUserId: USER.id,
      subjectKind: EmailSubjectKind.PASSWORD_RESET_TOKEN,
    });
    expect(outbox.abouts.get(outbox.rows[0]?.id ?? '')).toEqual({ kind: EmailSubjectKind.PASSWORD_RESET_TOKEN, passwordResetTokenId: 'reset-1' });
    expect(outbox.rows[0]?.textBody).toContain('https://app.example.test/reset-password#token=');
  });

  it('resolves without reporting anything when the email cannot be queued', async () => {
    const { service, logger } = buildService({ recordEmail: jest.fn().mockRejectedValue(new Error('Database down')) });

    await expect(service.requestReset('riley@example.com')).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('logs the email as skipped, not sent, when email is switched off in settings', async () => {
    const { service, logger } = buildService({
      emailConfig: { ...EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' }), enabled: false },
    });

    await service.requestReset('riley@example.com');

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'authService.passwordReset.emailSkipped' }),
      expect.any(String),
    );
    expect(logger.info).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: 'authService.passwordReset.emailQueued' }),
      expect.any(String),
    );
  });

  it('sends nothing for an account that signs in without a password', async () => {
    const { service, prisma, outbox } = buildService();
    prisma.user.findUnique.mockResolvedValue({ passwordHash: null });

    await service.requestReset('riley@example.com');

    expect(outbox.rows).toEqual([]);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('PasswordResetService.requestReset, the requests it drops', () => {
  it('sends nothing for an identifier that names no account, or an account over its hourly limit, and logs each', async () => {
    const unmatched = buildService({ user: null });
    const busy = buildService({ issuedThisHour: 3 });

    await unmatched.service.requestReset('nobody@example.com');
    await busy.service.requestReset('riley@example.com');

    expect([...unmatched.outbox.rows, ...busy.outbox.rows]).toEqual([]);
    expect(unmatched.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'authService.passwordReset.unmatched' }), expect.any(String));
    expect(busy.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'authService.passwordReset.accountRateLimited' }), expect.any(String));
  });
});

describe('readPerMinuteLimit', () => {
  afterEach(() => { delete process.env['TEST_PER_MIN']; });

  it('reads a whole number from the environment, falls back when unset or blank, and refuses anything below 1', () => {
    expect(readPerMinuteLimit('TEST_PER_MIN', 5)).toBe(5);
    process.env['TEST_PER_MIN'] = ' ';
    expect(readPerMinuteLimit('TEST_PER_MIN', 5)).toBe(5);
    process.env['TEST_PER_MIN'] = '12';
    expect(readPerMinuteLimit('TEST_PER_MIN', 5)).toBe(12);
    process.env['TEST_PER_MIN'] = '0';
    expect(() => readPerMinuteLimit('TEST_PER_MIN', 5)).toThrow('TEST_PER_MIN must be a whole number of at least 1, got "0".');
    process.env['TEST_PER_MIN'] = 'lots';
    expect(() => readPerMinuteLimit('TEST_PER_MIN', 5)).toThrow('got "lots"');
  });
});

describe('PasswordResetService.confirmReset', () => {
  it('refuses mismatched passwords before it touches any link', async () => {
    const { service, prisma } = buildService();

    await expect(service.confirmReset('token', 'NewPass-1234', 'NewPass-5678'))
      .rejects.toMatchObject({ code: 'PASSWORD_CONFIRMATION_MISMATCH', statusCode: 400 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a dead link with PASSWORD_RESET_LINK_INVALID before hashing or opening a transaction', async () => {
    const { service, prisma } = buildService();

    await expect(service.confirmReset('dead-token', 'NewPass-1234', 'NewPass-1234'))
      .rejects.toMatchObject({ code: 'PASSWORD_RESET_LINK_INVALID', statusCode: 400 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('sets the new password, cancels the open links, signs the account out and emails that the password changed', async () => {
    const { service, tx, outbox, logger } = buildService({ liveLink: true, claimed: 1 });

    await service.confirmReset('live-token', 'NewPass-1234', 'NewPass-1234');

    expect(tx.user.update).toHaveBeenCalledWith({ where: { id: USER.id }, data: { passwordHash: expect.any(String) } });
    expect(tx.passwordResetToken.updateMany).toHaveBeenCalledTimes(2);
    expect(tx.refreshToken.updateMany).toHaveBeenCalledTimes(1);
    expect(outbox.rows.map((row) => row.templateKey)).toEqual(['PASSWORD_CHANGED']);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ action: 'authService.passwordReset.confirmed' }), expect.any(String));
  });

  it('refuses a live link another click claimed first with PASSWORD_RESET_LINK_INVALID, changing no password', async () => {
    const { service, tx } = buildService({ liveLink: true, claimed: 0 });

    await expect(service.confirmReset('live-token', 'NewPass-1234', 'NewPass-1234'))
      .rejects.toMatchObject({ code: 'PASSWORD_RESET_LINK_INVALID', statusCode: 400 });
    expect(tx.user.update).not.toHaveBeenCalled();
  });
});

describe('password reset request handler', () => {
  function createReply(order: string[]): FastifyReply {
    const reply = {
      header: jest.fn().mockReturnThis(),
      status: jest.fn().mockReturnThis(),
      send: jest.fn().mockImplementation(() => {
        order.push('reply');
        return reply;
      }),
    };
    return asFastifyReply(reply);
  }

  function createRequest(): FastifyRequest<{ Body: PasswordResetRequest }> {
    const logger = fakeLogger();
    return asFastifyRequest<FastifyRequest<{ Body: PasswordResetRequest }>>({
      body: { identifier: 'riley@example.com' },
      ip: '203.0.113.7',
      headers: {},
      contextLogger: logger,
      log: logger,
    });
  }

  it('answers 202 before it looks the account up, so a match is not slower than no match', async () => {
    const order: string[] = [];
    const passwordResets = stubInstance(PasswordResetService, {
      assertRequestAllowed: jest.fn(),
      requestReset: jest.fn().mockImplementation(() => {
        order.push('lookup');
        return Promise.resolve();
      }),
    });
    const handlers = createAuthHandlers(stubInstance(AuthService, {}), passwordResets, stubInstance(EmailChangeUndoService, {}), new SignInRateLimit());
    const reply = createReply(order);

    await handlers.requestPasswordReset(createRequest(), reply);

    expect(reply.status).toHaveBeenCalledWith(202);
    expect(reply.send).toHaveBeenCalledWith({ success: true, linkValidMinutes: PASSWORD_RESET_LINK_MINUTES });
    expect(order).toEqual(['reply', 'lookup']);
  });
});

describe('PASSWORD_RESET email', () => {
  it('greets by first name, names the username, links to the reset page and states the expiry', () => {
    const message = renderSystemEmailTemplate('PASSWORD_RESET', {
      firstName: 'Riley',
      username: 'riley',
      resetUrl: 'https://app.example.test/reset-password#token=abc',
      expiresInMinutes: 10,
    }, { timeZone: 'UTC' });

    expect(message.templateKey).toBe('PASSWORD_RESET');
    expect(message.subject).toBe('Reset your Primetime Commissioner password');
    expect(message.text).toContain('Hi Riley,');
    expect(message.text).toContain('your Primetime Commissioner account (riley)');
    expect(message.text).toContain('Choose a new password: https://app.example.test/reset-password#token=abc');
    expect(message.text).toContain('This link works once and expires in 10 minutes.');
    expect(message.text).toContain("If you didn't ask for this, you can ignore this email. Your password won't change.");
    expect(message.html).toContain('href="https://app.example.test/reset-password#token=abc"');
  });

  it('escapes a first name that contains markup', () => {
    const message = renderSystemEmailTemplate('PASSWORD_RESET', {
      firstName: '<b>Riley</b>',
      username: 'riley',
      resetUrl: 'https://app.example.test/reset-password#token=abc',
      expiresInMinutes: 10,
    }, { timeZone: 'UTC' });

    expect(message.html).toContain('Hi &lt;b&gt;Riley&lt;/b&gt;,');
    expect(message.html).not.toContain('<b>Riley</b>');
  });
});

describe('PASSWORD_CHANGED email', () => {
  it('says when the password changed and links to reset it again', () => {
    const message = renderSystemEmailTemplate('PASSWORD_CHANGED', {
      firstName: 'Riley',
      username: 'riley',
      changedAt: new Date('2026-10-22T14:05:00.000Z'),
      forgotPasswordUrl: 'https://app.example.test/forgot-password',
    }, { timeZone: 'UTC' });

    expect(message.templateKey).toBe('PASSWORD_CHANGED');
    expect(message.subject).toBe('Your Primetime Commissioner password was changed');
    expect(message.text).toContain('Hi Riley,');
    expect(message.text).toContain('account (riley) was changed on Oct 22, 2026, 2:05 PM UTC.');
    expect(message.text).toContain("If this wasn't you, reset your password now");
    expect(message.text).toContain('https://app.example.test/forgot-password');
    expect(message.html).toContain('href="https://app.example.test/forgot-password"');
  });

  it("shows the change time in the recipient's own time zone", () => {
    const message = renderSystemEmailTemplate('PASSWORD_CHANGED', {
      firstName: 'Riley',
      username: 'riley',
      changedAt: new Date('2026-10-22T14:05:00.000Z'),
      forgotPasswordUrl: 'https://app.example.test/forgot-password',
    }, { timeZone: 'America/New_York' });

    expect(message.text).toContain('was changed on Oct 22, 2026, 10:05 AM EDT.');
  });
});

describe('PasswordChangedNotifier', () => {
  function notifierWith(config: EmailConfig = EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' }), user: User | null = USER) {
    const logger = fakeLogger();
    const outbox = inMemoryEmailMessages();
    const notifier = new PasswordChangedNotifier(
      fakeUserRepo({ findById: jest.fn().mockResolvedValue(user) }),
      new EmailService({
        messages: outbox,
        suppressions: inMemoryEmailSuppressions(),
        optOuts: inMemoryEmailOptOuts(),
        unsubscribe: TEST_UNSUBSCRIBE,
        providerName: 'smtp',
        readConfig: () => config,
        planEntitlements: TEST_PLAN_ENTITLEMENTS,
        senderAddress: 'noreply@poolmaster.test',
      }),
      'https://app.example.test',
      logger,
    );
    return { notifier, outbox, logger };
  }

  it('logs the password changed email as skipped, not queued, when email is switched off in settings', async () => {
    const { notifier, logger } = notifierWith({ ...EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' }), enabled: false });

    await notifier.notify(USER.id, new Date('2026-10-22T12:00:00.000Z'));

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'authService.passwordChanged.emailSkipped' }),
      expect.any(String),
    );
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('queues one email per change to the account\'s address, so a second change is emailed too', async () => {
    const { notifier, outbox, logger } = notifierWith();

    await notifier.notify(USER.id, new Date('2026-10-22T12:00:00.000Z'));
    await notifier.notify(USER.id, new Date('2026-10-22T12:05:00.000Z'));

    expect(outbox.rows.map((row) => [row.templateKey, row.recipientEmail, row.recipientUserId, row.status])).toEqual([
      ['PASSWORD_CHANGED', USER.email, USER.id, 'QUEUED'],
      ['PASSWORD_CHANGED', USER.email, USER.id, 'QUEUED'],
    ]);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'authService.passwordChanged.emailQueued' }),
      expect.any(String),
    );
  });

  it('emails nothing and logs nothing when the account is gone by the time the change is told', async () => {
    const { notifier, outbox, logger } = notifierWith(undefined, null);

    await notifier.notify(USER.id, new Date('2026-10-22T12:00:00.000Z'));

    expect(outbox.rows).toEqual([]);
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });
});
