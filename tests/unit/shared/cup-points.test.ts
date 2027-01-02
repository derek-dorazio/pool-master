import {
  CupTrophy,
  PodiumPlace,
  podiumPlaceFor,
  trophyForPlace,
  withPodium,
  areCustomPointsInOrder,
  customPointsPlaces,
  isSamePointsChoice,
  type LeaguePointsChoice,
  type PointsProfile,
  pointsChoiceOf,
  PointsSource,
  pointsOf,
  pointsProfilePreview,
  rankCupTallies,
  markSharedPlaces,
  squadContestFinishes,
} from '@poolmaster/shared/domain';
import { FIELD_BEATEN_PROFILE, STANDARD_PROFILE, TOP_TEN_PROFILE, customProfile, placesOf } from '../../support/points-profiles';

const CUSTOM = customProfile('custom', 'league', [50, 30, 10]);

/** Whole points a lone entry earns in each place, in a field of `field`. */
function lonePlaces(profile: PointsProfile, places: number, field: number): number[] {
  return Array.from({ length: places }, (_, index) => pointsOf(profile, { place: index + 1, tiedCount: 1, rankedEntryCount: field }) / 10);
}

describe('points for one place on each profile kind (#2035)', () => {
  it('pays the Standard table 100 to 27 for 1st to 10th, 25 down by 2 to 7 for 11th to 20th, and its 5 after the table for every place after', () => {
    expect(lonePlaces(STANDARD_PROFILE, 22, 40)).toEqual([100, 80, 65, 55, 48, 42, 37, 33, 30, 27, 25, 23, 21, 19, 17, 15, 13, 11, 9, 7, 5, 5]);
  });

  it('pays the Top ten table 25 to 1 and nothing after 10th', () => {
    expect(lonePlaces(TOP_TEN_PROFILE, 11, 40)).toEqual([25, 18, 15, 12, 10, 8, 6, 4, 2, 1, 0]);
  });

  it('pays Field beaten one point per entry finished behind plus one, so last of eight scores 1', () => {
    expect([1, 2, 8].map((place) => pointsOf(FIELD_BEATEN_PROFILE, { place, tiedCount: 1, rankedEntryCount: 8 }) / 10)).toEqual([8, 7, 1]);
  });

  it('pays a league\'s custom points its own places and nothing past its last', () => {
    expect(lonePlaces(CUSTOM, 4, 8)).toEqual([50, 30, 10, 0]);
  });
});

describe('points for a finish, in tenths (#2035)', () => {
  it('pays a lone 1st 100 points as 1000 tenths at x1', () => {
    expect(pointsOf(STANDARD_PROFILE, { place: 1, tiedCount: 1, rankedEntryCount: 10 })).toBe(1000);
  });

  it('splits 2nd and 3rd between two tied for 2nd: (80 + 65) / 2 = 72.5 each', () => {
    expect(pointsOf(STANDARD_PROFILE, { place: 2, tiedCount: 2, rankedEntryCount: 10 })).toBe(725);
  });

  it('rounds a three-way split to the tenth: (80 + 65 + 55) / 3 = 66.7', () => {
    expect(pointsOf(STANDARD_PROFILE, { place: 2, tiedCount: 3, rankedEntryCount: 10 })).toBe(667);
  });

  it('splits Field beaten points the same way: two tied for last of four share 2 and 1, 1.5 each', () => {
    expect(pointsOf(FIELD_BEATEN_PROFILE, { place: 3, tiedCount: 2, rankedEntryCount: 4 })).toBe(15);
  });

  it('splits a tie running past the table\'s end with the points after it: two tied for 20th on Standard share 7 and 5, 6 each', () => {
    expect(pointsOf(STANDARD_PROFILE, { place: 20, tiedCount: 2, rankedEntryCount: 30 })).toBe(60);
  });
});

describe('a points profile\'s settings preview (#2035)', () => {
  it('shows the first ten places of a table, and Field beaten scored in a field of twelve', () => {
    expect(pointsProfilePreview(TOP_TEN_PROFILE).map((row) => row.points)).toEqual([25, 18, 15, 12, 10, 8, 6, 4, 2, 1]);
    expect(pointsProfilePreview(FIELD_BEATEN_PROFILE)).toEqual(placesOf([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]));
  });
});

describe('custom points a league can save (#2035)', () => {
  it('accepts points that stay level or fall place by place, and refuses a place earning more than the one above', () => {
    expect(areCustomPointsInOrder([50, 30, 30, 0])).toBe(true);
    expect(areCustomPointsInOrder([10])).toBe(true);
    expect(areCustomPointsInOrder([10, 20])).toBe(false);
  });

  it('numbers the places from 1st', () => {
    expect(customPointsPlaces([10, 6])).toEqual([{ place: 1, points: 10 }, { place: 2, points: 6 }]);
  });
});

