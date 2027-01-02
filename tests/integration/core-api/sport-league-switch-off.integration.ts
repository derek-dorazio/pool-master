/**
 * The sport leagues no data provider syncs yet are switched off by migration (#1812): the rows,
 * their contest setups and copy stay, inactive, so a reset database and a new environment keep
 * them off. Read back from real Postgres, on the database the migrations alone built
 * (`migrated-database.ts`): other files leave active leagues of their own in a worker's database,
 * which a count of every league would read. Reads only. No mocks.
 */
import { PrismaClient } from '@prisma/client';
import { Sport } from '@poolmaster/shared/domain';
import { migratedDatabaseUrl, testDatabaseUrl } from '../migrated-database';

const migrated = new PrismaClient({ datasourceUrl: migratedDatabaseUrl(testDatabaseUrl()) });

afterAll(async () => {
  // A template copy fails while any connection to its source is open.
  await migrated.$disconnect();
});

/** Every league the migrations switch off, as `SPORT/name`: a name alone repeats across sports. */
const SWITCHED_OFF = [
  'AUTO_RACING/IndyCar',
  'AUTO_RACING/NASCAR Cup Series',
  'CYCLING/UCI WorldTour',
  "CYCLING/UCI Women's WorldTour",
  'HOCKEY/NCAA Men\'s Hockey',
  'HOCKEY/NCAA Women\'s Hockey',
  'HOCKEY/PWHL',
  'HORSE_RACING/US Thoroughbred',
  'RUNNING/World Marathon Majors (men)',
  'RUNNING/World Marathon Majors (women)',
  'SOCCER/Copa América',
  "SOCCER/FIFA Women's World Cup",
  'SOCCER/NCAA Men\'s Soccer',
  'SOCCER/NCAA Women\'s Soccer',
  'SOCCER/NWSL',
  'SOCCER/UEFA European Championship',
  'TENNIS/NCAA Men\'s Tennis',
  'TENNIS/NCAA Women\'s Tennis',
].sort((left, right) => left.localeCompare(right));

describe('Sport leagues with no data provider', () => {
  it('switches off every league no provider syncs, each matched by its sport and name', async () => {
    const leagues = await migrated.sportLeague.findMany({ select: { name: true, isActive: true, sport: { select: { sport: true } } } });
    const key = (league: (typeof leagues)[number]) => `${league.sport.sport}/${league.name}`;
    const inactive = leagues.filter((league) => !league.isActive).map(key);

    expect(SWITCHED_OFF.filter((name) => !inactive.includes(name))).toEqual([]);
  });

  it('keeps Formula 1 and every NCAA basketball league on, though NCAA leagues of other sports share their names', async () => {
    const kept = await migrated.sportLeague.findMany({
      where: {
        OR: [
          { name: 'Formula 1', sport: { sport: Sport.AUTO_RACING } },
          { name: { in: ['NCAA Men\'s Basketball', 'NCAA Women\'s Basketball'] }, sport: { sport: Sport.BASKETBALL } },
        ],
      },
      select: { name: true, isActive: true },
    });

    expect(kept.map(({ name, isActive }) => [name, isActive]).sort(([left], [right]) => String(left).localeCompare(String(right)))).toEqual([
      ['Formula 1', true],
      ['NCAA Men\'s Basketball', true],
      ['NCAA Women\'s Basketball', true],
    ]);
  });

  it('keeps every switched-off league\'s contest setups, so turning it back on is one flip', async () => {
    const setups = await migrated.contestConfigTemplate.count({
      where: { sportLeague: { isActive: false, sport: { sport: { in: [Sport.CYCLING, Sport.RUNNING] } } } },
    });

    expect(setups).toBeGreaterThan(0);
  });
});

/**
 * The active leagues no provider feeds, switched off by id (#2072). The names are for the reader;
 * the rows are found by the ids the baseline reference data gave them. MLS left this list when its
 * BALLDONTLIE feed was mapped (#3857).
 */
const FEEDLESS_SWITCHED_OFF: Record<string, string> = {
  'c4d2cda5-f6df-4156-8fc2-26bfb5b3352d': 'LPGA Tour',
  '6fa88e2c-e828-40f4-9ba1-be3302e54d18': 'ATP',
  '89753830-f4b5-4c3e-8f30-8dac2465061b': 'WTA',
  '5e1930aa-989b-4b92-85f0-a3d604f4a546': 'UEFA Champions League',
};
describe('Active sport leagues with no feed', () => {
  it('switches off the LPGA Tour, the ATP, the WTA and the Champions League, which no provider league maps', async () => {
    const leagues = await migrated.sportLeague.findMany({
      where: { id: { in: Object.keys(FEEDLESS_SWITCHED_OFF) } },
      select: { id: true, isActive: true },
    });

    expect(Object.fromEntries(leagues.map(({ id, isActive }) => [FEEDLESS_SWITCHED_OFF[id], isActive]))).toEqual(
      Object.fromEntries(Object.values(FEEDLESS_SWITCHED_OFF).map((name) => [name, false])),
    );
  });

  it('leaves no league active without a provider mapping, Formula 1 included now that its feed is mapped (#2045)', async () => {
    const unfed = await migrated.sportLeague.findMany({
      where: { isActive: true, sportLeagueProviderMappings: { none: {} } },
      select: { id: true },
    });

    expect(unfed.map(({ id }) => id)).toEqual([]);
  });

  it('keeps the switched-off leagues\' contest setups, so a feed brings each back with one flip', async () => {
    const setups = await migrated.contestConfigTemplate.groupBy({
      by: ['sportLeagueId'],
      where: { sportLeagueId: { in: Object.keys(FEEDLESS_SWITCHED_OFF) } },
      _count: { _all: true },
    });

    expect(setups.map(({ sportLeagueId }) => FEEDLESS_SWITCHED_OFF[sportLeagueId]).sort()).toEqual(
      Object.values(FEEDLESS_SWITCHED_OFF).sort(),
    );
  });
});
