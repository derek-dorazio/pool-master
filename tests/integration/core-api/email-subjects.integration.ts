/**
 * #2418 — what an email is about, recorded in its kind's own table against real Postgres: the
 * table's unique key (template, recipient and subject) records the same email once, a new
 * subject value records a new email, NONE is never a repeat, and the database refuses a subject
 * row of the wrong kind or a second row for the same email.
 */
import { randomUUID } from 'node:crypto';
import type { EmailMessageRecord } from '@poolmaster/shared/db';
import { EmailSubjectKind, EventNoticeStage, NO_EMAIL_SUBJECT, emailDay, emailSlotSet, type EmailLeagueSubjectQuery, type EmailSubject } from '@poolmaster/shared/domain';
import { LOCK_LIMIT, recordStatements, statementShape } from '../statement-log';
import { contestOnEvents, entrySlotIdsOfRow } from '../../support/contest-rows';
import { freshEventEdition, createEventOnRoundSlots } from '../../support/event-edition';
import { createMatchRow } from '../../support/match-rows';
import { expectDefined } from '../../support/expect-defined';
import {
  cleanupTestData,
  createTestUser,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  integrationOwners,
} from '../helpers';

const RUN = randomUUID().slice(0, 8);
const DAY = 24 * 60 * 60 * 1000;

function repository() {
  return integrationOwners().email.emailMessages;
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

/** One row of each table a subject points at, for an email about each kind. */
async function subjectRows() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const { id: leagueId } = await league();
  const member = await createTestUser({ displayName: `Kinds ${RUN}` });
  const userId = member.user.id;
  const invite = await invitation(leagueId);
  const squad = await prisma.squad.create({ data: { leagueId, createdBy: userId, name: `Kinds Squad ${suffix}` } });
  const ownerInvite = await prisma.squadOwnerInvitation.create({ data: { leagueId, squadId: squad.id, email: `owner-${suffix}@integration.test`, inviteCode: `SUBJ-OWNER-${randomUUID()}` } });
  const later = new Date(Date.now() + DAY);
  const resetToken = await prisma.passwordResetToken.create({ data: { userId, tokenHash: randomUUID().replace(/-/g, '').padEnd(64, '0'), expiresAt: later } });
  const undoToken = await prisma.emailChangeUndoToken.create({ data: { userId, tokenHash: randomUUID().replace(/-/g, '').padEnd(64, '1'), oldEmail: `old-${suffix}@integration.test`, expiresAt: later } });
  const startDate = new Date('2026-06-04T12:00:00.000Z');
  // A round in a slot of its own, with one match whose Game 1 a tiebreaker can name.
  const { event, eventSlotIds: [sportEventSlotId] } = await createEventOnRoundSlots(prisma, { ...(await freshEventEdition(prisma)), name: `Kinds Open ${suffix}`, status: 'SCHEDULED' }, [{ slotKind: 'FINAL', startsAt: startDate }]);
  const contest = await prisma.contest.create({
    data: { leagueId, ...(await contestOnEvents(prisma, [event.id])), name: `Kinds Contest ${suffix}`, status: 'OPEN', contestType: 'TIERED' },
  });
  const entry = await prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squad.id, name: `Kinds Entry ${suffix}` } });
  const job = await prisma.backgroundJob.create({ data: { type: 'CONTEST_STARTED_EMAILS', payload: {}, trigger: 'SCHEDULE', startedAs: 'FOLLOW_UP' } });
  const [contestSeasonSlotId] = await entrySlotIdsOfRow(prisma, contest.id);
  const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await prisma.sportEventSlot.findUniqueOrThrow({ where: { id: expectDefined(sportEventSlotId) } });
  const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: event.id, roundNumber: 1 } } });
  const match = await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: expectDefined(sportEventSlotId), matchNumber: 1, teams: [null, null], isNeutralSite: false });
  const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true } });
  const membership = await prisma.leagueMembership.create({ data: { leagueId, userId, role: 'MEMBER', status: 'ACTIVE', joinedAt: startDate } });
  const reminderSend = await prisma.contestEntryReminderSend.create({ data: { contestId: contest.id, contestSeasonSlotId: expectDefined(contestSeasonSlotId), sentAt: startDate, sentByUserId: userId } });
  return {
    reminderSendId: reminderSend.id, leagueId, invitationId: invite.id, ownerInvitationId: ownerInvite.id, resetTokenId: resetToken.id, undoTokenId: undoToken.id, sportEventId: event.id, contestId: contest.id, entryId: entry.id, jobId: job.id,
    contestSeasonSlotId: expectDefined(contestSeasonSlotId), seasonSlotId, sportEventRoundId: round.id, gameId: game.id, membershipId: membership.id, startDate,
  };
}

