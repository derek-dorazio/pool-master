import type { LeaguePlan } from '@poolmaster/contract';

/**
 * What a league plan is: one object per `LeaguePlan`, holding every fact that is true of the plan
 * itself and changes only with a deployment (#4421). What a plan allows and costs is not one: a
 * root admin edits that, in PLAN_CONFIG and the payments settings.
 *
 * How code gets one: the plan entitlements service asks `LeaguePlanDefinitionReader`.
 */
export interface LeaguePlanDefinition {
  /** Which plan this is. The key a table and the API hold; never the definition. */
  readonly code: LeaguePlan;
  /** What the plan is, in English, for agents and root admins. Not a display string: no member reads it. */
  readonly description: string;
  /** Whether a commissioner may move their league to it; a root admin may set any plan. */
  readonly commissionerSelectable: boolean;
  /**
   * How many months every new league is gifted this plan from signup (the #931 plan §3), or null
   * for a plan that is not the gift. Exactly one plan is. The `leagues.plan` and
   * `leagues.plan_renews_at` column defaults write the same gift at signup.
   */
  readonly signupGiftMonths: number | null;
}
