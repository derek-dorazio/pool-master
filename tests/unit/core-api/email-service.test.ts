import { EmailSubjectKind, LeaguePlan, NO_EMAIL_SUBJECT, PlanFeature, TimeFormat, type EmailSkipReason } from '@poolmaster/shared/domain';
import type { EmailConfig, PlanConfig } from '@poolmaster/shared/dto';
import {
  EMAIL_SETTINGS,
  EmailService,
  EntryReceiptKind,
  type EmailLeague,
  type EmailSendInput,
  type MailDeliveryProviderName,
} from '../../../packages/core-api/src/modules/email';
import * as systemEmailTemplates from '../../../packages/core-api/src/modules/email/system-email-templates';
import { fakeLogger } from '../../support/fake-logger';
import { TEST_PLAN_ENTITLEMENTS, TEST_UNSUBSCRIBE } from '../../support/email-service';
import { PlanEntitlementsService } from '../../../packages/core-api/src/modules/plans/plan-entitlements-service';
import { PLAN_SETTINGS } from '../../../packages/core-api/src/modules/plans/plan-settings';
import {
  inMemoryEmailMessages,
  inMemoryEmailOptOuts,
  inMemoryEmailSuppressions,
  type InMemoryEmailMessages,
  type InMemoryEmailOptOuts,
  type InMemoryEmailSuppressions,
} from '../../support/in-memory-email-messages';

const LEAGUE: EmailLeague = { id: 'league-1', name: 'Office League', leagueCode: 'OFFICE24', plan: LeaguePlan.PLATINUM };
const NOW = new Date('2026-10-22T12:00:00.000Z');

/** Invitation 1's invite email carrying `inviteCode`. */
function inviteAbout(inviteCode: string): EmailSendInput<'LEAGUE_MEMBER_INVITE'>['about'] {
  return { kind: EmailSubjectKind.LEAGUE_INVITATION_CODE, leagueInvitationId: 'invite-1', inviteCode };
}

function invite(to: string, overrides: Partial<EmailSendInput<'LEAGUE_MEMBER_INVITE'>> = {}): EmailSendInput<'LEAGUE_MEMBER_INVITE'> {
  return {
    to: { email: to },
    about: inviteAbout('abc'),
    league: LEAGUE,
    refs: { invitationId: 'invite-1' },
    data: {
      recipientEmail: to,
      inviterName: 'Casey Commissioner',
      leagueName: LEAGUE.name,
      leagueCode: LEAGUE.leagueCode,
      inviteUrl: 'https://qa.example.com/invite/abc',
      // 10:30 PM on Thursday in US Eastern, already Friday in UTC and Tokyo.
      expiresAt: new Date('2026-10-30T02:30:00.000Z'),
    },
    ...overrides,
  };
}

function entryReceipt(userId: string | undefined, league = LEAGUE): EmailSendInput<'CONTEST_ENTRY_COMPLETED'> {
  return {
    to: { email: 'member@gmail.com', userId },
    about: { kind: EmailSubjectKind.ENTRY_SUBMISSION, entryId: 'entry-1', sportEventId: 'event-1', submittedAt: NOW },
    league,
    refs: { contestId: 'contest-1' },
    data: {
      userName: 'Morgan Member',
      leagueName: LEAGUE.name,
      event: { sportLeagueName: 'PGA Tour', eventName: 'The Masters', startsAt: new Date('2026-10-23T12:00:00.000Z'), imageUrl: 'https://qa.example.com/email/sports/golf.jpg' },
      contestName: 'Masters Pick 6',
      teamName: 'Morgan Member',
      entryName: 'Entry 1',
      entryUrl: 'https://qa.example.com/entries/entry-1',
      submittedAt: '2026-10-22T12:00:00.000Z',
      receipt: { kind: EntryReceiptKind.LINEUP, tiers: [], changeUntil: new Date('2026-10-23T12:00:00.000Z') },
    },
  };
}

