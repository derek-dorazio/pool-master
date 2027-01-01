import { LeaguePlan, PlanFeature } from '@poolmaster/shared/domain';
import { capUsage, fullestOpenContest, mayPickPlan, planChangePreviews, plansBelowUse, upgradeTo } from '../../../packages/core-api/src/modules/plans/plan-change-preview';
import type { PlanEntitlements } from '../../../packages/core-api/src/modules/plans/plan-entitlements-service';

// What moving a league to another plan would do (#972, #3134): the API works it out so the Plan
// page only shows it.

function plan(
  name: LeaguePlan,
  caps: PlanEntitlements['caps'],
  features: readonly PlanFeature[],
  commissionerSelectable = true,
): PlanEntitlements {
  return { plan: name, caps, features: new Set(features), switchedOff: new Set(), commissionerSelectable, lockedFeatures: [], favoriteSportEmailsUnlockedBy: null };
}

const FREE = plan(LeaguePlan.FREE, { ENTRIES_PER_CONTEST: 20, SPORTS_LEAGUES_PER_YEAR: 1 }, [PlanFeature.EMAIL_CONTEST_OPENED]);
const PRO = plan(LeaguePlan.PRO, { ENTRIES_PER_CONTEST: 50, SPORTS_LEAGUES_PER_YEAR: 3 }, [PlanFeature.EMAIL_CONTEST_OPENED, PlanFeature.CHAMPIONSHIP, PlanFeature.PAST_YEARS]);
const PLATINUM = plan(LeaguePlan.PLATINUM, { ENTRIES_PER_CONTEST: null, SPORTS_LEAGUES_PER_YEAR: null }, [PlanFeature.EMAIL_CONTEST_OPENED, PlanFeature.CHAMPIONSHIP, PlanFeature.PAST_YEARS], false);
const USAGE = {
  // 2025 is still open (its last contest not final) beside 2026, which uses more.
  years: [
    { championshipYear: 2025, sportLeagueIds: ['sl-1'] },
    { championshipYear: 2026, sportLeagueIds: ['sl-1', 'sl-2'] },
  ],
  openContests: [
    { contestId: 'c-1', name: 'Small', entryCount: 20 },
    { contestId: 'c-2', name: 'Mid', entryCount: 21 },
    { contestId: 'c-3', name: 'Big', entryCount: 40 },
  ],
};
const commissioner = { isRootAdmin: false };

describe('mayPickPlan', () => {
  it('lets a root admin pick any plan and a commissioner only a plan offered now', () => {
    expect(mayPickPlan({ isRootAdmin: true }, { commissionerSelectable: false })).toBe(true);
    expect(mayPickPlan({ isRootAdmin: false }, { commissionerSelectable: true })).toBe(true);
    expect(mayPickPlan({ isRootAdmin: false }, { commissionerSelectable: false })).toBe(false);
  });
});

describe('planChangePreviews', () => {
  it('lists the open contests over a lower plan\'s entry limit fullest first, leaving one exactly at it, plus the busiest open year\'s sports leagues over and the features it hides', () => {
    expect(planChangePreviews(PRO, [FREE], USAGE, commissioner)).toEqual([{
      plan: LeaguePlan.FREE,
      selectable: true,
      isUpgrade: false,
      entriesLimit: 20,
      contestsOverEntries: [
        { contestId: 'c-3', name: 'Big', entryCount: 40 },
        { contestId: 'c-2', name: 'Mid', entryCount: 21 },
      ],
      sportLeaguesOver: { championshipYear: 2026, sportLeagueIds: ['sl-1', 'sl-2'], limit: 1 },
      hiddenFeatures: [PlanFeature.CHAMPIONSHIP, PlanFeature.PAST_YEARS],
    }]);
  });

  it('says a higher plan stops and hides nothing and is an upgrade', () => {
    expect(planChangePreviews(FREE, [PRO], USAGE, commissioner)).toEqual([{
      plan: LeaguePlan.PRO,
      selectable: true,
      isUpgrade: true,
      entriesLimit: null,
      contestsOverEntries: [],
      sportLeaguesOver: null,
      hiddenFeatures: [],
    }]);
  });

  it('leaves the league\'s own plan out and keeps the plans lowest first', () => {
    expect(planChangePreviews(PRO, [FREE, PRO, PLATINUM], USAGE, commissioner).map((change) => change.plan))
      .toEqual([LeaguePlan.FREE, LeaguePlan.PLATINUM]);
  });

  it('lets a commissioner pick only a plan offered now, and a root admin any plan', () => {
    expect(planChangePreviews(PRO, [PLATINUM], USAGE, commissioner)[0]?.selectable).toBe(false);
    expect(planChangePreviews(PRO, [PLATINUM], USAGE, { isRootAdmin: true })[0]?.selectable).toBe(true);
  });

  it('warns of nothing for a plan with no limits', () => {
    const [change] = planChangePreviews(PRO, [PLATINUM], USAGE, commissioner);

    expect(change.contestsOverEntries).toEqual([]);
    expect(change.entriesLimit).toBeNull();
    expect(change.sportLeaguesOver).toBeNull();
  });

  it('counts a feature the league switched off as not had, so moving down never says it hides it', () => {
    const switchedOff = { ...PRO, features: new Set([PlanFeature.EMAIL_CONTEST_OPENED, PlanFeature.PAST_YEARS]), switchedOff: new Set([PlanFeature.CHAMPIONSHIP]) };

    expect(planChangePreviews(switchedOff, [FREE], USAGE, commissioner)[0]?.hiddenFeatures).toEqual([PlanFeature.PAST_YEARS]);
  });
});

