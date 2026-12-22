/**
 * A root admin's override of a fact an automatic writer also writes (#3281, epic #3280;
 * rules/domain-model-conventions-rules.md §17 *A fed value and an admin's override*): what its
 * subject is, what a standing one looks like to the fact's writer, and what a sync's write does
 * to it. Each fact's policy, codec and equality are backend logic, in core-api
 * (`modules/admin-overrides/fact-policies.ts`); the web is sent each value's source and actions.
 */

import type { BackgroundJobStarter } from './background-jobs';
import { AdminOverrideFact, type AdminOverrideCloseReason, type AdminOverrideKind, type AdminOverrideStatus, type ProviderCode } from '@poolmaster/contract';

/** A value as an override stores it: the fact's own stored form, written and read only by its codec. */
export type AdminOverrideStoredValue = string | number | boolean | null | readonly AdminOverrideStoredValue[] | { readonly [key: string]: AdminOverrideStoredValue | undefined };

/** The column of an override that names its subject, one per kind of row an override hangs on. */
export type AdminOverrideSubjectKey = 'sportEventRoundMatchGameId' | 'sportEventRoundMatchGameSideResultId';

/**
 * Which of our rows each fact's override is keyed by: a kickoff by its Game, a side's period
 * scores and its final score by that side's result in the Game. The database holds the same pairing by check
 * constraints, and a data integration test holds this table against them.
 */
export const ADMIN_OVERRIDE_SUBJECT_KEYS = {
  [AdminOverrideFact.GAME_KICKOFF]: 'sportEventRoundMatchGameId',
  [AdminOverrideFact.GAME_PERIOD_SCORES]: 'sportEventRoundMatchGameSideResultId',
  [AdminOverrideFact.GAME_SIDE_SCORE]: 'sportEventRoundMatchGameSideResultId',
} as const satisfies { readonly [Fact in AdminOverrideFact]: AdminOverrideSubjectKey };

/** One fact of one of our rows: what an override is about. */
export type AdminOverrideSubject = {
  [Fact in AdminOverrideFact]: { fact: Fact; subjectId: string };
}[AdminOverrideFact];

/** The subject of an override, as the reads and the open take it. */
export function adminOverrideSubjectOf(override: { fact: AdminOverrideFact; subjectId: string }): AdminOverrideSubject {
  switch (override.fact) {
    case AdminOverrideFact.GAME_KICKOFF: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.GAME_PERIOD_SCORES: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.GAME_SIDE_SCORE: return { fact: override.fact, subjectId: override.subjectId };
  }
}

/** An override that stands (OPEN or KEPT_OVER_FEED), as its fact's writer and the admin entry read it. */
export interface StandingAdminOverride {
  id: string;
  fact: AdminOverrideFact;
  kind: AdminOverrideKind;
  status: Exclude<AdminOverrideStatus, typeof AdminOverrideStatus.CLOSED>;
  /** The row it is keyed by: the Game for a kickoff, the Game side result for a side's period scores or final score. */
  subjectId: string;
  /** The Game the subject is, or is a side of: what a sync batch groups by. */
  gameId: string;
  /** Which side of that Game a side result's override is about; null for an override of the Game itself. */
  sideNumber: number | null;
  enteredByUserId: string | null;
  enteredAt: Date;
  note: string;
  /** The feed's value a root admin decided against; null unless it was ever kept over the feed. */
  keptAgainstFeedValue: AdminOverrideStoredValue | null;
  /** What the feed last said while the correction held it out; null until a sync holds one out. */
  heldFeedValue: AdminOverrideStoredValue | null;
  heldFeedValueAt: Date | null;
}

/**
 * One override, standing or closed, as a root admin's action on it reads it (#3281): where its
 * value lives, what the feed last said against it, and what it held when it closed.
 */
export interface AdminOverrideRecord extends Omit<StandingAdminOverride, 'status'> {
  status: AdminOverrideStatus;
  /** Who entered it, named as screens name a person; null when that account is gone. */
  enteredBy: BackgroundJobStarter | null;
  /** The event the Game is in: what its sync is queued for and its bracket is read by. */
  sportEventId: string;
  closeReason: AdminOverrideCloseReason | null;
  /** What it held when it closed and the fact's column stopped holding it; null while it stands, and when the feed came to agree. */
  closedValue: AdminOverrideStoredValue | null;
}

/**
 * What one automatic write does to the standing override of the value it reached, written by the
 * override's owner in the write's own transaction. A write that leaves the override as it is
 * (the feed sent nothing, or less than a full value) has no effect to record.
 */
export type AdminOverrideSyncEffect =
  /** The feed's differing value is held out: recorded on the override, which goes back to OPEN when it was kept against another value. */
  | { overrideId: string; effect: 'HOLD'; heldFeedValue: AdminOverrideStoredValue; reopens: boolean }
  /** The feed's value now stands: the override closes, carrying what it held when the feed's value replaced it. */
  | { overrideId: string; effect: 'CLOSE'; reason: typeof AdminOverrideCloseReason.FEED_STATED | typeof AdminOverrideCloseReason.FEED_AGREED; closedValue: AdminOverrideStoredValue | null };

/**
 * Who writes a fact a root admin may also enter: the one required argument of such a fact's
 * writer, so a write that does not say who it is does not compile. A feed's write is decided
 * against the standing override (`decideAutoWrite`); an admin's write opens or replaces one.
 */
export type FactSource =
  | { kind: 'FEED'; providerCode: ProviderCode }
  | { kind: 'ADMIN'; userId: string; note: string }
  | TestDataFactSource;

/**
 * A root admin writing a test event's fact through the test-event routes: an event with no feed
 * and no overrides, so this source is never decided against one. A member of the writers'
 * argument only: no contract value, nothing stored, no display word. Made only by
 * `testDataSourceOf` (core-api `modules/events/test-data-source.ts`), which takes the answer of
 * the test-event check. Temporary: deleted with its constructor by #3290, when test data arrives
 * through the push provider and those routes go.
 */
export interface TestDataFactSource {
  kind: 'TEST_DATA';
  userId: string;
}

/**
 * The enterable facts one write command carries: who writes them, when, and what the write does
 * to the standing overrides of the values it reached. Only a feed's write has effects: an admin's
 * entry opens and closes overrides through the override repository in the same unit of work.
 */
export type EnterableFactsWrite =
  | { source: Extract<FactSource, { kind: 'FEED' }>; at: Date; overrideEffects: readonly AdminOverrideSyncEffect[] }
  | { source: Exclude<FactSource, { kind: 'FEED' }>; at: Date; overrideEffects: readonly [] };
