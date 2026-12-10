/**
 * #847 — password reset links against Postgres.
 *
 * The rules that matter here are database rules: a link is claimed by one conditional update so
 * two clicks cannot both set a password, a reset signs every session out in the same transaction,
 * and a newer link or any password change leaves the older ones dead. A Prisma double would only
 * restate the queries, so these run the real service against the real tables. Email goes to a
 * recording delivery, which is the one thing faked.
 */
import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import {
  getAppPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  getPrisma,
  createTestUser,
} from '../helpers';
import { expectDefined } from '../../support/expect-defined';
import { deliverQueuedEmail, emailServiceOver, TEST_UNSUBSCRIBE, TEST_PLAN_ENTITLEMENTS } from '../../support/email-service';
import { PASSWORD_RESET_LINK_MINUTES } from '@poolmaster/shared/dto';
import { PasswordResetLinkOutcome } from '@poolmaster/shared/domain';
import {
  PasswordResetService,
  hashResetToken,
} from '../../../packages/core-api/src/modules/auth/password-reset-service';
import { UserService } from '../../../packages/core-api/src/modules/users/user-service';
import { PasswordChangedNotifier } from '../../../packages/core-api/src/modules/auth/password-changed-notifier';
import { EmailChangeUndoService } from '../../../packages/core-api/src/modules/auth/email-change-undo-service';
import {
  PrismaEmailChangeTransaction,
  PrismaEmailMessageRepository,
  PrismaEmailOptOutRepository,
  PrismaEmailSuppressionRepository,
  PrismaUserRepository,
} from '../../../packages/core-api/src/adapters';
import {
  EMAIL_SETTINGS,
  EmailSender,
  EmailService,
  type MailDeliveryMessage,
  type MailDeliveryProvider,
  type MailDeliveryResult,
} from '../../../packages/core-api/src/modules/email';
import { hashRefreshToken } from '../../../packages/core-api/src/modules/auth/refresh-token-hash';

const APP_BASE_URL = 'https://app.example.test';
const MINUTE_MS = 60_000;

class RecordingMailDelivery implements MailDeliveryProvider {
  readonly providerName = 'smtp' as const;
  readonly sent: MailDeliveryMessage[] = [];

  send(message: MailDeliveryMessage): Promise<MailDeliveryResult> {
    this.sent.push(message);
    return Promise.resolve({ provider: this.providerName });
  }

  to(address: string): MailDeliveryMessage[] {
    return this.sent.filter((message) => message.to === address);
  }

  withSubject(address: string, subject: string): MailDeliveryMessage[] {
    return this.to(address).filter((message) => message.subject === subject);
  }
}

const CHANGED_SUBJECT = 'Your Primetime Commissioner password was changed';

function buildUserService(mail: MailDeliveryProvider): UserService {
  const users = new PrismaUserRepository(getAppPrisma());
  const email = emailServiceOver(mail);
  return new UserService(
    users,
    getAppPrisma(),
    new PasswordChangedNotifier(users, email, APP_BASE_URL),
    new EmailChangeUndoService({ now: () => new Date(), users, prisma: getAppPrisma(), emailChanges: new PrismaEmailChangeTransaction(getAppPrisma()), email, appBaseUrl: APP_BASE_URL }),
    new PasswordResetService({ now: () => new Date(), users, prisma: getAppPrisma(), email, appBaseUrl: APP_BASE_URL }), () => new Date(),
  );
}

/** The token from the link in a reset email's plain text. */
function tokenFrom(message: MailDeliveryMessage): string {
  const match = /\/reset-password#token=([A-Za-z0-9_-]+)/.exec(message.text);
  if (!match?.[1]) throw new Error('The reset email carries no reset link');
  return match[1];
}

/** The service over the real outbox; each call waits for its email to reach the transport. */
class DeliveringPasswordResetService extends PasswordResetService {
  constructor(deps: ConstructorParameters<typeof PasswordResetService>[0], private readonly sender: EmailSender) {
    super(deps);
  }

  override async requestReset(identifier: string): Promise<void> {
    await super.requestReset(identifier);
    await this.sender.drain();
  }

  override async confirmReset(token: string, newPassword: string, confirmNewPassword: string): Promise<void> {
    await super.confirmReset(token, newPassword, confirmNewPassword);
    await this.sender.drain();
  }
}

