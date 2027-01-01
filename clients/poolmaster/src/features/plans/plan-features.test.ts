import { describe, expect, it } from 'vitest';
import { LeaguePlan, PlanFeature } from '@poolmaster/contract';
import { hasPlanFeature, planUnlocking } from './plan-features';
import { buildPlanEntitlements } from './test/fixtures';

describe('planUnlocking', () => {
  const league = { planEntitlements: buildPlanEntitlements({
    features: [PlanFeature.PAST_YEARS],
    switchedOff: [PlanFeature.CHAMPIONSHIP],
    lockedFeatures: [{ feature: PlanFeature.RECORD_BOOK, unlockedBy: LeaguePlan.PREMIUM }],
  }) };

  it('names the plan the API says unlocks a feature the league\'s plan leaves out', () => {
    expect(planUnlocking(league, PlanFeature.RECORD_BOOK)).toBe(LeaguePlan.PREMIUM);
  });

  it('answers null for a feature the plan has, on or switched off, so its setting is not greyed', () => {
    expect(planUnlocking(league, PlanFeature.PAST_YEARS)).toBeNull();
    expect(planUnlocking(league, PlanFeature.CHAMPIONSHIP)).toBeNull();
  });
});

describe('hasPlanFeature', () => {
  it('answers false while the league has not loaded', () => {
    expect(hasPlanFeature(undefined, PlanFeature.CUP_SETTINGS)).toBe(false);
  });
});
