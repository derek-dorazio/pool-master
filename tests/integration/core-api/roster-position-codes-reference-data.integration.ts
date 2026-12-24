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

  it('has a row for every position code MLS\'s recorded team roster sends, so its roster sync opens no unmapped-position warning (#3878)', async () => {
    const { response } = z.object({ response: z.object({ data: z.array(z.object({ position_abbreviation: z.string().nullable() })) }) })
      .parse(JSON.parse(readFileSync(resolve(BALLDONTLIE_FIXTURE_DIR, 'mls/recorded-rosters-2025.json'), 'utf8')));
    const sent = new Set(response.data.flatMap((entry) => (entry.position_abbreviation === null ? [] : [entry.position_abbreviation])));
    const seeded = new Set((await getPrisma().sportLeaguePositionProviderMapping.findMany({
      where: { sportLeagueProviderMapping: { providerLeague: { provider: { code: ProviderCode.BALLDONTLIE }, code: 'mls' } } },
      select: { providerCode: true },
    })).map((row) => row.providerCode));

    expect([...sent].sort()).toEqual(['D', 'F', 'G', 'M']);
    expect([...sent].filter((code) => !seeded.has(code))).toEqual([]);
  });

  it('has a row for every position code the NFL players endpoint sends past its recorded page, so an NFL roster sync opens no unmapped-position warning (#3721)', async () => {
    // Read from BALLDONTLIE's /nfl/v1/players for the 14 teams of the 2025 playoffs, 6,556 players,
    // on 2026-12-23. WLB and LCB (one player each, named only by their code) are left out: the
    // feed does not say what they mean.
    const sent = ['LB', 'WR', 'CB', 'RB', 'DT', 'TE', 'DE', 'OT', 'S', 'G', 'C', 'DB', 'QB', '-', 'OG', 'FB', 'P', 'PK', 'LS', 'UNK', 'OL', 'SS', 'DL', 'FS', 'NT', 'ATH'];
    const mapped = await getPrisma().sportLeaguePositionProviderMapping.findMany({
      where: { sportLeagueProviderMapping: { providerLeague: { provider: { code: ProviderCode.BALLDONTLIE }, code: 'nfl' } } },
      select: { providerCode: true },
    });
    const seeded = new Set(mapped.map((row) => row.providerCode));
    expect(sent.filter((code) => !seeded.has(code))).toEqual([]);
  });

  // Read from each league's BALLDONTLIE players endpoint, its first 800 players, on 2026-12-23. The
  // women's college "PG" (one player, named only by its code) is left out: the feed does not say
  // what it means.
  it.each([
    ['ncaab', ['Center', 'F', 'Forward', 'Forward/Center', 'G', 'Guard', 'Guard/Forward', 'Not Available']],
    ['ncaaw', ['C', 'F', 'G']],
    ['ncaaf', ['-', 'CB', 'DB', 'DL', 'FB', 'LB', 'P', 'PK', 'QB', 'RB', 'S', 'TE', 'WR']],
    ['nba', ['C', 'C-F', 'F', 'F-C', 'F-G', 'G', 'G-F']],
    ['wnba', ['C', 'F', 'G', 'NA']],
    ['mlb', ['1B', '2B', '3B', 'C', 'CF', 'Catcher', 'Center Fielder', 'DH', 'First Baseman', 'LF', 'Left Fielder', 'OF', 'Outfielder', 'RF', 'RP', 'Relief Pitcher', 'Right Fielder', 'SP', 'SS', 'Second Baseman', 'Shortstop', 'Starting Pitcher', 'Third Baseman']],
    ['nhl', ['C', 'D', 'G', 'L', 'R']],
  ])('has a row for every position code the %s players endpoint sends past its recorded page, so its roster sync opens no unmapped-position warning (#3740)', async (league, sent) => {
    const mapped = await getPrisma().sportLeaguePositionProviderMapping.findMany({
      where: { sportLeagueProviderMapping: { providerLeague: { provider: { code: ProviderCode.BALLDONTLIE }, code: league } } },
      select: { providerCode: true },
    });
    const seeded = new Set(mapped.map((row) => row.providerCode));
    expect(sent.filter((code) => !seeded.has(code))).toEqual([]);
  });
});