function emailConfig(overrides: Partial<EmailConfig> = {}): EmailConfig {
  return { ...EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' }), ...overrides };
}

function service(options: {
  outbox?: InMemoryEmailMessages;
  suppressions?: InMemoryEmailSuppressions;
  optOuts?: InMemoryEmailOptOuts;
  providerName?: MailDeliveryProviderName;
  readConfig?: () => EmailConfig;
  readPlanConfig?: () => PlanConfig;
  logger?: ReturnType<typeof fakeLogger>;
  onQueued?: () => void;
} = {}) {
  const planEntitlements = options.readPlanConfig
    ? new PlanEntitlementsService({ leagues: { findById: () => Promise.resolve(null) }, readConfig: options.readPlanConfig })
    : TEST_PLAN_ENTITLEMENTS;
  return new EmailService({
    messages: options.outbox ?? inMemoryEmailMessages(),
    suppressions: options.suppressions ?? inMemoryEmailSuppressions(),
    optOuts: options.optOuts ?? inMemoryEmailOptOuts(),
    unsubscribe: TEST_UNSUBSCRIBE,
    providerName: options.providerName ?? 'smtp',
    readConfig: options.readConfig ?? (() => emailConfig()),
    planEntitlements,
    senderAddress: 'noreply@qa.example.com',
    onQueued: options.onQueued,
    logger: options.logger ?? fakeLogger(),
    now: () => NOW,
  });
}

describe('email service: what it queues', () => {
  it('queues one rendered email to the one recipient, due now, from the league\'s address in the league\'s name, with its refs', async () => {
    const outbox = inMemoryEmailMessages();
    const onQueued = jest.fn();

    const message = await service({ outbox, onQueued }).send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com'));

    expect(message.status).toBe('QUEUED');
    expect(outbox.rows).toHaveLength(1);
    expect(outbox.rows[0]).toMatchObject({
      templateKey: 'LEAGUE_MEMBER_INVITE',
      recipientEmail: 'member@gmail.com',
      fromName: 'Office League',
      fromAddress: 'office24@qa.example.com',
      subject: 'Casey Commissioner invited you to Office League',
      leagueId: 'league-1',
      invitationId: 'invite-1',
      nextAttemptAt: NOW,
      attempts: 0,
    });
    expect(outbox.rows[0].textBody).toContain('Join league: https://qa.example.com/invite/abc');
    expect(outbox.rows[0].htmlBody).toContain('Office League');
    expect(onQueued).toHaveBeenCalledTimes(1);
  });

  it('records the same email once however often it is sent, keyed by template, subject and recipient', async () => {
    const outbox = inMemoryEmailMessages();
    const onQueued = jest.fn();
    const email = service({ outbox, onQueued });

    const first = await email.send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com'));
    const again = await email.send('LEAGUE_MEMBER_INVITE', invite('Member@Gmail.com'));

    expect(again.id).toBe(first.id);
    expect(outbox.rows).toHaveLength(1);
    expect(outbox.rows[0]).toMatchObject({ subjectKind: EmailSubjectKind.LEAGUE_INVITATION_CODE, recipientKey: 'member@gmail.com' });
    expect(outbox.rows[0].idempotencyKey).toBeUndefined();
    expect(onQueued).toHaveBeenCalledTimes(1);
  });

  it('keys an email to someone with an account by their user id, so a changed address is still the same recipient', async () => {
    const outbox = inMemoryEmailMessages();

    await service({ outbox }).send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com', {
      to: { email: 'member@gmail.com', userId: 'user-7' },
    }));

    expect(outbox.rows[0]).toMatchObject({ recipientUserId: 'user-7', recipientKey: 'user-7' });
  });

  it('queues a new subject as a new email', async () => {
    const outbox = inMemoryEmailMessages();
    const email = service({ outbox });

    await email.send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com', { about: inviteAbout('code-a') }));
    await email.send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com', { about: inviteAbout('code-b') }));

    expect(outbox.rows).toHaveLength(2);
  });

  it('sends a league whose code is a role address, made before codes were reserved, from noreply@ in the league\'s name', async () => {
    const outbox = inMemoryEmailMessages();

    await service({ outbox }).send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com', {
      league: { ...LEAGUE, leagueCode: 'admin' },
    }));

    expect(outbox.rows[0]).toMatchObject({ fromName: 'Office League', fromAddress: 'noreply@qa.example.com' });
  });

  it('shows dates in the recipient\'s time zone, and in US Eastern when they have none', async () => {
    const outbox = inMemoryEmailMessages();
    const email = service({ outbox });

    await email.send('LEAGUE_MEMBER_INVITE', invite('tokyo@gmail.com', { to: { email: 'tokyo@gmail.com', timeZone: 'Asia/Tokyo' } }));
    await email.send('LEAGUE_MEMBER_INVITE', invite('nozone@gmail.com'));

    expect(outbox.rows[0].textBody).toContain('Expires: Fri, Oct 30, 2026');
    expect(outbox.rows[1].textBody).toContain('Expires: Thu, Oct 29, 2026');
  });

  it('shows dates in US Eastern, and logs it, when the recipient\'s stored time zone is unknown', async () => {
    const outbox = inMemoryEmailMessages();
    const logger = fakeLogger();

    await service({ outbox, logger })
      .send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com', { to: { email: 'member@gmail.com', timeZone: 'Mars/Olympus' } }));

    expect(outbox.rows[0].textBody).toContain('Expires: Thu, Oct 29, 2026');
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'email.send.unknownTimeZone' }),
      expect.any(String),
    );
  });

  function passwordChanged(to: EmailSendInput<'PASSWORD_CHANGED'>['to']): EmailSendInput<'PASSWORD_CHANGED'> {
    return {
      to,
      about: NO_EMAIL_SUBJECT,
      data: {
        firstName: 'Morgan',
        username: 'morgan',
        changedAt: new Date('2026-04-09T11:40:00.000Z'),
        forgotPasswordUrl: 'https://qa.example.com/forgot-password',
      },
    };
  }

  it('writes times in the recipient\'s locale and clock, and en-US with the locale\'s clock when they have none', async () => {
    const outbox = inMemoryEmailMessages();
    const email = service({ outbox });

    await email.send('PASSWORD_CHANGED', passwordChanged({
      email: 'london@gmail.com',
      userId: 'user-london',
      timeZone: 'Europe/London',
      locale: 'en-GB',
      timeFormat: TimeFormat.TWENTY_FOUR_HOUR,
    }));
    await email.send('PASSWORD_CHANGED', passwordChanged({
      email: 'eastern24@gmail.com',
      userId: 'user-eastern-24',
      timeFormat: TimeFormat.TWENTY_FOUR_HOUR,
    }));
    await email.send('PASSWORD_CHANGED', passwordChanged({ email: 'plain@gmail.com', userId: 'user-plain' }));

    expect(outbox.rows[0].textBody).toContain('changed on 9 Apr 2026, 12:40 BST');
    expect(outbox.rows[1].textBody).toContain('changed on Apr 9, 2026, 07:40 EDT');
    expect(outbox.rows[2].textBody).toContain('changed on Apr 9, 2026, 7:40 AM EDT');
  });

  it('writes a German member\'s times in English words with their region\'s day order and clock, and their 12-hour choice over it', async () => {
    const outbox = inMemoryEmailMessages();
    const email = service({ outbox });

    await email.send('PASSWORD_CHANGED', passwordChanged({ email: 'berlin@gmail.com', userId: 'user-berlin', timeZone: 'Europe/Berlin', locale: 'de-DE' }));
    await email.send('PASSWORD_CHANGED', passwordChanged({
      email: 'berlin12@gmail.com',
      userId: 'user-berlin-12',
      timeZone: 'Europe/Berlin',
      locale: 'de-DE',
      timeFormat: TimeFormat.TWELVE_HOUR,
    }));

    expect(outbox.rows[0].textBody).toContain('changed on 9 Apr 2026, 13:40 CEST');
    expect(outbox.rows[1].textBody).toContain('changed on 9 Apr 2026, 1:40 pm CEST');
  });

  it('writes dates in en-US, and logs it, when the recipient\'s stored locale is not a language tag', async () => {
    const outbox = inMemoryEmailMessages();
    const logger = fakeLogger();

    await service({ outbox, logger })
      .send('PASSWORD_CHANGED', passwordChanged({ email: 'member@gmail.com', userId: 'user-1', locale: 'not a locale!' }));

    expect(outbox.rows[0].textBody).toContain('changed on Apr 9, 2026, 7:40 AM EDT');
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'email.send.unknownLocale' }),
      expect.any(String),
    );
  });

  it('renders with the recipient\'s own locale as the language its display strings are read in, and with none when the stored locale is not a language tag', async () => {
    const render = jest.spyOn(systemEmailTemplates, 'renderSystemEmailTemplate');
    try {
      const email = service({ outbox: inMemoryEmailMessages() });

      await email.send('LEAGUE_MEMBER_INVITE', invite('berlin@gmail.com', { to: { email: 'berlin@gmail.com', locale: 'de-DE' } }));
      await email.send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com', { to: { email: 'member@gmail.com', locale: 'not a locale!' } }));
      await email.send('LEAGUE_MEMBER_INVITE', invite('plain@gmail.com'));

      expect(render.mock.calls.map(([, , context]) => context.language)).toEqual(['de-DE', undefined, undefined]);
      expect(render.mock.calls[0][2].locale).toBe('en-DE');
    } finally {
      render.mockRestore();
    }
  });

  it('passes a failed outbox write on to the caller', async () => {
    const outbox = inMemoryEmailMessages();
    outbox.record = () => Promise.reject(new Error('database unavailable'));

    await expect(service({ outbox }).send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com'))).rejects.toThrow('database unavailable');
  });

  it('reports the latest invite email\'s status and skip reason for each invitation', async () => {
    const outbox = inMemoryEmailMessages();
    const email = service({ outbox, readConfig: () => emailConfig({ allowedRecipients: ['@gmail.com'] }) });
    await email.send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com', { about: inviteAbout('a') }));
    await email.send('LEAGUE_MEMBER_INVITE', invite('member@outlook.com', {
      about: { kind: EmailSubjectKind.LEAGUE_INVITATION_CODE, leagueInvitationId: 'invite-2', inviteCode: 'a' },
      refs: { invitationId: 'invite-2' },
    }));

    const states = await email.latestInviteStateByInvitation(['invite-1', 'invite-2', 'invite-3']);

    expect(Object.fromEntries(states)).toEqual({
      'invite-1': { status: 'QUEUED', skipReason: undefined },
      'invite-2': { status: 'SKIPPED', skipReason: 'NOT_ALLOWED_IN_ENVIRONMENT' },
    });
  });
});

