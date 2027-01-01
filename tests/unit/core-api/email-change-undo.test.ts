/**
 * #903 A5 — the email an account's old address gets when its email changes: what it says and
 * where its link goes, and the per-address limit on using the link. What the link does is tested
 * against Postgres in `tests/integration/core-api/email-change-undo.integration.ts`.
 */
import { createSessionCookies } from '../../../packages/core-api/src/core/session-cookies';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  EmailMessageStatus,
  EmailSkipReason,
  EmailSubjectKind,
  type EmailSubject,
  type EmailTemplateKey,
  EmailChangedBy,
} from '@poolmaster/shared/domain';
import { renderSystemEmailTemplate, type EmailChangedEmailData, type EmailSendInput } from '../../../packages/core-api/src/modules/email';
import { EmailChangeUndoService } from '../../../packages/core-api/src/modules/auth/email-change-undo-service';
import { AuthService } from '../../../packages/core-api/src/modules/auth/auth-service';
import { SignInRateLimit } from '../../../packages/core-api/src/modules/auth/sign-in-rate-limit';
import { PasswordResetService } from '../../../packages/core-api/src/modules/auth/password-reset-service';
import { createAuthHandlers } from '../../../packages/core-api/src/modules/auth/handler';
import { fakeEmailChangeUndoTokenRepo, fakePasswordResetTokenRepo, fakeRefreshTokenRepo, fakeUserCredentialsRepo, fakeUserRepo } from '../../support/repo-fakes';
import { fakeLogger } from '../../support/fake-logger';
import { stubInstance } from '../../support/stub-instance';
import { emailServiceOver } from '../../support/email-service';
import { asFastifyReply, asFastifyRequest } from '../../support/fastify-doubles';
import type { EmailChangeUndoTokenRepository, EmailMessageRecord, EmailMessageRecordState, EmailMessageRepository, UserRepository } from '@poolmaster/shared/db';
import type { EmailChangeUndoRequest } from '@poolmaster/shared/dto';
import { mockFn } from '../../support/mock-fn';
import { buildUser } from '../../factories';
import { expectDefined } from '../../support/expect-defined';
import { emailTemplateDefinitions } from '../../support/email-template-definitions';
import { TEST_SIGN_IN_LIMITS, TEST_EMAIL_CHANGE_UNDO_TUNING } from '../../support/system-config';

const DATA: EmailChangedEmailData = {
  firstName: 'Riley',
  username: 'riley',
  newEmail: 'riley.new@example.test',
  changedAt: new Date('2026-10-22T14:05:00.000Z'),
  changedBy: EmailChangedBy.ACCOUNT_OWNER,
  undoUrl: 'https://app.example.test/undo-email-change#token=abc',
  undoDays: 7,
};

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
    const service = new EmailChangeUndoService({ emailTemplateDefinitions, ...TEST_EMAIL_CHANGE_UNDO_TUNING, now: () => new Date(),
      users: fakeUserRepo(),
      userCredentials: fakeUserCredentialsRepo(),
      emailChangeUndoTokens: fakeEmailChangeUndoTokenRepo(),
      passwordResetTokens: fakePasswordResetTokenRepo(),
      refreshTokens: fakeRefreshTokenRepo(),
      email: emailServiceOver({ providerName: 'smtp', send: () => Promise.resolve({ provider: 'smtp' }) }),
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
    const handlers = createAuthHandlers(stubInstance(AuthService, {}), stubInstance(PasswordResetService, {}), service, new SignInRateLimit({ now: () => new Date(), ...TEST_SIGN_IN_LIMITS }), createSessionCookies('test'));

    await handlers.undoEmailChange(request(), reply());
    await handlers.undoEmailChange(request(), reply());

    await expect(handlers.undoEmailChange(request(), reply())).rejects.toMatchObject({
      code: 'EMAIL_CHANGE_UNDO_RATE_LIMITED', message: 'Too many tries. Wait a minute and try again.',
    });
    expect(undo).toHaveBeenCalledTimes(2);
  });
});

