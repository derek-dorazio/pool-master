import { expect } from '@jest/globals';
import { toSeasonSlotGamesDto } from '../../../packages/core-api/src/mappers/season-slot-games.mapper';

describe('toSeasonSlotGamesDto', () => {
  it('writes the slot\'s window and each game\'s start as ISO strings, with its teams, the slot it is confirmed on and whether it is proposed', () => {
    const dto = toSeasonSlotGamesDto({
      seasonSlotId: 'titles',
      confirmable: true,
      editable: true,
      window: { startsAt: new Date('2027-12-03T00:00:00Z'), endsAt: new Date('2027-12-07T00:00:00Z') },
      games: [{ gameId: 'sec-title', startsAt: new Date('2027-12-04T21:00:00Z'), teams: [{ feedId: 'sec-1', name: 'Georgia' }, { feedId: 'sec-2', name: null }], seasonSlotId: 'titles', proposed: true }],
    });

    expect(dto).toEqual({
      seasonSlotId: 'titles',
      confirmable: true,
      editable: true,
      windowStartsAt: '2027-12-03T00:00:00.000Z',
      windowEndsAt: '2027-12-07T00:00:00.000Z',
      games: [{ gameId: 'sec-title', startsAt: '2027-12-04T21:00:00.000Z', teams: [{ feedId: 'sec-1', name: 'Georgia' }, { feedId: 'sec-2', name: null }], seasonSlotId: 'titles', proposed: true }],
    });
  });

  it('writes a slot with no window as null bounds and no games', () => {
    expect(toSeasonSlotGamesDto({ seasonSlotId: 'week', confirmable: false, editable: false, window: null, games: [] }))
      .toMatchObject({ windowStartsAt: null, windowEndsAt: null, games: [] });
  });
});
