/**
 * Who writes a root admin's hand entry on an event (#3281, #3290, #3870): the root admin, with their
 * note, the same on every event. A fact a provider feeds for the event is held by the entry's
 * override (FILL or CORRECTION, §17), so the next feed write holds and warns and Remove puts the
 * feed's value back; a fact no provider feeds is the admin's value with the same override as its
 * audit. A test event loaded as documents is one such event: nothing here asks whether it is a test.
 */
import type { SportEventHandEntryState, SportEventRepository } from '@poolmaster/shared/db';
import type { FactSource } from '@poolmaster/shared/domain';
import { SportEventError } from './errors';

/** The event's hand-entry state; 404 EVENT_NOT_FOUND for no such event. */
export async function handEntryStateOf(sportEvents: Pick<SportEventRepository, 'findHandEntryState'>, sportEventId: string): Promise<SportEventHandEntryState> {
  const state = await sportEvents.findHandEntryState(sportEventId);
  if (state === null) throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
  return state;
}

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
): Promise<Extract<FactSource, { kind: 'ADMIN' }>> {
  await handEntryStateOf(sportEvents, sportEventId);
  if (admin.note === null) throw new SportEventError(noNoteMessage, 'ADMIN_OVERRIDE_NOTE_REQUIRED', 422);
  return { kind: 'ADMIN', userId: admin.userId, note: admin.note };
}
