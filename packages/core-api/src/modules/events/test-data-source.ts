/**
 * The one maker of a test event's fact source (#3281): a root admin writing a kickoff, a period
 * score or a field value through the test-event routes. It takes the answer of the test-event check
 * (`SportEventRepository.isTestEvent`) and gives a source only for a test event, so a caller holds
 * one only after making the check. Deleted with `TestDataFactSource` by #3290.
 */
import type { SportEventRepository } from '@poolmaster/shared/db';
import type { FactSource, TestDataFactSource } from '@poolmaster/shared/domain';
import { SportEventError } from './errors';

export function testDataSourceOf(isTestEvent: boolean, userId: string): TestDataFactSource | null {
  return isTestEvent ? { kind: 'TEST_DATA', userId } : null;
}

/** Whether the event is a test event; 404 EVENT_NOT_FOUND for no such event. */
async function isTestEventOf(sportEvents: Pick<SportEventRepository, 'isTestEvent'>, sportEventId: string): Promise<boolean> {
  const isTest = await sportEvents.isTestEvent(sportEventId);
  if (isTest === null) throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
  return isTest;
}

/**
 * Whether a root admin's hand entry on an event must say why (#3510): on every event but a test
 * event, whose writes are its own. The rule `handFactSourceOf` refuses by, read by the routes that
 * offer an entry so a screen never works it out. The caller has found the event (by a row on it),
 * so this reads only whether it covers a test slot, not the event.
 */
export async function handEntryNeedsNote(sportEvents: Pick<SportEventRepository, 'coversTestSlot'>, sportEventId: string): Promise<boolean> {
  return !(await sportEvents.coversTestSlot(sportEventId));
}

/**
 * Who writes a root admin's hand entry on an event: a test event's own write, or on an event a feed
 * syncs the root admin with their note. 404 EVENT_NOT_FOUND for no such event, 422
 * ADMIN_OVERRIDE_NOTE_REQUIRED (with `noNoteMessage`) for a synced event's entry without a note.
 */
export async function handFactSourceOf(
  sportEvents: Pick<SportEventRepository, 'isTestEvent'>,
  sportEventId: string,
  admin: { userId: string; note: string | null },
  noNoteMessage: string,
): Promise<Extract<FactSource, { kind: 'ADMIN' | 'TEST_DATA' }>> {
  const testData = testDataSourceOf(await isTestEventOf(sportEvents, sportEventId), admin.userId);
  if (testData !== null) return testData;
  if (admin.note === null) throw new SportEventError(noNoteMessage, 'ADMIN_OVERRIDE_NOTE_REQUIRED', 422);
  return { kind: 'ADMIN', userId: admin.userId, note: admin.note };
}
