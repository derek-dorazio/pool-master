/**
 * One value a root admin may enter, with where it came from (#3284): what a page that shows such
 * values reads of each, whatever row it is on (rules/domain-model-conventions-rules.md §17 *A fed
 * value and an admin's override*).
 */
import type { EnteredStandingAdminOverride } from '@poolmaster/shared/db';
import { FactValueSource, type AdminFactEntryRefusalCode, type AdminOverrideFact, type AdminOverrideStoredValue, type AdminResultEntryRefusalCode } from '@poolmaster/shared/domain';

export interface EnterableValueView {
  fact: AdminOverrideFact;
  /** What the fact holds now, in its fact's stored form; null while it holds none. */
  value: AdminOverrideStoredValue | null;
  /** Null where the fact holds no value and no override stands. */
  source: FactValueSource | null;
  /** The override that stands on it; null while none does. */
  adminOverride: EnteredStandingAdminOverride | null;
  /** Why no entry of it can be made now, whatever value is typed: the code its write refuses with; null when one can. */
  entryRefusal: EntryRefusalCode | null;
}

/** Why a root admin's entry of a value is refused before it is typed. */
export type EntryRefusalCode = AdminFactEntryRefusalCode | AdminResultEntryRefusalCode;

/**
 * A value with its source: the admin's exactly while an override stands on it, since a feed that
 * comes to agree closes the override; otherwise `writtenBy`, the automatic writer of the fact. That
 * is who owns the value, not a claim that the feed has sent it: a game's SCHEDULED status is the
 * feed's before the feed has touched the game, as no one else writes it.
 */
export function enterableValueOf(
  fact: AdminOverrideFact,
  value: AdminOverrideStoredValue | null,
  adminOverride: EnteredStandingAdminOverride | null,
  entryRefusal: EntryRefusalCode | null,
  writtenBy: Exclude<FactValueSource, typeof FactValueSource.ADMIN> = FactValueSource.FEED,
): EnterableValueView {
  const automatic = value === null ? null : writtenBy;
  return { fact, value, source: adminOverride === null ? automatic : FactValueSource.ADMIN, adminOverride, entryRefusal };
}
