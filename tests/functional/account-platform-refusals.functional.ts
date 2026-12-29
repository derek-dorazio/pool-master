import { StartPrecision } from '@poolmaster/shared/domain';
import {
  createPlatformPricingProfile,
  createPlatformTierProfile,
  createTestSlot,
  deleteEvent,
  expandContest,
  getContestExpansion,
  getSettingsGroup,
  selectSyncProviders,
  updateLeagueChampionshipSettings,
  updateProviderSettings,
  updateSettingsGroup,
  updateSportLeague,
  updateUserPreferences,
} from '@poolmaster/contract/sdk';
import { ContestType, ProviderCode, Sport } from '@poolmaster/shared/domain';
import { randomUUID } from 'node:crypto';
import { addRunSportLeague, attachContestEvent, buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, seedContestFixture, type RegisteredUserContext } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { deleteTestSportLeagues } from '../support/test-slots';
import { insertTestSportLeague } from '../support/test-sport-league';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { deleteTestDataLeagues } from '../support/test-data-league';
import { loadedRaces } from './loaded-race';

// Account, billing and platform refusals no API test asserted (#2687): each request is refused
// with its own code and changes nothing. Every test names the rule it proves.

const RUN = `platform-refusals-${Date.now()}`;
const created = { sportLeagueIds: new Set<string>(), sportEventIds: new Set<string>() };

afterAll(async () => {
  const db = getFunctionalPrisma();
  if (created.sportEventIds.size) {
    const eventIds = [...created.sportEventIds];
    await unlinkContestsFromSportEvents(db, eventIds);
  }
  await cleanupFunctionalData();
  await deleteTestDataLeagues(db);
  if (created.sportLeagueIds.size) await deleteTestSportLeagues(db, [...created.sportLeagueIds]);
  await disconnectFunctionalPrisma();
});

async function rootAdmin(): Promise<RegisteredUserContext> {
  const admin = await buildRegisteredUser({ displayName: 'Platform Refusal Admin' });
  await promoteToRootAdmin(admin);
  return admin;
}

async function runLeague(sport: Sport, name: string): Promise<string> {
  const id = await addRunSportLeague(sport, `${name} ${RUN}`);
  created.sportLeagueIds.add(id);
  return id;
}

describe('Account refusals (#2687)', () => {
  it('refuses a display language the site does not have with 400 LOCALE_UNKNOWN, keeping the old one', async () => {
    const user = await buildRegisteredUser();
    const before = await getFunctionalPrisma().user.findUniqueOrThrow({ where: { id: user.userId }, select: { locale: true } });

    const saved = await updateUserPreferences({ throwOnError: false, client: user.client, path: { userId: user.userId }, body: { locale: 'not a locale!' } });

    expectFunctionalError(saved, { status: 400, code: 'LOCALE_UNKNOWN' });
    expect(await getFunctionalPrisma().user.findUniqueOrThrow({ where: { id: user.userId }, select: { locale: true } })).toEqual(before);
  });
});

describe('Billing refusals (#2687)', () => {
  it('refuses expanding a contest that no longer takes entries with 409 CONTEST_EXPANSION_CLOSED, offering no band', async () => {
    const { league, commissioner } = await buildLeagueWithCommissioner();
    const { contestId } = await seedContestFixture(league.id, { name: `Live ${RUN}`, contestType: ContestType.TIERED, status: 'OPEN' });
    await getFunctionalPrisma().contest.update({ where: { id: contestId }, data: { status: 'ACTIVE' } });
    const path = { id: league.id, contestId };

    const state = expectDefined((await getContestExpansion({ client: commissioner.client, path })).data);
    const expanded = await expandContest({ throwOnError: false, client: commissioner.client, path, body: { entriesPerContest: 50 } });

    expect(state).toMatchObject({ expandable: false, offers: [] });
    expectFunctionalError(expanded, { status: 409, code: 'CONTEST_EXPANSION_CLOSED' });
  });
});

