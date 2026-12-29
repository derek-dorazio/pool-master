/**
 * An event's derivations (#3111) for a unit test of a writer: records each event it is asked to
 * derive, with what the writer said it changed, and moves nothing. An integration test wires the
 * real ones (`integrationEventDerivations`).
 */
import type { ResultChange } from '../../packages/core-api/src/modules/domain-events';
import type { EventDerivation, EventDerivations, EventResults, EventWrite, SlotStartMoved } from '../../packages/core-api/src/modules/events/event-derivations';

const NOTHING_MOVED: EventDerivation = { changedCount: 0, dates: 0, locks: 0, tiebreakers: 0, slotStatuses: 0, eventStatus: 0, results: 0 };

export interface RecordingDerivations extends Pick<EventDerivations, 'afterWrite' | 'afterSlotStartEntered' | 'afterResults' | 'writeAndDerive'> {
  /** The events derived, in the order asked. */
  readonly derived: string[];
  /** Each derivation asked for: the event, and what its writer said it changed. */
  readonly calls: { sportEventId: string; wrote: readonly EventWrite[] }[];
  /** The slots whose own start a root admin's entry moved, in the order handed. */
  readonly startsEntered: SlotStartMoved[];
  /** The result changes the writes handed the results step (#3113), in the order handed. */
  readonly results: ResultChange[];
  /** The event of each result change handed, one entry per change. */
  readonly resultEventIds: string[];
}

/**
 * `onDerive` runs as each derivation would, for a test to see what the write had stored by then.
 * `results`, when given, is handed each write's result changes as the results step would be
 * (`testEventResults` over a test's recording domain events, so the test reads what they raised).
 */
export function recordingDerivations(onDerive?: (sportEventId: string) => unknown, { results: step }: { results?: Pick<EventResults, 'record'> } = {}): RecordingDerivations {
  const derived: string[] = [];
  const calls: { sportEventId: string; wrote: readonly EventWrite[] }[] = [];
  const startsEntered: SlotStartMoved[] = [];
  const results: ResultChange[] = [];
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
    startsEntered,
    results,
    get resultEventIds() {
      return results.flatMap((change) => ('sportEventId' in change ? [change.sportEventId] : change.contestScoredSportEventIds));
    },
    afterWrite: async (sportEventIds, wrote, written?: readonly ResultChange[]) => {
      const changes = written ?? [];
      results.push(...changes);
      const derivation = await derive(sportEventIds.map((sportEventId) => ({ sportEventId, wrote })));
      await step?.record([], changes);
      return derivation;
    },
    afterSlotStartEntered: async (slot) => {
      startsEntered.push(slot);
      derived.push(slot.sportEventId);
      await onDerive?.(slot.sportEventId);
      return NOTHING_MOVED;
    },
    afterResults: async (changes) => {
      results.push(...changes);
      await step?.record([], changes);
      return NOTHING_MOVED;
    },
    // No unit of work to hold the two in: the writer's batch, then one derivation of every event it changed.
    writeAndDerive: async (write) => {
      const written = await write();
      const byEvent = new Map<string, EventWrite[]>();
      for (const { sportEventId, wrote, results: changes } of written.changed) {
        byEvent.set(sportEventId, [...(byEvent.get(sportEventId) ?? []), ...wrote]);
        results.push(...(changes ?? []));
        await step?.record([], changes ?? []);
      }
      await derive([...byEvent].filter(([, wrote]) => wrote.length > 0).map(([sportEventId, wrote]) => ({ sportEventId, wrote })));
      return written;
    },
  };
}
