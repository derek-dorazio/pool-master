/**
 * A sport league's positions and the play every league states (#2001), against real Postgres:
 * what the migration seeds, what the tables refuse, and the League page's read of them over HTTP.
 * No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ProviderCode, Sport, PositionProviderCodeMeaning } from '@poolmaster/shared/domain';
import { SportLeaguePositionListResponseSchema } from '@poolmaster/shared/dto';
import { cleanupTestData, createTestUser, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo } from '../../support/league-sync';
import { sportPlay } from '../../support/sport-play';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** The NFL sport league the baseline migration seeds, by its id. */
const NFL_SPORT_LEAGUE_ID = 'f91f2566-1978-4171-a706-ae417c4d601a';

async function sportId(sport: Sport): Promise<string> {
  return (await getPrisma().sport.findUniqueOrThrow({ where: { sport }, select: { id: true } })).id;
}

/** A golf league of the test's own, mapped to BALLDONTLIE's PGA TOUR; returns it with its mapping id. */
async function mappedGolfLeague(name: string) {
  const prisma = getPrisma();
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), sportId: await sportId(Sport.GOLF), name: `${name} ${randomUUID().slice(0, 8)}` },
  });
  const mappingId = await syncLeagueTo(prisma, league.id, 'pga');
  return { league, mappingId };
}

async function get(url: string) {
  const rootAdmin = await createTestUser({ isRootAdmin: true });
  return getApp().inject({ method: 'GET', url, headers: rootAdmin.headers });
}

describe('the migration that makes play a league fact', () => {
  it('gives every seeded sport league its sport\'s participant type and scoring family: teams head to head, golf stroke play, racing by finish position', async () => {
    const leagues = await getPrisma().sportLeague.findMany({ select: { participantType: true, scoringFamily: true, sport: { select: { sport: true } } } });

    expect(leagues.length).toBeGreaterThan(0);
    for (const league of leagues) {
      expect({ sport: league.sport.sport, participantType: league.participantType, scoringFamily: league.scoringFamily })
        .toEqual({ sport: league.sport.sport, ...sportPlay(league.sport.sport) });
    }
  });

  it('seeds the NFL\'s positions in display order, only QB, RB, WR and TE field-eligible, each with its BALLDONTLIE code on the NFL\'s mapping, K also as PK (#3721)', async () => {
    const positions = await getPrisma().sportLeaguePosition.findMany({
      where: { sportLeagueId: NFL_SPORT_LEAGUE_ID },
      orderBy: { displayOrder: 'asc' },
      select: { code: true, isFieldEligible: true, providerCodes: { select: { providerCode: true, sportLeagueProviderMapping: { select: { providerLeague: { select: { code: true } } } } } } },
    });

    expect(positions.map((position) => [position.code, position.isFieldEligible])).toEqual([
      ['QB', true], ['RB', true], ['WR', true], ['TE', true], ['FB', false], ['K', false], ['P', false], ['LB', false],
      ...['CB', 'DT', 'DE', 'OT', 'S', 'G', 'C', 'DB', 'OG', 'LS', 'OL', 'SS', 'DL', 'FS', 'NT', 'ATH'].map((code) => [code, false]),
    ]);
    for (const position of positions) {
      const codes = position.code === 'K' ? ['K', 'PK'] : [position.code];
      expect(position.providerCodes.map((code) => [code.providerCode, code.sportLeagueProviderMapping.providerLeague.code]).sort((left, right) => left[0].localeCompare(right[0]))).toEqual(codes.map((code) => [code, 'nfl']));
    }
  });
});

describe('the Clutch Card positions migration (#2030, 26.4)', () => {
  it('gives every field-eligible position of every league a baseline rating above zero, so a short history never rates a pickable player at nothing', async () => {
    const pickable = await getPrisma().sportLeaguePosition.findMany({
      where: { isFieldEligible: true },
      select: { code: true, baselineRating: true, sportLeague: { select: { urlSegment: true } } },
    });

    expect(pickable.length).toBeGreaterThan(0);
    expect(pickable.filter((position) => position.baselineRating <= 0).map((position) => `${position.sportLeague.urlSegment}:${position.code}`)).toEqual([]);
  });

  it.each([
    ['nba', [['G', true, 23], ['F', true, 22], ['C', true, 25]]],
    ['nhl', [['C', true, 4], ['LW', true, 4], ['RW', true, 4], ['D', true, 2], ['G', false, 0]]],
    ['mlb', [['C', true, 2], ['1B', true, 3], ['2B', true, 3], ['3B', true, 3], ['SS', true, 3], ['OF', true, 3], ['DH', true, 3], ['SP', false, 0], ['RP', false, 0]]],
    ['world-cup', [['F', true, 2], ['M', true, 1], ['D', true, 1], ['GK', false, 0]]],
  ] as const)('seeds %s\'s positions in display order with the approved baselines, the ones its composite cannot score not pickable', async (urlSegment, expected) => {
    const positions = await getPrisma().sportLeaguePosition.findMany({
      where: { sportLeague: { urlSegment } },
      orderBy: { displayOrder: 'asc' },
      select: { code: true, isFieldEligible: true, baselineRating: true },
    });

    expect(positions.map((position) => [position.code, position.isFieldEligible, position.baselineRating])).toEqual(expected);
  });

  it('maps each combined BALLDONTLIE basketball code to its first position, and the NHL\'s one-letter wing codes to LW and RW', async () => {
    const codes = await getPrisma().sportLeaguePositionProviderMapping.findMany({
      where: { position: { sportLeague: { urlSegment: { in: ['nba', 'nhl'] } } } },
      select: { providerCode: true, position: { select: { code: true, sportLeague: { select: { urlSegment: true } } } } },
    });
    const positionOf = new Map(codes.map((code) => [`${code.position?.sportLeague.urlSegment}:${code.providerCode}`, code.position?.code]));

    expect(['nba:G-F', 'nba:F-G', 'nba:F-C', 'nba:C-F', 'nhl:L', 'nhl:R'].map((key) => positionOf.get(key))).toEqual(['G', 'F', 'F', 'C', 'LW', 'RW']);
  });

  it('takes a position code that starts with a digit, as baseball\'s 1B does, and still refuses lower case', async () => {
    const { league } = await mappedGolfLeague('Position Digit Tour');
    const prisma = getPrisma();

    await expect(prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: '1B', displayOrder: 1, isFieldEligible: true } })).resolves.toMatchObject({ code: '1B' });
    await expect(prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: '2b', displayOrder: 2, isFieldEligible: true } }))
      .rejects.toThrow(/sport_league_positions_code_check/);
  });
});

