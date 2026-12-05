/**
 * A Season's slate names none of our events (#2442): the event the sync makes for a one-event
 * competition takes the competition's own name. Against the migrated reference data in real
 * Postgres, every ONE_EVENT competition of a league a BALLDONTLIE mapping reads has a name, and
 * each holds the name the adapter used to give its slate, so no event's name changed. No mocks.
 */
import { expect } from '@jest/globals';
import { EventGrouping } from '@poolmaster/shared/domain';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

/** Every ONE_EVENT competition of a league read from BALLDONTLIE, with the provider league its mapping reads. */
async function oneEventCompetitions() {
  const competitions = await getPrisma().sportLeagueCompetition.findMany({
    where: {
      eventGrouping: EventGrouping.ONE_EVENT,
      // A seeded league alone has a display order: a league another test file makes meanwhile is not reference data.
      sportLeague: { displayOrder: { not: null }, sportLeagueProviderMappings: { some: { providerLeague: { providerId: BALLDONTLIE_TEST_PROVIDER_ID } } } },
    },
    select: {
      code: true,
      name: true,
      sportLeague: { select: { sportLeagueProviderMappings: { where: { providerLeague: { providerId: BALLDONTLIE_TEST_PROVIDER_ID } }, select: { providerLeague: { select: { code: true } } } } } },
    },
  });
  return competitions.map((competition) => ({
    providerLeagueCode: competition.sportLeague.sportLeagueProviderMappings.map((mapping) => mapping.providerLeague.code).join(','),
    code: competition.code,
    name: competition.name,
  }));
}

describe('the one-event competitions of the leagues read from a Season slate', () => {
  it('each has a name, so the event the sync makes for it is named by the model, never by the slate', async () => {
    const competitions = await oneEventCompetitions();

    expect(competitions.length).toBeGreaterThan(0);
    expect(competitions.filter((competition) => competition.name === null)).toEqual([]);
  });

  it('keeps the name each league\'s slate gave its postseason event, the World Cup\'s without its edition\'s year', async () => {
    const named = new Map((await oneEventCompetitions()).map((competition) => [`${competition.providerLeagueCode}:${competition.code}`, competition.name]));

    expect(Object.fromEntries(['nba', 'wnba', 'nhl', 'mlb', 'ncaab', 'ncaaw', 'nfl', 'worldcup'].map((code) => [code, named.get(`${code}:POSTSEASON`)]))).toEqual({
      nba: 'NBA Playoffs',
      wnba: 'WNBA Playoffs',
      nhl: 'NHL Playoffs',
      mlb: 'MLB Postseason',
      ncaab: 'NCAA Men\'s Tournament',
      ncaaw: 'NCAA Women\'s Tournament',
      nfl: 'NFL Playoffs',
      worldcup: 'FIFA World Cup',
    });
  });
});
