/**
 * The outbox's subject tables (#2418): one per kind of thing a system email is about, each with
 * the email's template and recipient, whose unique key records the same email once. A repeat
 * writes nothing (ON CONFLICT DO NOTHING), so it never aborts a surrounding transaction.
 */

import {
  EmailSubjectKind,
  emailSlotSet,
  type EmailLeagueSubjectQuery,
  type EmailSubject,
  type EmailSubjectOf,
  type EmailTemplateKey,
} from '@poolmaster/shared/domain';
import type { ClientFor, TransactionClientFor } from '../composition/model-owners';

type Db = ClientFor<'email'> | TransactionClientFor<'email'>;

/** A kind with a subject table: every kind but NONE. */
export type TypedEmailSubjectKind = Exclude<EmailSubjectKind, typeof EmailSubjectKind.NONE>;

/** One email's subject, as its table compares it: the template, the recipient and what it is about. */
export interface EmailSubjectKey {
  templateKey: EmailTemplateKey;
  recipientKey: string;
  about: EmailSubject;
}

/** One email's subject to write. */
export interface EmailSubjectWrite extends EmailSubjectKey {
  emailMessageId: string;
}

/** What a sweep asks was told: a whole subject, or a league-scoped one in any league. */
export type EmailSubjectMatch = EmailSubject | EmailLeagueSubjectQuery;

const WRITTEN = { emailMessageId: true } as const;
const FOUND = { emailMessageId: true, templateKey: true, recipientKey: true } as const;

/** `subject` as the kind its table holds; any other is a caller's mistake. */
function subjectOf<Kind extends TypedEmailSubjectKind>(kind: Kind, subject: EmailSubject): EmailSubjectOf<Kind> {
  if (subject.kind !== kind) throw new Error(`An email subject of kind ${subject.kind} was written as ${kind}`);
  return subject as EmailSubjectOf<Kind>;
}

/** `match` as the kind its table holds, whole or without its league. */
function matchOf<Kind extends TypedEmailSubjectKind>(kind: Kind, match: EmailSubjectMatch): Extract<EmailSubjectMatch, { kind: Kind }> {
  if (match.kind !== kind) throw new Error(`An email subject of kind ${match.kind} was asked about as ${kind}`);
  return match as Extract<EmailSubjectMatch, { kind: Kind }>;
}

function keyOf(row: EmailSubjectWrite, kind: TypedEmailSubjectKind) {
  return { emailMessageId: row.emailMessageId, subjectKind: kind, templateKey: row.templateKey, recipientKey: row.recipientKey };
}

function ids(rows: readonly { emailMessageId: string }[]): Set<string> {
  return new Set(rows.map((row) => row.emailMessageId));
}

function foundOf(row: { emailMessageId: string; templateKey: EmailTemplateKey; recipientKey: string }) {
  return { emailMessageId: row.emailMessageId, templateKey: row.templateKey, recipientKey: row.recipientKey };
}

/**
 * Writes the subjects of one kind in one statement; answers the ids of the emails whose subject was
 * written. A subject already recorded for its template and recipient writes nothing.
 */
