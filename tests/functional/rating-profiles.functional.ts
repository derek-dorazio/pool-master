import { getSportLeague, listPlatformRatingProfiles, listProviderSyncFindings, rerunProviderSyncFindingRatings, updatePlatformRatingProfile, updateSportLeague } from '@poolmaster/shared/generated/hey-api';
import { BackgroundJobType, ProviderSyncFindingKind, ProviderSyncFindingSeverity, Sport } from '@poolmaster/shared/domain';
import { PlatformRatingProfileListResponseSchema, PlatformRatingProfileResponseSchema, ProviderSyncFindingListResponseSchema, ProviderSyncFindingResponseSchema, SportLeagueResponseSchema } from '@poolmaster/shared/dto';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { deleteTestSportLeagues } from '../support/test-slots';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { insertTestSportLeague } from '../support/test-sport-league';

// The rating profiles (#2028) through the generated SDK: the root admin reads the seeded profile,
// sets a test profile's numbers, a sport league names one, and Re-run on a missing rating history
// finding queues the league's rating.

const RUN = `rating-profiles-${Date.now()}`;
const sportLeagueIds: string[] = [];
const platformRatingProfileIds: string[] = [];

afterAll(async () => {
  await deleteTestSportLeagues(getFunctionalPrisma(), sportLeagueIds);
  await getFunctionalPrisma().platformRatingProfile.deleteMany({ where: { id: { in: platformRatingProfileIds } } });
  await cleanupFunctionalData();
  await disconnectFunctionalPrisma();
});

async function rootAdminClient() {
  const admin = await buildRegisteredUser({ displayName: 'Rating Admin' });
  await promoteToRootAdmin(admin);
  return admin.client;
}

describe('SDK Functional: rating profiles, a sport league\'s pick of one, and Re-run', () => {
  it('lists the seeded profile and the number ranges, sets a profile\'s numbers, and refuses numbers that drop every Game with 422', async () => {
    const c = await rootAdminClient();
    const { id } = await getFunctionalPrisma().platformRatingProfile.create({
      data: { code: `TEST_${RUN.toUpperCase().replaceAll('-', '_')}`, description: 'A profile for this test.', gamesCounted: 4, lowestDropped: 1, baselineFillPercent: 100 },
    });
    platformRatingProfileIds.push(id);

    const listed = expectMatchesSchema(PlatformRatingProfileListResponseSchema, (await listPlatformRatingProfiles({ client: c })).data);
    const updated = await updatePlatformRatingProfile({ client: c, path: { profileId: id }, body: { gamesCounted: 5, lowestDropped: 2, baselineFillPercent: 75 } });
    const refused = await updatePlatformRatingProfile({ client: c, path: { profileId: id }, body: { gamesCounted: 2, lowestDropped: 2, baselineFillPercent: 75 } });

    expect(expectDefined(listed.platformRatingProfiles.find((profile) => profile.code === 'STANDARD'))).toMatchObject({ gamesCounted: 4, lowestDropped: 1, baselineFillPercent: 100 });
    expect(listed.numberRanges.baselineFillPercent).toEqual({ min: 0, max: 100 });
    expect(expectMatchesSchema(PlatformRatingProfileResponseSchema, updated.data).platformRatingProfile).toMatchObject({ gamesCounted: 5, lowestDropped: 2, baselineFillPercent: 75 });
    expectFunctionalError(refused, { status: 422, code: 'PLATFORM_RATING_PROFILE_INVALID' });
  });

  it('names a rating profile for a sport league and reads it back, then names none', async () => {
    const c = await rootAdminClient();
    const standard = expectDefined(expectMatchesSchema(PlatformRatingProfileListResponseSchema, (await listPlatformRatingProfiles({ client: c })).data)
      .platformRatingProfiles.find((profile) => profile.code === 'STANDARD'));
    const { id: sportLeagueId } = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.FOOTBALL, name: `Gridiron ${RUN}` });
    sportLeagueIds.push(sportLeagueId);

    await updateSportLeague({ client: c, path: { sportLeagueId }, body: { platformRatingProfileId: standard.id } });
    const readBack = await getSportLeague({ client: c, path: { sportLeagueId } });
    const cleared = await updateSportLeague({ client: c, path: { sportLeagueId }, body: { platformRatingProfileId: null } });

    expect(expectMatchesSchema(SportLeagueResponseSchema, readBack.data).sportLeague.platformRatingProfileId).toBe(standard.id);
    expect(expectMatchesSchema(SportLeagueResponseSchema, cleared.data).sportLeague.platformRatingProfileId).toBeNull();
  });

  it('Re-run on a missing rating history finding queues one rating of its league and answers the finding naming its team, the Findings list names it too, and Re-run is refused with 409 on a finding of another kind', async () => {
    const c = await rootAdminClient();
    const database = getFunctionalPrisma();
    const { id: sportLeagueId } = await insertTestSportLeague(database, { sport: Sport.FOOTBALL, name: `Rerun ${RUN}` });
    sportLeagueIds.push(sportLeagueId);
    const seen = { firstSeenAt: new Date(), lastSeenAt: new Date(), statusChangedAt: new Date(), sportLeagueId, severity: ProviderSyncFindingSeverity.WARNING };
    const team = await database.participant.create({ data: { sportLeagueId, name: `Team One ${RUN}`, participantType: 'TEAM' }, select: { id: true, name: true } });
    const historyMissing = await database.providerSyncFinding.create({ data: { ...seen, kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING, participantId: team.id } });
    const unmapped = await database.providerSyncFinding.create({ data: { ...seen, kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, providerValue: 'player-1' } });

    const rerun = await rerunProviderSyncFindingRatings({ client: c, path: { findingId: historyMissing.id } });
    const refused = await rerunProviderSyncFindingRatings({ client: c, path: { findingId: unmapped.id } });

    expect(rerun.response?.status).toBe(200);
    expect(expectMatchesSchema(ProviderSyncFindingResponseSchema, rerun.data).finding).toMatchObject({ participant: team, seasonSlot: null, providerValue: null });
    const listed = expectMatchesSchema(ProviderSyncFindingListResponseSchema, (await listProviderSyncFindings({ client: c })).data).findings;
    expect(listed.find((finding) => finding.id === historyMissing.id)?.participant).toEqual(team);
    expect(await database.backgroundJob.count({ where: { type: BackgroundJobType.RATE_LEAGUE_PLAYERS, sportLeagueId } })).toBe(1);
    expectFunctionalError(refused, { status: 409, code: 'SYNC_FINDING_ACTION_NOT_OFFERED' });
  });

  it('refuses the rating profile list to a member who is not a root admin with 403 ROOT_ADMIN_ACCESS_REQUIRED', async () => {
    const member = await buildRegisteredUser({ displayName: 'Rating Member' });

    expectFunctionalError(await listPlatformRatingProfiles({ client: member.client }), { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
  });
});
