/**
 * Who writes a root admin's hand entry on an event (#3281, #3290), asked one way for every event:
 * is the fact fed for this event? A fact is fed when a provider syncs the event by one of the
 * kinds that write it (`ADMIN_OVERRIDE_FACT_POLICIES[fact].syncKinds` against the event's fed
 * kinds, `SportEventRepository.findHandEntryState`). A fed fact's entry is the root admin's
 * override, with their note, on a test event loaded as documents as on any fed event, so the next
 * load holds and warns and Remove puts the document's value back. Only a test event whose fact no
 * provider feeds takes the admin's value as its own (`TEST_DATA`); `TestDataFactSource` is deleted
 * with the test-event routes by #3290.
 */
import type { SportEventHandEntryState, SportEventRepository } from '@poolmaster/shared/db';
import { takesHandTestData, type AdminOverrideFact, type FactSource, type ProviderSyncKind, type TestDataFactSource } from '@poolmaster/shared/domain';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../admin-overrides/fact-policies';
import { SportEventError } from './errors';


/** The kinds that write the facts, by each fact's policy. */
function kindsWriting(facts: readonly AdminOverrideFact[]): ProviderSyncKind[] {
  return [...new Set(facts.flatMap((fact) => ADMIN_OVERRIDE_FACT_POLICIES[fact].syncKinds))];
}

/**
 * The event's own write of what the kinds sync: given only where `takesHandTestData` holds, so a
 * caller holds one only after making the check. TEST_DATA is a label on the write and no more:
 * nothing branches on it beyond choosing it here, and what decides is `takesHandTestData` alone,
 * so no reader grows it back into a path of its own (architecture ruling on #3290 P1c).
 */
export function testDataSourceOf(state: SportEventHandEntryState, kinds: readonly ProviderSyncKind[], userId: string): TestDataFactSource | null {
  return takesHandTestData(state, kinds) ? { kind: 'TEST_DATA', userId } : null;
}

/** The event's hand-entry state; 404 EVENT_NOT_FOUND for no such event. */
export async function handEntryStateOf(sportEvents: Pick<SportEventRepository, 'findHandEntryState'>, sportEventId: string): Promise<SportEventHandEntryState> {
  const state = await sportEvents.findHandEntryState(sportEventId);
  if (state === null) throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
  return state;
}

/**
 * Whether a root admin's hand entry of the facts on the event must say why (#3510): on every event
 * but a test event no provider feeds them by, whose writes are its own. The rule `handFactSourceOf`
 * refuses by, read by the routes that offer an entry so a screen never works it out.
 */
export async function handEntryNeedsNote(sportEvents: Pick<SportEventRepository, 'findHandEntryState'>, sportEventId: string, facts: readonly AdminOverrideFact[]): Promise<boolean> {
  return !takesHandTestData(await handEntryStateOf(sportEvents, sportEventId), kindsWriting(facts));
}

/**
 * Who writes a root admin's hand entry of the facts on an event: a test event's own write where no
 * provider feeds them, or else the root admin with their note, an override. 404 EVENT_NOT_FOUND for
 * no such event, 422 ADMIN_OVERRIDE_NOTE_REQUIRED (with `noNoteMessage`) for an override without a note.
 */
export async function handFactSourceOf(
  sportEvents: Pick<SportEventRepository, 'findHandEntryState'>,
  sportEventId: string,
  facts: readonly AdminOverrideFact[],
  admin: { userId: string; note: string | null },
  noNoteMessage: string,
): Promise<Extract<FactSource, { kind: 'ADMIN' | 'TEST_DATA' }>> {
  const testData = testDataSourceOf(await handEntryStateOf(sportEvents, sportEventId), kindsWriting(facts), admin.userId);
  if (testData !== null) return testData;
  if (admin.note === null) throw new SportEventError(noNoteMessage, 'ADMIN_OVERRIDE_NOTE_REQUIRED', 422);
  return { kind: 'ADMIN', userId: admin.userId, note: admin.note };
}
