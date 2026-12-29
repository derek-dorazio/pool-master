import { SeasonSlotEventsReader } from '../../../packages/core-api/src/modules/events/season-slot-events-reader';
import { SeasonSlotStatus, type SportLeagueSeasonSlot } from '@poolmaster/shared/domain';

const currentSlot = (id: string) => ({ slot: { id } as SportLeagueSeasonSlot, sportLeagueId: 'sl-nfl', sportLeagueSeasonId: 'season-2026', seasonCompetitionId: 'competition-1' });
const coverable = (id: string) => ({ id, slotDefinitionId: 'week-1', seasonCompetitionId: 'competition-1', isTestData: false, status: SeasonSlotStatus.SCHEDULED, locksAt: null, startsAt: null, label: null });

function build() {
  const deps = {
    seasons: {
      findCoverableSlots: jest.fn(async () => [coverable('slot-1'), coverable('slot-2')]),
      findCurrentSeasonSlots: jest.fn(async () => [currentSlot('slot-1'), currentSlot('slot-2')]),
      findDefaultListedSlotsStartingBetween: jest.fn(async () => [currentSlot('slot-1')]),
      findDefaultListedSlotsOfSportLeaguesStartingBetween: jest.fn(async () => [currentSlot('slot-2')]),
    },
    slotPlays: { findEventIdsOnSlots: jest.fn(async (_ids: readonly string[]) => new Map([['slot-1', 'event-1']])) },
  };
  return { deps, reader: new SeasonSlotEventsReader(deps) };
}

describe('SeasonSlotEventsReader', () => {
  it('gives each slot the event that plays it and null for a free one, asking for all the events once', async () => {
    const { deps, reader } = build();

    expect((await reader.findCoverableSlots('season-2026', ['week-1'])).map((slot) => [slot.id, slot.sportEventId])).toEqual([['slot-1', 'event-1'], ['slot-2', null]]);
    expect((await reader.findCurrentSeasonSlots(['week-1'])).map((row) => [row.slot.id, row.sportEventId])).toEqual([['slot-1', 'event-1'], ['slot-2', null]]);
    expect(deps.slotPlays.findEventIdsOnSlots.mock.calls).toEqual([[['slot-1', 'slot-2']], [['slot-1', 'slot-2']]]);
  });

  it('passes the notices\' window and sport leagues through to the slots read', async () => {
    const { deps, reader } = build();
    const [after, by] = [new Date('2026-09-01T00:00:00.000Z'), new Date('2026-09-15T00:00:00.000Z')];

    expect((await reader.findDefaultListedSlotsStartingBetween(after, by)).map((row) => row.sportEventId)).toEqual(['event-1']);
    expect((await reader.findDefaultListedSlotsOfSportLeaguesStartingBetween(['sl-nfl'], after, by)).map((row) => row.sportEventId)).toEqual([null]);
    expect(deps.seasons.findDefaultListedSlotsStartingBetween).toHaveBeenCalledWith(after, by);
    expect(deps.seasons.findDefaultListedSlotsOfSportLeaguesStartingBetween).toHaveBeenCalledWith(['sl-nfl'], after, by);
  });
});