function buildService(options: { now?: () => Date } = {}) {
  const mail = new RecordingMailDelivery();
  const messages = new PrismaEmailMessageRepository(getAppPrisma());
  const readConfig = () => EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' });
  const sender = new EmailSender({ now: () => new Date(), messages, transport: mail, readConfig });
  const service = new DeliveringPasswordResetService({
    users: new PrismaUserRepository(getAppPrisma()),
    prisma: getAppPrisma(),
    email: new EmailService({ now: () => new Date(),
      messages,
      suppressions: new PrismaEmailSuppressionRepository(getAppPrisma()),
      optOuts: new PrismaEmailOptOutRepository(getAppPrisma()),
      unsubscribe: TEST_UNSUBSCRIBE,
      providerName: mail.providerName,
      readConfig,
      planEntitlements: TEST_PLAN_ENTITLEMENTS,
      senderAddress: 'noreply@integration.test',
    }),
    appBaseUrl: APP_BASE_URL,
    now: options.now ?? (() => new Date()),
  }, sender);
  return { service, mail };
}

async function issueRefreshToken(userId: string): Promise<string> {
  const token = `reset-it-${randomUUID()}`;
  await getPrisma().refreshToken.create({
    data: { tokenHash: hashRefreshToken(token), userId, expiresAt: new Date(Date.now() + 60 * MINUTE_MS) },
  });
  return token;
}

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

describe('password reset request (#847)', () => {
  it('emails the account a link whose token is stored only as its SHA-256, live for 10 minutes', async () => {
    const issuedAt = new Date('2026-10-22T12:00:00.000Z');
    const { service, mail } = buildService({ now: () => issuedAt });
    const { user } = await createTestUser({ firstName: 'Riley' });

    await service.requestReset(user.email);

    const message = expectDefined(mail.to(user.email)[0]);
    expect(message.subject).toBe('Reset your Primetime Commissioner password');
    expect(message.text).toContain('Hi Riley,');
    expect(message.text).toContain(`${APP_BASE_URL}/reset-password#token=`);
    const token = tokenFrom(message);
    const rows = await getPrisma().passwordResetToken.findMany({ where: { userId: user.id } });
    expect(rows).toHaveLength(1);
    const row = expectDefined(rows[0]);
    expect(row.tokenHash).toBe(hashResetToken(token));
    expect(row.tokenHash).not.toContain(token);
    expect(row.expiresAt.getTime()).toBe(issuedAt.getTime() + PASSWORD_RESET_LINK_MINUTES * MINUTE_MS);
  });

  it('keeps no copy of the reset link in the outbox once the email is sent', async () => {
    const { service } = buildService();
    const { user } = await createTestUser();

    await service.requestReset(user.email);

    const sent = await getPrisma().emailMessage.findMany({
      where: { recipientUserId: user.id, templateKey: 'PASSWORD_RESET' },
    });
    expect(sent.map((email) => [email.status, email.subject, email.textBody, email.htmlBody])).toEqual([
      ['SENT', null, null, null],
    ]);
  });

  it('finds the account by username as well as by email, and mails the account email', async () => {
    const { service, mail } = buildService();
    const { user } = await createTestUser({ username: `reset-${randomUUID().slice(0, 8)}` });

    await service.requestReset(user.username);

    expect(mail.to(user.email)).toHaveLength(1);
  });

  it("mails the account whose EMAIL the identifier is, when another account has it as its username", async () => {
    // Email and username are unique per column, so both can hold one string. The username
    // holder's row is written first, so Postgres returns it first for the OR lookup.
    const { service, mail } = buildService();
    const shared = `shared-${randomUUID().slice(0, 8)}@integration.test`;
    const usernameHolder = await createTestUser();
    const emailHolder = await createTestUser();
    await getPrisma().user.update({ where: { id: usernameHolder.user.id }, data: { username: shared } });
    await getPrisma().user.update({ where: { id: emailHolder.user.id }, data: { email: shared } });

    await service.requestReset(shared);

    expect(mail.to(shared)).toHaveLength(1);
    expect(mail.to(usernameHolder.user.email)).toHaveLength(0);
  });

  it('writes nothing and sends nothing when no account matches', async () => {
    const { service, mail } = buildService();
    const before = await getPrisma().passwordResetToken.count();

    await service.requestReset(`nobody-${randomUUID()}@integration.test`);

    expect(mail.sent).toHaveLength(0);
    await expect(getPrisma().passwordResetToken.count()).resolves.toBe(before);
  });

  it('cancels the earlier link when a newer one is requested, so only the newest works', async () => {
    const { service, mail } = buildService();
    const { user } = await createTestUser();

    await service.requestReset(user.email);
    await service.requestReset(user.email);

    const [first, second] = mail.to(user.email).map(tokenFrom);
    await expect(service.confirmReset(expectDefined(first), 'NewPass-1234', 'NewPass-1234'))
      .rejects.toMatchObject({ code: 'PASSWORD_RESET_LINK_INVALID', statusCode: 400 });
    await expect(service.confirmReset(expectDefined(second), 'NewPass-1234', 'NewPass-1234')).resolves.toBeUndefined();
  });

  it('sends at most three reset emails per account per hour, then answers without sending', async () => {
    const { service, mail } = buildService();
    const { user } = await createTestUser();

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await service.requestReset(user.email);
    }

    expect(mail.to(user.email)).toHaveLength(3);
    await expect(getPrisma().passwordResetToken.count({ where: { userId: user.id } })).resolves.toBe(3);
  });

  it('[leaves-others] PasswordResetService.sendResetLink deletes the account\'s reset rows older than 30 days on its next request, leaving another account\'s old rows', async () => {
    const { service } = buildService();
    const { user } = await createTestUser();
    const { user: bystander } = await createTestUser();
    const oldRow = (userId: string) => getPrisma().passwordResetToken.create({
      data: {
        userId,
        tokenHash: hashResetToken(randomUUID()),
        expiresAt: new Date(Date.now() - 31 * 24 * 60 * MINUTE_MS),
        createdAt: new Date(Date.now() - 31 * 24 * 60 * MINUTE_MS),
      },
    });
    const old = await oldRow(user.id);
    const othersOld = await oldRow(bystander.id);

    await service.requestReset(user.email);

    await expect(getPrisma().passwordResetToken.findUnique({ where: { id: old.id } })).resolves.toBeNull();
    await expect(getPrisma().passwordResetToken.findUnique({ where: { id: othersOld.id } })).resolves.toEqual(othersOld);
  });
});

