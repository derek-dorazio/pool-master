import { championshipProfileWords, currentPointsName, customPlaces, parseCustomPoints, pointsProfileWords, previewRows, profileById } from './cup-settings-view';
import { buildChampionshipProfiles } from './test/fixtures';

describe('parseCustomPoints', () => {
  const LIMITS = { customPointsMax: 300, customPointsMaxPlaces: 4 };

  it('reads whole points separated by commas or spaces, 1st place first', () => {
    expect(parseCustomPoints(' 10, 6 3,,0 ', LIMITS)).toEqual({ points: [10, 6, 3, 0], error: null });
  });

  it.each([
    ['', 'Enter the points for 1st place at least.'],
    ['5 4 3 2 1', 'Enter points for no more than 4 places.'],
    ['10, 2.5', 'Each place\'s points must be a whole number from 0 to 300.'],
    ['301', 'Each place\'s points must be a whole number from 0 to 300.'],
    ['1e1', 'Each place\'s points must be a whole number from 0 to 300.'],
  ])('refuses %j with the bounds the API sent', (text, error) => {
    expect(parseCustomPoints(text, LIMITS)).toEqual({ points: null, error });
  });
});

describe('points profile words', () => {
  it('names a platform profile from the display strings for its code, and the points a league is on by their profile or its own points', () => {
    const profiles = buildChampionshipProfiles();
    expect(profiles.pointsProfiles.map((profile) => pointsProfileWords(profile).name)).toEqual(['Field beaten', 'Standard', 'Top ten']);
    expect(currentPointsName(profiles)).toBe('Standard');
    expect(currentPointsName(buildChampionshipProfiles({ currentPoints: { pointsSource: 'CUSTOM', customPoints: [10, 6, 3] } }))).toBe('Custom: 10, 6, 3');
    expect(profiles.championshipProfiles.map((profile) => championshipProfileWords(profile).name)).toEqual(['All contests', 'Cup contests']);
  });

  it('finds the profile a league names by id, and null while the list loads', () => {
    const profiles = buildChampionshipProfiles().pointsProfiles;
    expect(profileById(profiles, 'a0000000-0000-4000-8000-000000000002')?.code).toBe('TOP_TEN');
    expect(profileById(undefined, 'a0000000-0000-4000-8000-000000000002')).toBeNull();
  });
});

describe('preview rows', () => {
  it('writes out the places of a profile\'s preview and of the custom points typed', () => {
    expect(previewRows(customPlaces([10, 5]))).toEqual([{ place: '1st', points: 10 }, { place: '2nd', points: 5 }]);
  });
});