export async function writeEmailSubjects(db: Db, kind: TypedEmailSubjectKind, rows: readonly EmailSubjectWrite[]): Promise<Set<string>> {
  if (rows.length === 0) return new Set();
  switch (kind) {
    case EmailSubjectKind.LEAGUE_INVITATION_CODE:
      return ids(await db.emailSubjectLeagueInvitationCode.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_INVITATION_CODE, row.about);
          return { ...keyOf(row, kind), leagueInvitationId: s.leagueInvitationId, inviteCode: s.inviteCode };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.LEAGUE_INVITATION:
      return ids(await db.emailSubjectLeagueInvitation.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_INVITATION, row.about);
          return { ...keyOf(row, kind), leagueInvitationId: s.leagueInvitationId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.OWNER_INVITATION_CODE:
      return ids(await db.emailSubjectOwnerInvitationCode.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.OWNER_INVITATION_CODE, row.about);
          return { ...keyOf(row, kind), squadOwnerInvitationId: s.squadOwnerInvitationId, inviteCode: s.inviteCode };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.OWNER_INVITATION:
      return ids(await db.emailSubjectOwnerInvitation.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.OWNER_INVITATION, row.about);
          return { ...keyOf(row, kind), squadOwnerInvitationId: s.squadOwnerInvitationId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.PASSWORD_RESET_TOKEN:
      return ids(await db.emailSubjectPasswordResetToken.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.PASSWORD_RESET_TOKEN, row.about);
          return { ...keyOf(row, kind), passwordResetTokenId: s.passwordResetTokenId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.EMAIL_CHANGE_UNDO_TOKEN:
      return ids(await db.emailSubjectEmailChangeUndoToken.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.EMAIL_CHANGE_UNDO_TOKEN, row.about);
          return { ...keyOf(row, kind), emailChangeUndoTokenId: s.emailChangeUndoTokenId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.LEAGUE_YEAR:
      return ids(await db.emailSubjectLeagueYear.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_YEAR, row.about);
          return { ...keyOf(row, kind), leagueId: s.leagueId, championshipYear: s.championshipYear };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST:
      return ids(await db.emailSubjectContest.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.CONTEST, row.about);
          return { ...keyOf(row, kind), contestId: s.contestId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST_EVENT:
      return ids(await db.emailSubjectContestEvent.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_EVENT, row.about);
          return { ...keyOf(row, kind), contestId: s.contestId, sportEventId: s.sportEventId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST_ENTRIES_LIMIT:
      return ids(await db.emailSubjectContestEntriesLimit.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_ENTRIES_LIMIT, row.about);
          return { ...keyOf(row, kind), contestId: s.contestId, entriesPerContest: s.entriesPerContest };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST_RESETTLE:
      return ids(await db.emailSubjectContestResettle.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_RESETTLE, row.about);
          return { ...keyOf(row, kind), contestId: s.contestId, seasonSlotId: s.seasonSlotId, day: s.day };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.SLOT_RESETTLE:
      return ids(await db.emailSubjectSlotResettle.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.SLOT_RESETTLE, row.about);
          return { ...keyOf(row, kind), seasonSlotId: s.seasonSlotId, requestedAt: s.requestedAt };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.ENTRY:
      return ids(await db.emailSubjectEntry.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.ENTRY, row.about);
          return { ...keyOf(row, kind), entryId: s.entryId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.ENTRY_SUBMISSION:
      return ids(await db.emailSubjectEntrySubmission.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.ENTRY_SUBMISSION, row.about);
          return { ...keyOf(row, kind), entryId: s.entryId, sportEventId: s.sportEventId, submittedAt: s.submittedAt };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST_ROUND:
      return ids(await db.emailSubjectContestRound.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_ROUND, row.about);
          return { ...keyOf(row, kind), contestId: s.contestId, sportEventRoundId: s.sportEventRoundId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST_EVENT_RESCHEDULED:
      return ids(await db.emailSubjectContestEventRescheduled.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_EVENT_RESCHEDULED, row.about);
          return { ...keyOf(row, kind), contestId: s.contestId, sportEventId: s.sportEventId, backgroundJobId: s.backgroundJobId, startsAt: s.startsAt };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST_LOCK_MOVED:
      return ids(await db.emailSubjectContestLockMoved.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_LOCK_MOVED, row.about);
          return { ...keyOf(row, kind), contestId: s.contestId, sportEventId: s.sportEventId, backgroundJobId: s.backgroundJobId, locksAt: s.locksAt };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST_EVENT_START:
      return ids(await db.emailSubjectContestEventStart.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_EVENT_START, row.about);
          return { ...keyOf(row, kind), contestId: s.contestId, sportEventId: s.sportEventId, startsAt: s.startsAt };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST_TIEBREAKER_GAME:
      return ids(await db.emailSubjectContestTiebreakerGame.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_TIEBREAKER_GAME, row.about);
          return { ...keyOf(row, kind), contestId: s.contestId, seasonSlotId: s.seasonSlotId, sportEventRoundMatchGameId: s.sportEventRoundMatchGameId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST_SLOT_COUNTDOWN:
      return ids(await db.emailSubjectContestSlotCountdown.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_SLOT_COUNTDOWN, row.about);
          return { ...keyOf(row, kind), contestId: s.contestId, contestSeasonSlotId: s.contestSeasonSlotId, hoursBefore: s.hoursBefore };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST_EVENT_COUNTDOWN:
      return ids(await db.emailSubjectContestEventCountdown.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_EVENT_COUNTDOWN, row.about);
          return { ...keyOf(row, kind), contestId: s.contestId, sportEventId: s.sportEventId, hoursBefore: s.hoursBefore };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST_ENTRY_REMINDER_SEND:
      return ids(await db.emailSubjectContestEntryReminderSend.createManyAndReturn({
        data: rows.map((row) => ({ ...keyOf(row, kind), contestEntryReminderSendId: subjectOf(EmailSubjectKind.CONTEST_ENTRY_REMINDER_SEND, row.about).contestEntryReminderSendId })),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST_SLOT:
      return ids(await db.emailSubjectContestSlot.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_SLOT, row.about);
          return { ...keyOf(row, kind), contestId: s.contestId, contestSeasonSlotId: s.contestSeasonSlotId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.LEAGUE_SLOT_SET:
      return ids(await db.emailSubjectLeagueSlotSet.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_SLOT_SET, row.about);
          return { ...keyOf(row, kind), leagueId: s.leagueId, stage: s.stage, seasonSlotIds: [...s.seasonSlotIds] };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.LEAGUE_DAY:
      return ids(await db.emailSubjectLeagueDay.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_DAY, row.about);
          return { ...keyOf(row, kind), leagueId: s.leagueId, day: s.day };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.LEAGUE_MEMBERSHIP:
      return ids(await db.emailSubjectLeagueMembership.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_MEMBERSHIP, row.about);
          return { ...keyOf(row, kind), leagueMembershipId: s.leagueMembershipId, joinedAt: s.joinedAt };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.LEAGUE_PLAN_RENEWAL:
      return ids(await db.emailSubjectLeaguePlanRenewal.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_PLAN_RENEWAL, row.about);
          return { ...keyOf(row, kind), leagueId: s.leagueId, renewsAt: s.renewsAt, reminderDays: s.reminderDays };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.EVENT_COUNTDOWN:
      return ids(await db.emailSubjectEventCountdown.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.EVENT_COUNTDOWN, row.about);
          return { ...keyOf(row, kind), sportEventId: s.sportEventId, startsAt: s.startsAt, daysLeft: s.daysLeft };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
  }
}

/**
 * The recorded emails of one kind whose template, recipient and subject match one of `keys`, in
 * one statement: their ids, with what they matched.
 */
export async function findEmailsBySubject(db: Db, kind: TypedEmailSubjectKind, keys: readonly EmailSubjectKey[]): Promise<EmailSubjectWrite[]> {
  if (keys.length === 0) return [];
  switch (kind) {
    case EmailSubjectKind.LEAGUE_INVITATION_CODE:
      return (await db.emailSubjectLeagueInvitationCode.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_INVITATION_CODE, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, leagueInvitationId: s.leagueInvitationId, inviteCode: s.inviteCode };
        }) },
        select: { ...FOUND, leagueInvitationId: true, inviteCode: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, leagueInvitationId: row.leagueInvitationId, inviteCode: row.inviteCode } }));
    case EmailSubjectKind.LEAGUE_INVITATION:
      return (await db.emailSubjectLeagueInvitation.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_INVITATION, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, leagueInvitationId: s.leagueInvitationId };
        }) },
        select: { ...FOUND, leagueInvitationId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, leagueInvitationId: row.leagueInvitationId } }));
    case EmailSubjectKind.OWNER_INVITATION_CODE:
      return (await db.emailSubjectOwnerInvitationCode.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.OWNER_INVITATION_CODE, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, squadOwnerInvitationId: s.squadOwnerInvitationId, inviteCode: s.inviteCode };
        }) },
        select: { ...FOUND, squadOwnerInvitationId: true, inviteCode: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, squadOwnerInvitationId: row.squadOwnerInvitationId, inviteCode: row.inviteCode } }));
    case EmailSubjectKind.OWNER_INVITATION:
      return (await db.emailSubjectOwnerInvitation.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.OWNER_INVITATION, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, squadOwnerInvitationId: s.squadOwnerInvitationId };
        }) },
        select: { ...FOUND, squadOwnerInvitationId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, squadOwnerInvitationId: row.squadOwnerInvitationId } }));
    case EmailSubjectKind.PASSWORD_RESET_TOKEN:
      return (await db.emailSubjectPasswordResetToken.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.PASSWORD_RESET_TOKEN, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, passwordResetTokenId: s.passwordResetTokenId };
        }) },
        select: { ...FOUND, passwordResetTokenId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, passwordResetTokenId: row.passwordResetTokenId } }));
    case EmailSubjectKind.EMAIL_CHANGE_UNDO_TOKEN:
      return (await db.emailSubjectEmailChangeUndoToken.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.EMAIL_CHANGE_UNDO_TOKEN, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, emailChangeUndoTokenId: s.emailChangeUndoTokenId };
        }) },
        select: { ...FOUND, emailChangeUndoTokenId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, emailChangeUndoTokenId: row.emailChangeUndoTokenId } }));
    case EmailSubjectKind.LEAGUE_YEAR:
      return (await db.emailSubjectLeagueYear.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_YEAR, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, leagueId: s.leagueId, championshipYear: s.championshipYear };
        }) },
        select: { ...FOUND, leagueId: true, championshipYear: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, leagueId: row.leagueId, championshipYear: row.championshipYear } }));
    case EmailSubjectKind.CONTEST:
      return (await db.emailSubjectContest.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.CONTEST, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, contestId: s.contestId };
        }) },
        select: { ...FOUND, contestId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestId: row.contestId } }));
    case EmailSubjectKind.CONTEST_EVENT:
      return (await db.emailSubjectContestEvent.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_EVENT, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, contestId: s.contestId, sportEventId: s.sportEventId };
        }) },
        select: { ...FOUND, contestId: true, sportEventId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestId: row.contestId, sportEventId: row.sportEventId } }));
    case EmailSubjectKind.CONTEST_ENTRIES_LIMIT:
      return (await db.emailSubjectContestEntriesLimit.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_ENTRIES_LIMIT, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, contestId: s.contestId, entriesPerContest: s.entriesPerContest };
        }) },
        select: { ...FOUND, contestId: true, entriesPerContest: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestId: row.contestId, entriesPerContest: row.entriesPerContest } }));
    case EmailSubjectKind.CONTEST_RESETTLE:
      return (await db.emailSubjectContestResettle.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_RESETTLE, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, contestId: s.contestId, seasonSlotId: s.seasonSlotId, day: s.day };
        }) },
        select: { ...FOUND, contestId: true, seasonSlotId: true, day: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestId: row.contestId, seasonSlotId: row.seasonSlotId, day: row.day } }));
    case EmailSubjectKind.SLOT_RESETTLE:
      return (await db.emailSubjectSlotResettle.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.SLOT_RESETTLE, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, seasonSlotId: s.seasonSlotId, requestedAt: s.requestedAt };
        }) },
        select: { ...FOUND, seasonSlotId: true, requestedAt: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, seasonSlotId: row.seasonSlotId, requestedAt: row.requestedAt } }));
    case EmailSubjectKind.ENTRY:
      return (await db.emailSubjectEntry.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.ENTRY, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, entryId: s.entryId };
        }) },
        select: { ...FOUND, entryId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, entryId: row.entryId } }));
    case EmailSubjectKind.ENTRY_SUBMISSION:
      return (await db.emailSubjectEntrySubmission.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.ENTRY_SUBMISSION, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, entryId: s.entryId, sportEventId: s.sportEventId, submittedAt: s.submittedAt };
        }) },
        select: { ...FOUND, entryId: true, sportEventId: true, submittedAt: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, entryId: row.entryId, sportEventId: row.sportEventId, submittedAt: row.submittedAt } }));
    case EmailSubjectKind.CONTEST_ROUND:
      return (await db.emailSubjectContestRound.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_ROUND, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, contestId: s.contestId, sportEventRoundId: s.sportEventRoundId };
        }) },
        select: { ...FOUND, contestId: true, sportEventRoundId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestId: row.contestId, sportEventRoundId: row.sportEventRoundId } }));
    case EmailSubjectKind.CONTEST_EVENT_RESCHEDULED:
      return (await db.emailSubjectContestEventRescheduled.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_EVENT_RESCHEDULED, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, contestId: s.contestId, sportEventId: s.sportEventId, backgroundJobId: s.backgroundJobId, startsAt: s.startsAt };
        }) },
        select: { ...FOUND, contestId: true, sportEventId: true, backgroundJobId: true, startsAt: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestId: row.contestId, sportEventId: row.sportEventId, backgroundJobId: row.backgroundJobId, startsAt: row.startsAt } }));
    case EmailSubjectKind.CONTEST_LOCK_MOVED:
      return (await db.emailSubjectContestLockMoved.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_LOCK_MOVED, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, contestId: s.contestId, sportEventId: s.sportEventId, backgroundJobId: s.backgroundJobId, locksAt: s.locksAt };
        }) },
        select: { ...FOUND, contestId: true, sportEventId: true, backgroundJobId: true, locksAt: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestId: row.contestId, sportEventId: row.sportEventId, backgroundJobId: row.backgroundJobId, locksAt: row.locksAt } }));
    case EmailSubjectKind.CONTEST_EVENT_START:
      return (await db.emailSubjectContestEventStart.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_EVENT_START, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, contestId: s.contestId, sportEventId: s.sportEventId, startsAt: s.startsAt };
        }) },
        select: { ...FOUND, contestId: true, sportEventId: true, startsAt: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestId: row.contestId, sportEventId: row.sportEventId, startsAt: row.startsAt } }));
    case EmailSubjectKind.CONTEST_TIEBREAKER_GAME:
      return (await db.emailSubjectContestTiebreakerGame.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_TIEBREAKER_GAME, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, contestId: s.contestId, seasonSlotId: s.seasonSlotId, sportEventRoundMatchGameId: s.sportEventRoundMatchGameId };
        }) },
        select: { ...FOUND, contestId: true, seasonSlotId: true, sportEventRoundMatchGameId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestId: row.contestId, seasonSlotId: row.seasonSlotId, sportEventRoundMatchGameId: row.sportEventRoundMatchGameId } }));
    case EmailSubjectKind.CONTEST_SLOT_COUNTDOWN:
      return (await db.emailSubjectContestSlotCountdown.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_SLOT_COUNTDOWN, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, contestId: s.contestId, contestSeasonSlotId: s.contestSeasonSlotId, hoursBefore: s.hoursBefore };
        }) },
        select: { ...FOUND, contestId: true, contestSeasonSlotId: true, hoursBefore: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestId: row.contestId, contestSeasonSlotId: row.contestSeasonSlotId, hoursBefore: row.hoursBefore } }));
    case EmailSubjectKind.CONTEST_EVENT_COUNTDOWN:
      return (await db.emailSubjectContestEventCountdown.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_EVENT_COUNTDOWN, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, contestId: s.contestId, sportEventId: s.sportEventId, hoursBefore: s.hoursBefore };
        }) },
        select: { ...FOUND, contestId: true, sportEventId: true, hoursBefore: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestId: row.contestId, sportEventId: row.sportEventId, hoursBefore: row.hoursBefore } }));
    case EmailSubjectKind.CONTEST_ENTRY_REMINDER_SEND:
      return (await db.emailSubjectContestEntryReminderSend.findMany({
        where: { OR: keys.map((key) => ({
          templateKey: key.templateKey,
          recipientKey: key.recipientKey,
          contestEntryReminderSendId: subjectOf(EmailSubjectKind.CONTEST_ENTRY_REMINDER_SEND, key.about).contestEntryReminderSendId,
        })) },
        select: { ...FOUND, contestEntryReminderSendId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestEntryReminderSendId: row.contestEntryReminderSendId } }));
    case EmailSubjectKind.CONTEST_SLOT:
      return (await db.emailSubjectContestSlot.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_SLOT, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, contestId: s.contestId, contestSeasonSlotId: s.contestSeasonSlotId };
        }) },
        select: { ...FOUND, contestId: true, contestSeasonSlotId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestId: row.contestId, contestSeasonSlotId: row.contestSeasonSlotId } }));
    case EmailSubjectKind.LEAGUE_SLOT_SET:
      return (await db.emailSubjectLeagueSlotSet.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_SLOT_SET, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, leagueId: s.leagueId, stage: s.stage, seasonSlotIds: { equals: [...s.seasonSlotIds] } };
        }) },
        select: { ...FOUND, leagueId: true, stage: true, seasonSlotIds: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, leagueId: row.leagueId, stage: row.stage, seasonSlotIds: emailSlotSet(row.seasonSlotIds) } }));
    case EmailSubjectKind.LEAGUE_DAY:
      return (await db.emailSubjectLeagueDay.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_DAY, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, leagueId: s.leagueId, day: s.day };
        }) },
        select: { ...FOUND, leagueId: true, day: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, leagueId: row.leagueId, day: row.day } }));
    case EmailSubjectKind.LEAGUE_MEMBERSHIP:
      return (await db.emailSubjectLeagueMembership.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_MEMBERSHIP, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, leagueMembershipId: s.leagueMembershipId, joinedAt: s.joinedAt };
        }) },
        select: { ...FOUND, leagueMembershipId: true, joinedAt: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, leagueMembershipId: row.leagueMembershipId, joinedAt: row.joinedAt } }));
    case EmailSubjectKind.LEAGUE_PLAN_RENEWAL:
      return (await db.emailSubjectLeaguePlanRenewal.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_PLAN_RENEWAL, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, leagueId: s.leagueId, renewsAt: s.renewsAt, reminderDays: s.reminderDays };
        }) },
        select: { ...FOUND, leagueId: true, renewsAt: true, reminderDays: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, leagueId: row.leagueId, renewsAt: row.renewsAt, reminderDays: row.reminderDays } }));
    case EmailSubjectKind.EVENT_COUNTDOWN:
      return (await db.emailSubjectEventCountdown.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.EVENT_COUNTDOWN, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, sportEventId: s.sportEventId, startsAt: s.startsAt, daysLeft: s.daysLeft };
        }) },
        select: { ...FOUND, sportEventId: true, startsAt: true, daysLeft: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, sportEventId: row.sportEventId, startsAt: row.startsAt, daysLeft: row.daysLeft } }));
  }
}

