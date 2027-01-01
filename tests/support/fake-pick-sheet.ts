/**
 * A pick sheet answered from fixtures, as `SportEventTierService`'s pick sheet reads would answer
 * it from the same rows (#3973): the set's tiers and cap, the named rows by id, and a budget's
 * cheapest open rows. A row's tier is the fixture tier group that lists it, else the group with
 * its own tier number; its tier number and price are its own.
 */
import { isInField, TierSetKind, type SportEventParticipantStatus } from '@poolmaster/shared/domain';
import type { ContestSetChoice } from '../../packages/core-api/src/modules/events/event-set-slot-reader';
import type { PickSheet, PickSheetRow, SportEventTierService } from '../../packages/core-api/src/modules/events/sport-event-tier-service';

/** One row of the fixture field, with its value on the set. */
export interface PickSheetFixtureRow {
  sportEventParticipantId: string;
  participantId: string;
  status: SportEventParticipantStatus;
  tierNumber: number | null;
  price: number | null;
}

/** A fixture tier group: its key, number and the rows it lists. */
export interface PickSheetFixtureTier {
  tierKey: string;
  tierNumber: number;
  participants: ReadonlyArray<{ sportEventParticipantId: string }>;
}

const FIXTURE_TIME = new Date('2026-01-01T00:00:00.000Z');

export type FakePickSheet = Pick<SportEventTierService, 'getPickSheet' | 'getPickSheetRows' | 'getCheapestOpenRows'>;

export function fakePickSheet(fixture: {
  /** The rows of each set kind: the player rows for a PLAYER set, the team rows otherwise. */
  rows: (setKind: TierSetKind) => readonly PickSheetFixtureRow[];
  tiers: readonly PickSheetFixtureTier[];
  salaryCap: number | null;
}): FakePickSheet {
  const rowsOf = (sheet: PickSheet): PickSheetRow[] => fixture.rows(sheet.scope.setKind).map((row) => {
    const tier = fixture.tiers.find((group) => group.participants.some((listed) => listed.sportEventParticipantId === row.sportEventParticipantId))
      ?? fixture.tiers.find((group) => group.tierNumber === row.tierNumber);
    return { ...row, sportEventSlotTierId: tier?.tierKey ?? null };
  });
  return {
    getPickSheet: async (sportEventId: string, choice: ContestSetChoice | null, rosterSize: number | null) => ({
      scope: { sportEventId, setKind: choice?.setKind ?? TierSetKind.FIELD, sportEventSlotId: 'slot-fixture', rosterSize },
      tiers: fixture.tiers.map((tier) => ({
        id: tier.tierKey,
        tierKey: tier.tierKey,
        tierNumber: tier.tierNumber,
        sportEventSlotId: 'slot-fixture',
        sportEventId,
        seasonSlotId: 'season-slot-fixture',
        createdAt: FIXTURE_TIME,
        updatedAt: FIXTURE_TIME,
      })),
      salaryCap: fixture.salaryCap,
    }),
    getPickSheetRows: async (sheet: PickSheet, ids: readonly string[]) => rowsOf(sheet).filter((row) => ids.includes(row.sportEventParticipantId)),
    getCheapestOpenRows: async (sheet: PickSheet, excludingIds: readonly string[], limit: number) => rowsOf(sheet)
      .filter((row) => isInField(row) && row.price !== null && !excludingIds.includes(row.sportEventParticipantId))
      .sort((left, right) => (left.price ?? 0) - (right.price ?? 0))
      .slice(0, limit),
  };
}
