import { ProviderSeasonType, seasonPlace } from '../../../packages/shared/domain';
import { slotWaitsOnUnread } from '../../../packages/core-api/src/modules/ingestion/core/short-game-list';

describe('slotWaitsOnUnread: whether a slot waits on a slate\'s games that could not be read (#4602)', () => {
  const weekFive = seasonPlace(ProviderSeasonType.REGULAR_SEASON, 5);
  const weekSix = seasonPlace(ProviderSeasonType.REGULAR_SEASON, 6);

  it.each([
    ['waits on no game when the slate was read whole', [], weekFive, false],
    ['waits on an unread game of its own place', [weekSix, weekFive], weekFive, true],
    ['does not wait on an unread game of another place', [weekSix], weekFive, false],
    ['waits on an unread game that names no place, as it may be any slot\'s', [null], weekFive, true],
    ['waits on every unread game where its games reach it by no place', [weekSix], null, true],
  ])('%s', (_case, unread, place, waits) => {
    expect(slotWaitsOnUnread(unread, place)).toBe(waits);
  });
});
