import type { ChampionshipYearPlace } from '@poolmaster/shared/db';
import { requireYearOpen } from '../../../packages/core-api/src/modules/championship/year-open';
import { FROZEN_CHAMPIONSHIP_YEARS, OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

describe('requireYearOpen (#4017)', () => {
  it.each<[string, ChampionshipYearPlace]>([
    ['sport event event-1', { sportEventId: 'event-1' }],
    ['Season slot slot-1', { seasonSlotId: 'slot-1' }],
    ['Season season-1', { sportLeagueSeasonId: 'season-1' }],
  ])('refuses a write to %s 409 CHAMPIONSHIP_YEAR_CLOSED once its year takes no change, naming it, and passes it while the year is open', async (name, place) => {
    await expect(requireYearOpen(FROZEN_CHAMPIONSHIP_YEARS, place)).rejects.toMatchObject({
      code: 'CHAMPIONSHIP_YEAR_CLOSED',
      statusCode: 409,
      message: `The championship year of ${name} is closing or settled: nothing in it is changed any more.`,
    });
    await expect(requireYearOpen(OPEN_CHAMPIONSHIP_YEARS, place)).resolves.toBeUndefined();
  });
});
