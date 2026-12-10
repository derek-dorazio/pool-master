/**
 * #903 A5 — the email an account's old address gets when its email changes: what it says and
 * where its link goes, and the per-address limit on using the link. What the link does is tested
 * against Postgres in `tests/integration/core-api/email-change-undo.integration.ts`.
 */
import { Prisma } from '@prisma/client';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { EmailMessageStatus, EmailSkipReason, EmailSubjectKind, type EmailSubject, type EmailTemplateKey } from '@poolmaster/shared/domain';
import { EmailChangedBy, renderSystemEmailTemplate, type EmailChangedEmailData, type EmailSendInput } from '../../../packages/core-api/src/modules/email';
import { EmailChangeUndoService } from '../../../packages/core-api/src/modules/auth/email-change-undo-service';
import { AuthService } from '../../../packages/core-api/src/modules/auth/auth-service';
import { SignInRateLimit } from '../../../packages/core-api/src/modules/auth/sign-in-rate-limit';
import { PasswordResetService } from '../../../packages/core-api/src/modules/auth/password-reset-service';
import { createAuthHandlers } from '../../../packages/core-api/src/modules/auth/handler';
import { asPrismaClient } from '../../support/prisma-double';
import { fakeUserRepo } from '../../support/repo-fakes';
import { fakeLogger } from '../../support/fake-logger';
import { stubInstance } from '../../support/stub-instance';
import { emailServiceOver } from '../../support/email-service';
import { asFastifyReply, asFastifyRequest } from '../../support/fastify-doubles';
import type { EmailChangeRepositories, EmailMessageRecord, EmailMessageRecordState, EmailMessageRepository, UserRepository } from '@poolmaster/shared/db';
import type { EmailChangeUndoRequest } from '@poolmaster/shared/dto';
import { mockFn } from '../../support/mock-fn';
import { buildUser } from '../../factories';
import { expectDefined } from '../../support/expect-defined';

const DATA: EmailChangedEmailData = {
  firstName: 'Riley',
  username: 'riley',
  newEmail: 'riley.new@example.test',
  changedAt: new Date('2026-10-22T14:05:00.000Z'),
  changedBy: EmailChangedBy.ACCOUNT_OWNER,
  undoUrl: 'https://app.example.test/undo-email-change#token=abc',
  undoDays: 7,
};

/** For a test that changes no address: a change would fail loudly. */
const NO_EMAIL_CHANGES = { run: () => Promise.reject(new Error('no email change in this test')) };

describe('EMAIL_CHANGED email', () => {
  it('tells the old address the new one and when, that it gets no more email, and links to put it back', () => {
    const message = renderSystemEmailTemplate('EMAIL_CHANGED', DATA, { timeZone: 'UTC' });

    expect(message.templateKey).toBe('EMAIL_CHANGED');
    expect(message.subject).toBe('Your Primetime Commissioner email address was changed');
    expect(message.text).toContain([
      'Hi Riley,',
      '',
      'The email address for your Primetime Commissioner account (riley) was changed to riley.new@example.test on Oct 22, 2026, 2:05 PM UTC.',
      '',
      'Primetime Commissioner sends everything to the new address now, so this is the last email to this one.',
      '',
      "If this was you, there's nothing else to do. If this wasn't you, put this address back. The link works for 7 days. It signs everyone out of your account and clears its password, and then you set a new one. Put your address back:",
      'https://app.example.test/undo-email-change#token=abc',
    ].join('\n'));
    expect(message.html).toContain('href="https://app.example.test/undo-email-change#token=abc"');
    expect(message.html).toContain('Put my address back');
  });

  it('says an admin made the change when a root admin changed the address', () => {
    const message = renderSystemEmailTemplate('EMAIL_CHANGED', { ...DATA, changedBy: EmailChangedBy.ROOT_ADMIN }, { timeZone: 'UTC' });

    expect(message.text).toContain('A Primetime Commissioner admin changed the email address for your account (riley) to riley.new@example.test on Oct 22, 2026, 2:05 PM UTC.');
  });

  it("shows the change time in the account's own time zone and escapes the names in the HTML", () => {
    const message = renderSystemEmailTemplate('EMAIL_CHANGED', { ...DATA, firstName: '<b>Riley</b>' }, { timeZone: 'America/New_York' });

    expect(message.text).toContain('on Oct 22, 2026, 10:05 AM EDT.');
    expect(message.html).not.toContain('<b>Riley</b>');
  });
});

