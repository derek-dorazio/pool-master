/**
 * A root admin's hand placements on an in-memory store's valuation rows (#3287): the override
 * store, the entries that record them, and the findings the tier set's calculation raises and
 * resolves about them, as SportEventTierService takes them.
 */
import { AdminOverrideEntries } from '../../packages/core-api/src/modules/admin-overrides/admin-entry';
import { expectDefined } from './expect-defined';
import { InMemoryFieldRowOverrides } from './in-memory-admin-overrides';
import type { InMemorySportEvents } from './in-memory-sport-events';
import { OPEN_CHAMPIONSHIP_YEARS } from './open-championship-years';

export function overrideDepsOf(store: InMemorySportEvents) {
  const overrides = new InMemoryFieldRowOverrides(
    (rowId) => expectDefined(store.field.find((row) => row.id === rowId), 'field row').sportEventId,
    (valuationId) => {
      const valuation = expectDefined(store.valuationRows.find((row) => row.id === valuationId), 'valuation');
      const row = expectDefined(store.field.find((each) => each.id === valuation.sportEventParticipantId), 'field row');
      // In the store an event slot's id is its Season slot's.
      const tierKey = valuation.sportEventSlotTierId === null ? null : expectDefined(store.tierRows.find((tier) => tier.id === valuation.sportEventSlotTierId), 'tier').tierKey;
      return { sportEventId: row.sportEventId, sportEventParticipantId: row.id, sportEventSlotId: valuation.sportEventSlotId, seasonSlotId: valuation.sportEventSlotId, tierKey };
    },
  );
  const resolvedOfClosed: string[][] = [];
  const raisedFlags: unknown[] = [];
  return {
    resolvedOfClosed,
    raisedFlags,
    wiring: {
      overrides,
      entries: new AdminOverrideEntries({ years: OPEN_CHAMPIONSHIP_YEARS, overrides, scopeLocks: overrides }),
      overrideFindings: {
        raiseOverrideFlags: async (input: { flags: readonly unknown[] }) => { raisedFlags.push(...input.flags); },
        resolveOfClosedOverrides: async (ids: readonly string[]) => { resolvedOfClosed.push([...ids]); return ids.length; },
      },
    },
  };
}
