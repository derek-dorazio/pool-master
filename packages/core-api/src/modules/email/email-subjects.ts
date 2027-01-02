/**
 * What each system email is about (#2418): the typed subject its template records, which with
 * the template and the recipient says the same email is recorded once. The database holds each
 * template to these kinds with a check constraint, and NONE to the emails nothing repeats.
 */

import type { EmailSubjectKind, EmailSubjectOf } from '@poolmaster/shared/domain';
import type { SystemEmailTemplateKey } from './system-email-templates';

type Of<Kind extends EmailSubjectKind> = EmailSubjectOf<Kind>;

export interface EmailSubjectByTemplate {
  /** An invitation and the code it carries: a re-issued code is invited again. */
  LEAGUE_MEMBER_INVITE: Of<'LEAGUE_INVITATION_CODE'>;
  /** The invitation the person joined by. */
  LEAGUE_JOIN_SUCCESS: Of<'LEAGUE_INVITATION'>;
  SQUAD_OWNER_INVITE: Of<'OWNER_INVITATION_CODE'>;
  SQUAD_OWNER_ADDED: Of<'OWNER_INVITATION'>;
  /** The token the email carries: each reset asked for is its own email. */
  PASSWORD_RESET: Of<'PASSWORD_RESET_TOKEN'>;
  /** Sent once by the request that changed the password: nothing to dedupe. */
  PASSWORD_CHANGED: Of<'NONE'>;
  EMAIL_CHANGED: Of<'EMAIL_CHANGE_UNDO_TOKEN'>;
  /** Each press of the root admin's test is its own email. */
  EMAIL_TEST: Of<'NONE'>;
  YEAR_IN_REVIEW: Of<'LEAGUE_YEAR'>;
  /** An entry's picks for an event as submitted, or a squares entry's draw. */
  CONTEST_ENTRY_COMPLETED: Of<'ENTRY_SUBMISSION'> | Of<'ENTRY'>;
  CONTEST_OPENED: Of<'CONTEST'>;
  CONTEST_RESULTS: Of<'CONTEST'>;
  CONTEST_STARTED_SUMMARY: Of<'CONTEST_EVENT'>;
  CONTEST_EXPANDED: Of<'CONTEST_ENTRIES_LIMIT'>;
  CONTEST_RESULTS_CORRECTED: Of<'CONTEST_RESETTLE'>;
  CONTEST_NOT_OPEN: Of<'CONTEST'>;
  /** A golf or bracket round's standings, a season contest's after an event settled, or a pick'em or survivor week's after its slot settled. */
  CONTEST_STANDINGS: Of<'CONTEST_ROUND'> | Of<'CONTEST_EVENT'> | Of<'CONTEST_SLOT'>;
  /** Each reminder offset before a slot's or an event's picks close, or a slot opening for picks (CONTEST_SLOT). */
  CONTEST_ENTRY_REMINDER: Of<'CONTEST_SLOT_COUNTDOWN'> | Of<'CONTEST_EVENT_COUNTDOWN'> | Of<'CONTEST_SLOT'>;
  /** A commissioner's manual send: each press is its own email. */
  CONTEST_ENTRY_REMINDER_SEND: Of<'CONTEST_ENTRY_REMINDER_SEND'>;
  /** A move (from and to), a cancellation (at its start), a slot's tiebreaker game replaced, or a contest's lock moved. */
  CONTEST_EVENT_CHANGED: Of<'CONTEST_EVENT_RESCHEDULED'> | Of<'CONTEST_EVENT_START'> | Of<'CONTEST_TIEBREAKER_GAME'> | Of<'CONTEST_LOCK_MOVED'>;
  /** A set of Season slots at one stage: told once coming up, and once more ready for contests. */
  EVENT_NOTICE: Of<'LEAGUE_SLOT_SET'>;
  /** The digest's Monday. */
  EVENT_WEEKLY_DIGEST: Of<'LEAGUE_DAY'>;
  /** A join told at once, or the day whose other joins are told the next day. */
  LEAGUE_MEMBER_JOINED: Of<'LEAGUE_MEMBERSHIP'> | Of<'LEAGUE_DAY'>;
  LEAGUE_PLAN_PREVIEW_ENDING: Of<'LEAGUE_PLAN_RENEWAL'>;
  EVENT_STILL_DRAFT: Of<'EVENT_COUNTDOWN'>;
  /** The slot and its Re-settle, by when it was first asked for or due (#3060). */
  SLOT_RESETTLED_AUTOMATICALLY: Of<'SLOT_RESETTLE'>;
}

/** What a send says its email is about: its template's typed subject. */
export interface EmailAboutInput<Key extends SystemEmailTemplateKey> {
  about: EmailSubjectByTemplate[Key];
}
