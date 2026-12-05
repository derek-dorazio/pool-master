/**
 * #2418 — what an email is about, recorded in its kind's own table against real Postgres: the
 * table's unique key (template, recipient and subject) records the same email once, a new
 * subject value records a new email, NONE is never a repeat, and the database refuses a subject
 * row of the wrong kind or a second row for the same email.
 */
import { randomUUID } from 'node:crypto';
import type { EmailMessageRecord } from '@poolmaster/shared/db';
import { EmailSubjectKind, NO_EMAIL_SUBJECT, type EmailSubject } from '@poolmaster/shared/domain';
import { PrismaEmailMessageRepository } from '../../../packages/core-api/src/adapters';
import { recordStatements, statementShape } from '../statement-log';
import {
  cleanupTestData,
  createTestUser,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';

const RUN = randomUUID().slice(0, 8);
const DAY = 24 * 60 * 60 * 1000;

function repository() {
  return new PrismaEmailMessageRepository(getAppPrisma());
}

/** A skipped email (no content to carry) to `recipientEmail`, about `about`. */
function email(
  templateKey: EmailMessageRecord['templateKey'],
  about: EmailSubject,
  recipientEmail: string,
  overrides: Partial<EmailMessageRecord> = {},
): EmailMessageRecord {
  return {
    templateKey,
    about,
    recipientEmail,
    fromName: 'Subject League',
    fromAddress: 'league@integration.test',
    status: 'SKIPPED',
    skipReason: 'OPTED_OUT',
    ...overrides,
  } as EmailMessageRecord;
}

async function league() {
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  return getPrisma().league.create({ data: { cupName: 'Test Cup', leagueCode: `SUBJ${suffix}`, name: `Subject League ${suffix}` } });
}

async function invitation(leagueId: string) {
  const inviter = await createTestUser({ displayName: `Inviter ${RUN}` });
  return getPrisma().leagueInvitation.create({
    data: {
      leagueId,
      inviteCode: `SUBJ-${randomUUID()}`,
      inviteType: 'EMAIL',
      maxUses: 1,
      invitedBy: inviter.user.id,
      expiresAt: new Date(Date.now() + 7 * DAY),
    },
  });
}

function yearOf(leagueId: string, championshipYear = 2026): EmailSubject {
  return { kind: EmailSubjectKind.LEAGUE_YEAR, leagueId, championshipYear };
}

beforeAll(async () => {
  await setupIntegrationTests();
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('email subjects: the same email once', () => {
  it('answers a second email about the same league year to the same member with the first, leaving one email and one subject row', async () => {
    const { id: leagueId } = await league();
    const to = `year-${RUN}@integration.test`;

    const first = await repository().record(email('YEAR_IN_REVIEW', yearOf(leagueId), to, { leagueId }));
    const again = await repository().record(email('YEAR_IN_REVIEW', yearOf(leagueId), to, { leagueId }));

    expect(first.created).toBe(true);
    expect(again).toMatchObject({ created: false, message: { id: first.message.id } });
    await expect(getPrisma().emailMessage.count({ where: { leagueId, templateKey: 'YEAR_IN_REVIEW' } })).resolves.toBe(1);
    await expect(getPrisma().emailSubjectLeagueYear.findMany({ where: { leagueId }, select: { emailMessageId: true, championshipYear: true } }))
      .resolves.toEqual([{ emailMessageId: first.message.id, championshipYear: 2026 }]);
  });

  it('records a batch naming the same email twice once, answering both with it, and records another year as a new email', async () => {
    const { id: leagueId } = await league();
    const to = `batch-${RUN}@integration.test`;

    const states = await repository().recordMany([
      email('YEAR_IN_REVIEW', yearOf(leagueId), to, { leagueId }),
      email('YEAR_IN_REVIEW', yearOf(leagueId), to, { leagueId }),
      email('YEAR_IN_REVIEW', yearOf(leagueId, 2027), to, { leagueId }),
    ]);

    expect(states.map((state) => state.created)).toEqual([true, false, true]);
    expect(states[1].id).toBe(states[0].id);
    expect(states[2].id).not.toBe(states[0].id);
    await expect(getPrisma().emailMessage.count({ where: { leagueId } })).resolves.toBe(2);
  });

  it('records the same address once whatever its case, but a member and an invitee at that address as two recipients', async () => {
    const { id: leagueId } = await league();
    const member = await createTestUser({ displayName: `Member ${RUN}` });
    const address = member.user.email;

    const invitee = await repository().record(email('YEAR_IN_REVIEW', yearOf(leagueId), address.toUpperCase(), { leagueId }));
    const sameInvitee = await repository().record(email('YEAR_IN_REVIEW', yearOf(leagueId), address, { leagueId }));
    // The member is keyed by their account, so their email is not the invitee's, though the address is the same.
    const asMember = await repository().record(email('YEAR_IN_REVIEW', yearOf(leagueId), address, { leagueId, recipientUserId: member.user.id }));

    expect(sameInvitee).toMatchObject({ created: false, message: { id: invitee.message.id } });
    expect(asMember.created).toBe(true);
    await expect(getPrisma().emailMessage.findMany({ where: { leagueId }, select: { recipientKey: true }, orderBy: { createdAt: 'asc' } }))
      .resolves.toEqual([{ recipientKey: address.toLowerCase() }, { recipientKey: member.user.id }]);
  });

  it('records an invite again when it carries a new invite code, and refuses a repeat of the same code', async () => {
    const { id: leagueId } = await league();
    const invite = await invitation(leagueId);
    const to = `invitee-${RUN}@integration.test`;
    const about = (inviteCode: string): EmailSubject => ({ kind: EmailSubjectKind.LEAGUE_INVITATION_CODE, leagueInvitationId: invite.id, inviteCode });

    const first = await repository().record(email('LEAGUE_MEMBER_INVITE', about('FIRST'), to, { leagueId, invitationId: invite.id }));
    const repeat = await repository().record(email('LEAGUE_MEMBER_INVITE', about('FIRST'), to, { leagueId, invitationId: invite.id }));
    const resent = await repository().record(email('LEAGUE_MEMBER_INVITE', about('SECOND'), to, { leagueId, invitationId: invite.id }));

    expect(repeat).toMatchObject({ created: false, message: { id: first.message.id } });
    expect(resent.created).toBe(true);
    await expect(getPrisma().emailSubjectLeagueInvitationCode.count({ where: { leagueInvitationId: invite.id } })).resolves.toBe(2);
  });

  it('records each admin copy of an email as its own email, about nothing, pointing at the email it copies', async () => {
    const { id: leagueId } = await league();
    const { message: source } = await repository().record(email('YEAR_IN_REVIEW', yearOf(leagueId), `source-${RUN}@integration.test`, { leagueId }));
    const copy = () => repository().record(email('YEAR_IN_REVIEW', NO_EMAIL_SUBJECT, `admin-${RUN}@integration.test`, { adminCopyOfEmailMessageId: source.id }));

    const first = await copy();
    const second = await copy();

    expect([first.created, second.created]).toEqual([true, true]);
    expect(second.message.id).not.toBe(first.message.id);
    await expect(getPrisma().emailMessage.findMany({ where: { adminCopyOfEmailMessageId: source.id }, select: { subjectKind: true } }))
      .resolves.toEqual([{ subjectKind: 'NONE' }, { subjectKind: 'NONE' }]);
  });
});

describe('email subjects: what the database refuses', () => {
  it('refuses a subject kind its template does not send, and an admin copy about anything', async () => {
    const { id: leagueId } = await league();
    const row = { templateKey: 'CONTEST_OPENED' as const, recipientEmail: `refused-${RUN}@integration.test`, recipientKey: `refused-${RUN}@integration.test`, fromName: 'Subject League', fromAddress: 'league@integration.test', status: 'SKIPPED' as const, skipReason: 'OPTED_OUT' as const };
    const { message: source } = await repository().record(email('YEAR_IN_REVIEW', yearOf(leagueId), `copied-${RUN}@integration.test`, { leagueId }));

    await expect(getPrisma().emailMessage.create({ data: { ...row, subjectKind: 'LEAGUE_YEAR' } })).rejects.toThrow(/email_messages_subject_kind_check/);
    await expect(getPrisma().emailMessage.create({ data: { ...row, subjectKind: 'CONTEST', adminCopyOfEmailMessageId: source.id } }))
      .rejects.toThrow(/email_messages_admin_copy_subject_check/);
  });

  it('refuses a subject row of another kind than its email, and a second subject row for the same email to the same recipient', async () => {
    const { id: leagueId } = await league();
    const to = `rows-${RUN}@integration.test`;
    const { message } = await repository().record(email('YEAR_IN_REVIEW', yearOf(leagueId), to, { leagueId }));
    const prisma = getPrisma();
    const subjectRow = { templateKey: 'YEAR_IN_REVIEW' as const, recipientKey: to, leagueId, championshipYear: 2026 };

    // The row's kind is held by its table's check, and it must match its email's through the foreign key.
    await expect(prisma.emailSubjectLeagueYear.create({ data: { ...subjectRow, emailMessageId: message.id, subjectKind: 'CONTEST', championshipYear: 2030 } }))
      .rejects.toThrow(/email_subject_league_years_subject_kind_check/);
    const twin = await prisma.emailMessage.create({ data: { templateKey: 'YEAR_IN_REVIEW', subjectKind: 'LEAGUE_YEAR', recipientEmail: to, recipientKey: to, leagueId, fromName: 'Subject League', fromAddress: 'league@integration.test', status: 'SKIPPED', skipReason: 'OPTED_OUT' } });
    await expect(prisma.emailSubjectLeagueYear.create({ data: { ...subjectRow, emailMessageId: twin.id, subjectKind: 'LEAGUE_YEAR' } }))
      .rejects.toMatchObject({ code: 'P2002' });
  });
});

describe('email subjects: what recording costs', () => {
  const shapes = async (records: EmailMessageRecord[]) => (await recordStatements(() => repository().recordMany(records)))
    .statements.map(({ sql }) => statementShape(sql).split(' (')[0].split(' VALUES')[0].replace(/^SELECT .* FROM /, 'SELECT FROM ').split(' WHERE')[0]);

  it('writes 2 new emails and 5 with the same statements, one per subject kind, and reads only for a repeat', async () => {
    const { id: leagueId } = await league();
    const batch = (count: number, prefix: string) => Array.from({ length: count }, (_, index) => email('YEAR_IN_REVIEW', yearOf(leagueId), `${prefix}-${String(index)}-${RUN}@integration.test`, { leagueId }));
    const write = ['BEGIN', 'INSERT INTO "public"."email_messages"', 'INSERT INTO "public"."email_subject_league_years"', 'COMMIT'];
    const five = batch(5, 'five');

    expect(await shapes(batch(2, 'two'))).toEqual(write);
    expect(await shapes(five)).toEqual(write);
    expect(await shapes([...five, ...batch(1, 'one')])).toEqual([
      'BEGIN',
      'INSERT INTO "public"."email_messages"',
      'INSERT INTO "public"."email_subject_league_years"',
      // The repeats' rows go again, and the emails they repeat are read once.
      'DELETE FROM "public"."email_messages"',
      'SELECT FROM "public"."email_subject_league_years"',
      'SELECT FROM "public"."email_messages"',
      'COMMIT',
    ]);
  });
});
