import { getSportLeagueSettings, listPlatformScoringProfiles, updateSportLeague } from '@poolmaster/contract/sdk';
import { Sport, SportStat } from '@poolmaster/shared/domain';
import { PlatformScoringProfileListResponseSchema, SportLeagueSettingsResponseSchema } from '@poolmaster/shared/dto';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { deleteTestSportLeagues } from '../support/test-slots';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { insertTestSportLeague } from '../support/test-sport-league';

// The scoring profiles (#2027) through the generated SDK: the root admin reads the seeded
// composites, and a sport league names one, or none, through its settings.

const RUN = `scoring-profiles-${Date.now()}`;
const sportLeagueIds: string[] = [];

afterAll(async () => {
  await deleteTestSportLeagues(getFunctionalPrisma(), sportLeagueIds);
  await cleanupFunctionalData();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: scoring profiles and a sport league\'s pick of one', () => {
  it('lists the seeded composites with their weights to a root admin, and a sport league names one, reads it back, then names none', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Scoring Admin' });
    await promoteToRootAdmin(admin);
    const c = admin.client;
    const listed = await listPlatformScoringProfiles({ client: c });
    const profiles = expectMatchesSchema(PlatformScoringProfileListResponseSchema, listed.data).platformScoringProfiles;
    const tripleThreat = expectDefined(profiles.find((profile) => profile.code === 'TRIPLE_THREAT'));
    const { id: sportLeagueId } = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.BASKETBALL, name: `Hoops ${RUN}` });
    sportLeagueIds.push(sportLeagueId);

    const named = await updateSportLeague({ throwOnError: false, client: c, path: { sportLeagueId }, body: { platformScoringProfileId: tripleThreat.id } });
    const readBack = await getSportLeagueSettings({ client: c, path: { sportLeagueId } });
    const cleared = await updateSportLeague({ client: c, path: { sportLeagueId }, body: { platformScoringProfileId: null } });

    expect(tripleThreat.weights).toEqual([
      { stat: SportStat.POINTS, points: 1, perUnits: 1 },
      { stat: SportStat.REBOUNDS, points: 1, perUnits: 1 },
      { stat: SportStat.ASSISTS, points: 1, perUnits: 1 },
    ]);
    expect(named.response?.status).toBe(200);
    expect(expectMatchesSchema(SportLeagueSettingsResponseSchema, readBack.data).sportLeague.platformScoringProfileId).toBe(tripleThreat.id);
    expect(expectMatchesSchema(SportLeagueSettingsResponseSchema, cleared.data).sportLeague.platformScoringProfileId).toBeNull();
  });

  it('refuses the scoring profile list to a member who is not a root admin with 403 ROOT_ADMIN_ACCESS_REQUIRED', async () => {
    const member = await buildRegisteredUser({ displayName: 'Scoring Member' });

    expectFunctionalError(await listPlatformScoringProfiles({ throwOnError: false, client: member.client }), { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
  });
});
