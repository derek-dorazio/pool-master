import { expect } from '@jest/globals';
import { ProviderEventIdKind, StartPrecision } from '@poolmaster/shared/domain';
import { regularSeasonPlays, withRegularSeasonPlays } from '../../../packages/core-api/src/modules/events/rating-window-weeks';
import { reg } from '../../support/provider-places';

// A rating window's week in a Season's slate (#2030, slice 26.4): each regular-season game becomes a
// play of the regular season with no week of its own, added to the Season's slate.

const games = [
  { providerGameId: '7', startsAt: new Date('2026-11-04T00:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, completed: true, teams: ['1', '2'] as const },
  { providerGameId: '8', startsAt: new Date('2026-11-06T00:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, completed: false, teams: ['3', '4'] as const },
];
const postseasonSlate = {
  externalId: '2026', idKind: ProviderEventIdKind.SEASON_SLATE, name: null, venue: null, location: null,
  startDate: new Date('2027-04-18T00:00:00Z'), end: { at: new Date('2027-06-20T00:00:00Z'), precision: StartPrecision.DATE_TIME }, providerSlots: [],
};

describe('regularSeasonPlays', () => {
  it('makes each game a regular-season play with no week, starting and ending at its start, with its teams and its id', () => {
    expect(regularSeasonPlays(games)).toEqual([
      { place: reg(), startsAt: games[0].startsAt, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: games[0].startsAt, endsAtPrecision: StartPrecision.DATE_TIME, teams: ['1', '2'], gameIds: ['7'] },
      { place: reg(), startsAt: games[1].startsAt, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: games[1].startsAt, endsAtPrecision: StartPrecision.DATE_TIME, teams: ['3', '4'], gameIds: ['8'] },
    ]);
  });
});

describe('withRegularSeasonPlays', () => {
  const plays = regularSeasonPlays(games);

  it('adds the plays to the Season\'s own slate where the provider lists one, leaving its dates and its other events as they are', () => {
    const other = { ...postseasonSlate, externalId: 'golf-1', idKind: ProviderEventIdKind.EVENT, name: 'Open' };

    expect(withRegularSeasonPlays([other, postseasonSlate], '2026', plays)).toEqual([other, { ...postseasonSlate, providerSlots: plays }]);
  });

  it('lists the plays as a slate of their own, dated by their games, where the provider lists no slate for the Season yet', () => {
    expect(withRegularSeasonPlays([], '2026', plays)).toEqual([{
      externalId: '2026', idKind: ProviderEventIdKind.SEASON_SLATE, name: null, venue: null, location: null,
      startDate: games[0].startsAt, end: { at: games[1].startsAt, precision: StartPrecision.DATE_TIME }, providerSlots: plays,
    }]);
  });

  it('leaves the events as they are with no play', () => {
    expect(withRegularSeasonPlays([postseasonSlate], '2026', [])).toEqual([postseasonSlate]);
  });
});
