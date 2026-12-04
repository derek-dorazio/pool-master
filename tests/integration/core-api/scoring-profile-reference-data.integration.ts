/**
 * The seeded scoring profiles (#2027): the five composites as they were scored in code before
 * #1998 removed them (20f9da3^), now rows of weights per stat; each with a description and its
 * display strings; and each team-sport league's pick. Real Postgres, the migrated reference data.
 */
import { expect } from '@jest/globals';
import { enUS, type ProfileDisplayEntry } from '@poolmaster/shared/display-strings';
import { getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

/** "points/perUnits stat", in each profile's order, as the composites were written at 20f9da3^. */
const COMPOSITES_AT_20F9DA3 = {
  REDZONE: ['6/1 PASSING_TOUCHDOWNS', '6/1 RUSHING_TOUCHDOWNS', '6/1 RECEIVING_TOUCHDOWNS', '1/1 RECEPTIONS', '1/10 PASSING_YARDS', '1/10 RUSHING_YARDS', '1/10 RECEIVING_YARDS'],
  TRIPLE_THREAT: ['1/1 POINTS', '1/1 REBOUNDS', '1/1 ASSISTS'],
  POWER_PLAY: ['2/1 GOALS', '1/1 ASSISTS', '1/1 SHOTS_ON_GOAL'],
  BOX_SCORE: ['1/1 TOTAL_BASES', '1/1 RUNS', '1/1 RUNS_BATTED_IN', '1/1 WALKS', '1/1 STOLEN_BASES'],
  HAT_TRICK: ['3/1 GOALS', '2/1 ASSISTS', '1/1 SHOTS_ON_TARGET'],
};

const seededProfiles = () => getPrisma().platformScoringProfile.findMany({
  where: { code: { not: { startsWith: 'TEST_' } } },
  select: { code: true, description: true, weights: { select: { stat: true, points: true, perUnits: true }, orderBy: { orderIndex: 'asc' } } },
  orderBy: { code: 'asc' },
});

describe('the seeded scoring profiles', () => {
  it('are the five composites, each weighing the stats the composite counted before it left code, in its box score order', async () => {
    const profiles = await seededProfiles();

    expect(Object.fromEntries(profiles.map((profile) => [
      profile.code,
      profile.weights.map((weight) => `${String(weight.points)}/${String(weight.perUnits)} ${weight.stat}`),
    ]))).toEqual(COMPOSITES_AT_20F9DA3);
  });

  it('give every profile a description, and every code its name, line and (?) text in the display strings', async () => {
    const profiles = await seededProfiles();
    const entries = new Map<string, ProfileDisplayEntry>(Object.entries(enUS.scoringProfile));
    const missing = profiles.filter(({ code, description }) => {
      const entry = entries.get(code) ?? null;
      return description.trim() === '' || entry === null || !entry.name.trim() || !entry.description.trim() || !entry.help?.trim();
    }).map(({ code }) => code);

    expect(profiles).toHaveLength(5);
    expect(missing).toEqual([]);
  });

  it('give each league that takes players (one with playing positions) its stats\' composite, and every other league none', async () => {
    const leagues = await getPrisma().sportLeague.findMany({
      where: { NOT: { urlSegment: { startsWith: 'test-' } } },
      select: { name: true, _count: { select: { positions: true } }, platformScoringProfile: { select: { code: true } } },
    });
    const withPlayers = leagues.filter((league) => league._count.positions > 0);

    expect(withPlayers.map((league) => [league.name, league.platformScoringProfile?.code]).sort(([a], [b]) => String(a).localeCompare(String(b)))).toEqual([
      ['FIFA World Cup', 'HAT_TRICK'],
      ['MLB', 'BOX_SCORE'],
      ['MLS', 'HAT_TRICK'],
      ['NBA', 'TRIPLE_THREAT'],
      ['NCAA Men\'s Basketball', 'TRIPLE_THREAT'],
      ['NCAA Men\'s Football', 'REDZONE'],
      ['NCAA Women\'s Basketball', 'TRIPLE_THREAT'],
      ['NFL', 'REDZONE'],
      ['NHL', 'POWER_PLAY'],
      ['UEFA Champions League', 'HAT_TRICK'],
      ['WNBA', 'TRIPLE_THREAT'],
    ]);
    expect(leagues.filter((league) => league._count.positions === 0 && league.platformScoringProfile !== null)).toEqual([]);
  });
});