describe('email subjects: every kind recorded once', () => {
  it('[leaves-others] records an email about each kind of subject (recordIn), answers the same email again with the first, keeping it, and records the same subject to another recipient as its own', async () => {
    const rows = await subjectRows();
    const { leagueId, contestId, sportEventId, entryId } = rows;
    const emails: Array<[EmailMessageRecord['templateKey'], EmailSubject, Partial<EmailMessageRecord>]> = [
      ['LEAGUE_MEMBER_INVITE', { kind: EmailSubjectKind.LEAGUE_INVITATION_CODE, leagueInvitationId: rows.invitationId, inviteCode: 'KINDS' }, { leagueId, invitationId: rows.invitationId }],
      ['LEAGUE_JOIN_SUCCESS', { kind: EmailSubjectKind.LEAGUE_INVITATION, leagueInvitationId: rows.invitationId }, { leagueId, invitationId: rows.invitationId }],
      ['SQUAD_OWNER_INVITE', { kind: EmailSubjectKind.OWNER_INVITATION_CODE, squadOwnerInvitationId: rows.ownerInvitationId, inviteCode: 'KINDS' }, { leagueId }],
      ['SQUAD_OWNER_ADDED', { kind: EmailSubjectKind.OWNER_INVITATION, squadOwnerInvitationId: rows.ownerInvitationId }, { leagueId }],
      ['PASSWORD_RESET', { kind: EmailSubjectKind.PASSWORD_RESET_TOKEN, passwordResetTokenId: rows.resetTokenId }, {}],
      ['EMAIL_CHANGED', { kind: EmailSubjectKind.EMAIL_CHANGE_UNDO_TOKEN, emailChangeUndoTokenId: rows.undoTokenId }, {}],
      ['YEAR_IN_REVIEW', yearOf(leagueId), { leagueId }],
      ['CONTEST_OPENED', { kind: EmailSubjectKind.CONTEST, contestId }, { leagueId, contestId }],
      ['CONTEST_STARTED_SUMMARY', { kind: EmailSubjectKind.CONTEST_EVENT, contestId, sportEventId }, { leagueId, contestId }],
      ['CONTEST_EXPANDED', { kind: EmailSubjectKind.CONTEST_ENTRIES_LIMIT, contestId, entriesPerContest: 3 }, { leagueId, contestId }],
      ['CONTEST_RESULTS_CORRECTED', { kind: EmailSubjectKind.CONTEST_RESETTLE, contestId, seasonSlotId: rows.seasonSlotId, day: emailDay('2026-06-01') }, { leagueId, contestId }],
      ['CONTEST_ENTRY_COMPLETED', { kind: EmailSubjectKind.ENTRY, entryId }, { leagueId, contestId, entryId }],
      ['CONTEST_ENTRY_COMPLETED', { kind: EmailSubjectKind.ENTRY_SUBMISSION, entryId, sportEventId, submittedAt: new Date('2026-06-01T12:00:00.000Z') }, { leagueId, contestId, entryId }],
      ['CONTEST_STANDINGS', { kind: EmailSubjectKind.CONTEST_ROUND, contestId, sportEventRoundId: rows.sportEventRoundId }, { leagueId, contestId }],
      ['CONTEST_EVENT_CHANGED', { kind: EmailSubjectKind.CONTEST_EVENT_RESCHEDULED, contestId, sportEventId, backgroundJobId: randomUUID(), startsAt: new Date(rows.startDate.getTime() + DAY) }, { leagueId, contestId }],
      ['CONTEST_EVENT_CHANGED', { kind: EmailSubjectKind.CONTEST_LOCK_MOVED, contestId, sportEventId, backgroundJobId: randomUUID(), locksAt: new Date(rows.startDate.getTime() + DAY) }, { leagueId, contestId }],
      ['CONTEST_EVENT_CHANGED', { kind: EmailSubjectKind.CONTEST_EVENT_START, contestId, sportEventId, startsAt: rows.startDate }, { leagueId, contestId }],
      ['CONTEST_EVENT_CHANGED', { kind: EmailSubjectKind.CONTEST_TIEBREAKER_GAME, contestId, seasonSlotId: rows.seasonSlotId, sportEventRoundMatchGameId: rows.gameId }, { leagueId, contestId }],
      ['CONTEST_ENTRY_REMINDER', { kind: EmailSubjectKind.CONTEST_SLOT_COUNTDOWN, contestId, contestSeasonSlotId: rows.contestSeasonSlotId, hoursBefore: 24 }, { leagueId, contestId }],
      ['CONTEST_ENTRY_REMINDER', { kind: EmailSubjectKind.CONTEST_EVENT_COUNTDOWN, contestId, sportEventId, hoursBefore: 24 }, { leagueId, contestId }],
      ['CONTEST_ENTRY_REMINDER', { kind: EmailSubjectKind.CONTEST_SLOT, contestId, contestSeasonSlotId: rows.contestSeasonSlotId }, { leagueId, contestId }],
      ['CONTEST_ENTRY_REMINDER_SEND', { kind: EmailSubjectKind.CONTEST_ENTRY_REMINDER_SEND, contestEntryReminderSendId: rows.reminderSendId }, { leagueId, contestId }],
      ['EVENT_NOTICE', { kind: EmailSubjectKind.LEAGUE_SLOT_SET, leagueId, stage: EventNoticeStage.COMING_UP, seasonSlotIds: emailSlotSet([rows.seasonSlotId]) }, { leagueId }],
      ['EVENT_WEEKLY_DIGEST', { kind: EmailSubjectKind.LEAGUE_DAY, leagueId, day: emailDay('2026-06-01') }, { leagueId }],
      ['LEAGUE_MEMBER_JOINED', { kind: EmailSubjectKind.LEAGUE_MEMBERSHIP, leagueMembershipId: rows.membershipId, joinedAt: rows.startDate }, { leagueId }],
      ['LEAGUE_PLAN_PREVIEW_ENDING', { kind: EmailSubjectKind.LEAGUE_PLAN_RENEWAL, leagueId, renewsAt: rows.startDate, reminderDays: 7 }, { leagueId }],
      ['EVENT_STILL_DRAFT', { kind: EmailSubjectKind.EVENT_COUNTDOWN, sportEventId, startsAt: rows.startDate, daysLeft: 2 }, {}],
      ['SLOT_RESETTLED_AUTOMATICALLY', { kind: EmailSubjectKind.SLOT_RESETTLE, seasonSlotId: rows.seasonSlotId, requestedAt: rows.startDate }, {}],
    ];
    const to = (who: string) => `${who}-kinds-${RUN}@integration.test`;
    const all = (who: string) => emails.map(([templateKey, about, links]) => email(templateKey, about, to(who), links));

    const first = await repository().recordMany(all('first'));
    const again = await repository().recordMany(all('first'));
    const other = await repository().recordMany(all('other'));

    // Every kind but NONE, which is never a repeat.
    expect(new Set(emails.map(([, about]) => about.kind)).size).toBe(Object.values(EmailSubjectKind).length - 1);
    expect(first.every((state) => state.created)).toBe(true);
    expect(again.map((state) => [state.created, state.id])).toEqual(first.map((state) => [false, state.id]));
    expect(other.every((state) => state.created)).toBe(true);
    // Each is told, read by its template and subject whole, and a league's by the subject without its league.
    const told = await Promise.all(emails.map(([templateKey, about]) => repository().findTold({ templateKey, abouts: [about] })));
    expect(told).toEqual(emails.map(() => [true]));
    const leagueScoped = emails.flatMap(([templateKey, about]) => {
      if (!('leagueId' in about)) return [];
      const query = Object.fromEntries(Object.entries(about).filter(([field]) => field !== 'leagueId')) as EmailLeagueSubjectQuery;
      return [{ templateKey, query }];
    });
    const leaguesTold = await Promise.all(leagueScoped.map(({ templateKey, query }) => repository().findLeaguesTold({ templateKey, abouts: [query] })));
    // Other leagues told the same in this database are answered too; this league is always among them.
    expect(leaguesTold.map((answers) => answers.map((leagues) => leagues.has(leagueId)))).toEqual(leagueScoped.map(() => [true]));
  });
});

