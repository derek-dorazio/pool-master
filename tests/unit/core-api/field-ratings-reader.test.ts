import { FieldRatingsReader } from '../../../packages/core-api/src/modules/events/field-ratings-reader';
import { buildSportEvent } from '../../factories';
import { sportEventRowOf } from '../../support/sport-event-reads';

// Which Season's ratings a field is ordered by (#3994). What each read answers from the database is in player-ratings.integration.ts.

describe('FieldRatingsReader.findFieldRatings', () => {
  it('reads the ratings on the rosters of the event\'s own Season, and none, asking for none, for an event that is gone', async () => {
    const event = sportEventRowOf(buildSportEvent({ id: 'event-1', sportLeagueSeasonId: 'season-2026' }));
    const ratings = { findRatingsOfParticipants: jest.fn(async (_seasonId: string, _participantIds: readonly string[]) => new Map([['player-1', 12.5]])) };
    const reader = new FieldRatingsReader({ sportEvents: { findRowById: async (id) => (id === event.id ? event : null) }, ratings });

    await expect(reader.findFieldRatings('event-1', ['player-1', 'team-1'])).resolves.toEqual(new Map([['player-1', 12.5]]));
    await expect(reader.findFieldRatings('gone', ['player-1'])).resolves.toEqual(new Map());
    expect(ratings.findRatingsOfParticipants.mock.calls).toEqual([['season-2026', ['player-1', 'team-1']]]);
  });
});
