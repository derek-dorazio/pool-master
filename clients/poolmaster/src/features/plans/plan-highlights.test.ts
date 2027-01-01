import { describe, expect, it } from 'vitest';
import { LeaguePlan, PlanFeature } from '@poolmaster/contract';
import { buildPlanCards } from './plan-highlights';
import { buildPlanEntitlements, buildPlanFeatureGroups, buildPlanListResponse } from './test/fixtures';

const FREE_EMAILS = [
  PlanFeature.EMAIL_CONTEST_OPENED,
  PlanFeature.EMAIL_CONTEST_ENTRY_COMPLETED,
  PlanFeature.EMAIL_CONTEST_RESULTS,
  PlanFeature.EMAIL_CONTEST_EVENT_CHANGED,
];

/** What each card says its plan has, without its price and button. */
const highlights = (plans: Parameters<typeof buildPlanCards>[0]['plans'], featureGroups: Parameters<typeof buildPlanCards>[0]['featureGroups'], locale: string) =>
  buildPlanCards({ actionFor: () => null, featureGroups, locale, plans }).map(({ plan, adds, lines }) => ({ plan, adds, lines }));

describe('what each plan card lists', () => {
  it('lists the lowest plan\'s caps, every contest type and its features, with three or more emails as one counted line', () => {
    const [free] = highlights([
      buildPlanEntitlements({ plan: LeaguePlan.FREE, caps: { ENTRIES_PER_CONTEST: 20, SPORTS_LEAGUES_PER_YEAR: 1 }, features: [...FREE_EMAILS, PlanFeature.PAST_YEARS] }),
    ], buildPlanFeatureGroups(), 'en-US');

    expect(free).toEqual({
      plan: LeaguePlan.FREE,
      adds: null,
      lines: ['Up to 20 entries per contest', '1 sports league a year', 'Every contest type', '4 emails', 'Past years'],
    });
  });

  it('lists only the caps that differ from the plan below and the features a plan adds, naming that plan', () => {
    const [, pro] = highlights([
      buildPlanEntitlements({ plan: LeaguePlan.FREE, caps: { ENTRIES_PER_CONTEST: 20, SPORTS_LEAGUES_PER_YEAR: 3 }, features: FREE_EMAILS }),
      buildPlanEntitlements({
        plan: LeaguePlan.PRO,
        caps: { ENTRIES_PER_CONTEST: 50, SPORTS_LEAGUES_PER_YEAR: 3 },
        features: [...FREE_EMAILS, PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER, PlanFeature.EMAIL_CONTEST_STANDINGS, PlanFeature.CHAMPIONSHIP],
      }),
    ], buildPlanFeatureGroups(), 'en-US');

    expect(pro).toEqual({
      plan: LeaguePlan.PRO,
      adds: LeaguePlan.FREE,
      lines: ['Up to 50 entries per contest', 'Entry reminder email', 'Standings email', 'League championship'],
    });
  });

  it('moves a feature\'s line to the plan the settings now start it at, with no change to the code', () => {
    const plans = (allYearsFrom: LeaguePlan) => [
      buildPlanEntitlements({ plan: LeaguePlan.PRO, caps: { ENTRIES_PER_CONTEST: 50, SPORTS_LEAGUES_PER_YEAR: 3 }, features: [] }),
      buildPlanEntitlements({
        plan: LeaguePlan.PREMIUM,
        caps: { ENTRIES_PER_CONTEST: 100, SPORTS_LEAGUES_PER_YEAR: 10 },
        features: allYearsFrom === LeaguePlan.PREMIUM ? [PlanFeature.ALL_TIME_SUMMARY] : [],
      }),
      buildPlanEntitlements({ plan: LeaguePlan.PLATINUM, features: [PlanFeature.ALL_TIME_SUMMARY, PlanFeature.RECORD_BOOK] }),
    ];

    const onPremium = highlights(plans(LeaguePlan.PREMIUM), buildPlanFeatureGroups(), 'en-US');
    expect(onPremium[1]?.lines).toContain('All years');
    expect(onPremium[2]?.lines).toEqual(['Unlimited entries per contest', 'Every sports league, every year', 'Record book']);

    const onPlatinum = highlights(plans(LeaguePlan.PLATINUM), buildPlanFeatureGroups(), 'en-US');
    expect(onPlatinum[1]?.lines).not.toContain('All years');
    expect(onPlatinum[2]?.lines).toContain('All years');
  });
});

describe('buildPlanCards', () => {
  const plans = [buildPlanEntitlements({ plan: LeaguePlan.FREE, features: [] }), buildPlanEntitlements({ plan: LeaguePlan.PRO })];
  const given = { actionFor: () => null, featureGroups: buildPlanFeatureGroups(), locale: 'en-US', plans };

  it('prices the lowest plan at $0 and every other as free for now, with the page\'s action for each plan', () => {
    const cards = buildPlanCards({ ...given, actionFor: (plan) => ({ kind: 'mark', words: plan, testId: plan }) });

    expect(cards.map((card) => card.price)).toEqual([{ words: '$0' }, { words: 'Free', note: 'for now' }]);
    expect(cards.map((card) => card.action)).toEqual([{ kind: 'mark', words: 'FREE', testId: 'FREE' }, { kind: 'mark', words: 'PRO', testId: 'PRO' }]);
    expect(cards.every((card) => card.biggerContests === undefined)).toBe(true);
  });

  it('words a plan\'s bigger contest prices when given, free for now only while payments are off, and has no line for a plan with none', () => {
    const { expansionPrices } = buildPlanListResponse(plans);
    const expansion = { expansionPrices: { ...expansionPrices, FREE: [] }, paymentsEnabled: false };

    const [free, pro] = buildPlanCards({ ...given, expansion });
    expect(free.biggerContests).toBeUndefined();
    expect(pro.biggerContests?.words).toBe('Bigger contests: 100 entries $15 · 200 entries $20 · 500 entries $30');
    expect(pro.biggerContests?.note).toMatch(/free for now/i);
    expect(buildPlanCards({ ...given, expansion: { ...expansion, paymentsEnabled: true } })[1].biggerContests?.note).toBeUndefined();
  });
});