describe('email subjects: a move is told once per telling job (#3039)', () => {
  it('records a move\'s email once for a retry of its job, and again for another job telling the same start, as a later move back to it is', async () => {
    const { leagueId, contestId, sportEventId, startDate } = await subjectRows();
    const startsAt = new Date(startDate.getTime() + DAY);
    const toldBy = (backgroundJobId: string) => email('CONTEST_EVENT_CHANGED', { kind: EmailSubjectKind.CONTEST_EVENT_RESCHEDULED, contestId, sportEventId, backgroundJobId, startsAt }, `moves-${RUN}@integration.test`, { leagueId, contestId });
    const [job, laterJob] = [randomUUID(), randomUUID()];

    const first = await repository().record(toldBy(job));
    const retry = await repository().record(toldBy(job));
    const later = await repository().record(toldBy(laterJob));

    expect([first.created, retry.created, later.created]).toEqual([true, false, true]);
    expect(retry.message.id).toBe(first.message.id);
    await expect(getPrisma().emailSubjectContestEventRescheduled.findMany({ where: { contestId }, select: { backgroundJobId: true, startsAt: true }, orderBy: { createdAt: 'asc' } }))
      .resolves.toEqual([{ backgroundJobId: job, startsAt }, { backgroundJobId: laterJob, startsAt }]);
  });
});

