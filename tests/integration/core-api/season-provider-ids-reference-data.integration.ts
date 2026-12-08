/**
 * The reference data's Season provider ids against the vendor's published documents: a Season
 * mapped to a provider season id the vendor's games endpoint does not take is one every events sync
 * asks the vendor for and fails on, its other Seasons with it (#2768). Right source or none: a
 * Season the feed has no edition for yet holds no provider id until it does.
 */
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { BALLDONTLIE_PATHS } from '../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';
import { BALLDONTLIE_FIXTURE_DIR, loadVendorSpec } from '../../support/balldontlie-vendor-spec';
import { getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

/** How a vendor games endpoint takes the season it is asked for. */
const SEASON_PARAMETERS: ReadonlySet<string> = new Set(['season', 'seasons[]']);

/** The vendored documents, by the file name `loadVendorSpec` reads them under. */
const DOCUMENTS = readdirSync(resolve(BALLDONTLIE_FIXTURE_DIR, 'openapi')).filter((file) => file.endsWith('.yml')).map((file) => file.slice(0, -'.yml'.length));

/**
 * The season values a league's games endpoint lists in its document, by provider league code; a
 * league whose endpoint takes any season (no list of values) is left out.
 */
function listedSeasons(): Map<string, ReadonlySet<string>> {
  const listed = new Map<string, ReadonlySet<string>>();
  for (const [code, paths] of Object.entries(BALLDONTLIE_PATHS)) {
    const gamesPath = 'games' in paths ? paths.games : null;
    if (gamesPath === null) continue;
    const document = DOCUMENTS.find((name) => loadVendorSpec(name).paths.includes(gamesPath));
    if (document === undefined) throw new Error(`No vendored document serves ${code}'s games (${gamesPath})`);
    for (const parameter of loadVendorSpec(document).queryParameters(gamesPath).filter((each) => SEASON_PARAMETERS.has(each.name))) {
      const items = parameter.schema['items'];
      const values = parameter.schema['enum'] ?? (typeof items === 'object' && items !== null && !Array.isArray(items) ? items['enum'] : undefined);
      if (Array.isArray(values)) listed.set(code, new Set(values.map(String)));
    }
  }
  return listed;
}

beforeAll(async () => {
  await setupIntegrationTests();
});
afterAll(async () => {
  await teardownIntegrationTests();
});

describe('Reference data Season provider ids', () => {
  it('maps a Season only to a season the vendor\'s games endpoint lists, where its document lists them, so no events sync asks for an edition the feed does not serve', async () => {
    const listed = listedSeasons();
    expect(listed.size).toBeGreaterThan(0);
    const mappings = await getPrisma().sportLeagueSeasonProviderMapping.findMany({
      select: { providerSeasonId: true, season: { select: { name: true } }, sportLeagueProviderMapping: { select: { providerLeague: { select: { code: true } } } } },
    });
    const unlisted = mappings.filter((mapping) => {
      const seasons = listed.get(mapping.sportLeagueProviderMapping.providerLeague.code);
      return seasons !== undefined && !seasons.has(mapping.providerSeasonId);
    }).map((mapping) => `${mapping.sportLeagueProviderMapping.providerLeague.code} ${mapping.season.name} → ${mapping.providerSeasonId}`);
    expect(unlisted).toEqual([]);
  });
});
