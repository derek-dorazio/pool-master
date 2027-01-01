import { LeaguePlan, PlanFeature, findFallingPlanLimit, whatPlanAdds, type PlanTerms } from '@poolmaster/shared/domain';

// The one rule a plan's caps follow (#944): a limit never falls as the plan rises, Platinum's included (#986).

describe('findFallingPlanLimit', () => {
  it('finds nothing when every limit is at least the one below it, unlimited last', () => {
    expect(findFallingPlanLimit({ FREE: 20, PRO: 20, PREMIUM: 100, PLATINUM: null })).toBeNull();
  });

  it('names the first plan whose limit is below the plan beneath it', () => {
    expect(findFallingPlanLimit({ FREE: 20, PRO: 10, PREMIUM: 5, PLATINUM: 5 })).toBe(LeaguePlan.PRO);
  });

  it('names Platinum when its limit is below Premium\'s', () => {
    expect(findFallingPlanLimit({ FREE: 20, PRO: 50, PREMIUM: 100, PLATINUM: 50 })).toBe(LeaguePlan.PLATINUM);
  });

  it('names a plan with a number above a plan that is unlimited', () => {
    expect(findFallingPlanLimit({ FREE: null, PRO: 50, PREMIUM: null, PLATINUM: null })).toBe(LeaguePlan.PRO);
  });

  it('finds nothing when every plan is unlimited', () => {
    expect(findFallingPlanLimit({ FREE: null, PRO: null, PREMIUM: null, PLATINUM: null })).toBeNull();
  });
});

describe('whatPlanAdds', () => {
  const free: PlanTerms = { plan: 'FREE', caps: { ENTRIES_PER_CONTEST: 20, SPORTS_LEAGUES_PER_YEAR: 5 }, features: new Set([PlanFeature.EMAIL_CONTEST_OPENED]) };

  it('lists every limit and feature of the lowest plan, compared with none', () => {
    expect(whatPlanAdds(free, null)).toEqual({
      comparedWith: null,
      caps: [{ cap: 'ENTRIES_PER_CONTEST', limit: 20 }, { cap: 'SPORTS_LEAGUES_PER_YEAR', limit: 5 }],
      features: [PlanFeature.EMAIL_CONTEST_OPENED],
    });
  });

  it('lists only the limits that differ, unlimited as null, and the features the plan below lacks in their declared order', () => {
    const pro: PlanTerms = { plan: 'PRO', caps: { ENTRIES_PER_CONTEST: null, SPORTS_LEAGUES_PER_YEAR: 5 }, features: new Set([PlanFeature.CHAMPIONSHIP, PlanFeature.EMAIL_CONTEST_STANDINGS, PlanFeature.EMAIL_CONTEST_OPENED]) };

    expect(whatPlanAdds(pro, free)).toEqual({
      comparedWith: 'FREE',
      caps: [{ cap: 'ENTRIES_PER_CONTEST', limit: null }],
      features: Object.values(PlanFeature).filter((feature) => feature === PlanFeature.CHAMPIONSHIP || feature === PlanFeature.EMAIL_CONTEST_STANDINGS),
    });
  });

  it('adds nothing when a plan allows the same as the one below', () => {
    expect(whatPlanAdds({ ...free, plan: 'PRO' }, free)).toEqual({ comparedWith: 'FREE', caps: [], features: [] });
  });
});