describe('password reset confirm (#847)', () => {
  it('[leaves-others] PasswordResetService.confirmReset sets the new password, uses the link and signs out every session, leaving another account\'s open link and session', async () => {
    const { service, mail } = buildService();
    const { user } = await createTestUser({ password: 'OldPass-1234' });
    const { user: bystander } = await createTestUser();
    const refreshToken = await issueRefreshToken(user.id);
    const bystanderSession = await issueRefreshToken(bystander.id);
    await service.requestReset(user.email);
    await service.requestReset(bystander.email);
    const token = tokenFrom(expectDefined(mail.to(user.email)[0]));
    const bystanderLinks = await getPrisma().passwordResetToken.findMany({ where: { userId: bystander.id } });

    await service.confirmReset(token, 'NewPass-1234', 'NewPass-1234');

    const stored = await getPrisma().user.findUniqueOrThrow({ where: { id: user.id } });
    await expect(bcrypt.compare('NewPass-1234', expectDefined(stored.passwordHash))).resolves.toBe(true);
    await expect(bcrypt.compare('OldPass-1234', expectDefined(stored.passwordHash))).resolves.toBe(false);
    const session = await getPrisma().refreshToken.findUniqueOrThrow({ where: { tokenHash: hashRefreshToken(refreshToken) } });
    expect(session.revokedAt).not.toBeNull();
    const link = await getPrisma().passwordResetToken.findUniqueOrThrow({
      where: { tokenHash: hashResetToken(token) },
    });
    expect(link.usedAt).not.toBeNull();
    await expect(getPrisma().passwordResetToken.findMany({ where: { userId: bystander.id } })).resolves.toEqual(bystanderLinks);
    expect(bystanderLinks.map((row) => [row.usedAt, row.cancelledAt])).toEqual([[null, null]]);
    expect((await getPrisma().refreshToken.findUniqueOrThrow({ where: { tokenHash: hashRefreshToken(bystanderSession) } })).revokedAt).toBeNull();
  });

  it('refuses a link the second time it is used', async () => {
    const { service, mail } = buildService();
    const { user } = await createTestUser();
    await service.requestReset(user.email);
    const token = tokenFrom(expectDefined(mail.to(user.email)[0]));
    await service.confirmReset(token, 'NewPass-1234', 'NewPass-1234');

    await expect(service.confirmReset(token, 'Other-Pass-99', 'Other-Pass-99'))
      .rejects.toMatchObject({ code: 'PASSWORD_RESET_LINK_INVALID', statusCode: 400 });
  });

  it('lets exactly one of two simultaneous clicks on the same link set a password', async () => {
    const { service, mail } = buildService();
    const { user } = await createTestUser();
    await service.requestReset(user.email);
    const token = tokenFrom(expectDefined(mail.to(user.email)[0]));

    const outcomes = await Promise.allSettled([
      service.confirmReset(token, 'First-Pass-11', 'First-Pass-11'),
      service.confirmReset(token, 'Second-Pass-22', 'Second-Pass-22'),
    ]);

    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const rejected = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(expectDefined(rejected[0]).reason).toMatchObject({ code: 'PASSWORD_RESET_LINK_INVALID' });
  });

  it('refuses a link once its 10 minutes are up', async () => {
    let now = new Date('2026-10-22T12:00:00.000Z');
    const { service, mail } = buildService({ now: () => now });
    const { user } = await createTestUser();
    await service.requestReset(user.email);
    const token = tokenFrom(expectDefined(mail.to(user.email)[0]));

    now = new Date(now.getTime() + PASSWORD_RESET_LINK_MINUTES * MINUTE_MS);

    await expect(service.confirmReset(token, 'NewPass-1234', 'NewPass-1234'))
      .rejects.toMatchObject({ code: 'PASSWORD_RESET_LINK_INVALID' });
  });

  it('refuses a token that was never issued with the same code as a used one', async () => {
    const { service } = buildService();

    await expect(service.confirmReset('not-a-real-token', 'NewPass-1234', 'NewPass-1234'))
      .rejects.toMatchObject({ code: 'PASSWORD_RESET_LINK_INVALID', statusCode: 400 });
  });

  it('refuses mismatched passwords without using up the link', async () => {
    const { service, mail } = buildService();
    const { user } = await createTestUser();
    await service.requestReset(user.email);
    const token = tokenFrom(expectDefined(mail.to(user.email)[0]));

    await expect(service.confirmReset(token, 'NewPass-1234', 'NewPass-5678'))
      .rejects.toMatchObject({ code: 'PASSWORD_CONFIRMATION_MISMATCH', statusCode: 400 });
    await expect(service.confirmReset(token, 'NewPass-1234', 'NewPass-1234')).resolves.toBeUndefined();
  });
});