describe('email subjects: a reminder sent by hand is an email of its own (#4545)', () => {
  it('records a hand-send and a countdown to the same person about the same contest as two emails, and refuses the same hand-send again as a repeat', async () => {
    const { leagueId, contestId, sportEventId, reminderSendId } = await subjectRows();
    const to = `reminded-twice-${RUN}@integration.test`;
    const byHand = email('CONTEST_ENTRY_REMINDER_SEND', { kind: EmailSubjectKind.CONTEST_ENTRY_REMINDER_SEND, contestEntryReminderSendId: reminderSendId }, to, { leagueId, contestId });
    const countdown = email('CONTEST_ENTRY_REMINDER', { kind: EmailSubjectKind.CONTEST_EVENT_COUNTDOWN, contestId, sportEventId, hoursBefore: 24 }, to, { leagueId, contestId });

    const first = await repository().record(byHand);
    const automatic = await repository().record(countdown);
    const again = await repository().record(byHand);

    expect([first.created, automatic.created, again.created]).toEqual([true, true, false]);
    expect(again.message.id).toBe(first.message.id);
    await expect(getPrisma().emailMessage.findMany({ where: { recipientEmail: to }, select: { templateKey: true }, orderBy: { templateKey: 'asc' } }))
      .resolves.toEqual([{ templateKey: 'CONTEST_ENTRY_REMINDER' }, { templateKey: 'CONTEST_ENTRY_REMINDER_SEND' }]);
  });

  it('refuses a hand-send recorded under the automatic reminder, so the outbox always says which kind was sent', async () => {
    const { leagueId, contestId, reminderSendId } = await subjectRows();

    await expect(repository().record(email('CONTEST_ENTRY_REMINDER', { kind: EmailSubjectKind.CONTEST_ENTRY_REMINDER_SEND, contestEntryReminderSendId: reminderSendId }, `wrong-kind-${RUN}@integration.test`, { leagueId, contestId })))
      .rejects.toThrow(/email_messages_subject_kind_check/);
  });
});

describe('email subjects: an event notice is told once at each stage (#4562)', () => {
  it('records one league\'s two stages on one slot set as two emails, and refuses either stage again as a repeat', async () => {
    const { id: leagueId } = await league();
    const seasonSlotIds = emailSlotSet([randomUUID()]);
    const to = `both-stages-${RUN}@integration.test`;
    const at = (stage: EventNoticeStage) => email('EVENT_NOTICE', { kind: EmailSubjectKind.LEAGUE_SLOT_SET, leagueId, stage, seasonSlotIds }, to, { leagueId });

    const comingUp = await repository().record(at(EventNoticeStage.COMING_UP));
    const ready = await repository().record(at(EventNoticeStage.READY));
    const again = [await repository().record(at(EventNoticeStage.COMING_UP)), await repository().record(at(EventNoticeStage.READY))];

    expect([comingUp.created, ready.created]).toEqual([true, true]);
    expect(ready.message.id).not.toBe(comingUp.message.id);
    expect(again.map(({ created, message }) => [created, message.id])).toEqual([[false, comingUp.message.id], [false, ready.message.id]]);
  });
});

describe('email subjects: an admin copy goes with its email', () => {
  it('deletes each admin copy with the email it copies, as retention deletes the older email first, and keeps the other emails', async () => {
    const { id: leagueId } = await league();
    const { message: source } = await repository().record(email('YEAR_IN_REVIEW', yearOf(leagueId), `kept-source-${RUN}@integration.test`, { leagueId }));
    const { message: other } = await repository().record(email('YEAR_IN_REVIEW', yearOf(leagueId, 2027), `kept-source-${RUN}@integration.test`, { leagueId }));
    const { message: copy } = await repository().record(email('YEAR_IN_REVIEW', NO_EMAIL_SUBJECT, `admin-copy-${RUN}@integration.test`, { adminCopyOfEmailMessageId: source.id }));

    await getPrisma().emailMessage.delete({ where: { id: source.id } });

    await expect(getPrisma().emailMessage.findMany({ where: { id: { in: [source.id, other.id, copy.id] } }, select: { id: true } }))
      .resolves.toEqual([{ id: other.id }]);
  });
});

