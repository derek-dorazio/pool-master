/**
 * The error a write the league's plan does not allow throws (#948). It answers 403
 * PLAN_FEATURE_NOT_INCLUDED with the feature and the way to it in `details`: the plan feature gate sends it, and the
 * global error handler answers one a service throws.
 */

import type { ApiErrorDetails } from '@poolmaster/contract';
import type { PlanFeature, RefusalOffer } from '@poolmaster/shared/domain';

/** A write the league's plan does not allow, such as switching the Hall of Lame without the record book. */
export class PlanFeatureNotIncludedError extends Error {
  readonly code = 'PLAN_FEATURE_NOT_INCLUDED';
  readonly statusCode = 403;
  readonly details: ApiErrorDetails<'PLAN_FEATURE_NOT_INCLUDED'>;

  /** `offers`: SEE_PLANS where the viewer may change the league's plan (a write only its commissioners make), else null. */
  constructor(readonly feature: PlanFeature, offers: RefusalOffer | null) {
    super('This league\'s plan does not include this.');
    this.name = 'PlanFeatureNotIncludedError';
    this.details = { feature, offers };
  }
}