describe('changing your own password', () => {
  it('signs out every other session and keeps the one that made the change signed in', async () => {
    const { user } = await createTestUser({ password: 'OldPass-1234' });
    const current = await issueRefreshToken(user.id);
    const other = await issueRefreshToken(user.id);

    await buildUserService(new RecordingMailDelivery()).changeOwnPassword(
      { userId: user.id, isRootAdmin: false },
      user.id,
      {
        currentPassword: 'OldPass-1234',
        newPassword: 'Changed-1234',
        confirmNewPassword: 'Changed-1234',
        currentRefreshToken: current,
      },
    );

    const revokedAt = async (token: string) => (await getPrisma().refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashRefreshToken(token) },
    })).revokedAt;
    expect(await revokedAt(current)).toBeNull();
    expect(await revokedAt(other)).toBeInstanceOf(Date);
  });
});

describe('password changes cancel open reset links (#847)', () => {
  it('kills an open reset link when the user changes their own password', async () => {
    const { service, mail } = buildService();
    const { user } = await createTestUser({ password: 'OldPass-1234' });
    await service.requestReset(user.email);
    const token = tokenFrom(expectDefined(mail.to(user.email)[0]));
    const users = buildUserService(mail);

    await users.changeOwnPassword(
      { userId: user.id, isRootAdmin: false },
      user.id,
      { currentPassword: 'OldPass-1234', newPassword: 'Changed-1234', confirmNewPassword: 'Changed-1234' },
    );

    await expect(service.confirmReset(token, 'NewPass-1234', 'NewPass-1234'))
      .rejects.toMatchObject({ code: 'PASSWORD_RESET_LINK_INVALID' });
  });

  it('replaces an open reset link with a new one when a root admin resets the password', async () => {
    const { service, mail } = buildService();
    const { user } = await createTestUser();
    const { user: admin } = await createTestUser({ isRootAdmin: true });
    await service.requestReset(user.email);
    const token = tokenFrom(expectDefined(mail.to(user.email)[0]));
    const users = buildUserService(mail);

    await users.resetPassword({ userId: admin.id, isRootAdmin: true }, user.id);

    await expect(service.confirmReset(token, 'NewPass-1234', 'NewPass-1234'))
      .rejects.toMatchObject({ code: 'PASSWORD_RESET_LINK_INVALID' });
  });
});

