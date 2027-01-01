import { Credential } from '../../../../packages/core-api/src/core/config';
import { jest } from '@jest/globals';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { ProviderSeasonNotNamedError } from '../../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { feedScope } from '../../../support/balldontlie-feed-scope';
import { BALLDONTLIE_TEST_LEAGUES, balldontlieLeague } from '../../../support/balldontlie-provider-rows';
import { TEST_PROVIDER_CALL_TUNING } from '../../../support/system-config';

/**
 * The one adapter path (#2182, 10h.3b), over every BALLDONTLIE league the Provider rows seed: a
 * league's schedule is read only for a Season, an event only under the league its feed scope
 * names, and no id built from a league's code names anything. Nothing here reaches the vendor:
 * each read below is refused or answered before a request, which the fetch double fails on.
 * What each league reads for a Season, and where its games are placed, is each league's own
 * adapter test and the events sync's slot matching test.
 */

const fetchCalls = jest.fn<typeof fetch>(() => Promise.reject(new Error('the adapter asked the vendor')));

function adapter(): BalldontlieAdapter {
  return new BalldontlieAdapter({
    tuning: TEST_PROVIDER_CALL_TUNING,
    now: () => new Date(),
    apiKey: new Credential('test-api-key'),
  });
}

const LEAGUES = BALLDONTLIE_TEST_LEAGUES.map((league) => [league.code, league] as const);

describe('the BALLDONTLIE adapter reads every league by one path', () => {
  let originalFetch: typeof fetch;
  beforeEach(() => {
    originalFetch = global.fetch;
    global.fetch = fetchCalls;
    fetchCalls.mockClear();
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it.each(LEAGUES)('refuses the %s schedule for no Season, naming the league, and asks the vendor nothing', async (_code, league) => {
    const read = adapter().getUpcomingEvents(league.sport, { from: new Date('2026-01-01T00:00:00Z'), to: new Date('2026-12-31T00:00:00Z') }, { providerLeague: balldontlieLeague(league.code), seasonTypes: [] });

    await expect(read).rejects.toBeInstanceOf(ProviderSeasonNotNamedError);
    await expect(read).rejects.toThrow(`BALLDONTLIE reads ${league.name}'s schedule by Season`);
    expect(fetchCalls).not.toHaveBeenCalled();
  });

  it.each(LEAGUES)('reads no %s event without a feed scope naming its league, whatever its id, and asks the vendor nothing', async (code) => {
    const reads = adapter();

    await expect(reads.getEventDetails('2026', null)).resolves.toBeNull();
    await expect(reads.getEventDetails('41', null)).resolves.toBeNull();
    await expect(reads.getLiveScores('2026', null)).rejects.toThrow('2026');
    await expect(reads.getEventDetails('41', feedScope(`${code}-retired`, '2026'))).resolves.toBeNull();
    expect(fetchCalls).not.toHaveBeenCalled();
  });

  it.each(LEAGUES)('reads an id built from the %s code and a season as no event, even under its own league', async (code) => {
    const reads = adapter();

    for (const builtId of [`${code}-2025-postseason`, `${code}-2025-tournament`, `${code}-2026-week-12`, `${code}-1108`]) {
      await expect(reads.getEventDetails(builtId, feedScope(code, null))).resolves.toBeNull();
    }
    expect(fetchCalls).not.toHaveBeenCalled();
  });
});
