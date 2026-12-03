/**
 * The league championship (#863): what settlement writes for a contest going final, and how a
 * year and the list of years read back from what was written.
 */
import {
  ChampionshipTile,
  ContestStatus,
  ContestType,
  CupPointsScale,
  CupWeight,
  TeamIconKey,
  type Squad,
} from '@poolmaster/shared/domain';
import { ChampionshipService } from '../../../packages/core-api/src/modules/championship/service';
import { InMemoryChampionship } from '../../support/in-memory-championship';
import { InMemoryCups } from '../../support/in-memory-cups';
import { fakeSquadRepo } from '../../support/repo-fakes';

const LEAGUE = 'league-1';
const NOW = new Date('2026-08-01T12:00:00.000Z');

function squad(id: string, name: string, overrides: Partial<Squad> = {}): Squad {
  return {
    id,
    leagueId: LEAGUE,
    createdBy: 'user-1',
    name,
    iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

const EAGLES = squad('eagles', 'Eagles');
const BIRDIES = squad('birdies', 'Birdies');
const BOGEYS = squad('bogeys', 'Bogeys');

function build(squads: Squad[] = [EAGLES, BIRDIES, BOGEYS]) {
  const cups = new InMemoryCups();
  cups.addLeague(LEAGUE, undefined, 'Derek\'s Pool Cup');
  const finishes = new InMemoryChampionship();
  const service = new ChampionshipService({
    finishes,
    leagues: cups.leagues,
    squads: fakeSquadRepo({ findByLeague: jest.fn().mockResolvedValue(squads) }),
    closedYears: finishes,
  });
  /** Settles a contest with its ranked entries, as settlement hands it over. */
  const settle = async (
    id: string,
    places: Array<[squadId: string, position: number]>,
    settledAt: Date,
    overrides: { cupWeight?: CupWeight; championshipYear?: number; contestType?: ContestType } = {},
  ) => {
    // The contest's settled time is its own (`Contest.settledAt`), set once as it first settles.
    if (!finishes.contestSettledAt.has(id)) finishes.contestSettledAt.set(id, settledAt);
    return service.recordContestFinishes({
      id,
      leagueId: LEAGUE,
      cupWeight: overrides.cupWeight ?? CupWeight.NORMAL,
      championshipYear: overrides.championshipYear ?? settledAt.getUTCFullYear(),
      status: ContestStatus.ACTIVE,
      contestType: overrides.contestType ?? ContestType.TIERED,
    }, places.map(([squadId, position]) => ({ squadId, position })));
  };
  return { cups, finishes, service, settle };
}

describe('ChampionshipService (#863)', () => {
  it('writes each squad once from its best entry, with its place, the tie, the field and its points at settlement', async () => {
    const { finishes, settle } = build();

    const written = await settle('masters', [['eagles', 1], ['birdies', 2], ['bogeys', 2], ['eagles', 4]], new Date('2026-04-13T22:00:00.000Z'), { cupWeight: CupWeight.BONUS });

    expect(written).toBe(3);
    expect(finishes.finishes.map((row) => [row.squadId, row.championshipYear, row.place, row.tiedCount, row.rankedEntryCount, row.weight, row.points])).toEqual([
      ['eagles', 2026, 1, 1, 4, CupWeight.BONUS, 1500],
      ['birdies', 2026, 2, 2, 4, CupWeight.BONUS, 1088],
      ['bogeys', 2026, 2, 2, 4, CupWeight.BONUS, 1088],
    ]);
  });

  it('counts a contest in its Season\'s championship year however late it settles, and keeps the first write when settlement runs twice', async () => {
    const { finishes, settle } = build();

    // An NFL 2025 playoffs contest goes final with the Super Bowl in February 2026: it counts in 2025.
    await settle('playoffs', [['eagles', 1]], new Date('2026-02-09T04:30:00.000Z'), { championshipYear: 2025 });
    const again = await settle('playoffs', [], new Date('2026-02-09T04:30:00.000Z'), { championshipYear: 2025 });

    expect(again).toBe(0);
    expect(finishes.finishes.map((row) => [row.contestId, row.championshipYear])).toEqual([['playoffs', 2025]]);
  });

  it('replaces a re-settled contest\'s finishes with its corrected places, keeps when it first settled, and leaves another contest\'s alone', async () => {
    const { finishes, service, settle } = build();
    const firstSettled = new Date('2026-04-13T22:00:00.000Z');
    await settle('masters', [['eagles', 1], ['birdies', 2]], firstSettled);
    await settle('pga', [['bogeys', 1]], new Date('2026-05-17T22:00:00.000Z'));

    const written = await service.recordContestFinishes(
      { id: 'masters', leagueId: LEAGUE, cupWeight: CupWeight.NORMAL, championshipYear: 2026, status: ContestStatus.COMPLETED, contestType: ContestType.TIERED },
      [{ squadId: 'birdies', position: 1 }, { squadId: 'eagles', position: 2 }],
    );

    expect(written).toBe(2);
    expect(finishes.finishes.map((row) => [row.contestId, row.squadId, row.place, row.settledAt])).toEqual(expect.arrayContaining([
      ['pga', 'bogeys', 1, new Date('2026-05-17T22:00:00.000Z')],
      ['masters', 'birdies', 1, firstSettled],
      ['masters', 'eagles', 2, firstSettled],
    ]));
    expect(finishes.finishes).toHaveLength(3);
  });

  it('writes no finish for a squares contest, which has no finishing order, whether it settles or is re-settled', async () => {
    const { finishes, service, settle } = build();

    expect(await settle('squares', [['eagles', 1], ['birdies', 2]], NOW, { contestType: ContestType.SQUARES })).toBe(0);
    expect(await service.recordContestFinishes(
      { id: 'squares', leagueId: LEAGUE, cupWeight: CupWeight.NORMAL, championshipYear: 2026, status: ContestStatus.COMPLETED, contestType: ContestType.SQUARES },
      [{ squadId: 'eagles', position: 1 }],
    )).toBe(0);
    expect(finishes.finishes).toEqual([]);
  });

  it('writes nothing for a contest nobody placed in', async () => {
    const { finishes, settle } = build();

    expect(await settle('washout', [], NOW)).toBe(0);
    expect(finishes.finishes).toEqual([]);
  });

  it('keeps the points earned at settlement when the league\'s points table changes afterwards', async () => {
    const { cups, service, settle } = build();
    await settle('masters', [['eagles', 1]], new Date('2026-04-13T22:00:00.000Z'));
    cups.addLeague(LEAGUE, { scale: CupPointsScale.TOP_TEN, customPoints: [] });

    const year = await service.getYear(LEAGUE, 2026);

    expect(year.standings[0]).toMatchObject({ squad: EAGLES, points: 1000 });
  });

  it('ranks a year on points, then 1sts, then 2nds, with the finish matrix and medal tiles, leaving out a NOT_COUNTED contest', async () => {
    const { finishes, service, settle } = build();
    finishes.unfinishedContests.set(2026, 3);
    await settle('masters', [['eagles', 1], ['birdies', 2], ['bogeys', 3]], new Date('2026-04-13T22:00:00.000Z'));
    await settle('pga', [['birdies', 1], ['eagles', 2], ['bogeys', 3]], new Date('2026-05-17T22:00:00.000Z'));
    await settle('fun', [['bogeys', 1]], new Date('2026-06-01T22:00:00.000Z'), { cupWeight: CupWeight.NOT_COUNTED });

    const year = await service.getYear(LEAGUE, 2026);

    expect(year).toMatchObject({ year: 2026, cupName: 'Derek\'s Pool Cup', isOver: false, contestsCounted: 2, contestsToGo: 3 });
    expect(year.standings.map((row) => [row.squad.name, row.displayPosition, row.points, row.finishes.slice(0, 3), row.played])).toEqual([
      ['Birdies', 'T1', 1800, [1, 1, 0], 2],
      ['Eagles', 'T1', 1800, [1, 1, 0], 2],
      ['Bogeys', '3', 1300, [0, 0, 2], 2],
    ]);
    expect(year.tiles.find((tile) => tile.tile === ChampionshipTile.MOST_THIRDS)).toMatchObject({ count: 2, squads: [BOGEYS] });
  });

  it('gives each squad its movement since before the latest counted contest, a NOT_COUNTED one later changing nothing, and none until two have counted', async () => {
    const { service, settle } = build();
    await settle('masters', [['eagles', 1], ['birdies', 2], ['bogeys', 3]], new Date('2026-04-13T22:00:00.000Z'));
    const afterOne = await service.getYear(LEAGUE, 2026);
    await settle('pga', [['bogeys', 1], ['birdies', 2], ['eagles', 3]], new Date('2026-05-17T22:00:00.000Z'));
    await settle('fun', [['eagles', 1]], new Date('2026-06-01T22:00:00.000Z'), { cupWeight: CupWeight.NOT_COUNTED });

    const year = await service.getYear(LEAGUE, 2026);

    expect(afterOne.standings.map((row) => row.movement)).toEqual([null, null, null]);
    expect(year.standings.map((row) => [row.squad.name, row.displayPosition, row.movement])).toEqual([
      ['Bogeys', 'T1', 2],
      ['Eagles', 'T1', 0],
      ['Birdies', '3', -1],
    ]);
  });

  it('keeps a year open past New Year until it closes: a 2025 year read with its Super Bowl to go is not over, gives movement and counts its own contests to go, and is over once closed', async () => {
    const { finishes, service, settle } = build();
    finishes.unfinishedContests.set(2025, 1).set(2026, 4);
    await settle('wild-card', [['eagles', 1], ['birdies', 2], ['bogeys', 3]], new Date('2026-01-12T04:00:00.000Z'), { championshipYear: 2025 });
    await settle('divisional', [['bogeys', 1], ['birdies', 2], ['eagles', 3]], new Date('2026-01-19T04:00:00.000Z'), { championshipYear: 2025 });

    const open = await service.getYear(LEAGUE, 2025);
    expect(open).toMatchObject({ year: 2025, isOver: false, contestsCounted: 2, contestsToGo: 1 });
    expect(open.standings.some((row) => row.movement !== null)).toBe(true);
    expect((await service.listYears(LEAGUE)).map((row) => [row.year, row.isOver])).toEqual([[2025, false]]);

    finishes.closedYears.add(2025);
    finishes.unfinishedContests.delete(2025);
    expect(await service.getYear(LEAGUE, 2025)).toMatchObject({ isOver: true, contestsToGo: 0 });
    expect((await service.listYears(LEAGUE)).map((row) => [row.year, row.isOver])).toEqual([[2025, true]]);
  });

  it('gives no movement in a year that is over, its standings final as a crowned cup\'s are', async () => {
    const { finishes, service, settle } = build();
    finishes.closedYears.add(2025);
    await settle('masters', [['eagles', 1], ['birdies', 2]], new Date('2025-04-13T22:00:00.000Z'));
    await settle('pga', [['birdies', 1], ['eagles', 3]], new Date('2025-05-17T22:00:00.000Z'));

    const past = await service.getYear(LEAGUE, 2025);

    expect(past.isOver).toBe(true);
    expect(past.standings.map((row) => row.movement)).toEqual([null, null, null]);
  });

  it('shows every active squad at 0 in a year with nothing counted, an inactive squad only once it placed, and nothing to go in a past year', async () => {
    const retired = squad('retired', 'Albatross', { isActive: false });
    const { finishes, service, settle } = build([EAGLES, retired]);
    finishes.unfinishedContests.set(2026, 3);
    finishes.closedYears.add(2025);
    await settle('masters', [['retired', 1]], new Date('2025-04-13T22:00:00.000Z'));

    const past = await service.getYear(LEAGUE, 2025);
    const empty = await service.getYear(LEAGUE, 2026);

    expect(past).toMatchObject({ isOver: true, contestsToGo: 0 });
    expect(past.standings.map((row) => row.squad.name)).toEqual(['Albatross', 'Eagles']);
    expect(empty.standings.map((row) => [row.squad.name, row.points])).toEqual([['Eagles', 0]]);
  });

  it('lists the years with a counted contest newest first, with their champions or leaders, ties naming each, and skips a year of only NOT_COUNTED contests', async () => {
    const { finishes, service, settle } = build();
    finishes.closedYears.add(2024).add(2025);
    await settle('2024-open', [['bogeys', 1]], new Date('2024-06-01T22:00:00.000Z'), { cupWeight: CupWeight.NOT_COUNTED });
    await settle('2025-masters', [['eagles', 1], ['birdies', 1]], new Date('2025-04-13T22:00:00.000Z'));
    await settle('2026-masters', [['bogeys', 1]], new Date('2026-04-13T22:00:00.000Z'));

    const years = await service.listYears(LEAGUE);

    expect(years.map((row) => [row.year, row.isOver, row.leaders.map((leader) => leader.name)])).toEqual([
      [2026, false, ['Bogeys']],
      [2025, true, ['Birdies', 'Eagles']],
    ]);
  });

  it('reads every year with a counted contest and each year asked for, newest first, each exactly as that year reads alone (#1166)', async () => {
    const { finishes, service, settle } = build();
    finishes.unfinishedContests.set(2026, 2);
    finishes.closedYears.add(2022).add(2023).add(2024).add(2025);
    await settle('2023-open', [['bogeys', 1]], new Date('2023-06-01T22:00:00.000Z'), { cupWeight: CupWeight.NOT_COUNTED });
    await settle('2024-open', [['bogeys', 1]], new Date('2024-06-01T22:00:00.000Z'), { cupWeight: CupWeight.NOT_COUNTED });
    await settle('2025-masters', [['eagles', 1], ['birdies', 2]], new Date('2025-04-13T22:00:00.000Z'));
    await settle('2025-pga', [['birdies', 1], ['eagles', 2]], new Date('2025-05-18T22:00:00.000Z'));
    await settle('2026-masters', [['bogeys', 1], ['eagles', 2]], new Date('2026-04-13T22:00:00.000Z'));
    await settle('2026-pga', [['eagles', 1], ['bogeys', 3]], new Date('2026-05-17T22:00:00.000Z'));

    const years = await service.getAllYears(LEAGUE, [2024, 2022]);

    expect(years.map((year) => [year.year, year.isOver, year.contestsCounted, year.contestsToGo])).toEqual([
      [2026, false, 2, 2],
      [2025, true, 2, 0],
      [2024, true, 0, 0],
      [2022, true, 0, 0],
    ]);
    for (const year of years) {
      expect(year).toEqual(await service.getYear(LEAGUE, year.year));
    }
  });

  it('refuses every year of a league that does not exist with LEAGUE_NOT_FOUND (#1166)', async () => {
    const { service } = build();

    await expect(service.getAllYears('league-2', [2026])).rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
  });

  it('refuses a league that does not exist with LEAGUE_NOT_FOUND', async () => {
    const { service } = build();

    await expect(service.getYear('league-2', 2026)).rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
  });
});
