/**
 * The root admin's read of the points and championship profiles (#2483): the platform points
 * profiles by code, never a league's own custom points, and every championship profile.
 */
import { expect } from '@jest/globals';
import { PlatformChampionshipSettingsProfileService } from '../../../packages/core-api/src/modules/championship/platform-profile-service';
import { customProfile, InMemoryChampionshipProfiles, InMemoryPointsProfiles } from '../../support/points-profiles';

describe('PlatformChampionshipSettingsProfileService', () => {
  it('lists the platform points profiles by code and leaves a league\'s own custom points out', async () => {
    const pointsProfiles = new InMemoryPointsProfiles();
    pointsProfiles.profiles.push(customProfile('custom-1', 'league-1', [9, 4]));
    const service = new PlatformChampionshipSettingsProfileService({ pointsProfiles, championshipProfiles: new InMemoryChampionshipProfiles() });

    const listed = await service.listPointsProfiles();

    expect(listed.map((profile) => profile.code)).toEqual(['FIELD_BEATEN', 'STANDARD', 'TOP_TEN']);
  });

  it('lists every championship profile with what it counts', async () => {
    const service = new PlatformChampionshipSettingsProfileService({ pointsProfiles: new InMemoryPointsProfiles(), championshipProfiles: new InMemoryChampionshipProfiles() });

    const listed = await service.listChampionshipProfiles();

    expect(listed.map(({ code, counting }) => ({ code, counting }))).toEqual([
      { code: 'ALL_CONTESTS', counting: 'ALL_FINISHES' },
      { code: 'CUP_CONTESTS', counting: 'CUP_CONTESTS' },
    ]);
  });
});
