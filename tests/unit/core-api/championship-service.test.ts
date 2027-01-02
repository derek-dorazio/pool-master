/**
 * The league championship (#863): what settlement writes for a contest going final, and how a
 * year and the list of years read back from what was written.
 */
import {
  ChampionshipTile,
  ContestStatus,
  ContestType,
  PodiumPlace,
  TeamIconKey,
  type ChampionshipYearProfiles,
  type Squad,
  SquadStatus,
} from '@poolmaster/shared/domain';
import { buildChampionshipService } from '../../../packages/core-api/src/composition/services';
import { squadChampionshipYearOf } from '../../../packages/core-api/src/modules/championship/championship-views';
import { OpenChampionshipReader } from '../../../packages/core-api/src/modules/championship/open-championship-reader';
import { InMemoryClosedYears, closeInMemoryYear } from '../../support/in-memory-closed-years';
import { InMemoryChampionship } from '../../support/in-memory-championship';
import { InMemoryCups } from '../../support/in-memory-cups';
import { fakeSquadRepo } from '../../support/repo-fakes';
import { ALL_CONTESTS_PROFILE, CUP_CONTESTS_PROFILE, FIELD_BEATEN_PROFILE, InMemoryChampionshipProfiles, STANDARD_PROFILE, TOP_TEN_PROFILE, customProfile } from '../../support/points-profiles';
import { typeDefinitionOf, withTypeDefinition } from '../../support/contest-type-definitions';

const LEAGUE = 'league-1';
const NOW = new Date('2026-08-01T12:00:00.000Z');

