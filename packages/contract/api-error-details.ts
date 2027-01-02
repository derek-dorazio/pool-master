/**
 * The error codes whose envelope carries typed `details` (#3557), and each one's shape: the one
 * table of them. The API sends `details` for these codes only (a 400's validation issues apart),
 * and its error classes take details exactly when their code is here, so a listed code cannot be
 * thrown without its details and any other code cannot be thrown with any. A screen reads them
 * through `errorDetailsOf` (`@poolmaster/contract/error-details`), never the raw `details`.
 *
 * A code is added only with a reader of its details (`rules/service-rules.md` §7 *Error Handling*).
 * Each shape is a published component, named in the description of every route that answers it.
 */
import type { ApiErrorCode } from './api-error-codes';
import type { AssertTrue } from './assert-never';
import type { AccountEmailRefusalDetails, AccountUsernameRefusalDetails, AdminOverrideNoteRefusalDetails, ClutchCardsRunningDetails, CurrentPasswordRefusalDetails, CustomPointsRefusalDetails, EntryNameRefusalDetails, EntryTiebreakerRefusalDetails, InvitationDailyLimitDetails, LeagueCodeRefusalDetails, LeagueMemberRefusalDetails, LeaguePlanRefusalDetails, LocaleRefusalDetails, PlanFeatureRefusalDetails, PlanLimitRefusalDetails, PlayoffTierTooSmallDetails, PointsProfileRefusalDetails, ProfileFirstSourcesRefusalDetails, ProviderSwitchNotReadyDetails, SquadNameRefusalDetails, SyncFindingWaiveNoteRefusalDetails, TierProfileLayoutRefusalDetails, TimeZoneRefusalDetails } from './generated/hey-api/types.gen';

export interface ApiErrorDetailsByCode {
  ACCOUNT_EMAIL_TAKEN: AccountEmailRefusalDetails;
  ACCOUNT_USERNAME_TAKEN: AccountUsernameRefusalDetails;
  ADMIN_OVERRIDE_NOTE_REQUIRED: AdminOverrideNoteRefusalDetails;
  ADMIN_OVERRIDE_NOTE_UNUSED: AdminOverrideNoteRefusalDetails;
  CONTEST_ENTRY_NAME_DUPLICATE: EntryNameRefusalDetails;
  CONTEST_TIEBREAKER_MISSING: EntryTiebreakerRefusalDetails;
  CONTEST_TIEBREAKER_NOT_TAKEN: EntryTiebreakerRefusalDetails;
  CONTEST_TIEBREAKER_OUT_OF_RANGE: EntryTiebreakerRefusalDetails;
  CUP_CUSTOM_POINTS_INVALID: CustomPointsRefusalDetails;
  CURRENT_PASSWORD_REQUIRED: CurrentPasswordRefusalDetails;
  INVALID_CURRENT_PASSWORD: CurrentPasswordRefusalDetails;
  LEAGUE_ALREADY_MEMBER: LeagueMemberRefusalDetails;
  LEAGUE_CODE_CONFLICT: LeagueCodeRefusalDetails;
  LEAGUE_CODE_RESERVED: LeagueCodeRefusalDetails;
  LEAGUE_FEATURE_SWITCHED_OFF: PlanFeatureRefusalDetails;
  LEAGUE_INVITATION_DAILY_LIMIT_REACHED: InvitationDailyLimitDetails;
  LEAGUE_PLAN_BELOW_PREVIEW: LeaguePlanRefusalDetails;
  LOCALE_UNKNOWN: LocaleRefusalDetails;
  PLAN_FEATURE_NOT_INCLUDED: PlanFeatureRefusalDetails;
  PLAN_SPORTS_LEAGUE_LIMIT_REACHED: PlanLimitRefusalDetails;
  PLATFORM_TIER_PROFILE_INVALID: TierProfileLayoutRefusalDetails;
  PLATFORM_TIER_PROFILE_TIER_TOO_SMALL: PlayoffTierTooSmallDetails;
  POINTS_PROFILE_NOT_ALLOWED: PointsProfileRefusalDetails;
  PROFILE_FIRST_SOURCES_DIFFER: ProfileFirstSourcesRefusalDetails;
  PROVIDER_CLUTCH_CARD_RUNNING: ClutchCardsRunningDetails;
  PROVIDER_SWITCH_NOT_READY: ProviderSwitchNotReadyDetails;
  SPORT_LEAGUE_CLUTCH_CARD_RUNNING: ClutchCardsRunningDetails;
  SQUAD_NAME_TAKEN: SquadNameRefusalDetails;
  SYNC_FINDING_WAIVE_NOTE_REQUIRED: SyncFindingWaiveNoteRefusalDetails;
  TIME_ZONE_UNKNOWN: TimeZoneRefusalDetails;
}