describe('Billing refusals while payments are on', () => {
  it('refuses expanding an open contest with 409 PAYMENTS_CHECKOUT_UNAVAILABLE while a root admin has switched payments on, keeping its cap and recording no payment', async () => {
    const admin = await rootAdmin();
    const billing = expectDefined((await getSettingsGroup({ client: admin.client, path: { key: 'BILLING_CONFIG' } })).data);
    if (billing.key !== 'BILLING_CONFIG') throw new Error('Expected the BILLING_CONFIG group.');
    const { league, commissioner } = await buildLeagueWithCommissioner();
    const { contestId } = await seedContestFixture(league.id, { name: `Paid ${RUN}`, contestType: ContestType.TIERED, status: 'OPEN' });
    const path = { id: league.id, contestId };
    const switchedOn = await updateSettingsGroup({
      throwOnError: false,
      client: admin.client,
      path: { key: 'BILLING_CONFIG' },
      body: { key: 'BILLING_CONFIG', value: { ...billing.value, paymentsEnabled: true }, expectedUpdatedAt: billing.updatedAt },
    });
    const restore = expectDefined(switchedOn.data, `payments on: ${JSON.stringify(switchedOn.error)}`);
    try {
      const before = expectDefined((await getContestExpansion({ client: commissioner.client, path })).data);
      const expanded = await expandContest({ throwOnError: false, client: commissioner.client, path, body: { entriesPerContest: 50 } });

      expect(before).toMatchObject({ paymentsEnabled: true, expandable: true });
      expectFunctionalError(expanded, { status: 409, code: 'PAYMENTS_CHECKOUT_UNAVAILABLE' });
      expect(expectDefined((await getContestExpansion({ client: commissioner.client, path })).data)).toMatchObject({ entriesPerContest: before.entriesPerContest, expandedTo: null });
      expect(await getFunctionalPrisma().leaguePayment.count({ where: { leagueId: league.id } })).toBe(0);
      expect(await getFunctionalPrisma().contestExpansion.count({ where: { contestId } })).toBe(0);
    } finally {
      const switchedOff = await updateSettingsGroup({
        throwOnError: false,
        client: admin.client,
        path: { key: 'BILLING_CONFIG' },
        body: { key: 'BILLING_CONFIG', value: billing.value, expectedUpdatedAt: restore.updatedAt },
      });
      expect(switchedOff.error).toBeUndefined();
    }
  });
});

describe('League settings refusals (#2687)', () => {
  it('refuses a cup on a championship profile that does not exist with 422 CHAMPIONSHIP_PROFILE_NOT_FOUND', async () => {
    const { league, commissioner } = await buildLeagueWithCommissioner();

    const saved = await updateLeagueChampionshipSettings({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { championshipSwitch: 'ON', cupsSwitch: 'ON', cupName: 'No Such Cup', platformPointsProfileId: null, customPoints: [{ place: 1, points: 10 }], platformChampionshipProfileId: randomUUID(), hallOfLameVisible: true },
    });

    expectFunctionalError(saved, { status: 422, code: 'CHAMPIONSHIP_PROFILE_NOT_FOUND' });
  });
});

