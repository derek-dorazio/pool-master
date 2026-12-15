/**
 * An event's derivations (#3111) for a unit test of a writer: records each event it is asked to
 * derive and moves nothing. An integration test wires the real ones (`integrationEventDerivations`).
 */
import type { EventDerivation, EventDerivations } from '../../packages/core-api/src/modules/events/event-derivations';

const NOTHING_MOVED: EventDerivation = { changedCount: 0, slotStatuses: 0, eventStatus: 0, competitions: 0 };

export interface RecordingDerivations extends Pick<EventDerivations, 'afterWrite' | 'writeAndDerive'> {
  /** The events derived, in the order asked. */
  readonly derived: string[];
}

/** `onDerive` runs as each derivation would, for a test to see what the write had stored by then. */
export function recordingDerivations(onDerive?: (sportEventId: string) => unknown): RecordingDerivations {
  const derived: string[] = [];
  const afterWrite = async (sportEventId: string) => {
    derived.push(sportEventId);
    await onDerive?.(sportEventId);
    return NOTHING_MOVED;
  };
  return {
    derived,
    afterWrite,
    // No unit of work to hold the two in: the writer's batch, then its derivation when it moved a status.
    writeAndDerive: async (sportEventId, write) => {
      const written = await write();
      if (written.statusMoved) await afterWrite(sportEventId);
      return written;
    },
  };
}