describe('email service: EMAIL_CONFIG switches', () => {
  it('with email switched off, records the email as skipped without content, queues nothing, and logs ids but no address', async () => {
    const outbox = inMemoryEmailMessages();
    const logger = fakeLogger();
    const onQueued = jest.fn();

    const message = await service({ outbox, logger, onQueued, readConfig: () => emailConfig({ enabled: false }) })
      .send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com'));

    expect(message).toMatchObject({ status: 'SKIPPED', skipReason: 'EMAIL_DISABLED' });
    expect(outbox.rows[0].subject).toBeUndefined();
    expect(outbox.rows[0].textBody).toBeUndefined();
    expect(onQueued).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      {
        action: 'email.send.skip',
        data: {
          reason: 'EMAIL_DISABLED',
          templateKey: 'LEAGUE_MEMBER_INVITE',
          leagueId: 'league-1',
          contestId: null,
          entryId: null,
          invitationId: 'invite-1',
        },
      },
      expect.any(String),
    );
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('member@gmail.com');
  });

  it('skips only the template switched off and still queues the others', async () => {
    const outbox = inMemoryEmailMessages();
    const config = emailConfig();
    const email = service({ outbox, readConfig: () => ({ ...config, templates: { ...config.templates, LEAGUE_MEMBER_INVITE: false } }) });

    const skipped = await email.send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com'));
    await email.send('LEAGUE_JOIN_SUCCESS', {
      to: { email: 'member@gmail.com', userId: 'user-1' },
      about: { kind: EmailSubjectKind.LEAGUE_INVITATION, leagueInvitationId: 'invite-1' },
      league: LEAGUE,
      data: { userName: 'Morgan', leagueName: LEAGUE.name, leagueCode: LEAGUE.leagueCode, leagueHomeUrl: 'https://qa.example.com/league/OFFICE24', openContests: [] },
    });

    expect(skipped.skipReason).toBe('TEMPLATE_DISABLED');
    expect(outbox.rows.map((row) => [row.templateKey, row.status])).toEqual([
      ['LEAGUE_MEMBER_INVITE', 'SKIPPED'],
      ['LEAGUE_JOIN_SUCCESS', 'QUEUED'],
    ]);
  });

  it('queues a password reset from the app address even with every template switch off, since it has no switch', async () => {
    const outbox = inMemoryEmailMessages();
    const config = emailConfig();
    const allOff = Object.fromEntries(Object.keys(config.templates).map((key) => [key, false])) as typeof config.templates;
    const email = service({ outbox, readConfig: () => ({ ...config, templates: allOff }) });

    const message = await email.send('PASSWORD_RESET', {
      to: { email: 'member@gmail.com', userId: 'user-1' },
      about: { kind: EmailSubjectKind.PASSWORD_RESET_TOKEN, passwordResetTokenId: 'reset-1' },
      data: { firstName: 'Morgan', username: 'morgan', resetUrl: 'https://qa.example.com/reset-password#token=abc', expiresInMinutes: 10 },
    });

    expect(message).toMatchObject({
      templateKey: 'PASSWORD_RESET',
      status: 'QUEUED',
      fromName: 'Primetime Commissioner',
      fromAddress: 'noreply@qa.example.com',
    });
  });

  it('reads the setting on every email, so a change applies to the next one without a restart', async () => {
    const outbox = inMemoryEmailMessages();
    let config = emailConfig({ enabled: false });
    const email = service({ outbox, readConfig: () => config });

    await email.send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com', { about: inviteAbout('first') }));
    config = emailConfig({ enabled: true });
    await email.send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com', { about: inviteAbout('second') }));

    expect(outbox.rows.map((row) => row.status)).toEqual(['SKIPPED', 'QUEUED']);
  });

  it('reports a switched-off email as switched off, not as a recipient problem', async () => {
    const message = await service({ providerName: 'ses', readConfig: () => emailConfig({ enabled: false }) })
      .send('LEAGUE_MEMBER_INVITE', invite('smoke@e2e.invalid'));

    expect(message.skipReason).toBe('EMAIL_DISABLED');
  });
});