function squad(id: string, name: string, overrides: Partial<Squad> = {}): Squad {
  return {
    id,
    leagueId: LEAGUE,
    createdBy: 'user-1',
    name,
    iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
    status: SquadStatus.ACTIVE,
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
  const closedYears = new InMemoryClosedYears();
  const service = buildChampionshipService({
    contestFinishes: finishes,
    finalContests: finishes.contests,
    contestYears: finishes.contestYears,
    cupContests: finishes.cupContests,
    leagues: cups.leagues,
    squads: fakeSquadRepo({ findAllOfLeague: jest.fn().mockResolvedValue(squads) }),
    closedYears,
    pointsProfiles: cups.pointsProfiles,
    championshipProfiles: new InMemoryChampionshipProfiles(),
  }, {});
  /** Settles a contest with its ranked entries, as settlement hands it over. */
  const settle = async (
    id: string,
    places: Array<[squadId: string, position: number]>,
    settledAt: Date,
    overrides: { championshipYear?: number; contestType?: ContestType } = {},
  ) => {
    // The contest's settled time is its own (`Contest.settledAt`), set once as it first settles.
    if (!finishes.contestSettledAt.has(id)) finishes.contestSettledAt.set(id, settledAt);
    return service.recordContestFinishes({
      id,
      leagueId: LEAGUE,
      championshipYear: overrides.championshipYear ?? settledAt.getUTCFullYear(),
      status: ContestStatus.ACTIVE,
      typeDefinition: typeDefinitionOf(overrides.contestType ?? ContestType.TIERED),
    }, places.map(([squadId, position]) => ({ squadId, position })));
  };
  /** Closes the league's year as its finishes stand, as the year-end job does. */
  const close = (championshipYear: number, profiles?: ChampionshipYearProfiles) => closeInMemoryYear(closedYears, finishes, { leagueId: LEAGUE, championshipYear }, { squads, cupName: 'Derek\'s Pool Cup', profiles });
  /** The All years list as the history summary puts it together: the closed years, then the open ones on one read of them. */
  const listYears = async () => {
    const closed = await service.listClosedYears(LEAGUE, squads);
    const openYears = await service.loadOpenYears(LEAGUE, closed.closedYears, squads);
    return [...service.listOpenYears(openYears), ...closed.years].sort((left, right) => right.year - left.year);
  };
  /** A squad's year as its page reads it: from its saved row, or an open year's standings. */
  const squadYear = async (of: Squad, year: number) => await service.getClosedSquadYear(LEAGUE, of, year)
    ?? squadChampionshipYearOf(await service.getOpenYear(await service.loadOpenYear(LEAGUE, year, squads), year), of.id);
  /** A squad's whole history as its page reads it. */
  const squadYears = async (of: Squad, cupYears: readonly number[]) => {
    const closed = await service.listClosedSquadYears(LEAGUE, of);
    return service.getSquadYears(closed, await service.loadOpenYears(LEAGUE, closed.years.map((row) => row.year), squads), of, new Set(cupYears));
  };
  return { close, closedYears, cups, finishes, listYears, service, settle, squadYear, squadYears };
}

describe('ChampionshipService (#863)', () => {
  it('pays a squad whose two entries tie for 1st the whole of 1st, and the next squad 3rd', async () => {
    const { service, settle } = build();

    await settle('masters', [['eagles', 1], ['eagles', 1], ['birdies', 3]], new Date('2026-04-13T22:00:00.000Z'));

    expect((await service.getYear(LEAGUE, 2026)).standings.map((row) => [row.squad.name, row.points])).toEqual(expect.arrayContaining([
      ['Eagles', 1000], ['Birdies', 650],
    ]));
  });

  it('writes each squad once from its best entry, with its place, the tie and the field, and scores it on read at x1', async () => {
    const { finishes, service, settle } = build();

    const written = await settle('masters', [['eagles', 1], ['birdies', 2], ['bogeys', 2], ['eagles', 4]], new Date('2026-04-13T22:00:00.000Z'));

    expect(written).toBe(3);
    expect(finishes.finishes.map((row) => [row.squadId, row.championshipYear, row.place, row.tiedCount, row.rankedEntryCount])).toEqual([
      ['eagles', 2026, 1, 1, 4],
      ['birdies', 2026, 2, 2, 4],
      ['bogeys', 2026, 2, 2, 4],
    ]);
    expect((await service.getYear(LEAGUE, 2026)).standings.map((row) => [row.squad.name, row.points])).toEqual([
      ['Eagles', 1000], ['Birdies', 725], ['Bogeys', 725],
    ]);
  });

  it('counts a contest in its Season\'s championship year however late it settles', async () => {
    const { finishes, settle } = build();

    // An NFL 2025 playoffs contest goes final with the Super Bowl in February 2026: it counts in 2025.
    await settle('playoffs', [['eagles', 1]], new Date('2026-02-09T04:30:00.000Z'), { championshipYear: 2025 });

    expect(finishes.finishes.map((row) => [row.contestId, row.championshipYear])).toEqual([['playoffs', 2025]]);
  });

  it('replaces the finishes of a first try that failed before the contest completed with the retry\'s places, so a correction between the tries is what stands', async () => {
    const { finishes, settle } = build();

    await settle('masters', [['eagles', 1], ['birdies', 2]], new Date('2026-04-13T22:00:00.000Z'));
    // The move to COMPLETED failed; a score correction landed; the retry ranks them the other way.
    const again = await settle('masters', [['birdies', 1], ['eagles', 2]], new Date('2026-04-13T22:10:00.000Z'));

    expect(again).toBe(2);
    expect(finishes.finishes.map((row) => [row.squadId, row.place])).toEqual([['birdies', 1], ['eagles', 2]]);
  });

  it('replaces a re-settled contest\'s finishes with its corrected places, keeps when it first settled, and leaves another contest\'s alone', async () => {
    const { finishes, service, settle } = build();
    const firstSettled = new Date('2026-04-13T22:00:00.000Z');
    await settle('masters', [['eagles', 1], ['birdies', 2]], firstSettled);
    await settle('pga', [['bogeys', 1]], new Date('2026-05-17T22:00:00.000Z'));

    const written = await service.recordContestFinishes(
      { id: 'masters', leagueId: LEAGUE, championshipYear: 2026, status: ContestStatus.COMPLETED, typeDefinition: typeDefinitionOf(ContestType.TIERED) },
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
      { id: 'squares', leagueId: LEAGUE, championshipYear: 2026, status: ContestStatus.COMPLETED, typeDefinition: typeDefinitionOf(ContestType.SQUARES) },
      [{ squadId: 'eagles', position: 1 }],
    )).toBe(0);
    expect(finishes.finishes).toEqual([]);
  });

  it('writes nothing for a contest nobody placed in', async () => {
    const { finishes, settle } = build();

    expect(await settle('washout', [], NOW)).toBe(0);
    expect(finishes.finishes).toEqual([]);
  });

  it('rescores an open year at once when the league changes its points profile', async () => {
    const { cups, service, settle } = build();
    await settle('masters', [['eagles', 1]], new Date('2026-04-13T22:00:00.000Z'));
    cups.addLeague(LEAGUE, TOP_TEN_PROFILE, 'Derek\'s Pool Cup');

    const year = await service.getYear(LEAGUE, 2026);

    expect(year.standings.at(0)).toMatchObject({ squad: EAGLES, points: 250 });
  });

  it('shows a closed year on the points its close saved, whatever the league picks afterwards', async () => {
    const { close, cups, service, settle } = build();
    await settle('masters', [['eagles', 1], ['birdies', 2]], new Date('2025-04-13T22:00:00.000Z'));
    await settle('fun', [['birdies', 1]], new Date('2026-04-13T22:00:00.000Z'));
    close(2025, { points: FIELD_BEATEN_PROFILE, championship: ALL_CONTESTS_PROFILE });
    cups.addLeague(LEAGUE, customProfile('own', LEAGUE, [10]), 'Derek\'s Pool Cup');

    const [closed, open] = await Promise.all([service.getYear(LEAGUE, 2025), service.getYear(LEAGUE, 2026)]);

    expect(closed.standings.map((row) => [row.squad.name, row.points])).toEqual([['Eagles', 20], ['Birdies', 10], ['Bogeys', 0]]);
    expect(open.standings.at(0)).toMatchObject({ squad: BIRDIES, points: 100 });
  });

  it('scores open years\' contest lists on the profiles the league is on now, even once it has closed a year on others', async () => {
    const { close, cups, finishes } = build();
    const open = new OpenChampionshipReader({ finishes, finalContests: finishes.contests, contestYears: finishes.contestYears, cupContests: finishes.cupContests, pointsProfiles: cups.pointsProfiles, championshipProfiles: new InMemoryChampionshipProfiles() });
    close(2025, { points: FIELD_BEATEN_PROFILE, championship: CUP_CONTESTS_PROFILE });
    cups.addLeague(LEAGUE, TOP_TEN_PROFILE, 'Derek\'s Pool Cup');

    const scoring = await open.readScoring({ id: LEAGUE, platformPointsProfileId: TOP_TEN_PROFILE.id, platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id }, [2026]);

    expect(scoring.profiles).toEqual({ points: TOP_TEN_PROFILE, championship: ALL_CONTESTS_PROFILE });
  });

  it('writes no finish for a contest whose league has been deleted', async () => {
    const { finishes, service } = build();

    const written = await service.recordContestFinishes(
      { id: 'masters', leagueId: 'gone', championshipYear: 2026, status: ContestStatus.ACTIVE, typeDefinition: typeDefinitionOf(ContestType.TIERED) },
      [{ squadId: 'eagles', position: 1 }],
    );

    expect(written).toBe(0);
    expect(finishes.finishes).toEqual([]);
  });

  it('shows a closed year exactly as its close saved it once a contest is re-settled, its finishes go, the championship is renamed and a squad joins', async () => {
    const squads = [EAGLES, BIRDIES, BOGEYS];
    const { close, cups, finishes, listYears, service, settle, squadYear } = build(squads);
    await settle('masters', [['eagles', 1], ['birdies', 1]], new Date('2025-04-13T22:00:00.000Z'));
    await settle('open', [['bogeys', 2], ['eagles', 1]], new Date('2025-06-13T22:00:00.000Z'));
    close(2025);
    const [atClose, yearsAtClose, squadYearAtClose] = [await service.getYear(LEAGUE, 2025), await listYears(), await squadYear(BIRDIES, 2025)];

    await settle('masters', [['bogeys', 1]], new Date('2026-08-01T22:00:00.000Z'), { championshipYear: 2025 });
    finishes.finishes.splice(0, finishes.finishes.length, ...finishes.finishes.filter((finish) => finish.contestId !== 'open'));
    cups.addLeague(LEAGUE, undefined, 'Renamed Cup');
    squads.push(squad('late', 'Late Comers'));

    expect(atClose.standings.map((row) => [row.squad.name, row.position, row.tied, row.displayPosition, row.points, row.finishes.slice(0, 2), row.played])).toEqual([
      ['Eagles', 1, false, '1', 1900, [2, 0], 2],
      ['Birdies', 2, false, '2', 900, [1, 0], 1],
      ['Bogeys', 3, false, '3', 800, [0, 1], 1],
    ]);
    expect(atClose).toMatchObject({ cupName: 'Derek\'s Pool Cup', contestsCounted: 2 });
    expect(await service.getYear(LEAGUE, 2025)).toEqual(atClose);
    expect(await listYears()).toEqual(yearsAtClose);
    expect(await squadYear(BIRDIES, 2025)).toEqual(squadYearAtClose);
  });

  it('gives one squad its row of a year as the whole year shows it, open or closed, with the field, how far behind 1st it is and no row where it has none', async () => {
    const retired = squad('retired', 'Albatross', { status: SquadStatus.INACTIVE });
    const { close, finishes, service, settle, squadYear } = build([EAGLES, BIRDIES, BOGEYS, retired]);
    finishes.unfinishedContests.set(2026, 1);
    await settle('2025-masters', [['eagles', 1], ['birdies', 2], ['bogeys', 2]], new Date('2025-04-13T22:00:00.000Z'));
    await settle('2026-masters', [['bogeys', 1], ['birdies', 2]], new Date('2026-04-13T22:00:00.000Z'));
    close(2025);

    const [closed, open] = [await squadYear(BIRDIES, 2025), await squadYear(BIRDIES, 2026)];

    expect(closed).toMatchObject({ year: 2025, isOver: true, championship: { squadCount: 3, pointsBehindLeader: 275, contestsCounted: 1, contestsToGo: 0, standing: { displayPosition: 'T2', tied: true } } });
    expect(open).toMatchObject({ year: 2026, isOver: false, championship: { squadCount: 3, pointsBehindLeader: 200, contestsCounted: 1, contestsToGo: 1, standing: { displayPosition: '2', tied: false } } });
    for (const [year, row] of [[2025, closed], [2026, open]] as const) {
      expect((await service.getYear(LEAGUE, year)).standings.find((standing) => standing.squad.id === BIRDIES.id)).toMatchObject(row.championship?.standing ?? {});
    }
    expect(await squadYear(retired, 2025)).toEqual({ year: 2025, isOver: true, championship: null });
    expect(await squadYear(retired, 2026)).toEqual({ year: 2026, isOver: false, championship: null });
  });

  it('counts only the contests that count in a cup when the league\'s championship is on Cup contests', async () => {
    const { cups, finishes, service, settle } = build();
    cups.addLeague(LEAGUE, STANDARD_PROFILE, 'Derek\'s Pool Cup', CUP_CONTESTS_PROFILE);
    finishes.cupContestIds.add('masters');
    await settle('masters', [['eagles', 1]], new Date('2026-04-13T22:00:00.000Z'));
    await settle('fun', [['birdies', 1]], new Date('2026-05-13T22:00:00.000Z'));

    const year = await service.getYear(LEAGUE, 2026);

    expect(year.contestsCounted).toBe(1);
    expect(year.standings.map((row) => [row.squad.name, row.points, row.played])).toEqual([['Eagles', 1000, 1], ['Birdies', 0, 0], ['Bogeys', 0, 0]]);
  });

  it('ranks a year on points, then 1sts, then 2nds, with the finish matrix and medal tiles, every contest counting x1', async () => {
    const { finishes, service, settle } = build();
    finishes.unfinishedContests.set(2026, 3);
    await settle('masters', [['eagles', 1], ['birdies', 2], ['bogeys', 3]], new Date('2026-04-13T22:00:00.000Z'));
    await settle('pga', [['birdies', 1], ['eagles', 2], ['bogeys', 3]], new Date('2026-05-17T22:00:00.000Z'));
    await settle('fun', [['bogeys', 1]], new Date('2026-06-01T22:00:00.000Z'));

    const year = await service.getYear(LEAGUE, 2026);

    expect(year).toMatchObject({ year: 2026, cupName: 'Derek\'s Pool Cup', isOver: false, contestsCounted: 3, contestsToGo: 3 });
    expect(year.standings.map((row) => [row.squad.name, row.displayPosition, row.points, row.finishes.slice(0, 3), row.played])).toEqual([
      ['Bogeys', '1', 2300, [1, 0, 2], 3],
      ['Birdies', 'T2', 1800, [1, 1, 0], 2],
      ['Eagles', 'T2', 1800, [1, 1, 0], 2],
    ]);
    expect(year.tiles.find((tile) => tile.tile === ChampionshipTile.MOST_THIRDS)).toMatchObject({ count: 2, squads: [BOGEYS] });
  });

  it('sends every squad tied for 1st, open or closed, however many there are (#4392)', async () => {
    const field = Array.from({ length: 120 }, (_, index) => squad(`squad-${String(index)}`, `Squad ${String(index)}`));
    const { close, service, settle } = build(field);
    await settle('masters', field.map((each): [string, number] => [each.id, 1]), new Date('2025-04-13T22:00:00.000Z'));
    const firsts = async () => (await service.getYear(LEAGUE, 2025)).standings.filter((row) => row.podiumPlace === PodiumPlace.FIRST).length;
    const open = await firsts();
    close(2025);

    expect([open, await firsts()]).toEqual([120, 120]);
  });

  it('gives an open year and the same year closed the same podium: the leader ahead by its margin, those tied for 2nd both SECOND and nobody at 0 points (#4392)', async () => {
    const { close, service, settle } = build();
    await settle('masters', [['bogeys', 1], ['birdies', 2]], new Date('2025-04-13T22:00:00.000Z'));
    const podiumOf = async () => (await service.getYear(LEAGUE, 2025)).standings.map((row) => [row.squad.name, row.podiumPlace, row.leadMargin]);
    const open = await podiumOf();
    close(2025);

    expect(open).toEqual([['Bogeys', PodiumPlace.FIRST, 200], ['Birdies', PodiumPlace.SECOND, null], ['Eagles', null, null]]);
    expect(await podiumOf()).toEqual(open);
  });

  it('gives each squad its movement since before the latest counted contest, and none until two have counted', async () => {
    const { service, settle } = build();
    await settle('masters', [['eagles', 1], ['birdies', 2], ['bogeys', 3]], new Date('2026-04-13T22:00:00.000Z'));
    const afterOne = await service.getYear(LEAGUE, 2026);
    await settle('pga', [['bogeys', 1], ['birdies', 2], ['eagles', 3]], new Date('2026-05-17T22:00:00.000Z'));

    const year = await service.getYear(LEAGUE, 2026);

    expect(afterOne.standings.map((row) => row.movement)).toEqual([null, null, null]);
    expect(year.standings.map((row) => [row.squad.name, row.displayPosition, row.movement])).toEqual([
      ['Bogeys', 'T1', 2],
      ['Eagles', 'T1', 0],
      ['Birdies', '3', -1],
    ]);
  });

  it('keeps a year open past New Year until it closes: a 2025 year read with its Super Bowl to go is not over, gives movement and counts its own contests to go, and is over once closed', async () => {
    const { close, finishes, listYears, service, settle } = build();
    finishes.unfinishedContests.set(2025, 1).set(2026, 4);
    await settle('wild-card', [['eagles', 1], ['birdies', 2], ['bogeys', 3]], new Date('2026-01-12T04:00:00.000Z'), { championshipYear: 2025 });
    await settle('divisional', [['bogeys', 1], ['birdies', 2], ['eagles', 3]], new Date('2026-01-19T04:00:00.000Z'), { championshipYear: 2025 });

    const open = await service.getYear(LEAGUE, 2025);
    expect(open).toMatchObject({ year: 2025, isOver: false, contestsCounted: 2, contestsToGo: 1 });
    expect(open.standings.some((row) => row.movement !== null)).toBe(true);
    expect((await listYears()).map((row) => [row.year, row.isOver])).toEqual([[2025, false]]);

    close(2025);
    finishes.unfinishedContests.delete(2025);
    expect(await service.getYear(LEAGUE, 2025)).toMatchObject({ isOver: true, contestsToGo: 0 });
    expect((await listYears()).map((row) => [row.year, row.isOver])).toEqual([[2025, true]]);
  });

  it('gives no movement in a year that is over, its standings final as a crowned cup\'s are', async () => {
    const { close, service, settle } = build();
    await settle('masters', [['eagles', 1], ['birdies', 2]], new Date('2025-04-13T22:00:00.000Z'));
    await settle('pga', [['birdies', 1], ['eagles', 3]], new Date('2025-05-17T22:00:00.000Z'));
    close(2025);

    const past = await service.getYear(LEAGUE, 2025);

    expect(past.isOver).toBe(true);
    expect(past.standings.map((row) => row.movement)).toEqual([null, null, null]);
  });

  it('shows every active squad at 0 in a year with nothing counted, an inactive squad only once it placed, and nothing to go in a past year', async () => {
    const retired = squad('retired', 'Albatross', { status: SquadStatus.INACTIVE });
    const { close, finishes, service, settle } = build([EAGLES, retired]);
    finishes.unfinishedContests.set(2026, 3);
    await settle('masters', [['retired', 1]], new Date('2025-04-13T22:00:00.000Z'));
    close(2025);

    const past = await service.getYear(LEAGUE, 2025);
    const empty = await service.getYear(LEAGUE, 2026);

    expect(past).toMatchObject({ isOver: true, contestsToGo: 0 });
    expect(past.standings.map((row) => row.squad.name)).toEqual(['Albatross', 'Eagles']);
    expect(empty.standings.map((row) => [row.squad.name, row.points])).toEqual([['Eagles', 0]]);
  });

  it('lists the years with a contest newest first, with their champions or leaders, ties naming each, a year of one contest included', async () => {
    const { close, listYears, settle } = build();
    await settle('2024-open', [['bogeys', 1]], new Date('2024-06-01T22:00:00.000Z'));
    await settle('2025-masters', [['eagles', 1], ['birdies', 1]], new Date('2025-04-13T22:00:00.000Z'));
    await settle('2026-masters', [['bogeys', 1]], new Date('2026-04-13T22:00:00.000Z'));
    close(2024);
    close(2025);

    const years = await listYears();

    expect(years.map((row) => [row.year, row.isOver, row.leaders.map((leader) => leader.name)])).toEqual([
      [2026, false, ['Bogeys']],
      [2025, true, ['Birdies', 'Eagles']],
      [2024, true, ['Bogeys']],
    ]);
  });

  it('gives one squad its row of every year with a counted contest and of each year asked for, newest first, each as that year reads alone but for how much of it is left (#1166)', async () => {
    const { close, finishes, settle, squadYear, squadYears } = build();
    finishes.unfinishedContests.set(2026, 2);
    await settle('2025-masters', [['eagles', 1], ['birdies', 2]], new Date('2025-04-13T22:00:00.000Z'));
    await settle('2025-pga', [['birdies', 1], ['eagles', 2]], new Date('2025-05-18T22:00:00.000Z'));
    await settle('2026-masters', [['bogeys', 1], ['eagles', 2]], new Date('2026-04-13T22:00:00.000Z'));
    await settle('2026-pga', [['eagles', 1], ['bogeys', 3]], new Date('2026-05-17T22:00:00.000Z'));
    for (const year of [2022, 2023, 2024, 2025]) close(year);

    const years = await squadYears(EAGLES, [2024, 2022, 2027]);

    // 2023 closed with nothing counted and was not asked for; 2027 is open with nothing in it yet.
    expect(years.map((year) => [year.year, year.isOver, year.championship?.contestsCounted])).toEqual([
      [2027, false, 0],
      [2026, false, 2],
      [2025, true, 2],
      [2024, true, 0],
      [2022, true, 0],
    ]);
    for (const year of years) {
      expect(await squadYear(EAGLES, year.year)).toMatchObject(year);
    }
  });

  it('refuses every year of a league that does not exist with LEAGUE_NOT_FOUND (#1166)', async () => {
    const { service } = build();

    await expect(service.loadOpenYears('league-2', [], [EAGLES])).rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
  });

  it('leaves a contest deleted since its finishes were read out of an open year\'s standings', async () => {
    const { finishes, service, settle } = build();
    await settle('masters', [['eagles', 1]], new Date('2026-04-13T22:00:00.000Z'));
    await settle('open', [['birdies', 1]], new Date('2026-07-20T22:00:00.000Z'));
    finishes.contestSettledAt.delete('open');

    expect((await service.getYear(LEAGUE, 2026)).standings.map((row) => [row.squad.name, row.points])).toEqual([['Eagles', 1000], ['Birdies', 0], ['Bogeys', 0]]);
  });

  it('fails an open year\'s standings on a finish whose contest has no settled time, never dropping its points unsaid', async () => {
    const { finishes, service, settle } = build();
    await settle('masters', [['eagles', 1]], new Date('2026-04-13T22:00:00.000Z'));
    finishes.finalContests.push({ leagueId: LEAGUE, contest: withTypeDefinition({ id: 'masters', name: 'masters', contestType: ContestType.TIERED, sportLeagueName: 'PGA Tour', completedAt: NOW, championshipYear: 2026 }) });
    finishes.contestSettledAt.delete('masters');

    await expect(service.getYear(LEAGUE, 2026)).rejects.toThrow('Contest masters has squad finishes but no settled time.');
  });

  it('refuses a league that does not exist with LEAGUE_NOT_FOUND', async () => {
    const { service } = build();

    await expect(service.getYear('league-2', 2026)).rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
  });

  it('lists what the settings pick from: the platform points profiles, the points the league is on though they are its own, and each championship profile with the year\'s final contests it counts, squares never', async () => {
    const { cups, finishes, service } = build();
    const own = customProfile('own', LEAGUE, [50, 30]);
    cups.addLeague(LEAGUE, own, 'Derek\'s Pool Cup');
    const final = (id: string, contestType: ContestType = ContestType.TIERED) => ({
      leagueId: LEAGUE,
      contest: withTypeDefinition({ id, name: id, contestType, sportLeagueName: 'PGA Tour', completedAt: NOW, championshipYear: 2026 }),
    });
    finishes.finalContests.push(final('masters'), final('fun'), final('squares', ContestType.SQUARES));
    finishes.cupContestIds.add('masters');

    const profiles = await service.listProfiles(LEAGUE, 2026);

    expect(profiles.pointsProfiles.map((profile) => profile.id)).toEqual([FIELD_BEATEN_PROFILE.id, STANDARD_PROFILE.id, TOP_TEN_PROFILE.id]);
    expect(profiles.currentPoints).toEqual({ pointsSource: 'CUSTOM', customPoints: [50, 30] });
    expect(profiles.championshipProfiles.map((row) => [row.profile.code, row.countedContestCount])).toEqual([['ALL_CONTESTS', 2], ['CUP_CONTESTS', 1]]);
    expect(profiles.finalContestCount).toBe(2);
  });

  it('fails what the settings pick from, naming the profile, when the league\'s points profile is not found, never answering without the points it is on', async () => {
    const { cups, service } = build();
    const { profiles } = cups.pointsProfiles;
    profiles.splice(profiles.findIndex(({ id }) => id === STANDARD_PROFILE.id), 1);

    await expect(service.listProfiles(LEAGUE, 2026)).rejects.toThrow(`Points profile ${STANDARD_PROFILE.id} of league ${LEAGUE} was not found.`);
  });
});