describe('what the position tables refuse', () => {
  it('refuses a position code that is not capital letters, digits and underscores', async () => {
    const { league } = await mappedGolfLeague('Position Code Tour');

    await expect(getPrisma().sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'qb', displayOrder: 1, isFieldEligible: true } }))
      .rejects.toThrow(/sport_league_positions_code_check/);
  });

  it('refuses a second position with the same code in one league, and takes it in another', async () => {
    const prisma = getPrisma();
    const first = await mappedGolfLeague('Position Twice Tour');
    const second = await mappedGolfLeague('Position Elsewhere Tour');
    await prisma.sportLeaguePosition.create({ data: { sportLeagueId: first.league.id, code: 'GOLFER', displayOrder: 1, isFieldEligible: true } });

    await expect(prisma.sportLeaguePosition.create({ data: { sportLeagueId: first.league.id, code: 'GOLFER', displayOrder: 2, isFieldEligible: true } }))
      .rejects.toThrow(/Unique constraint/);
    await expect(prisma.sportLeaguePosition.create({ data: { sportLeagueId: second.league.id, code: 'GOLFER', displayOrder: 1, isFieldEligible: true } }))
      .resolves.toMatchObject({ code: 'GOLFER' });
  });

  it('refuses a provider code that ties one league\'s position to another league\'s provider mapping', async () => {
    const prisma = getPrisma();
    const own = await mappedGolfLeague('Position Own Tour');
    const other = await mappedGolfLeague('Position Other Tour');
    const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: own.league.id, code: 'GOLFER', displayOrder: 1, isFieldEligible: true } });

    await expect(prisma.sportLeaguePositionProviderMapping.create({
      data: { sportLeagueId: own.league.id, meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: position.id, sportLeagueProviderMappingId: other.mappingId, providerCode: 'G' },
    })).rejects.toThrow(/sport_league_position_provider_mappings_provider_mapping_fkey/);
  });

  it('refuses one provider code naming two positions on one mapping, and lets two codes name one position', async () => {
    const prisma = getPrisma();
    const { league, mappingId } = await mappedGolfLeague('Position Codes Tour');
    const golfer = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'GOLFER', displayOrder: 1, isFieldEligible: true } });
    const caddie = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'CADDIE', displayOrder: 2, isFieldEligible: false } });
    const code = (sportLeaguePositionId: string, providerCode: string) => prisma.sportLeaguePositionProviderMapping.create({
      data: { sportLeagueId: league.id, meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId, sportLeagueProviderMappingId: mappingId, providerCode },
    });
    await code(golfer.id, 'G');
    await code(golfer.id, 'PRO');

    await expect(code(caddie.id, 'G')).rejects.toThrow(/Unique constraint/);
  });
});

describe('GET /api/v1/sport-leagues/{sportLeagueId}/positions', () => {
  it('lists the NFL\'s positions by display order, each with its field eligibility and BALLDONTLIE\'s NFL code', async () => {
    const response = await get(`/api/v1/sport-leagues/${NFL_SPORT_LEAGUE_ID}/positions`);

    expect(response.statusCode).toBe(200);
    const { positions } = SportLeaguePositionListResponseSchema.parse(response.json());
    expect(positions.map((position) => position.code)).toEqual(['QB', 'RB', 'WR', 'TE', 'FB', 'K', 'P', 'LB', 'CB', 'DT', 'DE', 'OT', 'S', 'G', 'C', 'DB', 'OG', 'LS', 'OL', 'SS', 'DL', 'FS', 'NT', 'ATH']);
    expect(positions[0]).toEqual({
      id: expect.any(String),
      code: 'QB',
      displayOrder: 1,
      isFieldEligible: true,
      providerCodes: [{ providerCode: 'QB', provider: ProviderCode.BALLDONTLIE, providerLeagueCode: 'nfl', providerLeagueName: expect.any(String) }],
    });
  });

  it('answers an empty list for a league with no positions', async () => {
    const { league } = await mappedGolfLeague('Positionless Tour');

    const response = await get(`/api/v1/sport-leagues/${league.id}/positions`);

    expect(response.statusCode).toBe(200);
    expect(SportLeaguePositionListResponseSchema.parse(response.json()).positions).toEqual([]);
  });

  it('answers a signed-in member who is not a root admin with 403, and 404 for a sport league that does not exist', async () => {
    const member = await createTestUser();

    const refused = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${NFL_SPORT_LEAGUE_ID}/positions`, headers: member.headers });
    const missing = await get(`/api/v1/sport-leagues/${randomUUID()}/positions`);

    expect(refused.statusCode).toBe(403);
    expect(missing.statusCode).toBe(404);
  });
});