describe('email service: who may be emailed', () => {
  it('through SES, skips an email to a reserved domain such as the e2e smoke users\' @e2e.invalid, and logs no address', async () => {
    const outbox = inMemoryEmailMessages();
    const logger = fakeLogger();
    const email = service({ outbox, logger, providerName: 'ses' });

    const results = await Promise.all(
      ['smoke@e2e.invalid', 'a@b.test', 'c@d.example', 'e@localhost', 'f@example.com', 'g@mail.example.org']
        .map((to) => email.send('LEAGUE_MEMBER_INVITE', invite(to))),
    );

    expect(results.map((result) => result.skipReason)).toEqual(Array(6).fill('NOT_ALLOWED_IN_ENVIRONMENT'));
    expect(outbox.rows.every((row) => row.status === 'SKIPPED')).toBe(true);
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('e2e.invalid');
  });

  it('through SES, still queues an email to a domain that only looks like a reserved one', async () => {
    const message = await service({ providerName: 'ses' }).send('LEAGUE_MEMBER_INVITE', invite('member@notexample.com'));

    expect(message.status).toBe('QUEUED');
  });

  it('through SMTP, queues email to reserved domains, since Mailpit and the test sink catch every address', async () => {
    const message = await service({ providerName: 'smtp' }).send('LEAGUE_MEMBER_INVITE', invite('member@example.test'));

    expect(message.status).toBe('QUEUED');
  });

  it('with an allow list, queues only listed addresses and @domains, ignoring case, and skips everyone else', async () => {
    const email = service({
      providerName: 'ses',
      readConfig: () => emailConfig({ allowedRecipients: ['derek+alice@gmail.com', '@simulator.amazonses.com'] }),
    });

    const results = await Promise.all([
      'Derek+Alice@Gmail.com',
      'bounce@simulator.amazonses.com',
      'derek+bob@gmail.com',
      'someone@sub.simulator.amazonses.com',
      'stranger@gmail.com',
    ].map((to) => email.send('LEAGUE_MEMBER_INVITE', invite(to))));

    expect(results.map((result) => result.skipReason ?? result.status)).toEqual([
      'QUEUED',
      'QUEUED',
      'NOT_ALLOWED_IN_ENVIRONMENT',
      'NOT_ALLOWED_IN_ENVIRONMENT',
      'NOT_ALLOWED_IN_ENVIRONMENT',
    ]);
    expect(results[0].recipientEmail).toBe('Derek+Alice@Gmail.com');
  });

  it('skips any email to an address that bounced for good or complained, whatever its case, with no content and no address in the log', async () => {
    const outbox = inMemoryEmailMessages();
    const suppressions = inMemoryEmailSuppressions();
    await suppressions.suppress({ email: 'Gone@Gmail.com', suppressionReason: 'BOUNCE' });
    const logger = fakeLogger();
    const email = service({ outbox, suppressions, logger, providerName: 'ses' });

    const skipped = await email.send('LEAGUE_MEMBER_INVITE', invite('gone@gmail.com'));
    const queued = await email.send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com', { about: inviteAbout('second') }));

    expect(skipped).toMatchObject({ status: 'SKIPPED', skipReason: 'SUPPRESSED' });
    expect(skipped.textBody).toBeUndefined();
    expect(queued.status).toBe('QUEUED');
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('gone@gmail.com');
  });

  it('reports a suppressed address as switched off when email is off, since that is why nothing would be sent anyway', async () => {
    const suppressions = inMemoryEmailSuppressions();
    await suppressions.suppress({ email: 'gone@gmail.com', suppressionReason: 'COMPLAINT' });

    const message = await service({ suppressions, readConfig: () => emailConfig({ enabled: false }) })
      .send('LEAGUE_MEMBER_INVITE', invite('gone@gmail.com'));

    expect(message.skipReason).toBe('EMAIL_DISABLED');
  });

  it('with an allow list, also limits SMTP delivery', async () => {
    const message = await service({ providerName: 'smtp', readConfig: () => emailConfig({ allowedRecipients: ['@poolmaster.local'] }) })
      .send('LEAGUE_MEMBER_INVITE', invite('member@example.test'));

    expect(message.skipReason).toBe('NOT_ALLOWED_IN_ENVIRONMENT');
  });
});

