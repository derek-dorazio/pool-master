import { LeaguePhase, SlotKind } from '@poolmaster/shared/domain';
import { inPlayOrder } from '../../../packages/core-api/src/adapters/prisma-contest-repository';

// A contest's covered slots come from the database by event start, then slot start, then id; a
// playoff's later slots have no start until the sync schedules them, and only the final may have
// one, so `inPlayOrder` puts an event's own slots in their definitions' play order (#2016, #2287).

/** A covered slot row as read: its id, its definition's place, and its event. */
function slot(id: string, sportEventId: string | null, slotKind: SlotKind, place: { phase?: LeaguePhase; orderIndex?: number; weekNumber?: number } = {}) {
  return {
    id,
    seasonSlot: {
      id,
      startsAt: null,
      isTestData: false,
      definition: {
        key: id,
        slotKind,
        weekNumber: place.weekNumber ?? null,
        competition: { id: `competition-${place.orderIndex ?? 0}`, code: 'C', orderIndex: place.orderIndex ?? 0, phase: { phase: place.phase ?? LeaguePhase.POSTSEASON } },
      },
      eventSlot: sportEventId === null ? null : { sportEventId },
    },
  };
}

describe('inPlayOrder', () => {
  it('puts one playoff event\'s slots in the order they are played, the final last though it was read first', () => {
    const read = [slot('a-final', 'playoffs', SlotKind.FINAL), slot('b-semifinal', 'playoffs', SlotKind.SEMIFINAL), slot('c-round-of-16', 'playoffs', SlotKind.ROUND_OF_16), slot('d-quarterfinal', 'playoffs', SlotKind.QUARTERFINAL)];

    expect(inPlayOrder(read).map((row) => row.id)).toEqual(['c-round-of-16', 'd-quarterfinal', 'b-semifinal', 'a-final']);
  });

  it('puts an event\'s slots by phase, then competition order, before the slot within the competition', () => {
    const read = [
      slot('playoff-final', 'season', SlotKind.FINAL, { phase: LeaguePhase.POSTSEASON }),
      slot('cup-week-1', 'season', SlotKind.WEEK, { phase: LeaguePhase.REGULAR, orderIndex: 1, weekNumber: 1 }),
      slot('league-week-2', 'season', SlotKind.WEEK, { phase: LeaguePhase.REGULAR, orderIndex: 0, weekNumber: 2 }),
    ];

    expect(inPlayOrder(read).map((row) => row.id)).toEqual(['league-week-2', 'cup-week-1', 'playoff-final']);
  });

  it('keeps the events in the order they were read, each event\'s slots together', () => {
    const read = [slot('week-1', 'event-1', SlotKind.WEEK, { weekNumber: 1 }), slot('final', 'event-2', SlotKind.FINAL), slot('semifinal', 'event-2', SlotKind.SEMIFINAL), slot('week-3', 'event-3', SlotKind.WEEK, { weekNumber: 3 })];

    expect(inPlayOrder(read).map((row) => row.id)).toEqual(['week-1', 'semifinal', 'final', 'week-3']);
  });

  it('leaves a slot no event plays yet where it was read', () => {
    const read = [slot('week-1', 'event-1', SlotKind.WEEK, { weekNumber: 1 }), slot('unplayed', null, SlotKind.WEEK, { weekNumber: 9 }), slot('week-2', 'event-2', SlotKind.WEEK, { weekNumber: 2 })];

    expect(inPlayOrder(read).map((row) => row.id)).toEqual(['week-1', 'unplayed', 'week-2']);
  });
});
