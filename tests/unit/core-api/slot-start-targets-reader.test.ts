import type { SeasonSlotStartFacts, SlotStartPlay } from '@poolmaster/shared/db';
import { SeasonSlotStatus, SLOT_START_SYNC_KINDS, StartPrecision } from '@poolmaster/shared/domain';
import { SlotStartTargetsReader } from '../../../packages/core-api/src/modules/events/slot-start-targets-reader';

const START = { at: new Date('2027-01-10T00:00:00Z'), precision: StartPrecision.DATE };

function slot(seasonSlotId: string, isTestData: boolean, sportLeagueId = 'nfl'): SeasonSlotStartFacts {
  return { seasonSlotId, sportLeagueId, sportLeagueSeasonId: '2026', isTestData, status: SeasonSlotStatus.SCHEDULED, start: START, end: null };
}

function readerOver(slots: SeasonSlotStartFacts[], plays: Record<string, SlotStartPlay>) {
  const seasons = { findSlotStartFacts: jest.fn(async () => slots) };
  const slotPlays = { findSlotStartPlays: jest.fn(async () => new Map(Object.entries(plays))) };
  return { reader: new SlotStartTargetsReader({ seasons, slotPlays }), slotPlays };
}

describe('SlotStartTargetsReader', () => {
  it('answers a league slot with the event on it and whether a Game is placed there, never dated by hand, whether or not its event is fed at our own keys', async () => {
    const { reader, slotPlays } = readerOver([slot('week-1', false), slot('week-2', false)], { 'week-1': { sportEventId: 'event-1', hasPlacedGames: true, fedAtOurKeys: false } });

    const [played, free] = await reader.findTargets(['week-1', 'week-2']);

    expect(played).toEqual({ seasonSlotId: 'week-1', sportLeagueId: 'nfl', sportLeagueSeasonId: '2026', status: SeasonSlotStatus.SCHEDULED, start: START, end: null, datedByHand: false, sportEventId: 'event-1', hasPlacedGames: true });
    expect(free).toMatchObject({ datedByHand: false, sportEventId: null, hasPlacedGames: false });
    expect(slotPlays.findSlotStartPlays.mock.calls).toEqual([[['week-1', 'week-2'], SLOT_START_SYNC_KINDS]]);
  });

  it('dates a test slot by hand when no event plays it or its event was made by hand, and not when a sync feeds its event', async () => {
    const { reader } = readerOver(
      [slot('free', true), slot('by-hand', true), slot('loaded', true), slot('league-slot', false)],
      { 'by-hand': { sportEventId: 'made', hasPlacedGames: false, fedAtOurKeys: false }, loaded: { sportEventId: 'fed', hasPlacedGames: false, fedAtOurKeys: true }, 'league-slot': { sportEventId: 'real', hasPlacedGames: false, fedAtOurKeys: false } },
    );

    const targets = await reader.findTargets(['free', 'by-hand', 'loaded', 'league-slot']);

    expect(targets.map((target) => [target.seasonSlotId, target.datedByHand])).toEqual([['free', true], ['by-hand', true], ['loaded', false], ['league-slot', false]]);
  });

  it('answers one slot, and null for an id with none', async () => {
    await expect(readerOver([slot('week-1', false)], {}).reader.findTarget('week-1')).resolves.toMatchObject({ seasonSlotId: 'week-1' });
    await expect(readerOver([], {}).reader.findTarget('gone')).resolves.toBeNull();
  });
});