describe('undo link rate limit', () => {
  function undoService() {
    const undo = jest.fn(() => Promise.resolve());
    const service = new EmailChangeUndoService({ now: () => new Date(),
      users: fakeUserRepo(),
      prisma: asPrismaClient({}),
      email: emailServiceOver({ providerName: 'smtp', send: () => Promise.resolve({ provider: 'smtp' }) }),
      emailChanges: NO_EMAIL_CHANGES,
      appBaseUrl: 'https://app.example.test',
      undosPerMinute: 2,
    });
    service.undo = undo;
    return { service, undo };
  }

  function request(): FastifyRequest<{ Body: EmailChangeUndoRequest }> {
    const logger = fakeLogger();
    return asFastifyRequest<FastifyRequest<{ Body: EmailChangeUndoRequest }>>({ body: { token: 'abc' }, ip: '203.0.113.7', headers: {}, contextLogger: logger, log: logger });
  }

  function reply(): FastifyReply {
    return asFastifyReply({ header: jest.fn().mockReturnThis(), status: jest.fn().mockReturnThis(), send: jest.fn().mockReturnThis() });
  }

  it('answers 429 and tries no link once an address has tried too many in a minute', async () => {
    const { service, undo } = undoService();
    const handlers = createAuthHandlers(stubInstance(AuthService, {}), stubInstance(PasswordResetService, {}), service, new SignInRateLimit({ now: () => new Date() }));

    await handlers.undoEmailChange(request(), reply());
    await handlers.undoEmailChange(request(), reply());

    await expect(handlers.undoEmailChange(request(), reply())).rejects.toMatchObject({
      statusCode: 429, code: 'EMAIL_CHANGE_UNDO_RATE_LIMITED', message: 'Too many tries. Wait a minute and try again.',
    });
    expect(undo).toHaveBeenCalledTimes(2);
  });
});

describe('undo race for the old address', () => {
  it('answers EMAIL_CHANGE_UNDO_ADDRESS_TAKEN, not a server error, when another account takes the address between the check and the write', async () => {
    const takenMeanwhile = new Prisma.PrismaClientKnownRequestError('Unique constraint failed on the fields: (`email`)', {
      code: 'P2002',
      clientVersion: Prisma.prismaVersion.client,
    });
    const tx = {
      emailChangeUndoToken: {
        updateMany: jest.fn(() => Promise.resolve({ count: 1 })),
        findUniqueOrThrow: jest.fn(() => Promise.resolve({ createdAt: new Date('2026-10-24T12:00:00.000Z') })),
      },
      user: { update: jest.fn(() => Promise.reject(takenMeanwhile)) },
    };
    const service = new EmailChangeUndoService({ now: () => new Date(),
      // Nobody holds the address when it is checked; another account takes it before the write.
      users: fakeUserRepo(),
      prisma: asPrismaClient({
        emailChangeUndoToken: { findFirst: jest.fn(() => Promise.resolve({ userId: 'user-1', oldEmail: 'old@example.test' })) },
        $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) => run(tx)),
      }),
      email: emailServiceOver({ providerName: 'smtp', send: () => Promise.resolve({ provider: 'smtp' }) }),
      emailChanges: NO_EMAIL_CHANGES,
      appBaseUrl: 'https://app.example.test',
    });

    await expect(service.undo('abc')).rejects.toMatchObject({ code: 'EMAIL_CHANGE_UNDO_ADDRESS_TAKEN', statusCode: 409 });
  });
});

/** The outbox record of one email, queued or skipped as the email settings decided. */
function emailRecord(templateKey: EmailTemplateKey, recipientEmail: string, about: EmailSubject, status: EmailMessageStatus): EmailMessageRecord {
  const base = { templateKey, recipientEmail, about, fromName: 'PoolMaster', fromAddress: 'noreply@example.test' };
  return status === EmailMessageStatus.SKIPPED
    ? { ...base, status, skipReason: EmailSkipReason.EMAIL_DISABLED }
    : { ...base, status: EmailMessageStatus.QUEUED, subject: 'Your email address changed', textBody: '', htmlBody: '', dueAt: new Date('2026-10-22T14:05:00.000Z') };
}

