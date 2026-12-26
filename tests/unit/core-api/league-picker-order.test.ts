/**
 * A league's favorite sports first in its pickers (#2722): the one computation of the favorites'
 * sports, behind both the sport Create contest opens on and the order of its sport chips; the
 * favorite sport leagues' events first; and the read the order needs.
 */
import { expect } from '@jest/globals';
import { Sport } from '@poolmaster/shared/domain';
import { favoriteSportsOf, favoritesFirst, sportsInPickerOrder } from '../../../packages/core-api/src/modules/leagues/favorite-sports';
import { LeaguePickerOrderReader } from '../../../packages/core-api/src/modules/contest-management/picker-order';

const DISPLAY_ORDER = [Sport.FOOTBALL, Sport.BASKETBALL, Sport.HOCKEY, Sport.GOLF];

describe('the favorites\' sports (#2709, #2722)', () => {
  it('lists each favorite\'s sport once, in the favorites\' order', () => {
    const favorites = [{ sport: Sport.HOCKEY }, { sport: Sport.GOLF }, { sport: Sport.GOLF }];

    expect(favoriteSportsOf(favorites)).toEqual([Sport.HOCKEY, Sport.GOLF]);
  });

  it('lists the favorites\' sports first, then every other sport in display order', () => {
    expect(sportsInPickerOrder([{ sport: Sport.HOCKEY }, { sport: Sport.GOLF }], DISPLAY_ORDER))
      .toEqual([Sport.HOCKEY, Sport.GOLF, Sport.FOOTBALL, Sport.BASKETBALL]);
  });

  it('lists the sports in display order for a league with no favorites', () => {
    expect(sportsInPickerOrder([], DISPLAY_ORDER)).toEqual(DISPLAY_ORDER);
  });
});

describe('favoritesFirst (#2722)', () => {
  const events = [
    { id: 'nfl-1', sportLeagueId: 'nfl' },
    { id: 'pga-1', sportLeagueId: 'pga' },
    { id: 'nfl-2', sportLeagueId: 'nfl' },
    { id: 'pga-2', sportLeagueId: 'pga' },
    { id: 'unknown', sportLeagueId: undefined },
  ];

  it('puts the favorite sport leagues\' items first and keeps each group\'s order', () => {
    expect(favoritesFirst(events, (event) => event.sportLeagueId, new Set(['pga'])).map((event) => event.id))
      .toEqual(['pga-1', 'pga-2', 'nfl-1', 'nfl-2', 'unknown']);
  });

  it('keeps the order as given for a league with no favorites', () => {
    expect(favoritesFirst(events, (event) => event.sportLeagueId, new Set()).map((event) => event.id))
      .toEqual(['nfl-1', 'pga-1', 'nfl-2', 'pga-2', 'unknown']);
  });
});

describe('LeaguePickerOrderReader (#2722)', () => {
  it('reads the league\'s favorites once and answers the favorite sport league ids', async () => {
    const findByLeague = jest.fn(async (_leagueId: string) => [{ sportLeagueId: 'pga', sport: Sport.GOLF }]);
    const reader = new LeaguePickerOrderReader({ favorites: { findByLeague } });

    const order = await reader.read('league-1');

    expect(findByLeague).toHaveBeenCalledTimes(1);
    expect(findByLeague).toHaveBeenCalledWith('league-1');
    expect([...order.favoriteSportLeagueIds]).toEqual(['pga']);
  });
});

function pickerOrderFor(favorites: { sportLeagueId: string; sport: Sport }[]) {
  return new LeaguePickerOrderReader({ favorites: { findByLeague: async () => favorites } }).read('league-1');
}

describe('eventsInPickerOrder (#2722)', () => {
  const offerings = [
    { sportEventId: 'nfl-1', sportLeagueId: 'nfl' },
    { sportEventId: 'pga-1', sportLeagueId: 'pga' },
  ];
  const events = [{ sportEventId: 'nfl-1' }, { sportEventId: 'pga-1' }, { sportEventId: 'unoffered' }];

  it('lists the events of the favorite sport leagues first, each event by its offerings\' sport league', async () => {
    expect((await pickerOrderFor([{ sportLeagueId: 'pga', sport: Sport.GOLF }])).eventsInPickerOrder({ offerings, events }).map((event) => event.sportEventId))
      .toEqual(['pga-1', 'nfl-1', 'unoffered']);
  });

  it('keeps the listing\'s event order for a league with no favorites', async () => {
    expect((await pickerOrderFor([])).eventsInPickerOrder({ offerings, events }).map((event) => event.sportEventId))
      .toEqual(['nfl-1', 'pga-1', 'unoffered']);
  });
});
