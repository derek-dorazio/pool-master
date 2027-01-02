/**
 * Who writes a root admin's hand entry on an event (#3281, #3290, #3870): the root admin, with their
 * note, the same on every event. A fact a provider feeds for the event is held by the entry's
 * override (FILL or CORRECTION, §17), so the next feed write holds and warns and Remove puts the
 * feed's value back; a fact no provider feeds is the admin's value with the same override as its
 * audit. A test event loaded as documents is one such event: nothing here asks whether it is a test.
 */
import type { SportEventHandEntryState, SportEventRepository } from '@poolmaster/shared/db';
import type { AdminFactSource } from '@poolmaster/shared/domain';
import { CodedError } from '@poolmaster/shared/domain';

/** The event's hand-entry state; 404 EVENT_NOT_FOUND for no such event. */
export async function handEntryStateOf(sportEvents: Pick<SportEventRepository, 'findHandEntryState'>, sportEventId: string): Promise<SportEventHandEntryState> {
  const state = await sportEvents.findHandEntryState(sportEventId);
  if (state === null) throw new CodedError('EVENT_NOT_FOUND', `Sport event ${sportEventId} was not found.`);
  return state;
}

/**
 * Whether a root admin's hand entry on an event must carry a note saying why: on every event, test
 * events included (#3870), where each is a root admin's override. What `handFactSourceOf` refuses
 * by, and what a read of what an entry needs answers (#3894).
 */
export const HAND_ENTRY_NOTE_REQUIRED = true as const;

/**
 * Who writes a root admin's hand entry on an event: the root admin with their note. 404
 * EVENT_NOT_FOUND for no such event, 422 ADMIN_OVERRIDE_NOTE_REQUIRED (with `noNoteMessage`) for an
 * entry without a note.
 */
export async function handFactSourceOf(
  sportEvents: Pick<SportEventRepository, 'findHandEntryState'>,
  sportEventId: string,
  admin: { userId: string; note: string | null },
  noNoteMessage: string,
): Promise<AdminFactSource> {
  await handEntryStateOf(sportEvents, sportEventId);
  // HAND_ENTRY_NOTE_REQUIRED states this refusal for the offers.
  if (admin.note === null) throw new CodedError('ADMIN_OVERRIDE_NOTE_REQUIRED', noNoteMessage, { field: 'note' });
  return { kind: 'ADMIN', userId: admin.userId, note: admin.note };
}