export type DetailedErrorCode = keyof ApiErrorDetailsByCode;

/** The details a code's envelope carries. */
export type ApiErrorDetails<C extends DetailedErrorCode> = ApiErrorDetailsByCode[C];

/** Every code whose envelope carries no details: what a general error class takes, so a code with details is thrown by a class that states them. */
export type PlainErrorCode = Exclude<ApiErrorCode, DetailedErrorCode>;

/** The details a sentence can be filled with as they are: a number or a plain string. An enum value, a list or a null has words of its own. */
type FactKeyOf<D> = D extends unknown
  ? { [K in Extract<keyof D, string>]: [D[K]] extends [string | number] ? (string extends D[K] ? K : number extends D[K] ? K : never) : never }[Extract<keyof D, string>]
  : never;
/** The facts of a code's details its sentence may name (#4729); none for a code without details. */
export type ErrorFactKey<C extends ApiErrorCode> = C extends DetailedErrorCode ? FactKeyOf<ApiErrorDetailsByCode[C]> : never;
type KeyOf<D> = D extends unknown ? Extract<keyof D, string> : never;
/** Every key some refusal's details state, whether or not a sentence can name it. */
export type ApiErrorDetailsKey = KeyOf<ApiErrorDetailsByCode[DetailedErrorCode]>;

/** The one request field each code that names one is about. */
type RefusedFieldOf<D> = D extends { field: infer F } ? F : never;
/** Every request field a refusal can name (#4312). */
export type RefusedField = RefusedFieldOf<ApiErrorDetailsByCode[DetailedErrorCode]>;

/**
 * What an error of a code is made with beyond its message: its details for a listed code, nothing
 * for any other. Spread as an error class's last constructor parameters. (`never`, as a check of
 * an error's class infers it, takes nothing.)
 */
export type ErrorDetailsArgs<C extends ApiErrorCode> = [C] extends [never] ? [] : C extends DetailedErrorCode ? [details: ApiErrorDetails<C>] : [];

/** Every code that carries details, keyed so a code added to the table does not compile until it is here too. */
const DETAILED_ERROR_CODES: Readonly<Record<DetailedErrorCode, true>> = {
  ACCOUNT_EMAIL_TAKEN: true,
  ACCOUNT_USERNAME_TAKEN: true,
  ADMIN_OVERRIDE_NOTE_REQUIRED: true,
  ADMIN_OVERRIDE_NOTE_UNUSED: true,
  CONTEST_ENTRY_NAME_DUPLICATE: true,
  CONTEST_TIEBREAKER_MISSING: true,
  CONTEST_TIEBREAKER_NOT_TAKEN: true,
  CONTEST_TIEBREAKER_OUT_OF_RANGE: true,
  CUP_CUSTOM_POINTS_INVALID: true,
  CURRENT_PASSWORD_REQUIRED: true,
  INVALID_CURRENT_PASSWORD: true,
  LEAGUE_ALREADY_MEMBER: true,
  LEAGUE_CODE_CONFLICT: true,
  LEAGUE_CODE_RESERVED: true,
  LEAGUE_FEATURE_SWITCHED_OFF: true,
  LEAGUE_INVITATION_DAILY_LIMIT_REACHED: true,
  LEAGUE_PLAN_BELOW_PREVIEW: true,
  LOCALE_UNKNOWN: true,
  PLAN_FEATURE_NOT_INCLUDED: true,
  PLAN_SPORTS_LEAGUE_LIMIT_REACHED: true,
  PLATFORM_TIER_PROFILE_INVALID: true,
  PLATFORM_TIER_PROFILE_TIER_TOO_SMALL: true,
  POINTS_PROFILE_NOT_ALLOWED: true,
  PROFILE_FIRST_SOURCES_DIFFER: true,
  PROVIDER_CLUTCH_CARD_RUNNING: true,
  PROVIDER_SWITCH_NOT_READY: true,
  SPORT_LEAGUE_CLUTCH_CARD_RUNNING: true,
  SQUAD_NAME_TAKEN: true,
  SYNC_FINDING_WAIVE_NOTE_REQUIRED: true,
  TIME_ZONE_UNKNOWN: true,
};

/** Whether a code's envelope carries typed details. */
export function isDetailedErrorCode(code: string): code is DetailedErrorCode {
  return Object.hasOwn(DETAILED_ERROR_CODES, code);
}

/** Every listed code is an `ApiErrorCode`. */
export type DetailedCodesAreApiErrorCodes = AssertTrue<DetailedErrorCode extends ApiErrorCode ? true : false>;
