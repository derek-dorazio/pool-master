import { inPlayOrder } from '../../../packages/core-api/src/adapters/prisma-contest-repository';

// A contest's covered slots come from the database by event start, then slot start, then id; a
// playoff's later slots have no start until the sync schedules them, so `inPlayOrder` puts an
// event's own slots in the order of the rounds played in them (#2016).

/** A covered slot row as read: its id, and its event with the first round played in it. */
function slot(id: string, sportEventId: string | null, firstRound?: number) {
  return {
    id,
    seasonSlot: { eventSlot: sportEventId === null ? null : { sportEventId, rounds: firstRound === undefined ? [] : [{ roundNumber: firstRound }] } },
  };
}

describe('inPlayOrder', () => {
  it('puts one playoff event\'s slots in the order of their rounds, whatever order their ids gave', () => {
    const read = [slot('a-final', 'playoffs', 4), slot('b-conference', 'playoffs', 3), slot('c-wild-card', 'playoffs', 1), slot('d-divisional', 'playoffs', 2)];

    expect(inPlayOrder(read).map((row) => row.id)).toEqual(['c-wild-card', 'd-divisional', 'b-conference', 'a-final']);
  });

  it('keeps the events in the order they were read, each event\'s slots together, and a slot with no round yet after its event\'s others', () => {
    const read = [slot('week-1', 'event-1', 1), slot('later', 'event-2'), slot('opening', 'event-2', 1), slot('week-3', 'event-3', 1)];

    expect(inPlayOrder(read).map((row) => row.id)).toEqual(['week-1', 'opening', 'later', 'week-3']);
  });

  it('leaves a slot no event plays yet where it was read', () => {
    const read = [slot('week-1', 'event-1', 1), slot('unplayed', null), slot('week-2', 'event-2', 1)];

    expect(inPlayOrder(read).map((row) => row.id)).toEqual(['week-1', 'unplayed', 'week-2']);
  });
});
