/**
 * What each system email is about (#2418): the typed subject its template records, which with
 * the template and the recipient says the same email is recorded once. The database holds each
 * template to these kinds with a check constraint; a template not listed yet still records an
 * idempotency key built from its `about` string (PENDING REFACTOR #2418, PR 2).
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
}

/** A template whose email records a typed subject. */
export type TypedSubjectTemplateKey = keyof EmailSubjectByTemplate & SystemEmailTemplateKey;

/**
 * What a send says its email is about: the template's typed subject, or, for a template not typed
 * yet, the `about` string its idempotency key is built from and the notice subject a sweep checks.
 */
export type EmailAboutInput<Key extends SystemEmailTemplateKey> = Key extends TypedSubjectTemplateKey
  ? { about: EmailSubjectByTemplate[Key]; noticeAbout?: never }
  : {
    /**
     * What this one email is about: with the template and the recipient it makes the idempotency
     * key, so the same email is recorded once however often the action that sends it runs.
     * PENDING REFACTOR #2418: a typed subject (PR 2).
     */
    about: string;
    /**
     * The subject a sweep later asks "already told?" about (#1169), without the league or the
     * recipient, recorded on the outbox row, where `leaguesRecordedAbout` and
     * `hasRecordedForContest` match it exactly. Only an email a sweep checks for sets it.
     */
    noticeAbout?: string;
  };
