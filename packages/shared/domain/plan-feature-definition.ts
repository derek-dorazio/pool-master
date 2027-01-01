import type { PlanFeature, PlanFeatureGroup } from '@poolmaster/contract';
import type { League } from './types';

/** The league's own on and off switches (#2667), named by the column that holds each. */
export type LeagueSwitchColumn = Extract<keyof League, 'championshipSwitch' | 'cupsSwitch'>;

/**
 * What a plan feature is: one object per `PlanFeature`, holding every fact that is true of the
 * feature itself and changes only with a deployment (#4421;
 * `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
 * through a port*). The plan a feature starts at is not one: a root admin edits it, in PLAN_CONFIG.
 *
 * How code gets one: the plan entitlements service asks `PlanFeatureDefinitionReader`, and is the
 * one that answers what these facts mean for a league.
 *
 * To add a fact: add the field here, and the compiler names every entry of the list that lacks it.
 */
export interface PlanFeatureDefinition {
  /** Which feature this is. The key a table, PLAN_CONFIG and the API hold; never the definition. */
  readonly code: PlanFeature;
  /** What the feature is, in English, for agents and root admins. Not a display string: no member reads it. */
  readonly description: string;
  /** The group the Plans page lists it under (#2110). */
  readonly group: PlanFeatureGroup;
  /**
   * The league switch that takes the feature away while OFF (#2667), or null for none. The year in
   * review email names none: it holds both parts, and leaves out the section of a part that is off.
   */
  readonly leagueSwitch: LeagueSwitchColumn | null;
  /** Whether the feature is an email about the events of the league's favorite sports (#851). */
  readonly sentForFavoriteSports: boolean;
}
