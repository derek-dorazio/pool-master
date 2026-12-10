/**
 * Every synced team league's Season teams have a source (#2907). A team gets its Season row only
 * from a game of that Season (`seasonTeamIdsOfGames`), so before a league's playoffs its rows come
 * from one of: a slate asked for the regular season (a SEASON_PLACE mapping in the regular season or
 * across the whole season), a slate whose read does not narrow by season type at all (it reads
 * every game of the Season, as a whole-season or tournament feed does), or its reader's
 * regular-season games, read once while the Season has none. A league with neither would raise SEASON_TEAMS_UNSOURCED every Season and load
 * no seats. Each BALLDONTLIE league code the adapter reads is held to the seeded team league mapped
 * to it; no league is named here.
 */
import { ParticipantType, ProviderCode, ProviderSeasonType } from '@poolmaster/shared/domain';
import { BalldontlieAdapter } from '../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { BALLDONTLIE_PATHS, isBalldontlieLeagueCode } from '../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';
import { getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import type { Sport } from '@poolmaster/shared/domain';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

/** The season types whose slate holds a league's regular-season games. */
const REGULAR_SEASON_TYPES: ProviderSeasonType[] = [ProviderSeasonType.REGULAR_SEASON, ProviderSeasonType.WHOLE_SEASON];

/**
 * Whether the adapter's reader for the league reads its regular-season games: asked for a span of
 * them with the vendor answering every request with an empty page, a reader that serves them sends
 * at least one request, and one that does not answers none without asking.
 */
async function readsRegularSeasonGames(league: { code: string; sport: Sport; name: string }): Promise<boolean> {
  const originalFetch = global.fetch;
  let requests = 0;
  global.fetch = () => {
    requests += 1;
    return Promise.resolve(new Response(JSON.stringify({ data: [], meta: {} }), { status: 200, headers: { 'content-type': 'application/json' } }));
  };
  try {
    const adapter = new BalldontlieAdapter({
      now: () => new Date(),
      connection: () => ({ baseUrl: 'https://api.balldontlie.io', requestsPerMinute: 6000 }),
      apiKey: 'test-api-key',
      leagues: [league],
    });
    await adapter.getRegularSeasonGames(league.sport, { startsAt: new Date('2025-10-01T00:00:00Z'), endsAt: new Date('2025-10-08T00:00:00Z') }, { providerLeagueCode: league.code, providerSeasonId: '2025' });
    return requests > 0;
  } finally {
    global.fetch = originalFetch;
  }
}

/**
 * The requests the adapter's slate read sends for the league when asked for `seasonTypes`, every
 * one answered with an empty page: the same requests for the postseason alone as for the regular
 * season too means the read does not narrow by season type.
 */
async function slateRequests(league: { code: string; sport: Sport; name: string }, seasonTypes: ProviderSeasonType[]): Promise<string[]> {
  const originalFetch = global.fetch;
  const requests: string[] = [];
  global.fetch = (input) => {
    requests.push(String(input instanceof Request ? input.url : input));
    return Promise.resolve(new Response(JSON.stringify({ data: [], meta: {} }), { status: 200, headers: { 'content-type': 'application/json' } }));
  };
  try {
    const adapter = new BalldontlieAdapter({
      now: () => new Date(),
      connection: () => ({ baseUrl: 'https://api.balldontlie.io', requestsPerMinute: 6000 }),
      apiKey: 'test-api-key',
      leagues: [league],
    });
    await adapter.getUpcomingEvents(league.sport, undefined, { providerLeagueCode: league.code, providerSeasonId: '2025', seasonTypes, dateWindow: null });
    return requests.sort();
  } finally {
    global.fetch = originalFetch;
  }
}

describe('Reference data: every synced team league has a source for its Season teams', () => {
  it('gives each team league synced to a BALLDONTLIE league a regular-season slate or a reader of its regular-season games, so its Season rows can be written before its playoffs', async () => {
    const prisma = getPrisma();
    const mappings = await prisma.sportLeagueProviderMapping.findMany({
      where: {
        providerLeague: { provider: { code: ProviderCode.BALLDONTLIE }, code: { in: Object.keys(BALLDONTLIE_PATHS) } },
        sportLeague: { participantType: ParticipantType.TEAM, isActive: true },
      },
      orderBy: { sportLeague: { createdAt: 'asc' } },
      select: {
        id: true,
        providerLeague: { select: { code: true, name: true, sport: { select: { sport: true } } } },
        sportLeague: { select: { name: true } },
        slotMappings: { where: { providerSeasonType: { in: REGULAR_SEASON_TYPES } }, select: { id: true }, take: 1 },
      },
    });
    // The seeded league synced to each code: the first made, as other suites' test leagues come later.
    const seeded = new Map<string, (typeof mappings)[number]>();
    for (const mapping of mappings) {
      if (!seeded.has(mapping.providerLeague.code)) seeded.set(mapping.providerLeague.code, mapping);
    }
    expect(seeded.size).toBeGreaterThan(0);

    const unsourced: string[] = [];
    for (const [code, mapping] of seeded) {
      if (!isBalldontlieLeagueCode(code)) continue;
      if (mapping.slotMappings.length > 0) continue;
      const league = { code, sport: mapping.providerLeague.sport.sport, name: mapping.providerLeague.name };
      // poolmaster-allow-query-in-loop: one probe of the adapter per seeded league, no database read
      if (await readsRegularSeasonGames(league)) continue;
      // poolmaster-allow-query-in-loop: one probe of the adapter per seeded league, no database read
      const postseasonOnly = await slateRequests(league, [ProviderSeasonType.POSTSEASON]);
      // poolmaster-allow-query-in-loop: one probe of the adapter per seeded league, no database read
      if (postseasonOnly.length > 0 && JSON.stringify(postseasonOnly) === JSON.stringify(await slateRequests(league, [ProviderSeasonType.REGULAR_SEASON, ProviderSeasonType.POSTSEASON]))) continue;
      unsourced.push(`${mapping.sportLeague.name} (${code})`);
    }
    expect(unsourced).toEqual([]);
  });
});
