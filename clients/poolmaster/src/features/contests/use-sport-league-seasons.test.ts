import { skipToken } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { sportLeagueSeasonsQueryOptions } from './use-sport-league-seasons';

describe('sportLeagueSeasonsQueryOptions', () => {
  it('reads nothing while no sport league is chosen', () => {
    expect(sportLeagueSeasonsQueryOptions('').queryFn).toBe(skipToken);
  });

  it('reads the chosen sport league\'s Seasons, answering the Seasons alone', () => {
    const options = sportLeagueSeasonsQueryOptions('league-1');

    expect(options.queryFn).not.toBe(skipToken);
    expect(options.queryKey).toEqual(expect.arrayContaining([expect.objectContaining({ path: { sportLeagueId: 'league-1' } })]));
    expect(options.select({ seasons: [], seasonsNeedingDates: [] })).toEqual([]);
  });
});