describe('email service: categories a member turned off', () => {
  it('skips an email in a category the recipient turned off, with no content, and still queues their emails in other categories', async () => {
    const optOuts = inMemoryEmailOptOuts();
    await optOuts.setOptedOut('user-1', 'RECEIPTS', true);
    const email = service({ optOuts });

    const receipt = await email.send('CONTEST_ENTRY_COMPLETED', entryReceipt('user-1'));
    const inviteEmail = await email.send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com'));

    expect(receipt).toMatchObject({ status: 'SKIPPED', skipReason: 'OPTED_OUT' });
    expect(receipt.textBody).toBeUndefined();
    expect(inviteEmail.status).toBe('QUEUED');
  });

  it('queues the email again once the recipient turns its category back on', async () => {
    const optOuts = inMemoryEmailOptOuts();
    await optOuts.setOptedOut('user-1', 'RECEIPTS', true);
    await optOuts.setOptedOut('user-1', 'RECEIPTS', false);

    const receipt = await service({ optOuts }).send('CONTEST_ENTRY_COMPLETED', entryReceipt('user-1'));

    expect(receipt.status).toBe('QUEUED');
  });

  it('puts a "Stop these emails" link to the recipient\'s own unsubscribe page in the footer of an email they can turn off, and its one-click URL on the message', async () => {
    const receipt = await service().send('CONTEST_ENTRY_COMPLETED', entryReceipt('user-1'));

    const page = /https:\/\/app\.example\.test\/email\/unsubscribe\?token=([^\s"<]+)/.exec(receipt.textBody ?? '');
    expect(page).not.toBeNull();
    const token = decodeURIComponent(page?.[1] ?? '');
    expect(TEST_UNSUBSCRIBE.tokens.read(token)).toEqual({ userId: 'user-1', category: 'RECEIPTS' });
    expect(receipt.textBody).toContain('Stop these emails:');
    expect(receipt.htmlBody).toContain('Stop these emails');
    expect(receipt.listUnsubscribeUrl).toBe(`https://app.example.test/api/v1/email/unsubscribe?token=${page?.[1] ?? ''}`);
  });

  it('puts no unsubscribe link on an email that cannot be turned off, such as an invite', async () => {
    const message = await service().send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com'));

    expect(message.textBody).not.toContain('Stop these emails');
    expect(message.listUnsubscribeUrl).toBeUndefined();
  });

  it('puts no unsubscribe link on an email to an address with no account, since there is no one to turn it off for', async () => {
    const message = await service().send('CONTEST_ENTRY_COMPLETED', entryReceipt(undefined));

    expect(message.status).toBe('QUEUED');
    expect(message.textBody).not.toContain('Stop these emails');
    expect(message.listUnsubscribeUrl).toBeUndefined();
  });
});

describe('email service: the league\'s plan', () => {
  /** PLAN_CONFIG's defaults with the entry receipt starting at Pro, so a Free league lacks it. */
  function receiptFromPro(): PlanConfig {
    const defaults = PLAN_SETTINGS.defaults({});
    return { ...defaults, features: { ...defaults.features, [PlanFeature.EMAIL_CONTEST_ENTRY_COMPLETED]: LeaguePlan.PRO } };
  }

  it('skips an email whose plan feature the league\'s plan lacks, recording NOT_IN_PLAN with no content and logging ids only', async () => {
    const outbox = inMemoryEmailMessages();
    const logger = fakeLogger();
    const onQueued = jest.fn();

    const message = await service({ outbox, logger, onQueued, readPlanConfig: receiptFromPro })
      .send('CONTEST_ENTRY_COMPLETED', entryReceipt('user-1', { ...LEAGUE, plan: LeaguePlan.FREE }));

    expect(message).toMatchObject({ status: 'SKIPPED', skipReason: 'NOT_IN_PLAN' });
    expect(outbox.rows[0].subject).toBeUndefined();
    expect(outbox.rows[0].textBody).toBeUndefined();
    expect(onQueued).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      {
        action: 'email.send.skip',
        data: { reason: 'NOT_IN_PLAN', templateKey: 'CONTEST_ENTRY_COMPLETED', leagueId: 'league-1', contestId: 'contest-1', entryId: 'entry-1', invitationId: null },
      },
      expect.any(String),
    );
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('member@gmail.com');
  });

  it('queues the same email for a league on a plan that has its feature', async () => {
    const outbox = inMemoryEmailMessages();

    const message = await service({ outbox, readPlanConfig: receiptFromPro })
      .send('CONTEST_ENTRY_COMPLETED', entryReceipt('user-1', { ...LEAGUE, plan: LeaguePlan.PRO }));

    expect(message.status).toBe('QUEUED');
  });

  it('reads PLAN_CONFIG on every email, so moving a feature to another plan applies to the next one', async () => {
    let config = receiptFromPro();
    const email = service({ readPlanConfig: () => config });
    const free = { ...LEAGUE, plan: LeaguePlan.FREE };

    const before = await email.send('CONTEST_ENTRY_COMPLETED', entryReceipt('user-1', free));
    config = PLAN_SETTINGS.defaults({});
    const after = await email.send('CONTEST_ENTRY_COMPLETED', { ...entryReceipt('user-1', free), about: { kind: EmailSubjectKind.ENTRY_SUBMISSION, entryId: 'entry-1', sportEventId: 'event-1', submittedAt: new Date(NOW.getTime() + 1) } });

    expect(before.status).toBe('SKIPPED');
    expect(after.status).toBe('QUEUED');
  });

  it('queues an email with no plan feature, such as an invite, for a league on Free', async () => {
    const message = await service().send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com', { league: { ...LEAGUE, plan: LeaguePlan.FREE } }));

    expect(message.status).toBe('QUEUED');
  });

  it('reports an email switched off in EMAIL_CONFIG as switched off, not as missing from the plan', async () => {
    const message = await service({ readConfig: () => emailConfig({ enabled: false }), readPlanConfig: receiptFromPro })
      .send('CONTEST_ENTRY_COMPLETED', entryReceipt('user-1', { ...LEAGUE, plan: LeaguePlan.FREE }));

    expect(message.skipReason).toBe('EMAIL_DISABLED');
  });
});

describe('email service: many recipients at once (#1173)', () => {
  function receiptTo(userId: string, email: string): EmailSendInput<'CONTEST_ENTRY_COMPLETED'> {
    const receipt = entryReceipt(userId);
    return { ...receipt, to: { email, userId } };
  }

  it('reads the suppressed addresses and the opted-out members once each for the whole batch, and answers each email in the order given', async () => {
    const outbox = inMemoryEmailMessages();
    const suppressions = inMemoryEmailSuppressions();
    await suppressions.suppress({ email: 'Gone@Gmail.com', suppressionReason: 'BOUNCE' });
    const optOuts = inMemoryEmailOptOuts();
    await optOuts.setOptedOut('user-2', 'RECEIPTS', true);
    const suppressedRead = jest.spyOn(suppressions, 'findSuppressedEmails');
    const optOutRead = jest.spyOn(optOuts, 'findOptedOutUsers');
    const recordMany = jest.spyOn(outbox, 'recordMany');

    const states = await service({ outbox, suppressions, optOuts }).sendMany('CONTEST_ENTRY_COMPLETED', [
      receiptTo('user-1', 'gone@gmail.com'),
      receiptTo('user-2', 'quiet@gmail.com'),
      receiptTo('user-3', 'member@gmail.com'),
    ]);

    expect(states.map(({ status, skipReason, created }) => [status, skipReason, created])).toEqual([
      ['SKIPPED', 'SUPPRESSED', true],
      ['SKIPPED', 'OPTED_OUT', true],
      ['QUEUED', undefined, true],
    ]);
    expect(states.map((state) => state.id)).toEqual(outbox.rows.map((row) => row.id));
    expect(suppressedRead.mock.calls).toEqual([[['gone@gmail.com', 'quiet@gmail.com', 'member@gmail.com']]]);
    expect(optOutRead.mock.calls).toEqual([[['user-1', 'user-2', 'user-3'], 'RECEIPTS']]);
    expect(recordMany).toHaveBeenCalledTimes(1);
    expect(outbox.rows[2].textBody).toContain('Masters Pick 6');
    expect(outbox.rows[0].textBody).toBeUndefined();
  });

  it('reads neither list when email is switched off, recording every email as skipped', async () => {
    const suppressions = inMemoryEmailSuppressions();
    const optOuts = inMemoryEmailOptOuts();
    const suppressedRead = jest.spyOn(suppressions, 'findSuppressedEmails');
    const optOutRead = jest.spyOn(optOuts, 'findOptedOutUsers');

    const states = await service({ suppressions, optOuts, readConfig: () => emailConfig({ enabled: false }) })
      .sendMany('CONTEST_ENTRY_COMPLETED', [receiptTo('user-1', 'a@gmail.com'), receiptTo('user-2', 'b@gmail.com')]);

    expect(states.map((state) => state.skipReason)).toEqual(['EMAIL_DISABLED', 'EMAIL_DISABLED']);
    expect(suppressedRead).not.toHaveBeenCalled();
    expect(optOutRead).not.toHaveBeenCalled();
  });

  it('reads no opt-outs for an email nobody can turn off, such as an invite', async () => {
    const optOuts = inMemoryEmailOptOuts();
    const optOutRead = jest.spyOn(optOuts, 'findOptedOutUsers');

    await service({ optOuts }).sendMany('LEAGUE_MEMBER_INVITE', [invite('a@gmail.com'), invite('b@gmail.com')]);

    expect(optOutRead).not.toHaveBeenCalled();
  });

  it('records an email already sent once, answering it as not created, and wakes the sender only for new queued emails', async () => {
    const outbox = inMemoryEmailMessages();
    const onQueued = jest.fn();
    const email = service({ outbox, onQueued });
    const first = await email.send('LEAGUE_MEMBER_INVITE', invite('member@gmail.com'));
    onQueued.mockClear();

    const states = await email.sendMany('LEAGUE_MEMBER_INVITE', [invite('Member@Gmail.com'), invite('new@gmail.com')]);

    expect(states.map(({ id, created }) => [id === first.id, created])).toEqual([[true, false], [false, true]]);
    expect(outbox.rows).toHaveLength(2);
    expect(onQueued).toHaveBeenCalledTimes(1);
  });

  it('wakes the sender not at all when every email is a repeat', async () => {
    const onQueued = jest.fn();
    const email = service({ onQueued });
    await email.sendMany('LEAGUE_MEMBER_INVITE', [invite('member@gmail.com')]);
    onQueued.mockClear();

    await email.sendMany('LEAGUE_MEMBER_INVITE', [invite('member@gmail.com')]);

    expect(onQueued).not.toHaveBeenCalled();
  });

  it('records nothing and reads nothing for no recipients', async () => {
    const outbox = inMemoryEmailMessages();
    const recordMany = jest.spyOn(outbox, 'recordMany');

    await expect(service({ outbox }).sendMany('LEAGUE_MEMBER_INVITE', [])).resolves.toEqual([]);
    expect(recordMany).not.toHaveBeenCalled();
  });

  it('writes the rows through the record given instead of its own outbox, and wakes the sender only once that write has resolved', async () => {
    const ownOutbox = inMemoryEmailMessages();
    const callersOutbox = inMemoryEmailMessages();
    const onQueued = jest.fn();
    const wokenDuringWrite: boolean[] = [];

    const states = await service({ outbox: ownOutbox, onQueued }).sendMany('LEAGUE_MEMBER_INVITE', [invite('a@gmail.com')], async (records) => {
      const written = await callersOutbox.recordMany(records);
      wokenDuringWrite.push(onQueued.mock.calls.length > 0);
      return written;
    });

    expect(states.map(({ status, created }) => [status, created])).toEqual([['QUEUED', true]]);
    expect(callersOutbox.rows.map((row) => row.recipientEmail)).toEqual(['a@gmail.com']);
    expect(ownOutbox.rows).toEqual([]);
    expect(wokenDuringWrite).toEqual([false]);
    expect(onQueued).toHaveBeenCalledTimes(1);
  });
});

describe('email service: a copy of a sent email (#1870)', () => {
  const SOURCE = {
    id: 'sent-1',
    templateKey: 'CONTEST_RESULTS' as const,
    recipientEmail: 'member@gmail.com',
    fromName: 'Office League',
    fromAddress: 'office24@qa.example.com',
    subject: 'Final results: Masters Pick 6',
    textBody: 'You finished 2nd.',
    htmlBody: '<html><body>You finished 2nd.</body></html>',
    sentAt: new Date('2026-10-21T12:00:00.000Z'),
  };
  const ADMIN_RECIPIENT = { email: 'admin@gmail.com', userId: 'admin-1' };

  it('queues the same sender, subject and bodies to the admin under a copy\'s key, with no league, contest or unsubscribe header, and wakes the sender', async () => {
    const outbox = inMemoryEmailMessages();
    const onQueued = jest.fn();

    const message = await service({ outbox, onQueued }).sendCopy(SOURCE, ADMIN_RECIPIENT);

    expect(message.status).toBe('QUEUED');
    expect(outbox.rows).toHaveLength(1);
    expect(outbox.rows[0]).toMatchObject({
      templateKey: 'CONTEST_RESULTS',
      recipientUserId: 'admin-1',
      recipientEmail: 'admin@gmail.com',
      fromName: 'Office League',
      fromAddress: 'office24@qa.example.com',
      subject: SOURCE.subject,
      textBody: SOURCE.textBody,
      htmlBody: SOURCE.htmlBody,
      nextAttemptAt: NOW,
    });
    expect(outbox.rows[0]).toMatchObject({ adminCopyOfEmailMessageId: 'sent-1', subjectKind: EmailSubjectKind.NONE });
    expect(outbox.rows[0]).not.toHaveProperty('leagueId', expect.anything());
    expect(outbox.rows[0].listUnsubscribeUrl).toBeUndefined();
    expect(onQueued).toHaveBeenCalledTimes(1);
  });

  it('records each press as its own email', async () => {
    const outbox = inMemoryEmailMessages();
    const email = service({ outbox });

    await email.sendCopy(SOURCE, ADMIN_RECIPIENT);
    await email.sendCopy(SOURCE, ADMIN_RECIPIENT);

    expect(outbox.rows).toHaveLength(2);
  });

  it.each([
    ['all email is switched off', { enabled: false }, 'EMAIL_DISABLED'],
    ['the email\'s own switch is off', { templates: { ...emailConfig().templates, CONTEST_RESULTS: false } }, 'TEMPLATE_DISABLED'],
    ['the admin is not on "Only send to"', { allowedRecipients: ['@example.com'] }, 'NOT_ALLOWED_IN_ENVIRONMENT'],
  ] satisfies Array<[string, Partial<EmailConfig>, EmailSkipReason]>)('skips the copy, with no content and no wake, when %s', async (_case, overrides, reason) => {
    const outbox = inMemoryEmailMessages();
    const onQueued = jest.fn();

    const message = await service({ outbox, onQueued, readConfig: () => emailConfig(overrides) })
      .sendCopy(SOURCE, ADMIN_RECIPIENT);

    expect(message).toMatchObject({ status: 'SKIPPED', skipReason: reason });
    expect(outbox.rows[0].htmlBody).toBeUndefined();
    expect(onQueued).not.toHaveBeenCalled();
  });

  it('skips the copy as SUPPRESSED when the admin\'s address bounced before', async () => {
    const suppressions = inMemoryEmailSuppressions();
    await suppressions.suppress({ email: 'Admin@Gmail.com', suppressionReason: 'BOUNCE' });

    const message = await service({ suppressions }).sendCopy(SOURCE, ADMIN_RECIPIENT);

    expect(message).toMatchObject({ status: 'SKIPPED', skipReason: 'SUPPRESSED' });
  });

  it('queues the copy even when the admin turned the email\'s category off: opt-outs are about the person it first went to', async () => {
    const optOuts = inMemoryEmailOptOuts();
    await optOuts.setOptedOut('admin-1', 'RESULTS', true);

    const message = await service({ optOuts }).sendCopy(SOURCE, ADMIN_RECIPIENT);

    expect(message.status).toBe('QUEUED');
  });
});
