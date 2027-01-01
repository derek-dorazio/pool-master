/**
 * The league championship's pure rules (#863): how a year's finishes tally and rank, and who holds each medal tile.
 */
import {
  championshipTallyOf,
  ChampionshipTile,
  championshipTiles,
  hasYearToShow,
  isPlacedInChampionship,
  isPlacedInCup,
  medalsOf,
  rankChampionshipTallies,
  rankChampionshipYear,
  SquadStatus,
  tallyChampionship,
} from '@poolmaster/shared/domain';

const finish = (squadId: string, place: number, points: number) => ({ squadId, place, points });

describe('championship rules (#863)', () => {
  it('says a squad placed once it has played one championship contest or had one counted in a cup, not on a row with none', () => {
    expect([isPlacedInChampionship({ played: 1 }), isPlacedInChampionship({ played: 0 })]).toEqual([true, false]);
    expect([isPlacedInCup({ contestsCounted: 1 }), isPlacedInCup({ contestsCounted: 0 })]).toEqual([true, false]);
  });

  it('tallies points, the finish matrix, podiums, medals with top tens, and contests played over every finish, giving an unplaced squad a row at 0', () => {
    const tallies = tallyChampionship(['eagles', 'birdies'], [
      finish('eagles', 1, 1000),
      finish('eagles', 3, 650),
      finish('eagles', 12, 230),
      finish('eagles', 1, 1000),
    ]);

    expect(tallies).toEqual([
      { squadId: 'eagles', points: 2880, finishes: [2, 0, 1, 0, 0, 0, 0, 0, 0, 0], podiums: 3, medals: { firsts: 2, seconds: 0, thirds: 1, topTens: 3 }, played: 4 },
      { squadId: 'birdies', points: 0, finishes: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], podiums: 0, medals: { firsts: 0, seconds: 0, thirds: 0, topTens: 0 }, played: 0 },
    ]);
  });

  it('ranks on points, then most 1sts, then most 2nds, and shares the place between squads equal on all three as "T2"', () => {
    const ranked = rankChampionshipTallies(tallyChampionship(['a', 'b', 'c', 'd'], [
      finish('a', 1, 1000),
      finish('b', 2, 800), finish('b', 2, 200),
      finish('c', 1, 500), finish('c', 2, 500),
      finish('d', 3, 1000),
    ]));

    expect(ranked.map((row) => [row.squadId, row.displayPosition])).toEqual([
      ['c', '1'],
      ['a', '2'],
      ['b', '3'],
      ['d', '4'],
    ]);
    const tied = rankChampionshipTallies(tallyChampionship(['a', 'b'], [finish('a', 2, 800), finish('b', 2, 800)]));
    expect(tied.map((row) => row.displayPosition)).toEqual(['T1', 'T1']);
  });

  it('names every squad tied on a medal tile\'s most, and nobody on a tile nobody has any of', () => {
    const tiles = championshipTiles(tallyChampionship(['a', 'b'], [finish('a', 1, 1000), finish('b', 1, 1000), finish('b', 3, 650)]));

    expect(tiles.map((tile) => [tile.tile, tile.count, tile.squadIds])).toEqual([
      [ChampionshipTile.MOST_FIRSTS, 1, ['a', 'b']],
      [ChampionshipTile.MOST_SECONDS, 0, []],
      [ChampionshipTile.MOST_THIRDS, 1, ['b']],
      [ChampionshipTile.MOST_PODIUMS, 2, ['b']],
      [ChampionshipTile.MOST_TOP_TENS, 2, ['b']],
      [ChampionshipTile.MOST_PLAYED, 2, ['b']],
    ]);
  });
});

describe('championshipTallyOf (#3971)', () => {
  it('gives a squad\'s saved points, place counts and contests played the same tally its finishes gave before the close', () => {
    const finishes = [1, 1, 3, 9, 14].map((place) => ({ squadId: 'eagles', place, points: 1000 - place }));
    const [live] = tallyChampionship(['eagles'], finishes);

    expect(championshipTallyOf({ squadId: 'eagles', points: live.points, placeCounts: live.finishes, played: live.played })).toEqual(live);
    expect(live).toMatchObject({ podiums: 3, medals: { firsts: 2, seconds: 0, thirds: 1, topTens: 4 }, played: 5 });
  });
});

describe('medalsOf (#2022)', () => {
  it('counts 1sts, 2nds and 3rds, and every finish in the top ten, from the places of the finishes it is given', () => {
    expect(medalsOf([1, 3, 1, 10, 11, 2, 25])).toEqual({ firsts: 2, seconds: 1, thirds: 1, topTens: 5 });
  });

  it('counts nothing for no finishes', () => {
    expect(medalsOf([])).toEqual({ firsts: 0, seconds: 0, thirds: 0, topTens: 0 });
  });
  it('gives each squad of a mixed tally medals that agree with its finish matrix: 1sts, 2nds and 3rds as its first three columns, top tens as the matrix total', () => {
    const finish = (squadId: string, place: number) => ({ squadId, place, points: 100 });
    const tallies = tallyChampionship(['a', 'b', 'c'], [
      finish('a', 1), finish('a', 1), finish('a', 2), finish('a', 3), finish('a', 10), finish('a', 11),
      finish('b', 2), finish('b', 3), finish('b', 3), finish('b', 1),
      finish('c', 14),
    ]);

    for (const tally of tallies) {
      expect([tally.medals.firsts, tally.medals.seconds, tally.medals.thirds]).toEqual(tally.finishes.slice(0, 3));
      expect(tally.medals.topTens).toBe(tally.finishes.reduce((total, count) => total + count, 0));
    }
  });
});

describe('rankChampionshipYear (#3971)', () => {
  const squads = [
    { id: 'cy', name: 'Cy', status: SquadStatus.ACTIVE },
    { id: 'gone', name: 'Gone', status: SquadStatus.INACTIVE },
    { id: 'ann', name: 'Ann', status: SquadStatus.INACTIVE },
    { id: 'bo', name: 'Bo', status: SquadStatus.ACTIVE },
  ];
  const counted = [{ squadId: 'ann', place: 1, points: 1000 }];

  it('ranks every active squad and an inactive one that placed on their counted finishes, leaving out an inactive one that never placed, the ones on 0 sharing the place after and listed by name', () => {
    expect(rankChampionshipYear(squads, counted).map((row) => [row.squadId, row.displayPosition, row.points, row.played])).toEqual([
      ['ann', '1', 1000, 1],
      ['bo', 'T2', 0, 0],
      ['cy', 'T2', 0, 0],
    ]);
  });
});

describe('a year the All years summary shows (#4392)', () => {
  it('has a champion or a shown cup, and a year with neither is not shown', () => {
    expect(hasYearToShow({ champions: ['eagles'], shownCups: [] })).toBe(true);
    expect(hasYearToShow({ champions: [], shownCups: ['pga'] })).toBe(true);
    expect(hasYearToShow({ champions: [], shownCups: [] })).toBe(false);
  });
});
