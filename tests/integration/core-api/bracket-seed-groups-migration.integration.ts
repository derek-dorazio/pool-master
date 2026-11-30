/**
 * The postseason seed groups migration 034500 seeds (#2182) against real Postgres: each league's
 * groups in order, each linked to the conference or division whose teams it seeds, and the keys
 * that keep a group's division inside its own conference. No mocks.
 */
import { expect } from '@jest/globals';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** The reference rows the baseline migration seeds. */
const LEAGUES = {
  nfl: 'f91f2566-1978-4171-a706-ae417c4d601a',
  nba: '09f45f12-11be-43ac-bfa6-70a53f6e0169',
  nhl: 'c024b44e-bb26-42f7-954f-ecdd01a1991d',
  mlb: 'e4d6bcae-cfca-40f3-b9a9-317fed090296',
  wnba: '15d608a9-d556-4a65-9cd9-1093f1a40b61',
  ncaaf: '37b259d2-b681-4ca5-94d4-894d5e9bcc10',
} as const;

/** Each group of a league as `competition/group conference/division`, in the groups' order. */
async function groupsOf(sportLeagueId: string): Promise<string[]> {
  const groups = await getPrisma().sportLeagueCompetitionSeedGroup.findMany({
    where: { sportLeagueId },
    orderBy: [{ competition: { code: 'asc' } }, { orderIndex: 'asc' }],
    select: { code: true, competition: { select: { code: true } }, conference: { select: { code: true } }, division: { select: { code: true } } },
  });
  return groups.map((group) => `${group.competition.code}/${group.code} ${group.conference?.code ?? '-'}/${group.division?.code ?? '-'}`);
}

describe('postseason seed groups (migration 034500)', () => {
  it('seeds each league\'s postseason groups in order, each linked to the conference or division it seeds', async () => {
    expect(await groupsOf(LEAGUES.nfl)).toEqual(['POSTSEASON/AFC AFC/-', 'POSTSEASON/NFC NFC/-']);
    expect(await groupsOf(LEAGUES.nba)).toEqual(['POSTSEASON/EAST EAST/-', 'POSTSEASON/WEST WEST/-']);
    expect(await groupsOf(LEAGUES.wnba)).toEqual(['POSTSEASON/LEAGUE -/-']);
    expect(await groupsOf(LEAGUES.mlb)).toEqual([
      'POSTSEASON/AL_DIVISION_WINNERS AL/-', 'POSTSEASON/AL_WILD_CARD AL/-',
      'POSTSEASON/NL_DIVISION_WINNERS NL/-', 'POSTSEASON/NL_WILD_CARD NL/-',
    ]);
    expect(await groupsOf(LEAGUES.nhl)).toEqual([
      'POSTSEASON/ATLANTIC EAST/ATLANTIC', 'POSTSEASON/METROPOLITAN EAST/METROPOLITAN', 'POSTSEASON/EAST_WILD_CARD EAST/-',
      'POSTSEASON/CENTRAL WEST/CENTRAL', 'POSTSEASON/PACIFIC WEST/PACIFIC', 'POSTSEASON/WEST_WILD_CARD WEST/-',
    ]);
    expect(await groupsOf(LEAGUES.ncaaf)).toEqual(['CFP/NATIONAL -/-']);
  });

  it('refuses a group that names a division without its conference, or a division of another conference', async () => {
    const prisma = getPrisma();
    const postseason = await prisma.sportLeagueCompetition.findUniqueOrThrow({ where: { sportLeagueId_code: { sportLeagueId: LEAGUES.nhl, code: 'POSTSEASON' } }, select: { id: true } });
    const east = await prisma.sportLeagueConference.findUniqueOrThrow({ where: { sportLeagueId_code: { sportLeagueId: LEAGUES.nhl, code: 'EAST' } }, select: { id: true } });
    const pacific = await prisma.sportLeagueConferenceDivision.findFirstOrThrow({ where: { sportLeagueId: LEAGUES.nhl, code: 'PACIFIC' }, select: { id: true } });
    const base = { sportLeagueId: LEAGUES.nhl, sportLeagueCompetitionId: postseason.id, name: 'Test group', description: 'A group this test makes.', orderIndex: 99 };

    await expect(prisma.$executeRaw`INSERT INTO "sport_league_competition_seed_groups" ("sport_league_id", "sport_league_competition_id", "code", "name", "description", "order_index", "division_id", "updated_at") VALUES (${base.sportLeagueId}::uuid, ${base.sportLeagueCompetitionId}::uuid, 'NO_CONFERENCE', ${base.name}, ${base.description}, ${base.orderIndex}, ${pacific.id}::uuid, now())`)
      .rejects.toThrow(/sport_league_competition_seed_groups_division_in_conference/);
    await expect(prisma.sportLeagueCompetitionSeedGroup.create({ data: { ...base, code: 'WRONG_CONFERENCE', conferenceId: east.id, divisionId: pacific.id } }))
      .rejects.toThrow(/sport_league_competition_seed_groups_division_fkey/);
  });

  it('refuses a second group with a code or an order its competition already has', async () => {
    const prisma = getPrisma();
    const postseason = await prisma.sportLeagueCompetition.findUniqueOrThrow({ where: { sportLeagueId_code: { sportLeagueId: LEAGUES.nfl, code: 'POSTSEASON' } }, select: { id: true } });
    const base = { sportLeagueId: LEAGUES.nfl, sportLeagueCompetitionId: postseason.id, name: 'Test group', description: 'A group this test makes.' };

    await expect(prisma.sportLeagueCompetitionSeedGroup.create({ data: { ...base, code: 'AFC', orderIndex: 99 } })).rejects.toThrow(/Unique constraint/);
    await expect(prisma.sportLeagueCompetitionSeedGroup.create({ data: { ...base, code: 'OTHER', orderIndex: 1 } })).rejects.toThrow(/Unique constraint/);
  });
});
