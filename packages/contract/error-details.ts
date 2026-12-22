/**
 * `errorDetailsOf` (#3557): a refusal's typed details, parsed by its code's published schema. The
 * web app reads an error's details only through it. Apart from the contract's main entry so the
 * API's build never loads the generated zod definitions.
 */
import type { ZodType } from 'zod';
import type { ApiErrorDetails, ApiErrorDetailsByCode, DetailedErrorCode } from './api-error-details';
import { zClutchCardsRunningDetails, zPlanFeatureRefusalDetails, zProviderSwitchNotReadyDetails } from './generated/hey-api/zod.gen';

/** Each listed code's schema; the type keeps it to the codes `ApiErrorDetailsByCode` lists, every one. */
const API_ERROR_DETAILS: { [C in DetailedErrorCode]: ZodType<ApiErrorDetailsByCode[C]> } = {
  LEAGUE_FEATURE_SWITCHED_OFF: zPlanFeatureRefusalDetails,
  PLAN_FEATURE_NOT_INCLUDED: zPlanFeatureRefusalDetails,
  PROVIDER_CLUTCH_CARD_RUNNING: zClutchCardsRunningDetails,
  PROVIDER_SWITCH_NOT_READY: zProviderSwitchNotReadyDetails,
  SPORT_LEAGUE_CLUTCH_CARD_RUNNING: zClutchCardsRunningDetails,
};

/** What an error is read as: an error the client made (`code`, `details`) or an envelope's error payload. */
export interface ErrorWithDetails {
  code?: string;
  details?: unknown;
}

/**
 * The details of an error of `code`, parsed by that code's schema; undefined for an error of any
 * other code, or whose details do not parse.
 */
export function errorDetailsOf<C extends DetailedErrorCode>(code: C, error: ErrorWithDetails | null | undefined): ApiErrorDetails<C> | undefined {
  if (error?.code !== code) return undefined;
  const parsed = API_ERROR_DETAILS[code].safeParse(error.details);
  return parsed.success ? parsed.data : undefined;
}
