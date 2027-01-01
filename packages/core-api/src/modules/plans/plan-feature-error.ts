/**
 * The refusal of a write the league's plan does not allow (#948): PLAN_FEATURE_NOT_INCLUDED, with
 * the feature in `details`. The plan feature gate and the services that refuse such a write throw it.
 */

import { CodedError, type PlanFeature } from '@poolmaster/shared/domain';

/** The refusal of `feature`, such as switching the Hall of Lame without the record book. Never names a plan. */
export function planFeatureNotIncludedError(feature: PlanFeature): CodedError<'PLAN_FEATURE_NOT_INCLUDED'> {
  return new CodedError('PLAN_FEATURE_NOT_INCLUDED', 'This league\'s plan does not include this.', { feature });
}
