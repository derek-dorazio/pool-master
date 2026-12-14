import { listPlatformChampionshipProfiles, listPlatformPointsProfiles } from '@poolmaster/shared/generated/hey-api';
import { PlatformChampionshipProfileListResponseSchema, PlatformPointsProfileListResponseSchema } from '@poolmaster/shared/dto';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError } from './setup';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';

// The platform points and championship profiles (#2483) through the generated SDK: the root admin
// reads the seeded profiles a league's championship settings pick from; a member may not.

afterAll(async () => {
  await cleanupFunctionalData();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: the platform points and championship profiles', () => {
  it('lists the seeded points profiles with Standard\'s places and tail and Field beaten with no places, and both championship profiles with what they count', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Points Profile Admin' });
    await promoteToRootAdmin(admin);

    const points = expectMatchesSchema(PlatformPointsProfileListResponseSchema, (await listPlatformPointsProfiles({ client: admin.client })).data).platformPointsProfiles;
    const championship = expectMatchesSchema(PlatformChampionshipProfileListResponseSchema, (await listPlatformChampionshipProfiles({ client: admin.client })).data).platformChampionshipProfiles;

    const standard = expectDefined(points.find((profile) => profile.code === 'STANDARD'));
    expect(standard).toMatchObject({ kind: 'TABLE', pointsAfterTable: 5 });
    expect(standard.places.slice(0, 3)).toEqual([{ place: 1, points: 100 }, { place: 2, points: 80 }, { place: 3, points: 65 }]);
    expect(points.find((profile) => profile.code === 'FIELD_BEATEN')).toMatchObject({ kind: 'FIELD_BEATEN', places: [] });
    expect(championship.map(({ code, counting }) => ({ code, counting }))).toEqual(expect.arrayContaining([
      { code: 'ALL_CONTESTS', counting: 'ALL_FINISHES' },
      { code: 'CUP_CONTESTS', counting: 'CUP_CONTESTS' },
    ]));
  });

  it('refuses both lists to a member who is not a root admin with 403 ROOT_ADMIN_ACCESS_REQUIRED', async () => {
    const member = await buildRegisteredUser({ displayName: 'Points Profile Member' });

    expectFunctionalError(await listPlatformPointsProfiles({ throwOnError: false, client: member.client }), { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
    expectFunctionalError(await listPlatformChampionshipProfiles({ throwOnError: false, client: member.client }), { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
  });
});
