/**
 * An event's derivations (#3111) for a unit test of a writer: records each event it is asked to
 * derive and moves nothing. An integration test wires the real ones (`integrationEventDerivations`).
 */
import type { EventDerivation, EventDerivations } from '../../packages/core-api/src/modules/events/event-derivations';

const NOTHING_MOVED: EventDerivation = { changedCount: 0, slotDates: 0, locks: 0, tiebreakers: 0, slotStatuses: 0, eventStatus: 0, competitions: 0 };

export interface RecordingDerivations extends Pick<EventDerivations, 'afterWrite'> {
  /** The events derived, in the order asked. */
  readonly derived: string[];
}

export function recordingDerivations(): RecordingDerivations {
  const derived: string[] = [];
  return {
    derived,
    afterWrite: async (sportEventId: string) => {
      derived.push(sportEventId);
      return NOTHING_MOVED;
    },
  };
}
