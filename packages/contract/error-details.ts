/**
 * `errorDetailsOf` (#3557): a refusal's typed details, parsed by its code's published schema, and
 * what a screen reads whatever the code: the request field a refusal is about (`refusedFieldOf`,
 * #4312), the next step it offers (`refusalOfferOf`) and the facts its words name (`refusalFactsOf`). The web app reads an error's
 * details only through these. Apart from the contract's main entry so the
 * API's build never loads the generated zod definitions.
 */
import type { ZodType } from 'zod';
import { isDetailedErrorCode, type ApiErrorDetails, type ApiErrorDetailsByCode, type DetailedErrorCode, type RefusedField } from './api-error-details';
import type { RefusalOffer } from './enums';
import { zAccountEmailRefusalDetails, zAccountUsernameRefusalDetails, zAdminOverrideNoteRefusalDetails, zClutchCardsRunningDetails, zCurrentPasswordRefusalDetails, zEntryNameRefusalDetails, zEntryTiebreakerRefusalDetails, zInvitationDailyLimitDetails, zLeagueCodeRefusalDetails, zLeagueMemberRefusalDetails, zLocaleRefusalDetails, zPlanFeatureRefusalDetails, zPlanLimitRefusalDetails, zPlayoffTierTooSmallDetails, zProfileFirstSourcesRefusalDetails, zProviderSwitchNotReadyDetails, zSquadNameRefusalDetails, zSyncFindingWaiveNoteRefusalDetails, zTierProfileLayoutRefusalDetails, zTimeZoneRefusalDetails } from './generated/hey-api/zod.gen';

/** Each listed code's schema; the type keeps it to the codes `ApiErrorDetailsByCode` lists, every one. */
const API_ERROR_DETAILS: { [C in DetailedErrorCode]: ZodType<ApiErrorDetailsByCode[C]> } = {
  ACCOUNT_EMAIL_TAKEN: zAccountEmailRefusalDetails,
  ACCOUNT_USERNAME_TAKEN: zAccountUsernameRefusalDetails,
  ADMIN_OVERRIDE_NOTE_REQUIRED: zAdminOverrideNoteRefusalDetails,
  CONTEST_ENTRY_NAME_DUPLICATE: zEntryNameRefusalDetails,
  CONTEST_TIEBREAKER_MISSING: zEntryTiebreakerRefusalDetails,
  CONTEST_TIEBREAKER_NOT_TAKEN: zEntryTiebreakerRefusalDetails,
  CONTEST_TIEBREAKER_OUT_OF_RANGE: zEntryTiebreakerRefusalDetails,
  CURRENT_PASSWORD_REQUIRED: zCurrentPasswordRefusalDetails,
  INVALID_CURRENT_PASSWORD: zCurrentPasswordRefusalDetails,
  LEAGUE_ALREADY_MEMBER: zLeagueMemberRefusalDetails,
  LEAGUE_CODE_CONFLICT: zLeagueCodeRefusalDetails,
  LEAGUE_CODE_RESERVED: zLeagueCodeRefusalDetails,
  LEAGUE_FEATURE_SWITCHED_OFF: zPlanFeatureRefusalDetails,
  LEAGUE_INVITATION_DAILY_LIMIT_REACHED: zInvitationDailyLimitDetails,
  LOCALE_UNKNOWN: zLocaleRefusalDetails,
  PLAN_FEATURE_NOT_INCLUDED: zPlanFeatureRefusalDetails,
  PLAN_SPORTS_LEAGUE_LIMIT_REACHED: zPlanLimitRefusalDetails,
  PLATFORM_TIER_PROFILE_INVALID: zTierProfileLayoutRefusalDetails,
  PLATFORM_TIER_PROFILE_TIER_TOO_SMALL: zPlayoffTierTooSmallDetails,
  PROFILE_FIRST_SOURCES_DIFFER: zProfileFirstSourcesRefusalDetails,
  PROVIDER_CLUTCH_CARD_RUNNING: zClutchCardsRunningDetails,
  PROVIDER_SWITCH_NOT_READY: zProviderSwitchNotReadyDetails,
  SPORT_LEAGUE_CLUTCH_CARD_RUNNING: zClutchCardsRunningDetails,
  SQUAD_NAME_TAKEN: zSquadNameRefusalDetails,
  SYNC_FINDING_WAIVE_NOTE_REQUIRED: zSyncFindingWaiveNoteRefusalDetails,
  TIME_ZONE_UNKNOWN: zTimeZoneRefusalDetails,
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

/** An error's typed details, whatever its code; undefined for a code that carries none, or details that do not parse. */
function anyErrorDetailsOf(error: ErrorWithDetails | null | undefined): ApiErrorDetailsByCode[DetailedErrorCode] | undefined {
  return error?.code !== undefined && isDetailedErrorCode(error.code) ? errorDetailsOf(error.code, error) : undefined;
}

/**
 * The property of the refused request body this refusal is about, if it names one (#4312): where a
 * form shows the refusal's words. Any other refusal is about the whole form.
 */
export function refusedFieldOf(error: ErrorWithDetails | null | undefined): RefusedField | undefined {
  const details = anyErrorDetailsOf(error);
  return details !== undefined && 'field' in details ? details.field : undefined;
}

/**
 * The plain numbers and text in a refusal's details, by name, for the placeholders in its code's
 * words (#4729). None for a code that carries no details, or details that do not parse.
 */
export function refusalFactsOf(error: ErrorWithDetails | null | undefined): Readonly<Record<string, string | number>> {
  return Object.fromEntries(
    Object.entries(anyErrorDetailsOf(error) ?? {}).filter((fact): fact is [string, string | number] => typeof fact[1] === 'string' || typeof fact[1] === 'number'),
  );
}

/** The next step this refusal offers the viewer, if any (#4312): only one they may take. */
export function refusalOfferOf(error: ErrorWithDetails | null | undefined): RefusalOffer | undefined {
  const details = anyErrorDetailsOf(error);
  return details !== undefined && 'offers' in details ? details.offers ?? undefined : undefined;
}
