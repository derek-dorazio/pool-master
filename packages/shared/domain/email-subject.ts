import { EmailSubjectKind, type EventNoticeStage } from '@poolmaster/contract';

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
  /**
   * A contest's correction on one slot, per US Eastern day (#3060): its commissioners hear of a
   * slot's Re-settles once a day, however often the feed corrects it.
   */
  | { kind: typeof EmailSubjectKind.CONTEST_RESETTLE; contestId: string; seasonSlotId: string; day: Date }
  | { kind: typeof EmailSubjectKind.ENTRY; entryId: string }
  | { kind: typeof EmailSubjectKind.ENTRY_SUBMISSION; entryId: string; sportEventId: string; submittedAt: Date }
  | { kind: typeof EmailSubjectKind.CONTEST_ROUND; contestId: string; sportEventRoundId: string }
  /**
   * A move of a contest's event, told by one job (#3039): the job's id keys it, so a retry tells
   * no one twice and a later move back to a start told before is told again.
   */
  | { kind: typeof EmailSubjectKind.CONTEST_EVENT_RESCHEDULED; contestId: string; sportEventId: string; backgroundJobId: string; startsAt: Date }
  | { kind: typeof EmailSubjectKind.CONTEST_EVENT_START; contestId: string; sportEventId: string; startsAt: Date }
  | { kind: typeof EmailSubjectKind.CONTEST_TIEBREAKER_GAME; contestId: string; seasonSlotId: string; sportEventRoundMatchGameId: string }
  | { kind: typeof EmailSubjectKind.CONTEST_SLOT_COUNTDOWN; contestId: string; contestSeasonSlotId: string; hoursBefore: number }
  | { kind: typeof EmailSubjectKind.CONTEST_EVENT_COUNTDOWN; contestId: string; sportEventId: string; hoursBefore: number }
  | { kind: typeof EmailSubjectKind.CONTEST_SLOT; contestId: string; contestSeasonSlotId: string }
  /** A set of Season slots at one stage of its event notice (#4562): each stage is told once. */
  | { kind: typeof EmailSubjectKind.LEAGUE_SLOT_SET; leagueId: string; stage: EventNoticeStage; seasonSlotIds: EmailSlotSet }
  | { kind: typeof EmailSubjectKind.LEAGUE_DAY; leagueId: string; day: Date }
  | { kind: typeof EmailSubjectKind.LEAGUE_MEMBERSHIP; leagueMembershipId: string; joinedAt: Date }
  | { kind: typeof EmailSubjectKind.LEAGUE_PLAN_RENEWAL; leagueId: string; renewsAt: Date; reminderDays: number }
  | { kind: typeof EmailSubjectKind.EVENT_COUNTDOWN; sportEventId: string; startsAt: Date; daysLeft: number }
  | { kind: typeof EmailSubjectKind.SLOT_RESETTLE; seasonSlotId: string; requestedAt: Date }
  /**
   * A move of when a contest's entries close on one of its events, told by one job (#3440): the
   * job's id keys it, as a moved event's does, and the lock is the one it told.
   */
  | { kind: typeof EmailSubjectKind.CONTEST_LOCK_MOVED; contestId: string; sportEventId: string; backgroundJobId: string; locksAt: Date }
  /** A commissioner's manual entry reminder (#4109): the send, which names its contest and slot. */
  | { kind: typeof EmailSubjectKind.CONTEST_ENTRY_REMINDER_SEND; contestEntryReminderSendId: string };

/** A league-scoped subject without its league: what a sweep asks "which leagues were told?" about. */
export type EmailLeagueSubjectQuery = EmailSubject extends infer Subject
  ? Subject extends { leagueId: string } ? Omit<Subject, 'leagueId'> : never
  : never;

declare const SLOT_SET: unique symbol;

/**
 * A set of Season slots an email is about (#2418): sorted, without repeats and never empty, so the
 * same set is always the same array, whatever order its slots came in. Only `emailSlotSet` makes one.
 */
export type EmailSlotSet = readonly string[] & { readonly [SLOT_SET]: true };

/** Whether `ids` are a slot set: sorted, without repeats, and naming at least one slot. */
function isEmailSlotSet(ids: readonly string[]): ids is EmailSlotSet {
  return ids.length > 0 && ids.every((id, index) => index === 0 || (ids[index - 1] ?? '') < id);
}

/** The set of `seasonSlotIds`, in one order; an empty set is a caller's mistake. */
export function emailSlotSet(seasonSlotIds: Iterable<string>): EmailSlotSet {
  const sorted = [...new Set(seasonSlotIds)].sort();
  if (!isEmailSlotSet(sorted)) throw new Error('An email slot set must name at least one Season slot');
  return sorted;
}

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

/**
 * The day a LEAGUE_DAY or CONTEST_RESETTLE subject names (#2418, #3060): a calendar date (YYYY-MM-DD, in US Eastern time as
 * the sweeps count days) at midnight UTC, as the database's date column holds it, so the same day
 * is always the same value.
 */
export function emailDay(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}