describe('undo race for the old address', () => {
  it('answers EMAIL_CHANGE_UNDO_ADDRESS_TAKEN, not a server error, when another account takes the address between the check and the write', async () => {
    const service = new EmailChangeUndoService({ emailTemplateDefinitions, ...TEST_EMAIL_CHANGE_UNDO_TUNING, now: () => new Date(),
      // Nobody holds the address when it is checked; another account takes it before the write,
      // which the repository answers as not restored.
      users: fakeUserRepo({ restoreEmail: jest.fn().mockResolvedValue(false) }),
      userCredentials: fakeUserCredentialsRepo(),
      emailChangeUndoTokens: fakeEmailChangeUndoTokenRepo({
        findLive: jest.fn().mockResolvedValue({ userId: 'user-1', oldEmail: 'old@example.test' }),
        claim: jest.fn().mockResolvedValue(new Date('2026-10-24T12:00:00.000Z')),
      }),
      passwordResetTokens: fakePasswordResetTokenRepo(),
      refreshTokens: fakeRefreshTokenRepo(),
      email: emailServiceOver({ providerName: 'smtp', send: () => Promise.resolve({ provider: 'smtp' }) }),
      appBaseUrl: 'https://app.example.test',
    });

    await expect(service.undo('abc')).rejects.toMatchObject({ code: 'EMAIL_CHANGE_UNDO_ADDRESS_TAKEN' });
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

  /** The change's three writes as spies: the profile edit, the undo link, and the email batch's record. */
  function changingService(status: EmailMessageStatus = EmailMessageStatus.QUEUED, options: { writeFails?: boolean; recordsNothing?: boolean } = {}) {
    const repos = {
      users: { editProfile: mockFn<UserRepository['editProfile']>(async (_id, profile) => buildUser({ ...user, email: profile.email })) },
      undoTokens: { issue: mockFn<EmailChangeUndoTokenRepository['issue']>(async () => { if (options.writeFails) throw new Error('database unavailable'); }) },
      emails: {
        recordMany: mockFn<EmailMessageRepository['recordMany']>(async (records) => records.map((record): EmailMessageRecordState => ({
          id: 'email-1', status: record.status, skipReason: record.status === EmailMessageStatus.SKIPPED ? record.skipReason : undefined, created: true,
        }))),
      },
    };
    // The batch records each email in `status`.
    const sent: { templateKey: EmailTemplateKey; inputs: { to: { email: string }; data: unknown; about: EmailSubject }[] }[] = [];
    async function sendMany<Key extends EmailTemplateKey>(
      templateKey: Key,
      inputs: readonly EmailSendInput<Key>[],
    ): Promise<EmailMessageRecordState[]> {
      sent.push({ templateKey, inputs: inputs.map((input) => ({ to: input.to, data: input.data, about: input.about })) });
      if (options.recordsNothing) return [];
      return repos.emails.recordMany(inputs.map((input) => emailRecord(templateKey, input.to.email, input.about, status)));
    }
    const logger = fakeLogger();
    const service = new EmailChangeUndoService({ emailTemplateDefinitions, ...TEST_EMAIL_CHANGE_UNDO_TUNING, now: () => new Date(),
      users: fakeUserRepo({ editProfile: repos.users.editProfile }),
      userCredentials: fakeUserCredentialsRepo(),
      emailChangeUndoTokens: fakeEmailChangeUndoTokenRepo({ issue: repos.undoTokens.issue }),
      passwordResetTokens: fakePasswordResetTokenRepo(),
      refreshTokens: fakeRefreshTokenRepo(),
      email: { sendMany },
      appBaseUrl: 'https://app.example.test',
      logger,
    });
    return { service, repos, sent, logger };
  }

  it('writes the new address and a hashed undo link and queues the email to the old address about that link, logging it queued', async () => {
    const { service, repos, sent, logger } = changingService();

    await expect(service.changeEmail(change)).resolves.toMatchObject({ id: 'user-1', email: 'riley.new@example.test' });

    expect(repos.users.editProfile).toHaveBeenCalledWith('user-1', change.updates);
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

    await expect(service.changeEmail(change)).rejects.toThrow('Recorded no email change notice for user user-1');
  });
});

describe('using an undo link', () => {
  const link = { userId: 'user-1', oldEmail: 'riley@example.test' };

  const ISSUED_AT = new Date('2026-10-24T12:00:00.000Z');

  function undoing(options: { found?: typeof link | null; holder?: boolean; claimed?: number; writeFails?: Error } = {}) {
    const ports = {
      claim: jest.fn(async () => ((options.claimed ?? 1) === 1 ? ISSUED_AT : null)),
      cancelIssuedFrom: jest.fn(async () => undefined),
      restoreEmail: jest.fn(async () => { if (options.writeFails) throw options.writeFails; return true; }),
      replacePasswordHash: jest.fn(async () => undefined),
      cancelOpen: jest.fn(async () => 0),
      revokeAllOfUser: jest.fn(async () => 2),
    };
    const logger = fakeLogger();
    const service = new EmailChangeUndoService({ emailTemplateDefinitions, ...TEST_EMAIL_CHANGE_UNDO_TUNING, now: () => new Date(),
      users: fakeUserRepo({ findHolderOtherThan: jest.fn(async () => (options.holder ? buildUser({ id: 'someone-else' }) : null)), restoreEmail: ports.restoreEmail }),
      userCredentials: fakeUserCredentialsRepo({ replacePasswordHash: ports.replacePasswordHash }),
      emailChangeUndoTokens: fakeEmailChangeUndoTokenRepo({
        findLive: jest.fn(async () => (options.found === undefined ? link : options.found)),
        claim: ports.claim,
        cancelIssuedFrom: ports.cancelIssuedFrom,
      }),
      passwordResetTokens: fakePasswordResetTokenRepo({ cancelOpen: ports.cancelOpen }),
      refreshTokens: fakeRefreshTokenRepo({ revokeAllOfUser: ports.revokeAllOfUser }),
      email: { sendMany: jest.fn() },
      appBaseUrl: 'https://app.example.test',
      logger,
    });
    return { service, ports, logger };
  }

  it('puts the old address back, replaces the password, cancels the later links and the reset links, and signs the account out', async () => {
    const { service, ports, logger } = undoing();

    await service.undo('abc');

    expect(ports.restoreEmail).toHaveBeenCalledWith('user-1', 'riley@example.test');
    expect(ports.replacePasswordHash).toHaveBeenCalledWith('user-1', expect.any(String));
    expect(ports.cancelIssuedFrom).toHaveBeenCalledWith('user-1', ISSUED_AT, expect.any(Date));
    expect(ports.cancelOpen).toHaveBeenCalledWith('user-1', expect.any(Date));
    expect(ports.revokeAllOfUser).toHaveBeenCalledWith('user-1', expect.any(Date), null);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ action: 'authService.emailChangeUndo.confirmed' }), expect.any(String));
  });

  it('answers EMAIL_CHANGE_UNDO_LINK_INVALID for a dead link, and for a live one another click claimed first, changing nothing', async () => {
    const dead = undoing({ found: null });
    const raced = undoing({ claimed: 0 });

    await expect(dead.service.undo('abc')).rejects.toMatchObject({ code: 'EMAIL_CHANGE_UNDO_LINK_INVALID' });
    await expect(raced.service.undo('abc')).rejects.toMatchObject({ code: 'EMAIL_CHANGE_UNDO_LINK_INVALID' });
    expect(raced.ports.restoreEmail).not.toHaveBeenCalled();
  });

  it('answers EMAIL_CHANGE_UNDO_ADDRESS_TAKEN when another account holds the old address, before writing anything', async () => {
    const { service, ports } = undoing({ holder: true });

    await expect(service.undo('abc')).rejects.toMatchObject({ code: 'EMAIL_CHANGE_UNDO_ADDRESS_TAKEN' });
    expect(ports.claim).not.toHaveBeenCalled();
  });

  it('lets any other failed write through, as it is', async () => {
    const { service } = undoing({ writeFails: new Error('connection reset') });

    await expect(service.undo('abc')).rejects.toThrow('connection reset');
  });
});