describe('where a league\'s points come from (#4267)', () => {
  it('reads a platform profile as the profile picked, and a league\'s own as its points, 1st place first', () => {
    expect(pointsChoiceOf(TOP_TEN_PROFILE)).toEqual({ pointsSource: PointsSource.PROFILE, platformPointsProfileId: TOP_TEN_PROFILE.id });
    expect(pointsChoiceOf({ ...CUSTOM, places: [...CUSTOM.places].reverse() })).toEqual({ pointsSource: PointsSource.CUSTOM, customPoints: [50, 30, 10] });
  });

  it('calls two choices the same only for the same profile, or the same points in the same places', () => {
    const standard = pointsChoiceOf(STANDARD_PROFILE);
    const own = pointsChoiceOf(CUSTOM);
    expect(isSamePointsChoice(standard, pointsChoiceOf(STANDARD_PROFILE))).toBe(true);
    expect(isSamePointsChoice(own, { pointsSource: PointsSource.CUSTOM, customPoints: [50, 30, 10] })).toBe(true);
    const different: Array<[LeaguePointsChoice, LeaguePointsChoice]> = [
      [standard, pointsChoiceOf(TOP_TEN_PROFILE)], [standard, own], [own, standard],
      [own, { pointsSource: PointsSource.CUSTOM, customPoints: [50, 30] }], [own, { pointsSource: PointsSource.CUSTOM, customPoints: [50, 10, 30] }],
    ];
    for (const [left, right] of different) expect(isSamePointsChoice(left, right)).toBe(false);
  });
});

describe('a squad\'s finish from its best entry (#841)', () => {
  it('takes each squad\'s best entry, counts the squads sharing that place, and keeps every entry in the field', () => {
    const finishes = squadContestFinishes([
      { squadId: 'eagles', position: 1 },
      { squadId: 'eagles', position: 4 },
      { squadId: 'birdies', position: 2 },
      { squadId: 'bogeys', position: 2 },
    ]);
    expect(finishes).toEqual(expect.arrayContaining([
      { squadId: 'eagles', place: 1, tiedCount: 1, rankedEntryCount: 4 },
      { squadId: 'birdies', place: 2, tiedCount: 2, rankedEntryCount: 4 },
      { squadId: 'bogeys', place: 2, tiedCount: 2, rankedEntryCount: 4 },
    ]));
    expect(finishes).toHaveLength(3);
  });

  /** The full-scale points a contest's entries give a squad. */
  const pointsIn = (entries: Parameters<typeof squadContestFinishes>[0], squadId: string, profile: typeof STANDARD_PROFILE = STANDARD_PROFILE) => {
    const finish = squadContestFinishes(entries).find((row) => row.squadId === squadId);
    if (!finish) throw new Error(`no finish for ${squadId}`);
    return pointsOf(profile, finish);
  };

  it('pays a squad whose own two entries tie for 1st the whole of 1st, and the next squad 3rd, its place on the board', () => {
    const entries = [
      { squadId: 'sharks', position: 1 },
      { squadId: 'sharks', position: 1 },
      { squadId: 'bears', position: 3 },
    ];
    expect(squadContestFinishes(entries)).toEqual([
      { squadId: 'sharks', place: 1, tiedCount: 1, rankedEntryCount: 3 },
      { squadId: 'bears', place: 3, tiedCount: 1, rankedEntryCount: 3 },
    ]);
    expect(pointsIn(entries, 'sharks')).toBe(1000);
    expect(pointsIn(entries, 'bears')).toBe(650);
  });

  it('pays a squad alone in 1st by two entries the whole of 1st on every points method', () => {
    const entries = [
      { squadId: 'sharks', position: 1 },
      { squadId: 'sharks', position: 1 },
      ...Array.from({ length: 10 }, (_, index) => ({ squadId: `squad-${String(index)}`, position: index + 3 })),
    ];
    expect(pointsIn(entries, 'sharks', TOP_TEN_PROFILE)).toBe(250);
    expect(pointsIn(entries, 'sharks', FIELD_BEATEN_PROFILE)).toBe(120);
    expect(pointsIn(entries, 'squad-0', FIELD_BEATEN_PROFILE)).toBe(100);
    expect(pointsIn(entries, 'sharks', CUSTOM)).toBe(500);
  });

  it('splits a place between the two squads tied there, counting a squad with two entries on it once', () => {
    const entries = [
      { squadId: 'sharks', position: 1 },
      { squadId: 'sharks', position: 1 },
      { squadId: 'bears', position: 1 },
      { squadId: 'wolves', position: 4 },
    ];
    expect(pointsIn(entries, 'sharks')).toBe(900);
    expect(pointsIn(entries, 'bears')).toBe(900);
    expect(squadContestFinishes(entries).find((row) => row.squadId === 'wolves')).toMatchObject({ place: 4, tiedCount: 1 });
  });

  it('still splits a place with a squad whose better entry scores it higher up', () => {
    const entries = [
      { squadId: 'sharks', position: 1 },
      { squadId: 'sharks', position: 2 },
      { squadId: 'bears', position: 2 },
    ];
    expect(pointsIn(entries, 'sharks')).toBe(1000);
    expect(pointsIn(entries, 'bears')).toBe(725);
  });

  it('gives a contest with no ranked entry no finishes', () => {
    expect(squadContestFinishes([])).toEqual([]);
  });
});

