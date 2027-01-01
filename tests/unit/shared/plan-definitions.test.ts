/**
 * The plan feature, league plan and payment kind definitions (#4421), read through the readers the
 * app builds.
 */
import { describe, expect, it } from '@jest/globals';
import { LeaguePaymentKind, LeaguePlan, LeaguePlanPricing, PlanFeature, PlanFeatureGroup } from '@poolmaster/shared/domain';
import { leaguePaymentKindDefinitions, leaguePlanDefinitions, planFeatureDefinitions } from '../../../packages/core-api/src/composition/definitions';

const features = planFeatureDefinitions.allDefinitions();
const codesWhere = (holds: (feature: (typeof features)[number]) => boolean) => features.filter(holds).map((feature) => feature.code).sort();

describe('plan feature definitions', () => {
  it('answers every plan feature once, each with a description', () => {
    expect(features.map((feature) => feature.code).sort()).toEqual(Object.values(PlanFeature).sort());
    expect(features.filter((feature) => feature.description === '')).toEqual([]);
  });

  it('groups every email under EMAILS, and no other feature', () => {
    expect(codesWhere((feature) => feature.group === PlanFeatureGroup.EMAILS)).toEqual(Object.values(PlanFeature).filter((code) => code.startsWith('EMAIL_')).sort());
  });

  it('lets the championship switch take only the championship, and the cups switch the cup standings and trophies', () => {
    expect(codesWhere((feature) => feature.leagueSwitch === 'championshipSwitch')).toEqual([PlanFeature.CHAMPIONSHIP]);
    expect(codesWhere((feature) => feature.leagueSwitch === 'cupsSwitch')).toEqual([PlanFeature.CUP_STANDINGS, PlanFeature.TROPHY_SHELF]);
  });

  it('sends only the two upcoming-event emails for favorite sports', () => {
    expect(codesWhere((feature) => feature.sentForFavoriteSports)).toEqual([PlanFeature.EMAIL_EVENT_COMING_UP, PlanFeature.EMAIL_EVENT_READY_FOR_CONTESTS]);
  });
});

describe('league plan definitions', () => {
  it('offers commissioners every plan but Platinum', () => {
    expect(leaguePlanDefinitions.allDefinitions().filter((plan) => !plan.commissionerSelectable).map((plan) => plan.code)).toEqual([LeaguePlan.PLATINUM]);
  });

  it('prices Free as free, and every other plan as not charged for yet', () => {
    expect(leaguePlanDefinitions.allDefinitions().filter((plan) => plan.pricing === LeaguePlanPricing.FREE).map((plan) => plan.code)).toEqual([LeaguePlan.FREE]);
  });

  it('gifts Premium for six months, and no other plan', () => {
    expect(leaguePlanDefinitions.allDefinitions().flatMap((plan) => (plan.signupGiftMonths === null ? [] : [[plan.code, plan.signupGiftMonths]]))).toEqual([[LeaguePlan.PREMIUM, 6]]);
  });
});

describe('league payment kind definitions', () => {
  it('counts an expansion a commissioner took as paid by its payer, and a root admin\'s grant not', () => {
    expect(leaguePaymentKindDefinitions.definitionOf(LeaguePaymentKind.CONTEST_EXPANSION_PAYMENTS_OFF).paidByPayer).toBe(true);
    expect(leaguePaymentKindDefinitions.definitionOf(LeaguePaymentKind.CONTEST_EXPANSION_GRANT).paidByPayer).toBe(false);
  });
});
