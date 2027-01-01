/**
 * Whether a provider league lists its players (#3878): the reference data's `listsPlayers` says so
 * for each feed league exactly when the adapter reads that league's roster, both ways, and every
 * sport league that has a Clutch Card to offer and a feed mapping reads its roster from one that
 * lists them. The offer reads the column (`offersClutchCard`), so a column that drifted from the
 * adapter would offer a card with no players, or hide one that has them.
 */
import { Credential } from '../../../packages/core-api/src/core/config';
import { expect } from '@jest/globals';
import { ContestType, ProviderCode } from '@poolmaster/shared/domain';
import { BalldontlieAdapter } from '../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { balldontlieLeague } from '../../support/balldontlie-provider-rows';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { TEST_PROVIDER_CALL_TUNING } from '../../support/system-config';

beforeAll(async () => {
  await setupIntegrationTests();
});

afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** How many requests the adapter sends for a league's roster, every answer an empty page: none when it reads no roster for it. */
async function rosterRequestsOf(adapter: BalldontlieAdapter, code: string, sport: Parameters<BalldontlieAdapter['getRoster']>[0]): Promise<number> {
  let requests = 0;
  const originalFetch = global.fetch;
  global.fetch = () => {
    requests += 1;
    return Promise.resolve(new Response(JSON.stringify({ data: [], meta: {} }), { status: 200, headers: { 'content-type': 'application/json' } }));
  };
  try {
    // A read whose empty answer a league's schema refuses still asked: the asking is what is checked.
    await adapter.getRoster(sport, { providerLeague: balldontlieLeague(code, { sport }), providerSeasonId: '2027' }).catch(() => undefined);
  } finally {
    global.fetch = originalFetch;
  }
  return requests;
}

describe('a provider league lists its players exactly where its roster is read (#3878)', () => {
  it('says a BALLDONTLIE league lists its players exactly when the adapter reads its roster, both ways, so no league offers a Clutch Card with no players and none hides one that has them', async () => {
    const leagues = await getPrisma().providerLeague.findMany({
      where: { provider: { code: ProviderCode.BALLDONTLIE } },
      select: { code: true, listsPlayers: true, sport: { select: { sport: true } } },
      orderBy: { code: 'asc' },
    });
    const adapter = new BalldontlieAdapter({ tuning: TEST_PROVIDER_CALL_TUNING, now: () => new Date(), apiKey: new Credential('test-api-key') });

    const read = [];
    for (const league of leagues) read.push({ code: league.code, listsPlayers: await rosterRequestsOf(adapter, league.code, league.sport.sport) > 0 });

    expect(leagues.length).toBeGreaterThan(0);
    expect(leagues.map(({ code, listsPlayers }) => ({ code, listsPlayers }))).toEqual(read);
  });

  it('reads each sport league with a Clutch Card template and a feed mapping its roster from a provider league that lists players', async () => {
    const mappings = await getPrisma().sportLeagueProviderMapping.findMany({
      where: { sportLeague: { contestConfigTemplates: { some: { contestType: ContestType.CLUTCH_CARD } } }, providerLeague: { provider: { code: ProviderCode.BALLDONTLIE } } },
      select: { sportLeague: { select: { urlSegment: true } }, providerLeague: { select: { code: true, listsPlayers: true } } },
    });

    expect(mappings.length).toBeGreaterThan(0);
    expect(mappings.filter((mapping) => !mapping.providerLeague.listsPlayers).map((mapping) => [mapping.sportLeague.urlSegment, mapping.providerLeague.code])).toEqual([]);
  });
});
