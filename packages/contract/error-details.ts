/**
 * `errorDetailsOf` (#3557): a refusal's typed details, parsed by its code's published schema, and
 * the two members a screen reads whatever the code (#4312): the request field a refusal is about
 * (`refusedFieldOf`) and the next step it offers (`refusalOfferOf`). The web app reads an error's
 * details only through these. Apart from the contract's main entry so the
 * API's build never loads the generated zod definitions.
 */
import type { ZodType } from 'zod';
import { isDetailedErrorCode, type ApiErrorDetails, type ApiErrorDetailsByCode, type DetailedErrorCode, type RefusedField } from './api-error-details';
import type { RefusalOffer } from './enums';
import { zAccountEmailRefusalDetails, zAccountUsernameRefusalDetails, zAdminOverrideNoteRefusalDetails, zClutchCardsRunningDetails, zCurrentPasswordRefusalDetails, zCustomPointsRefusalDetails, zEntryNameRefusalDetails, zEntryTiebreakerRefusalDetails, zInvitationDailyLimitDetails, zLeagueCodeRefusalDetails, zLeagueMemberRefusalDetails, zLeaguePlanRefusalDetails, zLocaleRefusalDetails, zPlanFeatureRefusalDetails, zPlanLimitRefusalDetails, zPlayoffTierTooSmallDetails, zPointsProfileRefusalDetails, zProfileFirstSourcesRefusalDetails, zProviderSwitchNotReadyDetails, zSquadNameRefusalDetails, zSyncFindingWaiveNoteRefusalDetails, zTierProfileLayoutRefusalDetails, zTimeZoneRefusalDetails } from './generated/hey-api/zod.gen';

/** Each listed code's schema; the type keeps it to the codes `ApiErrorDetailsByCode` lists, every one. */
const API_ERROR_DETAILS: { [C in DetailedErrorCode]: ZodType<ApiErrorDetailsByCode[C]> } = {
  ACCOUNT_EMAIL_TAKEN: zAccountEmailRefusalDetails,
  ACCOUNT_USERNAME_TAKEN: zAccountUsernameRefusalDetails,
  ADMIN_OVERRIDE_NOTE_REQUIRED: zAdminOverrideNoteRefusalDetails,
  ADMIN_OVERRIDE_NOTE_UNUSED: zAdminOverrideNoteRefusalDetails,
  CONTEST_ENTRY_NAME_DUPLICATE: zEntryNameRefusalDetails,
  CONTEST_TIEBREAKER_MISSING: zEntryTiebreakerRefusalDetails,
  CONTEST_TIEBREAKER_NOT_TAKEN: zEntryTiebreakerRefusalDetails,
  CONTEST_TIEBREAKER_OUT_OF_RANGE: zEntryTiebreakerRefusalDetails,
  CUP_CUSTOM_POINTS_INVALID: zCustomPointsRefusalDetails,
  CURRENT_PASSWORD_REQUIRED: zCurrentPasswordRefusalDetails,
  INVALID_CURRENT_PASSWORD: zCurrentPasswordRefusalDetails,
  LEAGUE_ALREADY_MEMBER: zLeagueMemberRefusalDetails,
  LEAGUE_CODE_CONFLICT: zLeagueCodeRefusalDetails,
  LEAGUE_CODE_RESERVED: zLeagueCodeRefusalDetails,
  LEAGUE_FEATURE_SWITCHED_OFF: zPlanFeatureRefusalDetails,
  LEAGUE_INVITATION_DAILY_LIMIT_REACHED: zInvitationDailyLimitDetails,
  LEAGUE_PLAN_BELOW_PREVIEW: zLeaguePlanRefusalDetails,
  LOCALE_UNKNOWN: zLocaleRefusalDetails,
  PLAN_FEATURE_NOT_INCLUDED: zPlanFeatureRefusalDetails,
  PLAN_SPORTS_LEAGUE_LIMIT_REACHED: zPlanLimitRefusalDetails,
  PLATFORM_TIER_PROFILE_INVALID: zTierProfileLayoutRefusalDetails,
  PLATFORM_TIER_PROFILE_TIER_TOO_SMALL: zPlayoffTierTooSmallDetails,
  POINTS_PROFILE_NOT_ALLOWED: zPointsProfileRefusalDetails,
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
 * The numbers and plain strings a refusal's details state, by name: what fills its sentence's
 * placeholders (#4729). An enum value comes with them as its code, which no sentence may name
 * (`ErrorFactKey`) and no screen may pass (`ErrorContextValues`). Undefined where its code carries
 * details and these do not parse; nothing in it for a code that carries none.
 */
export function errorFactsOf(error: ErrorWithDetails | null | undefined): Readonly<Record<string, string | number>> | undefined {
  if (error?.code === undefined || !isDetailedErrorCode(error.code)) return {};
  const details = anyErrorDetailsOf(error);
  if (details === undefined) return undefined;
  return Object.fromEntries(Object.entries(details).filter((entry): entry is [string, string | number] => typeof entry[1] === 'string' || typeof entry[1] === 'number'));
}

/**
 * The property of the refused request body this refusal is about, if it names one (#4312): where a
 * form shows the refusal's words. Any other refusal is about the whole form.
 */
export function refusedFieldOf(error: ErrorWithDetails | null | undefined): RefusedField | undefined {
  const details = anyErrorDetailsOf(error);
  return details !== undefined && 'field' in details ? details.field : undefined;
}

/** The next step this refusal offers the viewer, if any (#4312): only one they may take. */
export function refusalOfferOf(error: ErrorWithDetails | null | undefined): RefusalOffer | undefined {
  const details = anyErrorDetailsOf(error);
  return details !== undefined && 'offers' in details ? details.offers ?? undefined : undefined;
}