describe('ranking cup totals (#841)', () => {
  it('ranks on points, then wins, then podiums, and lets squads equal on all three share the place as T3, marked tied', () => {
    const ranked = rankCupTallies([
      { squadId: 'c', points: 1000, wins: 0, podiums: 2 },
      { squadId: 'a', points: 1500, wins: 1, podiums: 1 },
      { squadId: 'b', points: 1000, wins: 1, podiums: 1 },
      { squadId: 'd', points: 1000, wins: 0, podiums: 2 },
      { squadId: 'e', points: 0, wins: 0, podiums: 0 },
    ]);
    expect(ranked.map((row) => [row.squadId, row.displayPosition, row.tied])).toEqual([
      ['a', '1', false], ['b', '2', false], ['c', 'T3', true], ['d', 'T3', true], ['e', '5', false],
    ]);
  });
});

describe('the podium of a ranking (#4392)', () => {
  const podiumOf = (rows: Array<[position: number, points: number]>) =>
    withPodium(rows.map(([position, points]) => ({ position, points }))).map((row) => [row.podiumPlace, row.leadMargin]);

  it('places 1st, 2nd and 3rd and nobody below, and says how far the sole leader is ahead of the next row alone', () => {
    expect(podiumOf([[1, 1800], [2, 1650], [3, 1350], [4, 900]])).toEqual([
      [PodiumPlace.FIRST, 150], [PodiumPlace.SECOND, null], [PodiumPlace.THIRD, null], [null, null],
    ]);
  });

  it('gives squads tied for 1st the same place and no lead margin, leaving 2nd empty and the next squad 3rd', () => {
    expect(podiumOf([[1, 1800], [1, 1800], [3, 1350]])).toEqual([[PodiumPlace.FIRST, null], [PodiumPlace.FIRST, null], [PodiumPlace.THIRD, null]]);
  });

  it('gives a finishing place of 1, 2 or 3 its podium place on any board, and none below 3rd or to a row with no counted result', () => {
    expect([1, 2, 3, 4, null].map(podiumPlaceFor)).toEqual([PodiumPlace.FIRST, PodiumPlace.SECOND, PodiumPlace.THIRD, null, null]);
  });

  it('gives only the three squads tied for 1st a place, the next being 4th', () => {
    expect(podiumOf([[1, 900], [1, 900], [1, 900], [4, 500]])).toEqual([[PodiumPlace.FIRST, null], [PodiumPlace.FIRST, null], [PodiumPlace.FIRST, null], [null, null]]);
  });

  it('places nobody at 0 points: no leader before a contest has counted, and a leader ahead of squads still at 0 by all its points', () => {
    expect(podiumOf([[1, 0], [1, 0]])).toEqual([[null, null], [null, null]]);
    expect(podiumOf([[1, 1000], [2, 0], [2, 0]])).toEqual([[PodiumPlace.FIRST, 1000], [null, null], [null, null]]);
  });

  it('answers a margin of 0 for a leader ahead on a tie-break alone, and none for the only squad ranked', () => {
    expect(podiumOf([[1, 1000], [2, 1000]])[0]).toEqual([PodiumPlace.FIRST, 0]);
    expect(podiumOf([[1, 1000]])).toEqual([[PodiumPlace.FIRST, null]]);
  });

  it('hands each podium place its trophy, and none below 3rd or at 0 points', () => {
    expect([1, 2, 3, 4].map((position) => trophyForPlace(position, 10)).concat(trophyForPlace(1, 0))).toEqual([
      CupTrophy.CHAMPION, CupTrophy.RUNNER_UP, CupTrophy.THIRD, null, null,
    ]);
  });
});

describe('markSharedPlaces', () => {
  it('marks every row holding a place another row also holds as tied, and an unplaced row as not tied', () => {
    const rows = [{ id: 'a', position: 1 }, { id: 'b', position: 2 }, { id: 'c', position: 2 }, { id: 'd', position: null }];
    expect(markSharedPlaces(rows).map((row) => [row.id, row.tied])).toEqual([['a', false], ['b', true], ['c', true], ['d', false]]);
  });
});