describe('changing an account\'s email address', () => {
  const user = buildUser({ id: 'user-1', email: 'riley@example.test', firstName: 'Riley', lastName: 'Q', username: 'riley' });
  const change = {
    user,
    updates: { email: 'riley.new@example.test', firstName: 'Riley', lastName: 'Q' },
    changedBy: EmailChangedBy.ACCOUNT_OWNER,
    changedAt: new Date('2026-10-22T14:05:00.000Z'),
  };

  /** The real email service's batch path, recording into a transaction whose steps are spies. */
  function changingService(status: EmailMessageStatus = EmailMessageStatus.QUEUED, options: { writeFails?: boolean; recordsNothing?: boolean } = {}) {
    const repos = {
      users: { update: mockFn<UserRepository['update']>(async (_id, updates) => buildUser({ ...user, email: updates.email ?? user.email })) },
      undoTokens: { issue: mockFn<EmailChangeRepositories['undoTokens']['issue']>(async () => { if (options.writeFails) throw new Error('database unavailable'); }) },
      emails: {
        recordMany: mockFn<EmailMessageRepository['recordMany']>(async (records) => records.map((record): EmailMessageRecordState => ({
          id: 'email-1', status: record.status, skipReason: record.status === EmailMessageStatus.SKIPPED ? record.skipReason : undefined, created: true,
        }))),
      },
    } satisfies EmailChangeRepositories;
    // The batch records each email in `status`, through the write the caller hands it.
    const sent: { templateKey: EmailTemplateKey; inputs: { to: { email: string }; data: unknown; about: EmailSubject }[] }[] = [];
    async function sendMany<Key extends EmailTemplateKey>(
      templateKey: Key,
      inputs: readonly EmailSendInput<Key>[],
      record?: (records: readonly EmailMessageRecord[]) => Promise<EmailMessageRecordState[]>,
    ): Promise<EmailMessageRecordState[]> {
      sent.push({ templateKey, inputs: inputs.map((input) => ({ to: input.to, data: input.data, about: input.about })) });
      if (options.recordsNothing || record === undefined) return [];
      return record(inputs.map((input) => emailRecord(templateKey, input.to.email, input.about, status)));
    }
    const logger = fakeLogger();
    const service = new EmailChangeUndoService({ now: () => new Date(),
      users: fakeUserRepo(),
      prisma: asPrismaClient({}),
      emailChanges: { run: (work) => work(repos) },
      email: { sendMany },
      appBaseUrl: 'https://app.example.test',
      logger,
    });
    return { service, repos, sent, logger };
  }

  it('writes the new address and a hashed undo link and queues the email to the old address about that link, in one transaction, logging it queued', async () => {
    const { service, repos, sent, logger } = changingService();

    await expect(service.changeEmail(change)).resolves.toMatchObject({ id: 'user-1', email: 'riley.new@example.test' });

    expect(repos.users.update).toHaveBeenCalledWith('user-1', change.updates);
    const [[issued]] = repos.undoTokens.issue.mock.calls;
    expect(issued).toMatchObject({ userId: 'user-1', oldEmail: 'riley@example.test' });
    expect(issued.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(sent.map((batch) => batch.templateKey)).toEqual(['EMAIL_CHANGED']);
    const { inputs } = expectDefined(sent[0]);
    expect(inputs).toHaveLength(1);
    const [input] = inputs;
    expect(input.to.email).toBe('riley@example.test');
    expect(input.data).toMatchObject({ newEmail: 'riley.new@example.test' });
    expect(input.about).toEqual({ kind: EmailSubjectKind.EMAIL_CHANGE_UNDO_TOKEN, emailChangeUndoTokenId: expectDefined(issued).id });
    expect(repos.emails.recordMany).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ action: 'userService.emailChanged.emailQueued' }), expect.any(String));
  });

  it('logs an email skipped by email settings as skipped while the change stands, and throws a failed write to the caller', async () => {
    const skipped = changingService(EmailMessageStatus.SKIPPED);
    const failing = changingService(EmailMessageStatus.QUEUED, { writeFails: true });

    await expect(skipped.service.changeEmail(change)).resolves.toMatchObject({ email: 'riley.new@example.test' });
    await expect(failing.service.changeEmail(change)).rejects.toThrow('database unavailable');

    expect(skipped.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'userService.emailChanged.emailSkipped' }), expect.any(String));
    expect(failing.repos.emails.recordMany).not.toHaveBeenCalled();
  });

  it('fails rather than answer an unchanged account when the email batch never ran its write', async () => {
    const { service } = changingService(EmailMessageStatus.QUEUED, { recordsNothing: true });

    await expect(service.changeEmail(change)).rejects.toThrow('Recorded no email change for user user-1');
  });
});

