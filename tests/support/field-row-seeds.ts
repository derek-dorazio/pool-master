/**
 * Adds an event's field rows with values, as a test sets one up (#3286): a row is created empty, so
 * its ranking, seed, odds or status is written after as the test event's own hand save.
 */
import type { SportEventParticipantPatch, SportEventParticipantRepository } from '@poolmaster/shared/db';
import { TEST_DATA_FIELD_FACTS } from './fed-facts';

export async function createFieldRows(
  field: Pick<SportEventParticipantRepository, 'createMany' | 'findBySportEvent' | 'updateMany'>,
  sportEventId: string,
  rows: ReadonlyArray<{ participantId: string } & SportEventParticipantPatch>,
): Promise<void> {
  await field.createMany(sportEventId, rows.map(({ participantId }) => ({ participantId })));
  const created = new Map((await field.findBySportEvent(sportEventId)).map((row) => [row.participantId, row.id]));
  const entries = rows.flatMap(({ participantId, ...updates }) => {
    const id = created.get(participantId);
    if (id === undefined) throw new Error(`Participant ${participantId} was not added to event ${sportEventId}'s field.`);
    return Object.keys(updates).length === 0 ? [] : [{ id, updates }];
  });
  if (entries.length > 0) await field.updateMany({ enterableFacts: TEST_DATA_FIELD_FACTS, entries });
}
