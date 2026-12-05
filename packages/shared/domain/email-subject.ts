import { EmailSubjectKind } from './enums';

/**
 * What one system email is about (#2418), typed by its kind: with the template and the recipient
 * it says the same email is recorded once, in the kind's own table, however often the action
 * that sends it runs. Something the person asked to have sent again is a new subject (a new
 * token, a new invite code). Nothing builds or parses a key from it.
 */
export type EmailSubject =
  | { kind: typeof EmailSubjectKind.NONE }
  | { kind: typeof EmailSubjectKind.LEAGUE_INVITATION_CODE; leagueInvitationId: string; inviteCode: string }
  | { kind: typeof EmailSubjectKind.LEAGUE_INVITATION; leagueInvitationId: string }
  | { kind: typeof EmailSubjectKind.OWNER_INVITATION_CODE; squadOwnerInvitationId: string; inviteCode: string }
  | { kind: typeof EmailSubjectKind.OWNER_INVITATION; squadOwnerInvitationId: string }
  | { kind: typeof EmailSubjectKind.PASSWORD_RESET_TOKEN; passwordResetTokenId: string }
  | { kind: typeof EmailSubjectKind.EMAIL_CHANGE_UNDO_TOKEN; emailChangeUndoTokenId: string }
  | { kind: typeof EmailSubjectKind.LEAGUE_YEAR; leagueId: string; championshipYear: number }
  | { kind: typeof EmailSubjectKind.CONTEST; contestId: string }
  | { kind: typeof EmailSubjectKind.CONTEST_EVENT; contestId: string; sportEventId: string }
  | { kind: typeof EmailSubjectKind.CONTEST_ENTRIES_LIMIT; contestId: string; entriesPerContest: number }
  | { kind: typeof EmailSubjectKind.CONTEST_RESETTLE; contestId: string; backgroundJobId: string }
  | { kind: typeof EmailSubjectKind.ENTRY; entryId: string }
  | { kind: typeof EmailSubjectKind.ENTRY_SUBMISSION; entryId: string; sportEventId: string; submittedAt: Date };

/** The subject of one kind. */
export type EmailSubjectOf<Kind extends EmailSubjectKind> = Extract<EmailSubject, { kind: Kind }>;

/** No subject: an email never refused as a repeat. */
export const NO_EMAIL_SUBJECT: EmailSubjectOf<typeof EmailSubjectKind.NONE> = { kind: EmailSubjectKind.NONE };

/**
 * Who an email is to, as its subject's unique key compares recipients (#2418): the account when
 * there is one, so a member who changes address is still the same person, else the address
 * lower-cased (an invitee). Written once, here; a stored value, never parsed.
 */
export function emailRecipientKey(recipient: { userId?: string; email: string }): string {
  return recipient.userId ?? recipient.email.trim().toLowerCase();
}

/** The contest a subject is scoped to, written to its email's own contest too; none for a subject of no contest. */
export function emailSubjectContestId(subject: EmailSubject): string | undefined {
  return 'contestId' in subject ? subject.contestId : undefined;
}

/** The entry a subject is about, written to its email's own entry too. */
export function emailSubjectEntryId(subject: EmailSubject): string | undefined {
  return 'entryId' in subject ? subject.entryId : undefined;
}

/** The league a subject is scoped to, written to its email's own league too. */
export function emailSubjectLeagueId(subject: EmailSubject): string | undefined {
  return 'leagueId' in subject ? subject.leagueId : undefined;
}
