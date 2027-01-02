import { enumLabel } from '@poolmaster/contract/display-strings';
import { type LeaguePlan, PlanCap, type PlanFeature, type PlanFeatureGroup } from '@poolmaster/contract';
import type { PlanConfig, PlanFeatureGroupDto, SettingsGroup } from '@/lib/api';

/** The plans settings group (PLAN_CONFIG), which the Plans page reads and saves whole. */
export type PlanSettingsGroup = Extract<SettingsGroup, { key: 'PLAN_CONFIG' }>;

/** One row of the Plans page's Caps grid (#1884): a cap and its limit on each plan, null for Unlimited. */
export type PlanCapGridRow = {
  cap: PlanCap;
  name: string;
  limits: Readonly<Record<LeaguePlan, number | null>>;
};

/** One row of the Features grid (#1884): a feature, its group and the first plan that has it. */
export type PlanFeatureGridRow = {
  feature: PlanFeature;
  name: string;
  group: PlanFeatureGroup;
  startsAt: LeaguePlan;
};

export function planCapRows(config: PlanConfig): PlanCapGridRow[] {
  return Object.values(PlanCap).map((cap) => ({ cap, name: enumLabel('PlanCap', cap), limits: config.caps[cap] }));
}

/** Each feature in the API's groups (`featureGroups`, #2110, #2107): the app never keeps which group a feature is in. */
export function planFeatureRows(config: PlanConfig, featureGroups: readonly PlanFeatureGroupDto[]): PlanFeatureGridRow[] {
  return featureGroups.flatMap(({ group, features }) => features.map((feature) => ({
    feature,
    name: enumLabel('PlanFeature', feature),
    group,
    startsAt: config.features[feature],
  })));
}

/** The whole PLAN_CONFIG record with only this cap's row changed, as its Save sends it. */
export function withPlanCap(config: PlanConfig, cap: PlanCap, limits: PlanConfig['caps'][PlanCap]): PlanConfig {
  return { ...config, caps: { ...config.caps, [cap]: limits } };
}

/** The whole PLAN_CONFIG record with only this feature's starting plan changed. */
export function withPlanFeature(config: PlanConfig, feature: PlanFeature, startsAt: LeaguePlan): PlanConfig {
  return { ...config, features: { ...config.features, [feature]: startsAt } };
}
