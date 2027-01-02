import { getSportLeagueSettings, listPlatformRatingProfiles, listFindings, rerunProviderSyncFindingRatings, updateSportLeague } from '@poolmaster/contract/sdk';
import { BackgroundJobType, ProviderSyncFindingKind, ProviderSyncFindingSeverity, Sport } from '@poolmaster/shared/domain';
import { PlatformRatingProfileListResponseSchema, ProviderSyncFindingResponseSchema, SportLeagueSettingsResponseSchema } from '@poolmaster/shared/dto';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { deleteTestSportLeagues } from '../support/test-slots';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { insertTestSportLeague } from '../support/test-sport-league';
import { deleteTestDataLeagues } from '../support/test-data-league';
import { loadedTeams } from './loaded-teams';
import { zFindingsListResponse } from '@poolmaster/contract/sdk/schemas';
import { syncFindingsIn } from '../support/findings-rows';

// The rating profiles (#2028) through the generated SDK: the root admin reads the seeded profile,
// which nothing can change, a sport league names one, and Re-run on a missing rating history
// finding queues the league's rating.

const RUN = `rating-profiles-${Date.now()}`;
const sportLeagueIds: string[] = [];

afterAll(async () => {
  // The Re-run test's loaded league goes with its teams (their findings with them).
  await deleteTestDataLeagues(getFunctionalPrisma());
  await deleteTestSportLeagues(getFunctionalPrisma(), sportLeagueIds);
  await cleanupFunctionalData();
  await disconnectFunctionalPrisma();
});

async function rootAdminClient() {
  const admin = await buildRegisteredUser({ displayName: 'Rating Admin' });
  await promoteToRootAdmin(admin);
  return admin.client;
}

describe('SDK Functional: rating profiles, a sport league\'s pick of one, and Re-run', () => {
  it('lists the seeded STANDARD profile with its numbers', async () => {
    const c = await rootAdminClient();

    const listed = expectMatchesSchema(PlatformRatingProfileListResponseSchema, (await listPlatformRatingProfiles({ client: c })).data);
    const standard = expectDefined(listed.platformRatingProfiles.find((profile) => profile.code === 'STANDARD'));

    expect(standard).toMatchObject({ gamesCounted: 4, lowestDropped: 1, baselineFillPercent: 100 });
  });

  it('names a rating profile for a sport league and reads it back, then names none', async () => {
    const c = await rootAdminClient();
    const standard = expectDefined(expectMatchesSchema(PlatformRatingProfileListResponseSchema, (await listPlatformRatingProfiles({ client: c })).data)
      .platformRatingProfiles.find((profile) => profile.code === 'STANDARD'));
    const { id: sportLeagueId } = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.FOOTBALL, name: `Gridiron ${RUN}` });
    sportLeagueIds.push(sportLeagueId);

    await updateSportLeague({ client: c, path: { sportLeagueId }, body: { platformRatingProfileId: standard.id } });
    const readBack = await getSportLeagueSettings({ client: c, path: { sportLeagueId } });
    const cleared = await updateSportLeague({ client: c, path: { sportLeagueId }, body: { platformRatingProfileId: null } });

    expect(expectMatchesSchema(SportLeagueSettingsResponseSchema, readBack.data).sportLeague.platformRatingProfileId).toBe(standard.id);
    expect(expectMatchesSchema(SportLeagueSettingsResponseSchema, cleared.data).sportLeague.platformRatingProfileId).toBeNull();
  });

  it('Re-run on a missing rating history finding queues one rating of its league and answers the finding naming its team, the Findings list names it too, and Re-run is refused with 409 on a finding of another kind', async () => {
    const c = await rootAdminClient();
    const database = getFunctionalPrisma();
    // A team the feed sent, loaded as test data documents into a league of the test's own (#3291).
    const loaded = await loadedTeams(c, { sport: Sport.FOOTBALL, leagueName: `Rerun ${RUN}`, teams: [`Team One ${RUN}`, `Team Two ${RUN}`] });
    const sportLeagueId = loaded.league.sportLeagueId;
    const seen = { firstSeenAt: new Date(), lastSeenAt: new Date(), statusChangedAt: new Date(), sportLeagueId, severity: ProviderSyncFindingSeverity.WARNING };
    const team = { id: loaded.teamIdOf(`Team One ${RUN}`), name: `Team One ${RUN}` };
    const historyMissing = await database.providerSyncFinding.create({ data: { ...seen, kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING, participantId: team.id } });
    const unmapped = await database.providerSyncFinding.create({ data: { ...seen, kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, providerValue: 'player-1' } });

    const rerun = await rerunProviderSyncFindingRatings({ throwOnError: false, client: c, path: { findingId: historyMissing.id } });
    const refused = await rerunProviderSyncFindingRatings({ throwOnError: false, client: c, path: { findingId: unmapped.id } });

    expect(rerun.response?.status).toBe(200);
    expect(expectMatchesSchema(ProviderSyncFindingResponseSchema, rerun.data).finding).toMatchObject({ participant: team, seasonSlot: null, providerValue: null });
    const listed = syncFindingsIn(expectMatchesSchema(zFindingsListResponse, (await listFindings({ client: c })).data));
    expect(listed.find((finding) => finding.id === historyMissing.id)?.participant).toEqual(team);
    expect(await database.backgroundJob.count({ where: { type: BackgroundJobType.RATE_LEAGUE_PLAYERS, sportLeagueId } })).toBe(1);
    expectFunctionalError(refused, { status: 409, code: 'SYNC_FINDING_ACTION_NOT_OFFERED' });
  });

  it('refuses the rating profile list to a member who is not a root admin with 403 ROOT_ADMIN_ACCESS_REQUIRED', async () => {
    const member = await buildRegisteredUser({ displayName: 'Rating Member' });

    expectFunctionalError(await listPlatformRatingProfiles({ throwOnError: false, client: member.client }), { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
  });
});
