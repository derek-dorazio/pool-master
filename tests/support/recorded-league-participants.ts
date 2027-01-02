import { Credential } from '../../packages/core-api/src/core/config';
import type { Sport } from '@poolmaster/shared/domain';
import { BalldontlieAdapter } from '../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import type { ProviderParticipant } from '../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { balldontlieLeague } from './balldontlie-provider-rows';
import { TEST_PROVIDER_CALL_TUNING } from './system-config';

/**
 * A league's teams as its participants sync reads them (#2843, #2907): the real BALLDONTLIE
 * adapter, with the feed answered by one recorded response (#2797) for `endpoint` and a 404 for any
 * other path. Only `fetch` is stood in for.
 */
/** The Season the recorded read is asked for: BALLDONTLIE lists a league's teams once, whatever the Season. */
const RECORDED_SEASON_ID = '2025';

export async function participantsOfRecording(
  league: { code: string; sport: Sport; name: string },
  endpoint: string,
  response: unknown,
): Promise<ProviderParticipant[]> {
  const originalFetch = global.fetch;
  global.fetch = (input) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname !== endpoint) return Promise.resolve(new Response('not recorded', { status: 404 }));
    return Promise.resolve(new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json' } }));
  };
  try {
    const adapter = new BalldontlieAdapter({
      tuning: TEST_PROVIDER_CALL_TUNING,
      now: () => new Date(),
      apiKey: new Credential('test-api-key'),
    });
    return (await adapter.getLeagueParticipants(league.sport, { providerLeague: balldontlieLeague(league.code, { sport: league.sport, name: league.name }), providerSeasonId: RECORDED_SEASON_ID })).rows;
  } finally {
    global.fetch = originalFetch;
  }
}
