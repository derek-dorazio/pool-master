/**
 * #844 — the email outbox's queries against real Postgres: recording an email once per key,
 * the skip-locked claim two core-api tasks share, each outcome the sender records, the body
 * purge, and the latest invite email per invitation.
 *
 * The emails here are due in 2000, and each claim asks for what was due by then, so a claim
 * only ever sees this file's rows.
 */
import { EmailSubjectKind, NO_EMAIL_SUBJECT, OptionalEmailCategory } from '@poolmaster/shared/domain';
import { randomUUID } from 'node:crypto';
import type { EmailMessageRecord } from '@poolmaster/shared/db';
import type { LeagueResponse } from '@poolmaster/shared/dto';
import {
  PrismaEmailMessageRepository,
  PrismaEmailOptOutRepository,
  PrismaEmailSuppressionRepository,
} from '../../../packages/core-api/src/adapters';
import { LOCK_LIMIT, recordStatements, statementShape } from '../statement-log';
import { expectDefined } from '../../support/expect-defined';
import { asWriteRoute,
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { dueRowClaimsOver } from '../../support/lock-code';

type QueuedRecord = Extract<EmailMessageRecord, { status: 'QUEUED' }>;

const RUN = randomUUID().slice(0, 8);
const DUE = new Date('2000-01-01T00:00:00.000Z');
const MINUTE = 60_000;
let keyCount = 0;
/** The league every email here is about a year of, made once for the file. */
let leagueId = '';

/** A queued email to a recipient of its own, about the league's year: a new email each time, until it is recorded. */
function queued(overrides: Partial<QueuedRecord> = {}): QueuedRecord {
  keyCount++;
  return {
    templateKey: 'YEAR_IN_REVIEW',
    recipientEmail: `outbox-${RUN}-${String(keyCount)}@integration.test`,
    about: { kind: EmailSubjectKind.LEAGUE_YEAR, leagueId, championshipYear: 2026 },
    leagueId,
    fromName: 'Outbox League',
    fromAddress: 'outbox@integration.test',
    status: 'QUEUED',
    subject: 'You are invited',
    textBody: 'Join us',
    htmlBody: '<p>Join us</p>',
    dueAt: DUE,
    ...overrides,
  };
}

/** The claim an email's first `claimDue` gave it: its first attempt. */
function firstClaimOf(id: string) {
  return { id, attempts: 1 };
}

function repository() {
  return new PrismaEmailMessageRepository(getAppPrisma(), dueRowClaimsOver(getAppPrisma()));
}

beforeAll(async () => {
  await setupIntegrationTests();
  ({ id: leagueId } = await getPrisma().league.create({ data: { cupName: 'Test Cup', leagueCode: `OUTBOX${RUN.toUpperCase()}`, name: `Outbox League ${RUN}` } }));
});
afterEach(async () => {
  await getPrisma().emailMessage.deleteMany({ where: { recipientEmail: { startsWith: `outbox-${RUN}-` } } });
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('email outbox: recording', () => {
  it('records a queued email with its content, due when asked, and records a second one with the same key as nothing new', async () => {
    const email = queued();

    const first = await repository().record(email);
    const again = await repository().record({ ...email, subject: 'Something else' });

    expect(first.created).toBe(true);
    expect(first.message).toMatchObject({
      status: 'QUEUED',
      subject: 'You are invited',
      textBody: 'Join us',
      htmlBody: '<p>Join us</p>',
      nextAttemptAt: DUE,
      attempts: 0,
    });
    expect(again).toEqual({ message: first.message, created: false });
    expect(await getPrisma().emailMessage.count({ where: { recipientEmail: email.recipientEmail } })).toBe(1);
  });

  it('records a skipped email with its reason and no content or due time', async () => {
    const { message } = await repository().record({ ...queued(), status: 'SKIPPED', skipReason: 'NOT_ALLOWED_IN_ENVIRONMENT' });

    expect(message).toMatchObject({ status: 'SKIPPED', skipReason: 'NOT_ALLOWED_IN_ENVIRONMENT', attempts: 0 });
    expect(message.subject).toBeUndefined();
    expect(message.nextAttemptAt).toBeUndefined();
  });

  it('refuses a skipped row without a reason, a queued row with one, and a queued row with no due time', async () => {
    const base = {
      templateKey: 'EMAIL_TEST' as const,
      recipientEmail: 'refused@integration.test',
      subjectKind: 'NONE' as const,
      recipientKey: 'refused@integration.test',
      fromName: 'Outbox League',
      fromAddress: 'outbox@integration.test',
    };

    await expect(getPrisma().emailMessage.create({
      data: { ...base, status: 'SKIPPED' },
    })).rejects.toThrow(/email_messages_skip_reason_when_skipped/);
    await expect(getPrisma().emailMessage.create({
      data: { ...base, status: 'QUEUED', skipReason: 'EMAIL_DISABLED', nextAttemptAt: DUE },
    })).rejects.toThrow(/email_messages_skip_reason_when_skipped/);
    await expect(getPrisma().emailMessage.create({
      data: { ...base, status: 'QUEUED' },
    })).rejects.toThrow(/email_messages_due_when_queued/);
  });
});

describe('email outbox: recording many at once (#1173)', () => {
  it('records each new email and answers an already recorded one as it stands, in the order given, without its content', async () => {
    const before = queued();
    const { message: stored } = await repository().record(before);
    const fresh = queued();
    const skipped = { ...queued(), status: 'SKIPPED' as const, skipReason: 'SUPPRESSED' as const };

    const states = await repository().recordMany([fresh, { ...before, subject: 'Something else' }, skipped]);

    expect(states.map(({ status, skipReason, created }) => [status, skipReason, created])).toEqual([
      ['QUEUED', undefined, true],
      ['QUEUED', undefined, false],
      ['SKIPPED', 'SUPPRESSED', true],
    ]);
    expect(states[1].id).toBe(stored.id);
    expect(states[0]).not.toHaveProperty('subject');
    const rows = await getPrisma().emailMessage.findMany({ where: { id: { in: states.map((state) => state.id) } } });
    expect(new Map(rows.map((row) => [row.id, row.subject]))).toEqual(new Map([
      [states[0].id, 'You are invited'], [stored.id, 'You are invited'], [states[2].id, null],
    ]));
  });

  it('costs one write for 2 new emails and for 5, and one more read only for emails already recorded', async () => {
    const shapes = async (records: EmailMessageRecord[]) => (await recordStatements(() => repository().recordMany(records)))
      .statements.map(({ sql }) => statementShape(sql).split(' (')[0].split(' VALUES')[0].replace(/^SELECT .* FROM /, 'SELECT FROM ').split(' WHERE')[0]);
    const two = [queued(), queued()];
    const five = [queued(), queued(), queued(), queued(), queued()];

    // The emails and their subject rows are written in one transaction.
    const write = ['BEGIN', LOCK_LIMIT, 'INSERT INTO "public"."email_messages"', 'INSERT INTO "public"."email_subject_league_years"', 'COMMIT'];
    expect(await shapes(two)).toEqual(write);
    expect(await shapes(five)).toEqual(write);
    // A repeat's new rows go again, and the earlier email is read inside the same transaction as the write.
    expect(await shapes([...five, queued()])).toEqual([
      'BEGIN',
      LOCK_LIMIT,
      'INSERT INTO "public"."email_messages"',
      'INSERT INTO "public"."email_subject_league_years"',
      'DELETE FROM "public"."email_messages"',
      'SELECT FROM "public"."email_subject_league_years"',
      'SELECT FROM "public"."email_messages"',
      'COMMIT',
    ]);
  });

  it('records one email once when the batch names it twice', async () => {
    const email = queued();

    const states = await repository().recordMany([email, { ...email }]);

    expect(states[0].id).toBe(states[1].id);
    expect(states.map((state) => state.created)).toEqual([true, false]);
    expect(await getPrisma().emailMessage.count({ where: { recipientEmail: email.recipientEmail } })).toBe(1);
  });
});

describe('email outbox: who may be emailed, for many at once (#1173)', () => {
  it('names the suppressed addresses among those asked about, lower-cased, in one read', async () => {
    const suppressions = new PrismaEmailSuppressionRepository(getAppPrisma());
    const gone = `gone-${RUN}@integration.test`;
    await asWriteRoute(() => suppressions.suppress({ email: gone.toUpperCase(), suppressionReason: 'BOUNCE' }));

    const { result, statements } = await recordStatements(() =>
      suppressions.findSuppressedEmails([gone.toUpperCase(), `fine-${RUN}@integration.test`]));

    expect(result).toEqual(new Set([gone]));
    expect(statements).toHaveLength(1);
    await expect(suppressions.findSuppressedEmails([])).resolves.toEqual(new Set());
    await getPrisma().emailSuppression.deleteMany({ where: { email: gone } });
  });

  it('names the users who turned the category off, leaving out those who turned off another and those not asked about', async () => {
    const optOuts = new PrismaEmailOptOutRepository(getAppPrisma());
    const [quiet, other, notAsked, keen] = (await Promise.all(['quiet', 'other', 'not-asked', 'keen'].map((name) =>
      createTestUser({ displayName: `Opt out ${name} ${RUN}` })))).map(({ user }) => user);
    await asWriteRoute(() => optOuts.setOptedOut(quiet.id, 'RECEIPTS', true));
    await asWriteRoute(() => optOuts.setOptedOut(other.id, 'RESULTS', true));
    await asWriteRoute(() => optOuts.setOptedOut(notAsked.id, 'RECEIPTS', true));

    const { result, statements } = await recordStatements(() =>
      optOuts.findOptedOutUsers([quiet.id, other.id, keen.id], 'RECEIPTS'));

    expect(result).toEqual(new Set([quiet.id]));
    expect(statements).toHaveLength(1);
    await expect(optOuts.findOptedOutUsers([], 'RECEIPTS')).resolves.toEqual(new Set());
  });
});

describe('email outbox: reading one email', () => {
  it('finds a recorded email by its id as it stands, and nothing for an id never recorded', async () => {
    const { message } = await repository().record(queued());
    await repository().claimDue({ now: DUE, limit: 10, claimUntil: new Date(DUE.getTime() + 5 * MINUTE), firstTemplateKeys: [] });
    await asWriteRoute(() => repository().markSent(firstClaimOf(message.id), { providerMessageId: `ses-find-${RUN}`, sentAt: DUE, clearContent: false }));

    expect(await repository().findById(message.id)).toMatchObject({ id: message.id, status: 'SENT', providerMessageId: `ses-find-${RUN}` });
    expect(await repository().findById(randomUUID())).toBeUndefined();
  });
});

describe('email outbox: claiming', () => {
  it('claims due emails oldest due first, up to the limit, each now SENDING with one more attempt and held until the claim lapses', async () => {
    const later = await repository().record(queued({ dueAt: new Date(DUE.getTime() + MINUTE) }));
    const earlier = await repository().record(queued());
    await repository().record(queued({ dueAt: new Date(DUE.getTime() + 2 * MINUTE) }));
    const claimUntil = new Date('2030-01-01T00:00:00.000Z');

    const claimed = await repository().claimDue({ now: new Date(DUE.getTime() + 2 * MINUTE), limit: 2, claimUntil, firstTemplateKeys: [] });

    expect(claimed.map((message) => message.id).sort()).toEqual([earlier.message.id, later.message.id].sort());
    expect(claimed.every((message) => message.status === 'SENDING' && message.attempts === 1)).toBe(true);
    expect(claimed.every((message) => message.nextAttemptAt?.getTime() === claimUntil.getTime())).toBe(true);
  });

  it('claims emails of the first template keys ahead of earlier-due ones, so an account email never waits behind a backlog', async () => {
    await repository().record(queued());
    await repository().record(queued());
    const reset = await repository().record(queued({
      templateKey: 'PASSWORD_CHANGED',
      about: NO_EMAIL_SUBJECT,
      dueAt: new Date(DUE.getTime() + MINUTE),
    }));

    const claimed = await repository().claimDue({
      now: new Date(DUE.getTime() + MINUTE),
      limit: 1,
      claimUntil: new Date(DUE.getTime() + 6 * MINUTE),
      firstTemplateKeys: ['PASSWORD_CHANGED'],
    });

    expect(claimed.map((message) => message.id)).toEqual([reset.message.id]);
  });

  it('passes over skipped and sent emails and ones not yet due', async () => {
    await repository().record({ ...queued(), status: 'SKIPPED', skipReason: 'EMAIL_DISABLED' });
    const { message: sent } = await repository().record(queued());
    await repository().claimDue({ now: DUE, limit: 10, claimUntil: new Date(DUE.getTime() + 5 * MINUTE), firstTemplateKeys: [] });
    await asWriteRoute(() => repository().markSent(firstClaimOf(sent.id), { providerMessageId: 'ses-1', sentAt: DUE, clearContent: false }));
    await repository().record(queued({ dueAt: new Date(DUE.getTime() + MINUTE) }));

    expect(await repository().claimDue({ now: DUE, limit: 10, claimUntil: new Date(DUE.getTime() + 5 * MINUTE), firstTemplateKeys: [] })).toEqual([]);
  });

  it('never hands the same email to two senders claiming at once', async () => {
    for (let index = 0; index < 6; index++) {
      await repository().record(queued());
    }
    const claimUntil = new Date(DUE.getTime() + 5 * MINUTE);

    const [first, second] = await Promise.all([
      repository().claimDue({ now: DUE, limit: 4, claimUntil, firstTemplateKeys: [] }),
      repository().claimDue({ now: DUE, limit: 4, claimUntil, firstTemplateKeys: [] }),
    ]);

    const ids = [...first, ...second].map((message) => message.id);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
  });

  it('claims an email again once its claim lapses, and not before', async () => {
    const { message } = await repository().record(queued());
    const lapsesAt = new Date(DUE.getTime() + 5 * MINUTE);
    await repository().claimDue({ now: DUE, limit: 10, claimUntil: lapsesAt, firstTemplateKeys: [] });

    expect(await repository().claimDue({ now: new Date(lapsesAt.getTime() - 1), limit: 10, claimUntil: lapsesAt, firstTemplateKeys: [] })).toEqual([]);
    const reclaimed = await repository().claimDue({ now: lapsesAt, limit: 10, claimUntil: new Date(lapsesAt.getTime() + 5 * MINUTE), firstTemplateKeys: [] });
    expect(reclaimed.map((row) => [row.id, row.attempts])).toEqual([[message.id, 2]]);
  });
});

describe('email outbox: a sender whose claim lapsed', () => {
  it('leaves an email the second claim sent as SENT when the first claim\'s late retry lands, so it is not queued to go again', async () => {
    const { message } = await repository().record(queued());
    const lapsesAt = new Date(DUE.getTime() + 5 * MINUTE);
    const [first] = await repository().claimDue({ now: DUE, limit: 10, claimUntil: lapsesAt, firstTemplateKeys: [] });
    const [second] = await repository().claimDue({ now: lapsesAt, limit: 10, claimUntil: new Date(lapsesAt.getTime() + 5 * MINUTE), firstTemplateKeys: [] });
    expect([first.attempts, second.attempts]).toEqual([1, 2]);
    await asWriteRoute(() => repository().markSent(second, { providerMessageId: 'ses-second', sentAt: lapsesAt, clearContent: false }));

    const retried = await asWriteRoute(() => repository().markRetry(first, { nextAttemptAt: new Date(lapsesAt.getTime() + MINUTE), error: 'Connection reset' }));

    await expect(getPrisma().emailMessage.findUniqueOrThrow({ where: { id: message.id } }))
      .resolves.toMatchObject({ status: 'SENT', providerMessageId: 'ses-second', nextAttemptAt: null });
    expect(retried).toBe(false);
  });

  it.each([
    ['sent', (claim: { id: string; attempts: number }) => repository().markSent(claim, { sentAt: DUE, clearContent: false })],
    ['retried', (claim: { id: string; attempts: number }) => repository().markRetry(claim, { nextAttemptAt: DUE, error: 'Connection reset' })],
    ['throttled', (claim: { id: string; attempts: number }) => repository().markThrottled(claim, DUE)],
    ['skipped', (claim: { id: string; attempts: number }) => repository().markSkipped(claim, 'EMAIL_DISABLED')],
    ['failed', (claim: { id: string; attempts: number }) => repository().markFailed(claim, { error: 'Message rejected', clearContent: false })],
  ] as const)('writes nothing and answers false when marked %s under a claim another sender has since taken', async (_outcome, mark) => {
    const { message } = await repository().record(queued());
    const lapsesAt = new Date(DUE.getTime() + 5 * MINUTE);
    const [first] = await repository().claimDue({ now: DUE, limit: 10, claimUntil: lapsesAt, firstTemplateKeys: [] });
    await repository().claimDue({ now: lapsesAt, limit: 10, claimUntil: new Date(lapsesAt.getTime() + 5 * MINUTE), firstTemplateKeys: [] });

    await asWriteRoute(() => expect(mark(first)).resolves.toBe(false));

    await expect(getPrisma().emailMessage.findUniqueOrThrow({ where: { id: message.id } }))
      .resolves.toMatchObject({ status: 'SENDING', attempts: 2, lastError: null, skipReason: null });
  });

  it('[leaves-others] answers true for a mark under the claim that holds the email (PrismaEmailMessageRepository.markClaimed), leaving another email claimed on the same attempt SENDING', async () => {
    const { message: mine } = await repository().record(queued());
    const { message: other } = await repository().record(queued());
    const claims = await repository().claimDue({ now: DUE, limit: 10, claimUntil: new Date(DUE.getTime() + 5 * MINUTE), firstTemplateKeys: [] });
    const claim = claims.find((each) => each.id === mine.id);

    await asWriteRoute(() => expect(repository().markSent(expectDefined(claim), { sentAt: DUE, clearContent: false })).resolves.toBe(true));

    await expect(getPrisma().emailMessage.findUniqueOrThrow({ where: { id: mine.id } })).resolves.toMatchObject({ status: 'SENT' });
    await expect(getPrisma().emailMessage.findUniqueOrThrow({ where: { id: other.id } })).resolves.toMatchObject({ status: 'SENDING', attempts: 1, sentAt: null });
  });
});

describe('email outbox: outcomes', () => {
  it('records a sent email with the transport\'s id and when, and no due time', async () => {
    const { message } = await repository().record(queued());
    await repository().claimDue({ now: DUE, limit: 10, claimUntil: new Date(DUE.getTime() + 5 * MINUTE), firstTemplateKeys: [] });

    await asWriteRoute(() => repository().markSent(firstClaimOf(message.id), { providerMessageId: 'ses-message-1', sentAt: new Date(DUE.getTime() + 1000), clearContent: false }));

    const row = await getPrisma().emailMessage.findUniqueOrThrow({ where: { id: message.id } });
    expect(row).toMatchObject({ status: 'SENT', providerMessageId: 'ses-message-1', nextAttemptAt: null, attempts: 1 });
    expect(row.sentAt).toEqual(new Date(DUE.getTime() + 1000));
  });

  it('clears the subject and bodies with the outcome when asked, for an email that carries a secret', async () => {
    const sent = await repository().record(queued());
    const failed = await repository().record(queued());
    const kept = await repository().record(queued());
    await repository().claimDue({ now: DUE, limit: 10, claimUntil: new Date(DUE.getTime() + 5 * MINUTE), firstTemplateKeys: [] });

    await asWriteRoute(() => repository().markSent(firstClaimOf(sent.message.id), { sentAt: DUE, clearContent: true }));
    await asWriteRoute(() => repository().markFailed(firstClaimOf(failed.message.id), { error: 'Message rejected', clearContent: true }));
    await asWriteRoute(() => repository().markSent(firstClaimOf(kept.message.id), { sentAt: DUE, clearContent: false }));

    const rows = await getPrisma().emailMessage.findMany({
      where: { id: { in: [sent.message.id, failed.message.id, kept.message.id] } },
    });
    const contentOf = (id: string) => {
      const row = rows.find((candidate) => candidate.id === id);
      return [row?.subject ?? null, row?.textBody ?? null, row?.htmlBody ?? null].map((value) => value !== null);
    };
    expect(contentOf(sent.message.id)).toEqual([false, false, false]);
    expect(contentOf(failed.message.id)).toEqual([false, false, false]);
    expect(contentOf(kept.message.id)).toEqual([true, true, true]);
  });

  it('puts a failed email back in the queue for its retry, keeping the error, and a throttled one without counting the try', async () => {
    const failed = await repository().record(queued());
    const throttled = await repository().record(queued());
    await repository().claimDue({ now: DUE, limit: 10, claimUntil: new Date(DUE.getTime() + 5 * MINUTE), firstTemplateKeys: [] });
    const retryAt = new Date(DUE.getTime() + MINUTE);

    await asWriteRoute(() => repository().markRetry(firstClaimOf(failed.message.id), { nextAttemptAt: retryAt, error: 'Connection reset' }));
    await asWriteRoute(() => repository().markThrottled(firstClaimOf(throttled.message.id), retryAt));

    const rows = await getPrisma().emailMessage.findMany({
      where: { id: { in: [failed.message.id, throttled.message.id] } },
      orderBy: { lastError: { sort: 'asc', nulls: 'last' } },
    });
    expect(rows.map((row) => [row.status, row.attempts, row.lastError, row.nextAttemptAt?.getTime()])).toEqual([
      ['QUEUED', 1, 'Connection reset', retryAt.getTime()],
      ['QUEUED', 0, null, retryAt.getTime()],
    ]);
  });

  it('records an email that will not be sent as FAILED with its last error and no due time', async () => {
    const { message } = await repository().record(queued());
    await repository().claimDue({ now: DUE, limit: 10, claimUntil: new Date(DUE.getTime() + 5 * MINUTE), firstTemplateKeys: [] });

    await asWriteRoute(() => repository().markFailed(firstClaimOf(message.id), { error: 'Message rejected', clearContent: false }));

    expect(await getPrisma().emailMessage.findUniqueOrThrow({ where: { id: message.id } })).toMatchObject({
      status: 'FAILED',
      lastError: 'Message rejected',
      nextAttemptAt: null,
    });
  });

  it('records a claimed email switched off before it went as SKIPPED with the reason, no due time and no content', async () => {
    const { message } = await repository().record(queued());
    await repository().claimDue({ now: DUE, limit: 10, claimUntil: new Date(DUE.getTime() + 5 * MINUTE), firstTemplateKeys: [] });

    await asWriteRoute(() => repository().markSkipped(firstClaimOf(message.id), 'EMAIL_DISABLED'));

    expect(await getPrisma().emailMessage.findUniqueOrThrow({ where: { id: message.id } })).toMatchObject({
      status: 'SKIPPED',
      skipReason: 'EMAIL_DISABLED',
      nextAttemptAt: null,
      subject: null,
      textBody: null,
      htmlBody: null,
    });
  });

  it('clears the subject and bodies of emails created in the window, and keeps the rows and the content outside it', async () => {
    const before = await repository().record(queued());
    const inside = await repository().record(queued());
    const recent = await repository().record(queued());
    await getPrisma().emailMessage.update({ where: { id: before.message.id }, data: { createdAt: new Date('1999-12-01T00:00:00.000Z') } });
    await getPrisma().emailMessage.update({ where: { id: inside.message.id }, data: { createdAt: DUE } });

    const cleared = await asWriteRoute(() => repository().clearContentCreatedBetween(
      new Date('1999-12-25T00:00:00.000Z'),
      new Date('2000-06-01T00:00:00.000Z'),
    ));

    expect(cleared).toBe(1);
    const rows = await getPrisma().emailMessage.findMany({ where: { id: { in: [before.message.id, inside.message.id, recent.message.id] } } });
    expect(rows.find((row) => row.id === inside.message.id)).toMatchObject({ subject: null, textBody: null, htmlBody: null });
    expect(rows.find((row) => row.id === before.message.id)).toMatchObject({ subject: 'You are invited' });
    expect(rows.find((row) => row.id === recent.message.id)).toMatchObject({ subject: 'You are invited' });
  });

  it('deletes at most one batch of the emails created before the cutoff, oldest first, and keeps newer ones', async () => {
    const oldest = await repository().record(queued());
    const older = await repository().record(queued());
    const recent = await repository().record(queued());
    await getPrisma().emailMessage.update({ where: { id: oldest.message.id }, data: { createdAt: new Date('1990-11-01T00:00:00.000Z') } });
    await getPrisma().emailMessage.update({ where: { id: older.message.id }, data: { createdAt: new Date('1990-12-01T00:00:00.000Z') } });
    const cutoff = new Date('1991-01-01T00:00:00.000Z');
    const ids = [oldest.message.id, older.message.id, recent.message.id];

    expect(await asWriteRoute(() => repository().deleteBatchCreatedBefore(cutoff, 1))).toBe(1);
    expect((await getPrisma().emailMessage.findMany({ where: { id: { in: ids } } })).map((row) => row.id).sort())
      .toEqual([older.message.id, recent.message.id].sort());

    expect(await asWriteRoute(() => repository().deleteBatchCreatedBefore(cutoff, 10))).toBe(1);
    expect(await repository().deleteBatchCreatedBefore(cutoff, 10)).toBe(0);
    expect((await getPrisma().emailMessage.findMany({ where: { id: { in: ids } } })).map((row) => row.id)).toEqual([recent.message.id]);
  });
});

describe('email outbox: an invitation\'s email', () => {
  it('reports the status and skip reason of each invitation\'s latest email of the template, and nothing for an invitation with none', async () => {
    const commissioner = await createTestUser();
    const created = await getApp().inject({
      method: 'POST',
      url: '/api/v1/leagues',
      headers: commissioner.headers,
      payload: buildCreateLeaguePayload(`Outbox League ${RUN}`),
    });
    const invitedLeagueId = created.json<LeagueResponse>().league.id;
    const [resent, sentOnce, none] = await Promise.all(['resent', 'once', 'none'].map((name) => getPrisma().leagueInvitation.create({
      data: { leagueId: invitedLeagueId, email: `${name}-${RUN}@integration.test`, inviteCode: `${name}-${RUN}`, invitedBy: commissioner.user.id },
    })));
    // Each invite email carries a code of its own; a resend is a new email.
    const invite = (invitationId: string, inviteCode: string) =>
      queued({ invitationId, leagueId: invitedLeagueId, templateKey: 'LEAGUE_MEMBER_INVITE', about: { kind: EmailSubjectKind.LEAGUE_INVITATION_CODE, leagueInvitationId: invitationId, inviteCode } });
    const first = await repository().record(invite(resent.id, 'FIRST'));
    await repository().claimDue({ now: DUE, limit: 10, claimUntil: new Date(DUE.getTime() + 5 * MINUTE), firstTemplateKeys: [] });
    await asWriteRoute(() => repository().markFailed(firstClaimOf(first.message.id), { error: 'Message rejected', clearContent: false }));
    await getPrisma().emailMessage.update({ where: { id: first.message.id }, data: { createdAt: DUE } });
    await repository().record(invite(resent.id, 'SECOND'));
    await repository().record({ ...invite(sentOnce.id, 'ONCE'), status: 'SKIPPED', skipReason: 'EMAIL_DISABLED' });
    await repository().record(queued({ invitationId: sentOnce.id, leagueId: invitedLeagueId, templateKey: 'LEAGUE_JOIN_SUCCESS', about: { kind: EmailSubjectKind.LEAGUE_INVITATION, leagueInvitationId: sentOnce.id } }));

    const states = await repository().findLatestStateByInvitations([resent.id, sentOnce.id, none.id], 'LEAGUE_MEMBER_INVITE');

    expect(Object.fromEntries(states)).toEqual({
      [resent.id]: { status: 'QUEUED', skipReason: undefined },
      [sentOnce.id]: { status: 'SKIPPED', skipReason: 'EMAIL_DISABLED' },
    });
  });
});

describe('email outbox: what was sent, for the root admin\'s email list', () => {
  /** A recorded email marked sent at a time past every other file's, with its content purged when asked. */
  async function sentAt(at: string, options: { purged?: boolean; templateKey?: QueuedRecord['templateKey'] } = {}) {
    const { message } = await repository().record(queued(options.templateKey === undefined ? {} : { templateKey: options.templateKey }));
    await getPrisma().emailMessage.update({
      where: { id: message.id },
      data: { status: 'SENT', sentAt: new Date(at), nextAttemptAt: null, ...(options.purged && { subject: null, textBody: null, htmlBody: null }) },
    });
    return message.id;
  }
  const SINCE = new Date('2099-01-01T00:00:00.000Z');

  it('counts each template\'s sent emails since a time with its last send and its last send still holding content, leaving out an unsent one and an earlier one', async () => {
    await sentAt('2099-01-02T00:00:00.000Z');
    await sentAt('2099-01-03T00:00:00.000Z', { purged: true });
    await sentAt('2098-12-31T00:00:00.000Z');
    await repository().record(queued());

    const summary = await repository().summarizeSentSince(SINCE);

    expect(summary.filter((row) => row.templateKey === 'YEAR_IN_REVIEW')).toEqual([{
      templateKey: 'YEAR_IN_REVIEW',
      sentCount: 2,
      lastSentAt: new Date('2099-01-03T00:00:00.000Z'),
      previewSentAt: new Date('2099-01-02T00:00:00.000Z'),
    }]);
  });

  it('reads the latest sent email of a template whose content is still kept, passing a newer one already purged and leaving out an earlier one', async () => {
    const kept = await sentAt('2099-01-02T00:00:00.000Z');
    await sentAt('2099-01-03T00:00:00.000Z', { purged: true });
    await sentAt('2098-12-31T00:00:00.000Z');

    await expect(repository().findLatestSentWithContent('YEAR_IN_REVIEW', SINCE)).resolves.toMatchObject({ id: kept, subject: 'You are invited', sentAt: new Date('2099-01-02T00:00:00.000Z') });
    await expect(repository().findLatestSentWithContent('YEAR_IN_REVIEW', new Date('2099-02-01T00:00:00.000Z'))).resolves.toBeUndefined();
  });
});

describe('email opt-outs', () => {
  it('turns one category back on by deleting its opt-out, leaving the user\'s other opt-out in place', async () => {
    const { user } = await createTestUser();
    const optOuts = new PrismaEmailOptOutRepository(getAppPrisma());
    await asWriteRoute(() => optOuts.setOptedOut(user.id, OptionalEmailCategory.CONTEST_UPDATES, true));
    await asWriteRoute(() => optOuts.setOptedOut(user.id, OptionalEmailCategory.RESULTS, true));

    await asWriteRoute(() => optOuts.setOptedOut(user.id, OptionalEmailCategory.CONTEST_UPDATES, false));

    await expect(getPrisma().emailOptOut.findMany({ where: { userId: user.id }, select: { category: true } })).resolves.toEqual([{ category: OptionalEmailCategory.RESULTS }]);
  });
});