describe('Root admin platform refusals (#2687)', () => {
  it('refuses a tier profile and a pricing profile whose code another profile holds, with PLATFORM_TIER_PROFILE_CODE_TAKEN and PLATFORM_PRICING_PROFILE_CODE_TAKEN', async () => {
    const admin = await rootAdmin();
    const db = getFunctionalPrisma();
    const tier = await db.platformTierProfile.findFirstOrThrow({ select: { code: true } });
    const pricing = await db.platformPricingProfile.findFirstOrThrow({ select: { code: true } });
    const name = `Copy ${randomUUID().slice(0, 8)}`;

    const tierCopy = await createPlatformTierProfile({
      throwOnError: false,
      client: admin.client,
      body: { type: 'EQUAL_GROUPS', tierCount: 4, tierSize: 5, lastTier: 'ALL_REMAINING', lastTierMax: null, code: tier.code, name, description: 'A copy of a taken code.', sources: ['ODDS'] },
    });
    const pricingCopy = await createPlatformPricingProfile({
      throwOnError: false,
      client: admin.client,
      body: { salaryCap: 50_000, unit: 100, topSharePercent: 30, floorSharePercent: 5, steepness: 1, code: pricing.code, name, description: 'A copy of a taken code.', sources: ['ODDS'] },
    });

    expectFunctionalError(tierCopy, { status: 409, code: 'PLATFORM_TIER_PROFILE_CODE_TAKEN' });
    expectFunctionalError(pricingCopy, { status: 409, code: 'PLATFORM_PRICING_PROFILE_CODE_TAKEN' });
    expect(await db.platformTierProfile.count({ where: { name } })).toBe(0);
  });

  it('refuses a player tier profile that does not order by rating first with 422 PLAYER_TIER_PROFILE_NOT_BY_RATING, and a provider league of another sport with 422 PROVIDER_SPORT_MISMATCH', async () => {
    const admin = await rootAdmin();
    const db = getFunctionalPrisma();
    const sportLeagueId = await runLeague(Sport.FOOTBALL, 'Mismatch League');
    const notByRating = await db.platformTierProfile.findFirstOrThrow({ where: { sources: { some: { orderIndex: 0, basis: { not: 'RATING' } } } }, select: { id: true } });
    const golfFeed = await db.providerLeague.findFirstOrThrow({ where: { provider: { code: ProviderCode.BALLDONTLIE }, sport: { sport: Sport.GOLF } }, select: { id: true } });

    const tiers = await updateSportLeague({ throwOnError: false, client: admin.client, path: { sportLeagueId }, body: { playerPlatformTierProfileId: notByRating.id } });
    const feed = await selectSyncProviders({ throwOnError: false, client: admin.client, path: { sportLeagueId }, body: { providerLeagueId: golfFeed.id } });

    expectFunctionalError(tiers, { status: 422, code: 'PLAYER_TIER_PROFILE_NOT_BY_RATING' });
    expectFunctionalError(feed, { status: 422, code: 'PROVIDER_SPORT_MISMATCH' });
    expect(await db.sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId }, select: { playerPlatformTierProfileId: true, syncProviders: { select: { syncKind: true } } } }))
      .toEqual({ playerPlatformTierProfileId: null, syncProviders: [] });
  });

  it('refuses a test slot in a league with no current Season with 422 SPORT_LEAGUE_HAS_NO_SEASON', async () => {
    const admin = await rootAdmin();
    // A league no Season has been added to has no current one.
    const { id: sportLeagueId } = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.GOLF, name: `Seasonless League ${RUN}`, withSeason: false });
    created.sportLeagueIds.add(sportLeagueId);

    const slot = await createTestSlot({
      throwOnError: false,
      client: admin.client,
      path: { sportLeagueId },
      body: { slotDefinitionId: randomUUID(), label: 'No Season', start: { at: '2099-03-01T12:00:00.000Z', precision: StartPrecision.DATE_TIME } },
    });

    expectFunctionalError(slot, { status: 422, code: 'SPORT_LEAGUE_HAS_NO_SEASON' });
  });

  it('refuses deleting an event a contest runs on with 409 EVENT_HAS_CONTESTS, keeping the event', async () => {
    const admin = await rootAdmin();
    // A race loaded as test data documents into a series of the test's own (#3290).
    const { eventIds: [eventId] } = await loadedRaces(admin.client, getFunctionalPrisma(), { leagueName: `Contested League ${RUN}`, suffix: RUN, races: [{ externalId: 'contested', name: `Contested ${RUN}`, day: 0 }] });
    created.sportEventIds.add(eventId);
    const { league } = await buildLeagueWithCommissioner();
    const { contestId } = await seedContestFixture(league.id, { name: `On the event ${RUN}`, contestType: ContestType.TIERED, status: 'OPEN' });
    await attachContestEvent(contestId, eventId);

    const deleted = await deleteEvent({ throwOnError: false, client: admin.client, path: { eventId } });

    expectFunctionalError(deleted, { status: 409, code: 'EVENT_HAS_CONTESTS' });
    expect(await getFunctionalPrisma().sportEvent.count({ where: { id: eventId } })).toBe(1);
  });

  it('refuses a settings save whose body names another group than its path with 400 SETTINGS_KEY_MISMATCH', async () => {
    const admin = await rootAdmin();
    const plans = expectDefined((await getSettingsGroup({ client: admin.client, path: { key: 'PLAN_CONFIG' } })).data);

    // The SDK's types tie the body's group to the path's, so the mismatch goes through the client it wraps.
    const saved = await admin.client.put({
      throwOnError: false,
      security: [{ scheme: 'bearer', type: 'http' }],
      url: '/api/v1/platform/settings/{key}',
      path: { key: 'INGESTION_SCHEDULE_CONFIG' },
      headers: { 'Content-Type': 'application/json' },
      body: { key: 'PLAN_CONFIG', value: plans.value, expectedUpdatedAt: plans.updatedAt },
    });

    expectFunctionalError(saved, { status: 400, code: 'SETTINGS_KEY_MISMATCH' });
  });

  it('refuses switching a provider\'s webhooks on while its signing secret is not set here with 422 PROVIDER_WEBHOOK_SECRET_MISSING', async () => {
    const admin = await rootAdmin();
    const provider = await getFunctionalPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true, webhooksEnabled: true } });

    const saved = await updateProviderSettings({ throwOnError: false, client: admin.client, path: { providerId: provider.id }, body: { webhooksEnabled: true } });

    expectFunctionalError(saved, { status: 422, code: 'PROVIDER_WEBHOOK_SECRET_MISSING' });
    expect(await getFunctionalPrisma().provider.findUniqueOrThrow({ where: { id: provider.id }, select: { webhooksEnabled: true } })).toEqual({ webhooksEnabled: provider.webhooksEnabled });
  });
});
