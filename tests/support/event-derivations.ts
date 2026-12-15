/**
 * An event's derivations (#3111) for a unit test of a writer: records each event it is asked to
 * derive, with what the writer said it changed, and moves nothing. An integration test wires the
 * real ones (`integrationEventDerivations`).
 */
import type { EventDerivation, EventDerivations, EventWrite } from '../../packages/core-api/src/modules/events/event-derivations';

const NOTHING_MOVED: EventDerivation = { changedCount: 0, dates: 0, locks: 0, tiebreakers: 0, slotStatuses: 0, eventStatus: 0, competitions: 0 };

export interface RecordingDerivations extends Pick<EventDerivations, 'afterWrite' | 'writeAndDerive'> {
  /** The events derived, in the order asked. */
  readonly derived: string[];
  /** Each derivation asked for: the event, and what its writer said it changed. */
  readonly calls: { sportEventId: string; wrote: readonly EventWrite[] }[];
}

/** `onDerive` runs as each derivation would, for a test to see what the write had stored by then. */
export function recordingDerivations(onDerive?: (sportEventId: string) => unknown): RecordingDerivations {
  const derived: string[] = [];
  const calls: { sportEventId: string; wrote: readonly EventWrite[] }[] = [];
  const derive = async (changes: readonly { sportEventId: string; wrote: readonly EventWrite[] }[]) => {
    for (const { sportEventId, wrote } of changes) {
      derived.push(sportEventId);
      calls.push({ sportEventId, wrote });
    }
    for (const { sportEventId } of changes) await onDerive?.(sportEventId);
    return NOTHING_MOVED;
  };
  return {
    derived,
    calls,
    afterWrite: (sportEventIds, wrote) => derive(sportEventIds.map((sportEventId) => ({ sportEventId, wrote }))),
    // No unit of work to hold the two in: the writer's batch, then one derivation of every event it changed.
    writeAndDerive: async (write) => {
      const written = await write();
      const byEvent = new Map<string, EventWrite[]>();
      for (const { sportEventId, wrote } of written.changed) byEvent.set(sportEventId, [...(byEvent.get(sportEventId) ?? []), ...wrote]);
      await derive([...byEvent].filter(([, wrote]) => wrote.length > 0).map(([sportEventId, wrote]) => ({ sportEventId, wrote })));
      return written;
    },
  };
}