describe('password changed email (#848)', () => {
  it('tells the account its password was changed after a reset by link, with a way to reset again', async () => {
    const { service, mail } = buildService();
    const { user } = await createTestUser({ firstName: 'Riley' });
    await service.requestReset(user.email);

    await service.confirmReset(tokenFrom(expectDefined(mail.to(user.email)[0])), 'NewPass-1234', 'NewPass-1234');

    const [changed] = mail.withSubject(user.email, CHANGED_SUBJECT);
    expect(expectDefined(changed).text).toContain('Hi Riley,');
    expect(expectDefined(changed).text).toContain(`${APP_BASE_URL}/forgot-password`);
  });

  it('tells the account its password was changed after the user changes it themselves', async () => {
    const mail = new RecordingMailDelivery();
    const { user } = await createTestUser({ password: 'OldPass-1234' });

    await buildUserService(mail).changeOwnPassword(
      { userId: user.id, isRootAdmin: false },
      user.id,
      { currentPassword: 'OldPass-1234', newPassword: 'Changed-1234', confirmNewPassword: 'Changed-1234' },
    );
    await deliverQueuedEmail();

    expect(mail.withSubject(user.email, CHANGED_SUBJECT)).toHaveLength(1);
  });

  it('emails the person a reset link when a root admin resets the password, and their own new password only through it (#849)', async () => {
    const { service, mail } = buildService();
    const { user } = await createTestUser({ password: 'OldPass-1234' });
    const { user: admin } = await createTestUser({ isRootAdmin: true });

    await expect(buildUserService(mail).resetPassword({ userId: admin.id, isRootAdmin: true }, user.id))
      .resolves.toEqual({ outcome: PasswordResetLinkOutcome.SENT });
    await deliverQueuedEmail();

    // The old password still signs in until the person uses the link: the admin never sets one.
    const stored = await getAppPrisma().user.findUniqueOrThrow({ where: { id: user.id }, select: { passwordHash: true } });
    expect(await bcrypt.compare('OldPass-1234', expectDefined(stored.passwordHash))).toBe(true);
    expect(mail.withSubject(user.email, CHANGED_SUBJECT)).toHaveLength(0);
    await service.confirmReset(tokenFrom(expectDefined(mail.to(user.email)[0])), 'NewPass-1234', 'NewPass-1234');
    await deliverQueuedEmail();
    expect(mail.withSubject(user.email, CHANGED_SUBJECT)).toHaveLength(1);
  });

  it('tells a root admin no link went to an account that signs in without a password', async () => {
    const mail = new RecordingMailDelivery();
    const { user } = await createTestUser();
    const { user: admin } = await createTestUser({ isRootAdmin: true });
    await getAppPrisma().user.update({ where: { id: user.id }, data: { passwordHash: null } });

    await expect(buildUserService(mail).resetPassword({ userId: admin.id, isRootAdmin: true }, user.id))
      .resolves.toEqual({ outcome: PasswordResetLinkOutcome.NO_PASSWORD });
    await deliverQueuedEmail();
    expect(mail.to(user.email)).toHaveLength(0);
  });

  it('keeps the new password when the changed email cannot be sent', async () => {
    const failing: MailDeliveryProvider = {
      providerName: 'smtp',
      send: () => Promise.reject(new Error('SMTP down')),
    };
    const { user } = await createTestUser({ password: 'OldPass-1234' });

    await expect(buildUserService(failing).changeOwnPassword(
      { userId: user.id, isRootAdmin: false },
      user.id,
      { currentPassword: 'OldPass-1234', newPassword: 'Changed-1234', confirmNewPassword: 'Changed-1234' },
    )).resolves.toBeUndefined();

    const stored = await getPrisma().user.findUniqueOrThrow({ where: { id: user.id } });
    await expect(bcrypt.compare('Changed-1234', expectDefined(stored.passwordHash))).resolves.toBe(true);
  });
});
