import { LEAGUE_PLANS, LeaguePlan, LeaguePlanPricing, PlanFeature } from '@poolmaster/shared/domain';
import { PlanConfigSchema, type PlanConfig } from '@poolmaster/shared/dto';
import { contestEntriesCap, planUnlocking } from '../../../packages/core-api/src/modules/plans/plan-entitlements-service';
import { PLAN_SETTINGS } from '../../../packages/core-api/src/modules/plans/plan-settings';
import { buildLeague } from '../../factories';
import { createPlanEntitlements } from '../../../packages/core-api/src/modules/plans/wiring';
import { PLAN_DEFINITION_PORTS } from '../../support/plan-entitlements';

// The plan entitlements service (#944): a league's plan and PLAN_CONFIG become its caps and features.

function buildService(options: { config?: PlanConfig; plan?: LeaguePlan } = {}) {
  let config = options.config ?? PLAN_SETTINGS.defaults('test');
  const league = buildLeague({ plan: options.plan ?? LeaguePlan.PLATINUM });
  const service = createPlanEntitlements({ leagues: { findById: async (id) => (id === league.id ? league : null) }, ...PLAN_DEFINITION_PORTS }, () => config);
  return { service, league, setConfig: (next: PlanConfig) => { config = next; } };
}

describe('PlanEntitlementsService', () => {
  it('gives Platinum every feature and its own caps, 500 entries and 50 sports leagues, not offered to commissioners yet', () => {
    const { service } = buildService();

    const platinum = service.forPlan(LeaguePlan.PLATINUM);

    expect(platinum.caps).toEqual({ ENTRIES_PER_CONTEST: 500, SPORTS_LEAGUES_PER_YEAR: 50 });
    expect([...platinum.features].sort()).toEqual(Object.values(PlanFeature).sort());
    expect(platinum.commissionerSelectable).toBe(false);
  });

  it('offers commissioners every plan but Platinum', () => {
    const { service } = buildService();

    expect([LeaguePlan.FREE, LeaguePlan.PRO, LeaguePlan.PREMIUM].map((plan) => service.forPlan(plan).commissionerSelectable))
      .toEqual([true, true, true]);
  });

  it('gives Free its own caps and only the features that start at Free', () => {
    const { service } = buildService();

    const free = service.forPlan(LeaguePlan.FREE);

    expect(free.caps).toEqual({ ENTRIES_PER_CONTEST: 20, SPORTS_LEAGUES_PER_YEAR: 5 });
    expect([...free.features].sort()).toEqual([
      PlanFeature.EMAIL_CONTEST_OPENED,
      PlanFeature.EMAIL_CONTEST_RESULTS,
    ]);
  });

  it('gives a plan every feature that starts at a lower plan as well as its own: Premium has the all-years summary and record book, Pro does not', () => {
    const { service } = buildService();

    const premium = service.forPlan(LeaguePlan.PREMIUM);
    const pro = service.forPlan(LeaguePlan.PRO);

    expect(premium.features.has(PlanFeature.EMAIL_CONTEST_OPENED)).toBe(true);
    expect(premium.features.has(PlanFeature.CUP_STANDINGS)).toBe(true);
    expect(premium.features.has(PlanFeature.ALL_TIME_SUMMARY)).toBe(true);
    expect(premium.features.has(PlanFeature.RECORD_BOOK)).toBe(true);
    expect(pro.features.has(PlanFeature.RECORD_BOOK)).toBe(false);
    expect(premium.caps).toEqual({ ENTRIES_PER_CONTEST: 100, SPORTS_LEAGUES_PER_YEAR: 30 });
  });

  it('gives Pro the reminder sent by hand and the receipt but not the automatic reminders, contest started or standings emails, which Premium has', () => {
    const { service } = buildService();
    const moved = [
      PlanFeature.EMAIL_CONTEST_ENTRY_COMPLETED,
      PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER_SEND,
      PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER,
      PlanFeature.EMAIL_CONTEST_STARTED_SUMMARY,
      PlanFeature.EMAIL_CONTEST_STANDINGS,
    ];
    const on = (plan: LeaguePlan) => moved.filter((feature) => service.forPlan(plan).features.has(feature));

    expect(on(LeaguePlan.FREE)).toEqual([]);
    expect(on(LeaguePlan.PRO)).toEqual([PlanFeature.EMAIL_CONTEST_ENTRY_COMPLETED, PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER_SEND]);
    expect(on(LeaguePlan.PREMIUM)).toEqual(moved);
  });

  it('reads PLAN_CONFIG on every call, so a root admin\'s save applies without a restart', () => {
    const { service, setConfig } = buildService();
    const defaults = PLAN_SETTINGS.defaults('test');

    setConfig({
      caps: { ...defaults.caps, ENTRIES_PER_CONTEST: { FREE: 30, PRO: 50, PREMIUM: 100, PLATINUM: 500 } },
      features: { ...defaults.features, CUP_STANDINGS: LeaguePlan.FREE },
    });
    const free = service.forPlan(LeaguePlan.FREE);

    expect(free.caps.ENTRIES_PER_CONTEST).toBe(30);
    expect(free.features.has(PlanFeature.CUP_STANDINGS)).toBe(true);
  });

  it('names the lowest plan a feature starts at, read from PLAN_CONFIG on every call (#1870)', () => {
    const { service, setConfig } = buildService();
    const defaults = PLAN_SETTINGS.defaults('test');

    expect(service.featureStartsAt(PlanFeature.EMAIL_CONTEST_STANDINGS)).toBe(LeaguePlan.PREMIUM);
    setConfig({ ...defaults, features: { ...defaults.features, EMAIL_CONTEST_STANDINGS: LeaguePlan.PLATINUM } });
    expect(service.featureStartsAt(PlanFeature.EMAIL_CONTEST_STANDINGS)).toBe(LeaguePlan.PLATINUM);
  });

  it('locks exactly what a plan leaves out, each feature naming the lowest plan that has it, and nothing on the top plan (#4510)', () => {
    const { service } = buildService();

    for (const plan of LEAGUE_PLANS) {
      const { features, lockedFeatures } = service.forPlan(plan);
      expect(lockedFeatures).toEqual(Object.values(PlanFeature).filter((feature) => !features.has(feature)).map((feature) => ({ feature, unlockedBy: service.featureStartsAt(feature) })));
    }
    expect(planUnlocking(service.forPlan(LeaguePlan.FREE), PlanFeature.CHAMPIONSHIP)).toBe(LeaguePlan.PRO);
    expect(planUnlocking(service.forPlan(LeaguePlan.PRO), PlanFeature.RECORD_BOOK)).toBe(LeaguePlan.PREMIUM);
    expect(planUnlocking(service.forPlan(LeaguePlan.PRO), PlanFeature.CHAMPIONSHIP)).toBeNull();
    expect(service.forPlan(LeaguePlan.PLATINUM).lockedFeatures).toEqual([]);
  });

  it('does not count a feature the league switched off as locked, since its plan has it', () => {
    const { service } = buildService();

    const entitlements = service.forLeagueRow(buildLeague({ plan: LeaguePlan.PRO, championshipSwitch: 'OFF' }));

    expect(entitlements.switchedOff.has(PlanFeature.CHAMPIONSHIP)).toBe(true);
    expect(planUnlocking(entitlements, PlanFeature.CHAMPIONSHIP)).toBeNull();
  });

  it('names the lowest plan with either favorite-sport email, and none once the plan has one of them', () => {
    const defaults = PLAN_SETTINGS.defaults('test');
    const { service } = buildService({ config: { ...defaults, features: { ...defaults.features, EMAIL_EVENT_COMING_UP: LeaguePlan.PLATINUM, EMAIL_EVENT_READY_FOR_CONTESTS: LeaguePlan.PREMIUM } } });

    expect(LEAGUE_PLANS.map((plan) => service.forPlan(plan).favoriteSportEmailsUnlockedBy)).toEqual([LeaguePlan.PREMIUM, LeaguePlan.PREMIUM, null, null]);
  });

  it('compares every plan with the one below it, and says Free is free and every other plan only not charged for yet', () => {
    const { service } = buildService();

    const plans = service.comparedPlans();

    expect(plans.map(({ plan, pricing, adds }) => [plan, pricing, adds.comparedWith])).toEqual([
      [LeaguePlan.FREE, LeaguePlanPricing.FREE, null],
      [LeaguePlan.PRO, LeaguePlanPricing.FREE_FOR_NOW, LeaguePlan.FREE],
      [LeaguePlan.PREMIUM, LeaguePlanPricing.FREE_FOR_NOW, LeaguePlan.PRO],
      [LeaguePlan.PLATINUM, LeaguePlanPricing.FREE_FOR_NOW, LeaguePlan.PREMIUM],
    ]);
    expect(plans.flatMap(({ adds }) => adds.features).sort()).toEqual(Object.values(PlanFeature).sort());
  });

  it('can rely on every feature having a starting plan: a PLAN_CONFIG missing one is refused before it is stored', () => {
    const defaults = PLAN_SETTINGS.defaults('test');
    const trimmed = Object.fromEntries(Object.entries(defaults.features).filter(([feature]) => feature !== PlanFeature.EMAIL_CONTEST_STANDINGS));

    expect(PlanConfigSchema.safeParse({ ...defaults, features: trimmed }).success).toBe(false);
  });

  it('answers for a league from the plan the league is on now', async () => {
    const { service, league } = buildService({ plan: LeaguePlan.PRO });

    const entitlements = await service.forLeague(league.id);

    expect(entitlements.plan).toBe(LeaguePlan.PRO);
    expect(entitlements.caps).toEqual({ ENTRIES_PER_CONTEST: 50, SPORTS_LEAGUES_PER_YEAR: 15 });
  });

  it('refuses a league that does not exist with 404 LEAGUE_NOT_FOUND', async () => {
    const { service } = buildService();

    await expect(service.forLeague('00000000-0000-4000-8000-000000000000'))
      .rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
  });
});

describe('contestEntriesCap (#980)', () => {
  const { service } = buildService();

  it('is the plan\'s entries per contest while the contest has no expansion', () => {
    expect(contestEntriesCap(service.forPlan(LeaguePlan.FREE), null)).toBe(20);
  });

  it('is the expansion when it is above the plan\'s cap', () => {
    expect(contestEntriesCap(service.forPlan(LeaguePlan.FREE), 200)).toBe(200);
  });

  it('is the plan\'s cap when it is above the expansion, so an expansion never lowers a contest\'s cap', () => {
    expect(contestEntriesCap(service.forPlan(LeaguePlan.PREMIUM), 50)).toBe(100);
  });

  it('stays unlimited on a plan the root admin set to no cap, whatever the expansion', () => {
    const defaults = PLAN_SETTINGS.defaults('test');
    const { service: unlimited } = buildService({
      config: { ...defaults, caps: { ...defaults.caps, ENTRIES_PER_CONTEST: { ...defaults.caps.ENTRIES_PER_CONTEST, PLATINUM: null } } },
    });

    expect(contestEntriesCap(unlimited.forPlan(LeaguePlan.PLATINUM), 1000)).toBeNull();
  });
});
