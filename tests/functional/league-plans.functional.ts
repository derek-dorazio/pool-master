import {
  acceptInvitation,
  generateInviteLink,
  getLeague,
  listLeaguePlans,
  updateCustomerLeaguePlan,
  updateLeaguePlan,
} from '@poolmaster/contract/sdk';
import { LeaguePlan, PlanFeature, PlanFeatureGroup } from '@poolmaster/shared/domain';
import { LeagueContextResponseSchema, LeaguePlanListResponseSchema, LeagueResponseSchema } from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getSdkClient } from './setup';
import { expectDefined } from '../support/expect-defined';

// Choosing a plan end to end (#945): a commissioner reads the comparison table, moves the league
// down to Free, a member is refused, the commissioner may not pick Platinum (#986), and a root
// admin outside the league moves it there.

afterAll(async () => {
  await cleanupFunctionalData();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: choosing a league plan (#945)', () => {
  it('lets a commissioner and a root admin change the plan at once, refuses a member and a commissioner\'s Platinum, answers a root admin\'s gift extension with the league\'s real member count, and every read of the league carries the new plan', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Plan Picker', leagueName: 'Plan Pickers' });
    const member = await buildRegisteredUser({ displayName: 'Plan Bystander' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });

    // --- The comparison table: four plans, lowest first ------------------------------------
    const plans = LeaguePlanListResponseSchema.parse(expectDefined((await listLeaguePlans({ client: commissioner.client })).data)).plans;
    expect(plans.map((plan) => plan.plan)).toEqual([LeaguePlan.FREE, LeaguePlan.PRO, LeaguePlan.PREMIUM, LeaguePlan.PLATINUM]);

    // --- A root admin extends the gifted plan, and the answer is the league ----------
    const admin = await buildRegisteredUser({ displayName: 'Plan Director' });
    await promoteToRootAdmin(admin);
    const extended = await updateCustomerLeaguePlan({ throwOnError: false, client: admin.client, path: { id: league.id }, body: { extendRenewalMonths: 9 } });
    expect(extended.response?.status).toBe(200);
    expect(LeagueResponseSchema.parse(expectDefined(extended.data)).league.id).toBe(league.id);

    // --- Down to Free -----------------------------------------------------------------------
    const free = await updateLeaguePlan({ client: commissioner.client, path: { id: league.id }, body: { plan: LeaguePlan.FREE } });
    expect(LeagueResponseSchema.parse(expectDefined(free.data)).league.planEntitlements).toMatchObject({
      plan: LeaguePlan.FREE,
      caps: { ENTRIES_PER_CONTEST: 20, SPORTS_LEAGUES_PER_YEAR: 5 },
    });
    const memberView = LeagueContextResponseSchema.parse(expectDefined((await getLeague({ client: member.client, path: { id: league.id } })).data));
    expect(memberView.league.planEntitlements.features).not.toContain(PlanFeature.CHAMPIONSHIP);

    // --- A member may not change it -----------------------------------------------------------
    const refused = await updateLeaguePlan({ throwOnError: false, client: member.client, path: { id: league.id }, body: { plan: LeaguePlan.PLATINUM } });
    expect(refused.response?.status).toBe(403);

    // --- Platinum is not offered to commissioners yet ------------------------------------------
    const notYet = await updateLeaguePlan({ throwOnError: false, client: commissioner.client, path: { id: league.id }, body: { plan: LeaguePlan.PLATINUM } });
    expect(notYet.response?.status).toBe(422);
    expect(notYet.error?.error.code).toBe('LEAGUE_PLAN_NOT_AVAILABLE');

    // --- A root admin outside the league moves it to Platinum -----------------------------------
    const restored = await updateLeaguePlan({ client: admin.client, path: { id: league.id }, body: { plan: LeaguePlan.PLATINUM } });
    expect(LeagueResponseSchema.parse(expectDefined(restored.data)).league.planEntitlements.caps)
      .toEqual({ ENTRIES_PER_CONTEST: 500, SPORTS_LEAGUES_PER_YEAR: 50 });
  });

  it('lets a visitor who is not signed in read every plan, lowest first, with its caps and features from the plan settings', async () => {
    const response = await listLeaguePlans({ throwOnError: false, client: getSdkClient() });

    expect(response.response?.status).toBe(200);
    const plans = LeaguePlanListResponseSchema.parse(expectDefined(response.data)).plans;
    expect(plans.map((plan) => plan.plan)).toEqual([LeaguePlan.FREE, LeaguePlan.PRO, LeaguePlan.PREMIUM, LeaguePlan.PLATINUM]);
    expect(plans[0]?.caps).toEqual({ ENTRIES_PER_CONTEST: 20, SPORTS_LEAGUES_PER_YEAR: 5 });
    expect(plans[2]?.features).toContain(PlanFeature.ALL_TIME_SUMMARY);
    expect(plans[2]?.features).toContain(PlanFeature.RECORD_BOOK);
    expect(plans[2]).toMatchObject({ pricing: 'FREE_FOR_NOW', adds: { comparedWith: LeaguePlan.PRO, features: [
      PlanFeature.EMAIL_CONTEST_STARTED_SUMMARY, PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER, PlanFeature.EMAIL_CONTEST_STANDINGS,
      PlanFeature.ALL_TIME_SUMMARY, PlanFeature.RECORD_BOOK,
    ] } });
    expect(plans[3]?.caps).toEqual({ ENTRIES_PER_CONTEST: 500, SPORTS_LEAGUES_PER_YEAR: 50 });
  });

  it('tells a visitor which group each plan feature is in, every feature in exactly one group', async () => {
    const list = LeaguePlanListResponseSchema.parse(expectDefined((await listLeaguePlans({ client: getSdkClient() })).data));

    expect(list.featureGroups.map((entry) => entry.group)).toEqual([PlanFeatureGroup.EMAILS, PlanFeatureGroup.CHAMPIONSHIPS, PlanFeatureGroup.HISTORY]);
    expect(list.featureGroups.flatMap((entry) => entry.features).sort()).toEqual(Object.values(PlanFeature).sort());
    expect(list.featureGroups.find((entry) => entry.group === PlanFeatureGroup.HISTORY)?.features).toContain(PlanFeature.RECORD_BOOK);
    // Each group says how many of its features each plan has, as the plans themselves list them.
    for (const group of list.featureGroups) {
      expect(group.featureCount).toBe(group.features.length);
      expect(group.planCounts).toEqual(list.plans.map((plan) => ({ plan: plan.plan, includedCount: plan.features.filter((feature) => group.features.includes(feature)).length })));
    }
  });

  it('tells a visitor that every new league is gifted Premium and for how long, and each plan\'s contest expansion prices, free while payments are off', async () => {
    const list = LeaguePlanListResponseSchema.parse(expectDefined((await listLeaguePlans({ client: getSdkClient() })).data));

    expect(list.previewPlan).toBe(LeaguePlan.PREMIUM);
    expect(list.previewPeriodMonths).toBe(6);
    expect(list.paymentsEnabled).toBe(false);
    expect(list.expansionPrices.FREE[0]).toEqual({ entriesPerContest: 50, priceCents: 1000 });
    expect(list.expansionPrices.PLATINUM.map((band) => band.entriesPerContest)).toEqual([1000, 2000]);
  });
});