describe('plansBelowUse', () => {
  it('names, cap by cap, every plan the league already uses more than, its own included, and never one with no limit', () => {
    expect(plansBelowUse([FREE, PRO, PLATINUM], { ...USAGE, openContests: [{ contestId: 'c-1', name: 'Huge', entryCount: 51 }] }))
      .toEqual({ ENTRIES_PER_CONTEST: [LeaguePlan.FREE, LeaguePlan.PRO], SPORTS_LEAGUES_PER_YEAR: [LeaguePlan.FREE] });
  });

  it('leaves out a plan the league uses exactly to its limit', () => {
    const atFreeLimits = { years: [{ championshipYear: 2026, sportLeagueIds: ['sl-1'] }], openContests: [{ contestId: 'c-1', name: 'Full', entryCount: 20 }] };

    expect(plansBelowUse([FREE, PRO, PLATINUM], atFreeLimits)).toEqual({ ENTRIES_PER_CONTEST: [], SPORTS_LEAGUES_PER_YEAR: [] });
  });
});

describe('upgradeTo', () => {
  const PREMIUM = plan(LeaguePlan.PREMIUM, { ENTRIES_PER_CONTEST: 100, SPORTS_LEAGUES_PER_YEAR: 6 }, [PlanFeature.EMAIL_CONTEST_OPENED, PlanFeature.CHAMPIONSHIP, PlanFeature.PAST_YEARS]);

  it('sells the lowest plan above the league\'s that the viewer may pick, never a lower plan', () => {
    expect(upgradeTo(planChangePreviews(PRO, [FREE, PRO, PREMIUM, PLATINUM], USAGE, commissioner))).toBe(LeaguePlan.PREMIUM);
  });

  it('skips a higher plan the viewer may not pick, and names none when no higher plan can be picked', () => {
    expect(upgradeTo(planChangePreviews(PRO, [FREE, PRO, PLATINUM], USAGE, commissioner))).toBeNull();
    expect(upgradeTo(planChangePreviews(PRO, [FREE, PRO, PLATINUM], USAGE, { isRootAdmin: true }))).toBe(LeaguePlan.PLATINUM);
  });

  it('names none on the top plan', () => {
    expect(upgradeTo(planChangePreviews(PLATINUM, [FREE, PRO, PLATINUM], USAGE, commissioner))).toBeNull();
  });
});

describe('capUsage and fullestOpenContest', () => {
  it('answers the fullest open contest and the busiest open year\'s sports leagues', () => {
    expect(fullestOpenContest(USAGE)).toEqual({ contestId: 'c-3', name: 'Big', entryCount: 40 });
    expect(capUsage(USAGE)).toEqual({ ENTRIES_PER_CONTEST: 40, SPORTS_LEAGUES_PER_YEAR: 2 });
  });

  it('answers none and zero for a league with no open contest or year', () => {
    expect(fullestOpenContest({ years: [], openContests: [] })).toBeNull();
    expect(capUsage({ years: [], openContests: [] })).toEqual({ ENTRIES_PER_CONTEST: 0, SPORTS_LEAGUES_PER_YEAR: 0 });
  });
});
