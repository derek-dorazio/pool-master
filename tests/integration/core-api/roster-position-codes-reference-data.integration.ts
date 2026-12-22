/**
 * The reference data's position provider codes against what the live feed sends (#2930). A roster
 * keeps a player only at a position its league maps from the feed's own code, "exactly as its feed
 * sends it", so a seeded code the feed never sends leaves the league's players off its roster
 * without a word. Each league with a recorded players response (#2797) is held to it: every code
 * the feed sends maps, apart from the few, listed here with why, that name no position the league
 * has. Which leagues are checked is which responses are recorded.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { ProviderCode } from '@poolmaster/shared/domain';
import { BALLDONTLIE_RECORDINGS } from '../../../packages/core-api/scripts/balldontlie-recordings';
import { BALLDONTLIE_FIXTURE_DIR } from '../../support/balldontlie-vendor-spec';
import { getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

/** Codes the recorded feed sends that name no position of the league: a defender or an unknown. */
const NO_POSITION_OF_THE_LEAGUE: Readonly<Record<string, readonly string[]>> = {
  ncaab: ['Not Available'],
  ncaaf: ['-', 'CB'],
};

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
  it('maps every position code a recorded players response sends, apart from those naming no position of the league, so no player is left off a roster for a spelling', async () => {
    const recorded = recordedPositionCodes();
    expect(recorded.map((each) => each.league).sort()).toEqual(['ncaab', 'ncaaf', 'ncaaw']);
    const mapped = await getPrisma().sportLeaguePositionProviderMapping.findMany({
      where: { sportLeagueProviderMapping: { providerLeague: { provider: { code: ProviderCode.BALLDONTLIE }, code: { in: recorded.map((each) => each.league) } } } },
      select: { providerCode: true, sportLeagueProviderMapping: { select: { providerLeague: { select: { code: true } } } } },
    });

    const unmapped = Object.fromEntries(recorded.map(({ league, sent }) => {
      const seeded = new Set(mapped.filter((row) => row.sportLeagueProviderMapping.providerLeague.code === league).map((row) => row.providerCode));
      return [league, [...sent].filter((code) => !seeded.has(code)).sort()];
    }));

    expect(unmapped).toEqual({ ncaab: NO_POSITION_OF_THE_LEAGUE['ncaab'], ncaaf: NO_POSITION_OF_THE_LEAGUE['ncaaf'], ncaaw: [] });
  });
});
