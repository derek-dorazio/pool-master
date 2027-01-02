import { championshipProfileWords, currentPointsName, pointsProfileWords, previewRows, profileById } from './cup-settings-view';
import { buildChampionshipProfiles } from './test/fixtures';

describe('points profile words', () => {
  it('names a platform profile from the display strings for its code, and the points a league is on by their profile or its own points', () => {
    const profiles = buildChampionshipProfiles();
    expect(profiles.pointsProfiles.map((profile) => pointsProfileWords(profile).name)).toEqual(['Field beaten', 'Standard', 'Top ten']);
    expect(currentPointsName(profiles)).toBe('Standard');
    expect(currentPointsName(buildChampionshipProfiles({ currentPoints: { pointsSource: 'CUSTOM', customPoints: [10, 6, 3] } }))).toBe('Custom: 10, 6, 3');
    expect(profiles.championshipProfiles.map((profile) => championshipProfileWords(profile).name)).toEqual(['All contests', 'Cup contests']);
  });

  it('has no name for the points of a league whose platform profile is no longer in the list', () => {
    expect(currentPointsName(buildChampionshipProfiles({ pointsProfiles: [] }))).toBeNull();
  });

  it('finds the profile a league names by id, and null while the list loads', () => {
    const profiles = buildChampionshipProfiles().pointsProfiles;
    expect(profileById(profiles, 'a0000000-0000-4000-8000-000000000002')?.code).toBe('TOP_TEN');
    expect(profileById(undefined, 'a0000000-0000-4000-8000-000000000002')).toBeNull();
  });
});

describe('preview rows', () => {
  it('writes out the places of a profile\'s preview and of the custom points typed', () => {
    expect(previewRows([{ place: 1, points: 10 }, { place: 2, points: 5 }])).toEqual([{ place: '1st', points: 10 }, { place: '2nd', points: 5 }]);
  });
});