describe('using an undo link', () => {
  const link = { userId: 'user-1', oldEmail: 'riley@example.test' };

  function undoing(options: { found?: typeof link | null; holder?: boolean; claimed?: number; writeFails?: Error } = {}) {
    const tx = {
      emailChangeUndoToken: {
        updateMany: jest.fn(async () => ({ count: options.claimed ?? 1 })),
        findUniqueOrThrow: jest.fn(async () => ({ createdAt: new Date('2026-10-24T12:00:00.000Z') })),
      },
      user: {
        update: jest.fn(async () => { if (options.writeFails) throw options.writeFails; return {}; }),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      passwordResetToken: { updateMany: jest.fn(async () => ({ count: 0 })) },
      refreshToken: { updateMany: jest.fn(async () => ({ count: 2 })) },
    };
    const logger = fakeLogger();
    const service = new EmailChangeUndoService({ now: () => new Date(),
      users: fakeUserRepo({ findHolderOtherThan: jest.fn(async () => (options.holder ? buildUser({ id: 'someone-else' }) : null)) }),
      prisma: asPrismaClient({
        emailChangeUndoToken: { findFirst: jest.fn(async () => (options.found === undefined ? link : options.found)) },
        $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) => run(tx)),
      }),
      email: { sendMany: jest.fn() },
      emailChanges: NO_EMAIL_CHANGES,
      appBaseUrl: 'https://app.example.test',
      logger,
    });
    return { service, tx, logger };
  }

  it('puts the old address back, replaces the password, cancels the later links and the reset links, and signs the account out', async () => {
    const { service, tx, logger } = undoing();

    await service.undo('abc');

    expect(tx.user.update).toHaveBeenCalledWith({ where: { id: 'user-1' }, data: { email: 'riley@example.test' } });
    expect(tx.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'user-1', passwordHash: { not: null } } }));
    expect(tx.emailChangeUndoToken.updateMany).toHaveBeenCalledTimes(2);
    expect(tx.passwordResetToken.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.refreshToken.updateMany).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ action: 'authService.emailChangeUndo.confirmed' }), expect.any(String));
  });

  it('answers EMAIL_CHANGE_UNDO_LINK_INVALID for a dead link, and for a live one another click claimed first, changing nothing', async () => {
    const dead = undoing({ found: null });
    const raced = undoing({ claimed: 0 });

    await expect(dead.service.undo('abc')).rejects.toMatchObject({ code: 'EMAIL_CHANGE_UNDO_LINK_INVALID', statusCode: 400 });
    await expect(raced.service.undo('abc')).rejects.toMatchObject({ code: 'EMAIL_CHANGE_UNDO_LINK_INVALID', statusCode: 400 });
    expect(raced.tx.user.update).not.toHaveBeenCalled();
  });

  it('answers EMAIL_CHANGE_UNDO_ADDRESS_TAKEN when another account holds the old address, before writing anything', async () => {
    const { service, tx } = undoing({ holder: true });

    await expect(service.undo('abc')).rejects.toMatchObject({ code: 'EMAIL_CHANGE_UNDO_ADDRESS_TAKEN', statusCode: 409 });
    expect(tx.emailChangeUndoToken.updateMany).not.toHaveBeenCalled();
  });

  it('lets any other failed write through, as it is', async () => {
    const { service } = undoing({ writeFails: new Error('connection reset') });

    await expect(service.undo('abc')).rejects.toThrow('connection reset');
  });
});
