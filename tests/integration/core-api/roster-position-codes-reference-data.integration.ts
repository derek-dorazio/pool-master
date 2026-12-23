/**
 * The reference data's position provider codes against what the live feed sends (#2930, #3602).
 * Every code a feed sends has a row: one naming a position of the league, pickable or not, or the
 * feed's own spelling of no position. A code with no row is unknown, and a live roster sync warns
 * (POSITION_UNMAPPED). Each league with a recorded players response (#2797) starts at zero: every
 * code its recording sends has a row. Which leagues are checked is which responses are recorded;
 * each is one page of players, so a spelling past it shows only on a live sync.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { ProviderCode } from '@poolmaster/shared/domain';
import { BALLDONTLIE_RECORDINGS } from '../../../packages/core-api/scripts/balldontlie-recordings';
import { BALLDONTLIE_FIXTURE_DIR } from '../../support/balldontlie-vendor-spec';
import { getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';


/** Each recorded players response: its provider league code and the position codes its players carry. */
function recordedPositionCodes(): Array<{ league: string; sent: Set<string> }> {
  return BALLDONTLIE_RECORDINGS.filter((recording) => recording.file.endsWith('/recorded-players.json') && recording.codes.length === 1).map((recording) => {
    const field = recording.codes[0] ?? '';
    const { response } = z.object({ response: z.object({ data: z.array(z.record(z.string(), z.unknown())) }) })
      .parse(JSON.parse(readFileSync(resolve(BALLDONTLIE_FIXTURE_DIR, recording.file), 'utf8')));
    const sent = new Set(response.data.flatMap((player) => (typeof player[field] === 'string' ? [player[field]] : [])));
    return { league: recording.file.split('/')[0] ?? '', sent };
  });
}

beforeAll(async () => {
  await setupIntegrationTests();
});

afterAll(async () => {
  await teardownIntegrationTests();
});

describe('Reference data position provider codes', () => {
  it('has a row for every position code a recorded players response sends, so a live roster sync of these leagues starts with no unmapped-position warning', async () => {
    const recorded = recordedPositionCodes();
    expect(recorded.map((each) => each.league).sort()).toEqual(['mlb', 'nba', 'ncaab', 'ncaaf', 'ncaaw', 'nfl', 'nhl', 'wnba']);
    const mapped = await getPrisma().sportLeaguePositionProviderMapping.findMany({
      where: { sportLeagueProviderMapping: { providerLeague: { provider: { code: ProviderCode.BALLDONTLIE }, code: { in: recorded.map((each) => each.league) } } } },
      select: { providerCode: true, sportLeagueProviderMapping: { select: { providerLeague: { select: { code: true } } } } },
    });

    const unmapped = Object.fromEntries(recorded.map(({ league, sent }) => {
      const seeded = new Set(mapped.filter((row) => row.sportLeagueProviderMapping.providerLeague.code === league).map((row) => row.providerCode));
      return [league, [...sent].filter((code) => !seeded.has(code)).sort()];
    }));

    expect(unmapped).toEqual(Object.fromEntries(recorded.map(({ league }) => [league, []])));
  });
});
