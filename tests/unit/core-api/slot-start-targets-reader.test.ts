import type { PlacedSlot, SeasonSlotStartFacts } from '@poolmaster/shared/db';
import { SeasonSlotStatus, StartPrecision } from '@poolmaster/shared/domain';
import { SlotStartTargetsReader } from '../../../packages/core-api/src/modules/events/slot-start-targets-reader';

const START = { at: new Date('2027-01-10T00:00:00Z'), precision: StartPrecision.DATE };

function slot(seasonSlotId: string, isTestData: boolean, sportLeagueId = 'nfl'): SeasonSlotStartFacts {
  return { seasonSlotId, sportLeagueId, sportLeagueSeasonId: '2026', isTestData, status: SeasonSlotStatus.SCHEDULED, start: START, end: null };
}

function readerOver(slots: SeasonSlotStartFacts[], placed: Record<string, PlacedSlot>, fedEventIds: string[] = []) {
  const seasons = { findSlotStartFacts: jest.fn(async () => slots) };
  const slotPlays = { findPlacedSlots: jest.fn(async () => new Map(Object.entries(placed))), findFedAtOurKeys: jest.fn(async (eventIds: readonly string[]) => new Set(fedEventIds.filter((id) => eventIds.includes(id)))) };
  return { reader: new SlotStartTargetsReader({ seasons, slotPlays }), slotPlays };
}

describe('SlotStartTargetsReader', () => {
  it('answers a league slot with the event on it and whether a Game is placed there, never dated by hand, and asks of no event whether it is fed', async () => {
    const { reader, slotPlays } = readerOver([slot('week-1', false), slot('week-2', false)], { 'week-1': { sportEventId: 'event-1', hasPlacedGames: true } });

    const [played, free] = await reader.findTargets(['week-1', 'week-2']);

    expect(played).toEqual({ seasonSlotId: 'week-1', sportLeagueId: 'nfl', sportLeagueSeasonId: '2026', status: SeasonSlotStatus.SCHEDULED, start: START, end: null, datedByHand: false, sportEventId: 'event-1', hasPlacedGames: true });
    expect(free).toMatchObject({ datedByHand: false, sportEventId: null, hasPlacedGames: false });
    expect(slotPlays.findFedAtOurKeys.mock.calls.map(([eventIds]) => eventIds)).toEqual([[]]);
  });

  it('dates a test slot by hand when no event plays it or its event was made by hand, and not when a sync feeds its event', async () => {
    const { reader, slotPlays } = readerOver(
      [slot('free', true), slot('by-hand', true), slot('loaded', true), slot('league-slot', false)],
      { 'by-hand': { sportEventId: 'made', hasPlacedGames: false }, loaded: { sportEventId: 'fed', hasPlacedGames: false }, 'league-slot': { sportEventId: 'real', hasPlacedGames: false } },
      ['fed'],
    );

    const targets = await reader.findTargets(['free', 'by-hand', 'loaded', 'league-slot']);

    expect(targets.map((target) => [target.seasonSlotId, target.datedByHand])).toEqual([['free', true], ['by-hand', true], ['loaded', false], ['league-slot', false]]);
    expect(slotPlays.findFedAtOurKeys.mock.calls.map(([eventIds]) => eventIds)).toEqual([['made', 'fed']]);
  });

  it('answers one slot, and null for an id with none', async () => {
    await expect(readerOver([slot('week-1', false)], {}).reader.findTarget('week-1')).resolves.toMatchObject({ seasonSlotId: 'week-1' });
    await expect(readerOver([], {}).reader.findTarget('gone')).resolves.toBeNull();
  });
});