describe('email subjects: what the database refuses', () => {
  it('refuses a subject kind its template does not send, an email of a typed template about nothing, and an admin copy about anything', async () => {
    const { id: leagueId } = await league();
    const row = { templateKey: 'CONTEST_OPENED' as const, recipientEmail: `refused-${RUN}@integration.test`, recipientKey: `refused-${RUN}@integration.test`, fromName: 'Subject League', fromAddress: 'league@integration.test', status: 'SKIPPED' as const, skipReason: 'OPTED_OUT' as const };
    const { message: source } = await repository().record(email('YEAR_IN_REVIEW', yearOf(leagueId), `copied-${RUN}@integration.test`, { leagueId }));

    await expect(getPrisma().emailMessage.create({ data: { ...row, subjectKind: 'LEAGUE_YEAR' } })).rejects.toThrow(/email_messages_subject_kind_check/);
    // A template that tells of something is never about nothing, so its emails are always kept once.
    await expect(getPrisma().emailMessage.create({ data: { ...row, subjectKind: 'NONE' } })).rejects.toThrow(/email_messages_subject_kind_check/);
    await expect(repository().record(email('CONTEST_OPENED', NO_EMAIL_SUBJECT, `refused-${RUN}@integration.test`))).rejects.toThrow(/email_messages_subject_kind_check/);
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
    // The same email to the same recipient about another year is recorded; its subject row moved
    // onto the first email's year is a second subject row for the same email, which the key refuses.
    const { message: twin } = await repository().record(email('YEAR_IN_REVIEW', yearOf(leagueId, 2027), to, { leagueId }));
    await expect(prisma.emailSubjectLeagueYear.update({ where: { emailMessageId: twin.id }, data: { championshipYear: subjectRow.championshipYear } }))
      .rejects.toMatchObject({ code: 'P2002' });
  });

  it('refuses a league slot-set subject with no set, an empty set, or a set naming a null slot', async () => {
    const { id: leagueId } = await league();
    const to = `slots-${RUN}@integration.test`;
    const prisma = getPrisma();
    // A recorded slot-set email, whose subject row's set is then written as each bad set.
    const { message } = await repository().record(email('EVENT_NOTICE', { kind: EmailSubjectKind.LEAGUE_SLOT_SET, leagueId, stage: EventNoticeStage.READY, seasonSlotIds: emailSlotSet([randomUUID()]) }, to, { leagueId }));
    const writeSet = (seasonSlotIds: string) => prisma.$executeRawUnsafe(
      `UPDATE email_subject_league_slot_sets SET season_slot_ids = ${seasonSlotIds} WHERE email_message_id = $1::uuid`, message.id);

    // A NULL set passes cardinality (NULL is not false) and never matches a unique, so the check names it.
    await expect(writeSet('NULL')).rejects.toThrow(/email_subject_league_slot_sets_season_slot_ids_check/);
    await expect(writeSet(`'{}'::uuid[]`)).rejects.toThrow(/email_subject_league_slot_sets_season_slot_ids_check/);
    await expect(writeSet(`ARRAY['${randomUUID()}', NULL]::uuid[]`)).rejects.toThrow(/email_subject_league_slot_sets_season_slot_ids_check/);
  });
});

describe('email subjects: what recording costs', () => {
  const shapes = async (records: EmailMessageRecord[]) => (await recordStatements(() => repository().recordMany(records)))
    .statements.map(({ sql }) => statementShape(sql).split(' (')[0].split(' VALUES')[0].replace(/^SELECT .* FROM /, 'SELECT FROM ').split(' WHERE')[0]);

  it('writes 2 new emails and 5 with the same statements, one per subject kind, and reads only for a repeat', async () => {
    const { id: leagueId } = await league();
    const batch = (count: number, prefix: string) => Array.from({ length: count }, (_, index) => email('YEAR_IN_REVIEW', yearOf(leagueId), `${prefix}-${String(index)}-${RUN}@integration.test`, { leagueId }));
    const write = ['BEGIN', LOCK_LIMIT, 'INSERT INTO "public"."email_messages"', 'INSERT INTO "public"."email_subject_league_years"', 'COMMIT'];
    const five = batch(5, 'five');

    expect(await shapes(batch(2, 'two'))).toEqual(write);
    expect(await shapes(five)).toEqual(write);
    expect(await shapes([...five, ...batch(1, 'one')])).toEqual([
      'BEGIN',
      LOCK_LIMIT,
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