/**
 * The subjects of one kind any email of `templateKey` was recorded about, to anyone and in any
 * state, among `abouts`, in one statement: each once. A league-scoped subject asked without its
 * league matches it in every league, and answers each league's.
 */
export async function findSubjectsTold(
  db: Db,
  kind: TypedEmailSubjectKind,
  templateKey: EmailTemplateKey,
  abouts: readonly EmailSubjectMatch[],
): Promise<EmailSubject[]> {
  if (abouts.length === 0) return [];
  switch (kind) {
    case EmailSubjectKind.LEAGUE_INVITATION_CODE:
      return (await db.emailSubjectLeagueInvitationCode.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.LEAGUE_INVITATION_CODE, about);
          return { leagueInvitationId: s.leagueInvitationId, inviteCode: s.inviteCode };
        }) },
        distinct: ['leagueInvitationId', 'inviteCode'],
        select: { leagueInvitationId: true, inviteCode: true },
      })).map((row) => ({ kind, leagueInvitationId: row.leagueInvitationId, inviteCode: row.inviteCode }));
    case EmailSubjectKind.LEAGUE_INVITATION:
      return (await db.emailSubjectLeagueInvitation.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.LEAGUE_INVITATION, about);
          return { leagueInvitationId: s.leagueInvitationId };
        }) },
        distinct: ['leagueInvitationId'],
        select: { leagueInvitationId: true },
      })).map((row) => ({ kind, leagueInvitationId: row.leagueInvitationId }));
    case EmailSubjectKind.OWNER_INVITATION_CODE:
      return (await db.emailSubjectOwnerInvitationCode.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.OWNER_INVITATION_CODE, about);
          return { squadOwnerInvitationId: s.squadOwnerInvitationId, inviteCode: s.inviteCode };
        }) },
        distinct: ['squadOwnerInvitationId', 'inviteCode'],
        select: { squadOwnerInvitationId: true, inviteCode: true },
      })).map((row) => ({ kind, squadOwnerInvitationId: row.squadOwnerInvitationId, inviteCode: row.inviteCode }));
    case EmailSubjectKind.OWNER_INVITATION:
      return (await db.emailSubjectOwnerInvitation.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.OWNER_INVITATION, about);
          return { squadOwnerInvitationId: s.squadOwnerInvitationId };
        }) },
        distinct: ['squadOwnerInvitationId'],
        select: { squadOwnerInvitationId: true },
      })).map((row) => ({ kind, squadOwnerInvitationId: row.squadOwnerInvitationId }));
    case EmailSubjectKind.PASSWORD_RESET_TOKEN:
      return (await db.emailSubjectPasswordResetToken.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.PASSWORD_RESET_TOKEN, about);
          return { passwordResetTokenId: s.passwordResetTokenId };
        }) },
        distinct: ['passwordResetTokenId'],
        select: { passwordResetTokenId: true },
      })).map((row) => ({ kind, passwordResetTokenId: row.passwordResetTokenId }));
    case EmailSubjectKind.EMAIL_CHANGE_UNDO_TOKEN:
      return (await db.emailSubjectEmailChangeUndoToken.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.EMAIL_CHANGE_UNDO_TOKEN, about);
          return { emailChangeUndoTokenId: s.emailChangeUndoTokenId };
        }) },
        distinct: ['emailChangeUndoTokenId'],
        select: { emailChangeUndoTokenId: true },
      })).map((row) => ({ kind, emailChangeUndoTokenId: row.emailChangeUndoTokenId }));
    case EmailSubjectKind.LEAGUE_YEAR:
      return (await db.emailSubjectLeagueYear.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.LEAGUE_YEAR, about);
          return { ...('leagueId' in s ? { leagueId: s.leagueId } : {}), championshipYear: s.championshipYear };
        }) },
        distinct: ['leagueId', 'championshipYear'],
        select: { leagueId: true, championshipYear: true },
      })).map((row) => ({ kind, leagueId: row.leagueId, championshipYear: row.championshipYear }));
    case EmailSubjectKind.CONTEST:
      return (await db.emailSubjectContest.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.CONTEST, about);
          return { contestId: s.contestId };
        }) },
        distinct: ['contestId'],
        select: { contestId: true },
      })).map((row) => ({ kind, contestId: row.contestId }));
    case EmailSubjectKind.CONTEST_EVENT:
      return (await db.emailSubjectContestEvent.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.CONTEST_EVENT, about);
          return { contestId: s.contestId, sportEventId: s.sportEventId };
        }) },
        distinct: ['contestId', 'sportEventId'],
        select: { contestId: true, sportEventId: true },
      })).map((row) => ({ kind, contestId: row.contestId, sportEventId: row.sportEventId }));
    case EmailSubjectKind.CONTEST_ENTRIES_LIMIT:
      return (await db.emailSubjectContestEntriesLimit.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.CONTEST_ENTRIES_LIMIT, about);
          return { contestId: s.contestId, entriesPerContest: s.entriesPerContest };
        }) },
        distinct: ['contestId', 'entriesPerContest'],
        select: { contestId: true, entriesPerContest: true },
      })).map((row) => ({ kind, contestId: row.contestId, entriesPerContest: row.entriesPerContest }));
    case EmailSubjectKind.CONTEST_RESETTLE:
      return (await db.emailSubjectContestResettle.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.CONTEST_RESETTLE, about);
          return { contestId: s.contestId, seasonSlotId: s.seasonSlotId, day: s.day };
        }) },
        distinct: ['contestId', 'seasonSlotId', 'day'],
        select: { contestId: true, seasonSlotId: true, day: true },
      })).map((row) => ({ kind, contestId: row.contestId, seasonSlotId: row.seasonSlotId, day: row.day }));
    case EmailSubjectKind.SLOT_RESETTLE:
      return (await db.emailSubjectSlotResettle.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.SLOT_RESETTLE, about);
          return { seasonSlotId: s.seasonSlotId, requestedAt: s.requestedAt };
        }) },
        distinct: ['seasonSlotId', 'requestedAt'],
        select: { seasonSlotId: true, requestedAt: true },
      })).map((row) => ({ kind, seasonSlotId: row.seasonSlotId, requestedAt: row.requestedAt }));
    case EmailSubjectKind.ENTRY:
      return (await db.emailSubjectEntry.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.ENTRY, about);
          return { entryId: s.entryId };
        }) },
        distinct: ['entryId'],
        select: { entryId: true },
      })).map((row) => ({ kind, entryId: row.entryId }));
    case EmailSubjectKind.ENTRY_SUBMISSION:
      return (await db.emailSubjectEntrySubmission.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.ENTRY_SUBMISSION, about);
          return { entryId: s.entryId, sportEventId: s.sportEventId, submittedAt: s.submittedAt };
        }) },
        distinct: ['entryId', 'sportEventId', 'submittedAt'],
        select: { entryId: true, sportEventId: true, submittedAt: true },
      })).map((row) => ({ kind, entryId: row.entryId, sportEventId: row.sportEventId, submittedAt: row.submittedAt }));
    case EmailSubjectKind.CONTEST_ROUND:
      return (await db.emailSubjectContestRound.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.CONTEST_ROUND, about);
          return { contestId: s.contestId, sportEventRoundId: s.sportEventRoundId };
        }) },
        distinct: ['contestId', 'sportEventRoundId'],
        select: { contestId: true, sportEventRoundId: true },
      })).map((row) => ({ kind, contestId: row.contestId, sportEventRoundId: row.sportEventRoundId }));
    case EmailSubjectKind.CONTEST_EVENT_RESCHEDULED:
      return (await db.emailSubjectContestEventRescheduled.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.CONTEST_EVENT_RESCHEDULED, about);
          return { contestId: s.contestId, sportEventId: s.sportEventId, backgroundJobId: s.backgroundJobId, startsAt: s.startsAt };
        }) },
        distinct: ['contestId', 'sportEventId', 'backgroundJobId', 'startsAt'],
        select: { contestId: true, sportEventId: true, backgroundJobId: true, startsAt: true },
      })).map((row) => ({ kind, contestId: row.contestId, sportEventId: row.sportEventId, backgroundJobId: row.backgroundJobId, startsAt: row.startsAt }));
    case EmailSubjectKind.CONTEST_LOCK_MOVED:
      return (await db.emailSubjectContestLockMoved.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.CONTEST_LOCK_MOVED, about);
          return { contestId: s.contestId, sportEventId: s.sportEventId, backgroundJobId: s.backgroundJobId, locksAt: s.locksAt };
        }) },
        distinct: ['contestId', 'sportEventId', 'backgroundJobId', 'locksAt'],
        select: { contestId: true, sportEventId: true, backgroundJobId: true, locksAt: true },
      })).map((row) => ({ kind, contestId: row.contestId, sportEventId: row.sportEventId, backgroundJobId: row.backgroundJobId, locksAt: row.locksAt }));
    case EmailSubjectKind.CONTEST_EVENT_START:
      return (await db.emailSubjectContestEventStart.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.CONTEST_EVENT_START, about);
          return { contestId: s.contestId, sportEventId: s.sportEventId, startsAt: s.startsAt };
        }) },
        distinct: ['contestId', 'sportEventId', 'startsAt'],
        select: { contestId: true, sportEventId: true, startsAt: true },
      })).map((row) => ({ kind, contestId: row.contestId, sportEventId: row.sportEventId, startsAt: row.startsAt }));
    case EmailSubjectKind.CONTEST_TIEBREAKER_GAME:
      return (await db.emailSubjectContestTiebreakerGame.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.CONTEST_TIEBREAKER_GAME, about);
          return { contestId: s.contestId, seasonSlotId: s.seasonSlotId, sportEventRoundMatchGameId: s.sportEventRoundMatchGameId };
        }) },
        distinct: ['contestId', 'seasonSlotId', 'sportEventRoundMatchGameId'],
        select: { contestId: true, seasonSlotId: true, sportEventRoundMatchGameId: true },
      })).map((row) => ({ kind, contestId: row.contestId, seasonSlotId: row.seasonSlotId, sportEventRoundMatchGameId: row.sportEventRoundMatchGameId }));
    case EmailSubjectKind.CONTEST_SLOT_COUNTDOWN:
      return (await db.emailSubjectContestSlotCountdown.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.CONTEST_SLOT_COUNTDOWN, about);
          return { contestId: s.contestId, contestSeasonSlotId: s.contestSeasonSlotId, hoursBefore: s.hoursBefore };
        }) },
        distinct: ['contestId', 'contestSeasonSlotId', 'hoursBefore'],
        select: { contestId: true, contestSeasonSlotId: true, hoursBefore: true },
      })).map((row) => ({ kind, contestId: row.contestId, contestSeasonSlotId: row.contestSeasonSlotId, hoursBefore: row.hoursBefore }));
    case EmailSubjectKind.CONTEST_EVENT_COUNTDOWN:
      return (await db.emailSubjectContestEventCountdown.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.CONTEST_EVENT_COUNTDOWN, about);
          return { contestId: s.contestId, sportEventId: s.sportEventId, hoursBefore: s.hoursBefore };
        }) },
        distinct: ['contestId', 'sportEventId', 'hoursBefore'],
        select: { contestId: true, sportEventId: true, hoursBefore: true },
      })).map((row) => ({ kind, contestId: row.contestId, sportEventId: row.sportEventId, hoursBefore: row.hoursBefore }));
    case EmailSubjectKind.CONTEST_ENTRY_REMINDER_SEND:
      return (await db.emailSubjectContestEntryReminderSend.findMany({
        where: { templateKey, contestEntryReminderSendId: { in: abouts.map((about) => matchOf(EmailSubjectKind.CONTEST_ENTRY_REMINDER_SEND, about).contestEntryReminderSendId) } },
        distinct: ['contestEntryReminderSendId'],
        select: { contestEntryReminderSendId: true },
      })).map((row) => ({ kind, contestEntryReminderSendId: row.contestEntryReminderSendId }));
    case EmailSubjectKind.CONTEST_SLOT:
      return (await db.emailSubjectContestSlot.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.CONTEST_SLOT, about);
          return { contestId: s.contestId, contestSeasonSlotId: s.contestSeasonSlotId };
        }) },
        distinct: ['contestId', 'contestSeasonSlotId'],
        select: { contestId: true, contestSeasonSlotId: true },
      })).map((row) => ({ kind, contestId: row.contestId, contestSeasonSlotId: row.contestSeasonSlotId }));
    case EmailSubjectKind.LEAGUE_SLOT_SET:
      return (await db.emailSubjectLeagueSlotSet.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.LEAGUE_SLOT_SET, about);
          return { ...('leagueId' in s ? { leagueId: s.leagueId } : {}), stage: s.stage, seasonSlotIds: { equals: [...s.seasonSlotIds] } };
        }) },
        distinct: ['leagueId', 'stage', 'seasonSlotIds'],
        select: { leagueId: true, stage: true, seasonSlotIds: true },
      })).map((row) => ({ kind, leagueId: row.leagueId, stage: row.stage, seasonSlotIds: emailSlotSet(row.seasonSlotIds) }));
    case EmailSubjectKind.LEAGUE_DAY:
      return (await db.emailSubjectLeagueDay.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.LEAGUE_DAY, about);
          return { ...('leagueId' in s ? { leagueId: s.leagueId } : {}), day: s.day };
        }) },
        distinct: ['leagueId', 'day'],
        select: { leagueId: true, day: true },
      })).map((row) => ({ kind, leagueId: row.leagueId, day: row.day }));
    case EmailSubjectKind.LEAGUE_MEMBERSHIP:
      return (await db.emailSubjectLeagueMembership.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.LEAGUE_MEMBERSHIP, about);
          return { leagueMembershipId: s.leagueMembershipId, joinedAt: s.joinedAt };
        }) },
        distinct: ['leagueMembershipId', 'joinedAt'],
        select: { leagueMembershipId: true, joinedAt: true },
      })).map((row) => ({ kind, leagueMembershipId: row.leagueMembershipId, joinedAt: row.joinedAt }));
    case EmailSubjectKind.LEAGUE_PLAN_RENEWAL:
      return (await db.emailSubjectLeaguePlanRenewal.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.LEAGUE_PLAN_RENEWAL, about);
          return { ...('leagueId' in s ? { leagueId: s.leagueId } : {}), renewsAt: s.renewsAt, reminderDays: s.reminderDays };
        }) },
        distinct: ['leagueId', 'renewsAt', 'reminderDays'],
        select: { leagueId: true, renewsAt: true, reminderDays: true },
      })).map((row) => ({ kind, leagueId: row.leagueId, renewsAt: row.renewsAt, reminderDays: row.reminderDays }));
    case EmailSubjectKind.EVENT_COUNTDOWN:
      return (await db.emailSubjectEventCountdown.findMany({
        where: { templateKey, OR: abouts.map((about) => {
          const s = matchOf(EmailSubjectKind.EVENT_COUNTDOWN, about);
          return { sportEventId: s.sportEventId, startsAt: s.startsAt, daysLeft: s.daysLeft };
        }) },
        distinct: ['sportEventId', 'startsAt', 'daysLeft'],
        select: { sportEventId: true, startsAt: true, daysLeft: true },
      })).map((row) => ({ kind, sportEventId: row.sportEventId, startsAt: row.startsAt, daysLeft: row.daysLeft }));
  }
}
