/**
 * The typed `details` of the error codes that carry them (#3557), each a published component, so
 * the generated contract types them and `errorDetailsOf` (`@poolmaster/contract/error-details`)
 * parses them by code. A code carries details only with a reader of them
 * (`rules/service-rules.md` §7 *Error Handling*); a 400's validation issues are not in this table.
 */
import { z } from 'zod';
import { PlanFeature, RefusalOffer, SyncProviderChangeBlocker, SyncProviderChangeState } from '@poolmaster/contract';
import type { RegisterRequest } from './auth.dto';
import type { EnterGameStatusRequest, SaveGameSideLineRequest } from './bracket.dto';
import type { UpdateContestEntryRequest } from './contests.dto';
import type { AcceptInvitationRequest, CreateLeagueRequest, UpdateLeagueChampionshipSettingsRequest } from './leagues.dto';
import type { UpdateCustomerLeaguePlanRequest } from './plans.dto';
import type { ReplaceSportEventTierAssignmentsRequest, SetFieldRowStatusRequest, UpdateSportEventParticipantsRequest, UpdateSportEventRequest } from './events.dto';
import type { PlayerGameStatsRequest } from './game-box-score.dto';
import type { UpdateGolfRoundScoreRequest } from './golf-scores.dto';
import type { UpdateParticipantRequest } from './participants.dto';
import type { SaveGamePicksRequest } from './predictions.dto';
import type { EnterRaceResultRequest } from './race-results.dto';
import type { CallOffEventRoundRequest } from './round-call-off.dto';
import { registerSchema } from './schema-registry';
import type { SubmitContestEntryRequest } from './selections.dto';
import type { PlatformTierProfileWriteRequest } from './profiles.dto';
import { StrandedClutchCardsShape, type UpdateSportLeagueRequest } from './sport-catalog.dto';
import type { CreateSquadRequest, UpdateSquadRequest } from './squads.dto';
import type { ChangeProviderSyncFindingStatusRequest } from './sync-findings.dto';
import type { RegisterWithTeamOwnerInvitationRequest } from './team-owner-invitations.dto';
import type { UserPasswordChangeRequest, UserPreferencesUpdateRequest, UserProfileUpdateRequest } from './users.dto';

/**
 * The member a refusal about one field of the request it refused carries (#4312): `field`, the
 * request body's own property name. A code is one rule and names one field; where its routes spell
 * the property differently, `field` is the closed union of the spellings and the refusing function is
 * told which its request used; a second code is only for a different rule. Each spelling is checked
 * where it is made against the request type of every route that uses it (`'name' satisfies keyof (A |
 * B)`: a key of each), so renaming the property does not compile. Read through `refusedFieldOf`,
 * never by code.
 */
const refusedFieldShape = <const F extends string>(...spellings: [F, ...F[]]) => ({
  field: z.enum(spellings).describe('The property of the refused request body the refusal is about, spelled as the request schema spells it.'),
});

/**
 * The member a refusal with a next step carries (#4312): the action it offers this viewer. Read
 * through `refusalOfferOf`, never by code.
 */
const RefusalOfferShape = {
  offers: z.enum(RefusalOffer).nullable().describe('The next step offered to this viewer, sent only when they may take it: SEE_PLANS opens the league\'s Plan page; GO_TO_LEAGUE opens the league they are already in. Null when they may take none.'),
};

/** 403 PLAN_FEATURE_NOT_INCLUDED and LEAGUE_FEATURE_SWITCHED_OFF: the feature refused, never a plan (#948). */
const PlanFeatureRefusalDetailsSchema = z.object({
  feature: z.enum(PlanFeature).describe('The feature the league\'s plan lacks, or its commissioners switched off.'),
}).describe('The details of 403 PLAN_FEATURE_NOT_INCLUDED and LEAGUE_FEATURE_SWITCHED_OFF.');

/** 403 PLAN_SPORTS_LEAGUE_LIMIT_REACHED: the way to a plan with more room. */
const PlanLimitRefusalDetailsSchema = z.object({
  ...RefusalOfferShape,
}).describe('The details of 403 PLAN_SPORTS_LEAGUE_LIMIT_REACHED.');

/** 409 LEAGUE_ALREADY_MEMBER, on joining a league: the way to the league they are in. */
const LeagueMemberRefusalDetailsSchema = z.object({
  ...RefusalOfferShape,
}).describe('The details of 409 LEAGUE_ALREADY_MEMBER.');

/** 409 LEAGUE_CODE_CONFLICT and 422 LEAGUE_CODE_RESERVED, on creating a league. */
const LeagueCodeRefusalDetailsSchema = z.object({
  ...refusedFieldShape('leagueCode' satisfies keyof CreateLeagueRequest),
}).describe('The details of 409 LEAGUE_CODE_CONFLICT and 422 LEAGUE_CODE_RESERVED.');

/** 422 LEAGUE_PLAN_BELOW_PREVIEW, on a root admin's save of a league's plan with a preview extension (#4617). */
const LeaguePlanRefusalDetailsSchema = z.object({
  ...refusedFieldShape('plan' satisfies keyof UpdateCustomerLeaguePlanRequest),
}).describe('The details of 422 LEAGUE_PLAN_BELOW_PREVIEW.');

/** 422 CUP_CUSTOM_POINTS_INVALID, on a save of the championship settings with the league's own points (#4267). */
const CustomPointsRefusalDetailsSchema = z.object({
  ...refusedFieldShape('customPoints' satisfies keyof Extract<UpdateLeagueChampionshipSettingsRequest, { pointsSource: 'CUSTOM' }>),
}).describe('The details of 422 CUP_CUSTOM_POINTS_INVALID.');

/** 422 POINTS_PROFILE_NOT_ALLOWED, on a save of the championship settings that picks a points profile (#4267). */
const PointsProfileRefusalDetailsSchema = z.object({
  ...refusedFieldShape('platformPointsProfileId' satisfies keyof Extract<UpdateLeagueChampionshipSettingsRequest, { pointsSource: 'PROFILE' }>),
}).describe('The details of 422 POINTS_PROFILE_NOT_ALLOWED.');

/** 409 ACCOUNT_EMAIL_TAKEN, on signing up and on a profile save. A sign-up from a team invitation takes the invitation's email, so its request has no such field and its form says the words at its top. */
const AccountEmailRefusalDetailsSchema = z.object({
  ...refusedFieldShape('email' satisfies keyof (RegisterRequest | UserProfileUpdateRequest)),
}).describe('The details of 409 ACCOUNT_EMAIL_TAKEN.');

/** 409 ACCOUNT_USERNAME_TAKEN, on signing up and on a profile save. */
const AccountUsernameRefusalDetailsSchema = z.object({
  ...refusedFieldShape('username' satisfies keyof (RegisterRequest | RegisterWithTeamOwnerInvitationRequest | UserProfileUpdateRequest)),
}).describe('The details of 409 ACCOUNT_USERNAME_TAKEN.');

/** 422 INVALID_CURRENT_PASSWORD, on a password change and on a person's change of their own email, and CURRENT_PASSWORD_REQUIRED on the second. */
const CurrentPasswordRefusalDetailsSchema = z.object({
  ...refusedFieldShape('currentPassword' satisfies keyof (UserPasswordChangeRequest | UserProfileUpdateRequest)),
}).describe('The details of 422 INVALID_CURRENT_PASSWORD and CURRENT_PASSWORD_REQUIRED.');

/** 409 SQUAD_NAME_TAKEN, on creating and renaming a team (`name`) and on joining a league (`teamName`). */
const SquadNameRefusalDetailsSchema = z.object({
  ...refusedFieldShape('name' satisfies keyof (CreateSquadRequest | UpdateSquadRequest), 'teamName' satisfies keyof AcceptInvitationRequest),
}).describe('The details of 409 SQUAD_NAME_TAKEN.');

/** 400 or 409 CONTEST_ENTRY_NAME_DUPLICATE, on editing an entry (`name`), and on a submit and a save of game picks that carry one (`entryName`, #4313). */
const EntryNameRefusalDetailsSchema = z.object({
  ...refusedFieldShape('name' satisfies keyof UpdateContestEntryRequest, 'entryName' satisfies keyof (SubmitContestEntryRequest | SaveGamePicksRequest)),
}).describe('The details of CONTEST_ENTRY_NAME_DUPLICATE.');

/** CONTEST_TIEBREAKER_MISSING, CONTEST_TIEBREAKER_NOT_TAKEN and CONTEST_TIEBREAKER_OUT_OF_RANGE, on an entry's edit, submit and save of game picks (#4313). */
const EntryTiebreakerRefusalDetailsSchema = z.object({
  ...refusedFieldShape('tiebreakerValue' satisfies keyof (UpdateContestEntryRequest | SubmitContestEntryRequest | SaveGamePicksRequest)),
}).describe('The details of CONTEST_TIEBREAKER_MISSING, CONTEST_TIEBREAKER_NOT_TAKEN and CONTEST_TIEBREAKER_OUT_OF_RANGE.');

/** 422 ADMIN_OVERRIDE_NOTE_REQUIRED, on every write of a root admin's value over a fed one (#4637), and ADMIN_OVERRIDE_NOTE_UNUSED, on a write that records no override (#4653). */
const AdminOverrideNoteRefusalDetailsSchema = z.object({
  ...refusedFieldShape('note' satisfies keyof (
    | CallOffEventRoundRequest | EnterGameStatusRequest | EnterRaceResultRequest | PlayerGameStatsRequest | ReplaceSportEventTierAssignmentsRequest | SaveGameSideLineRequest
    | SetFieldRowStatusRequest | UpdateGolfRoundScoreRequest | UpdateParticipantRequest | UpdateSportEventParticipantsRequest | UpdateSportEventRequest
  )),
}).describe('The details of 422 ADMIN_OVERRIDE_NOTE_REQUIRED and ADMIN_OVERRIDE_NOTE_UNUSED.');

/** 422 SYNC_FINDING_WAIVE_NOTE_REQUIRED, on a finding's status change (#4637). */
const SyncFindingWaiveNoteRefusalDetailsSchema = z.object({
  ...refusedFieldShape('waiveNote' satisfies keyof ChangeProviderSyncFindingStatusRequest),
}).describe('The details of 422 SYNC_FINDING_WAIVE_NOTE_REQUIRED.');

/** 422 TIME_ZONE_UNKNOWN, on signing up and on a display preferences save. */
const TimeZoneRefusalDetailsSchema = z.object({
  ...refusedFieldShape('timezone' satisfies keyof (RegisterRequest | RegisterWithTeamOwnerInvitationRequest | UserPreferencesUpdateRequest)),
}).describe('The details of 422 TIME_ZONE_UNKNOWN.');

/** 422 LOCALE_UNKNOWN, on signing up and on a display preferences save. */
const LocaleRefusalDetailsSchema = z.object({
  ...refusedFieldShape('locale' satisfies keyof (RegisterRequest | RegisterWithTeamOwnerInvitationRequest | UserPreferencesUpdateRequest)),
}).describe('The details of 422 LOCALE_UNKNOWN.');

/** 422 PROFILE_FIRST_SOURCES_DIFFER, on a sport league's settings save: a rule about the pair of profiles, which names the pricing profile whichever of the two the save changed. */
const ProfileFirstSourcesRefusalDetailsSchema = z.object({
  ...refusedFieldShape('pricingProfile' satisfies keyof UpdateSportLeagueRequest),
}).describe('The details of 422 PROFILE_FIRST_SOURCES_DIFFER: always the pricing profile, the second of the pair that disagrees.');

type RangesProfileWrite = Extract<PlatformTierProfileWriteRequest, { type: 'RANGES' }>;

/** 422 PLATFORM_TIER_PROFILE_INVALID, on making a tier profile: the ranges or sources of a ranges layout. */
const TierProfileLayoutRefusalDetailsSchema = z.object({
  ...refusedFieldShape(
    'ranges' satisfies keyof RangesProfileWrite,
    'sources' satisfies keyof RangesProfileWrite,
  ),
}).describe('The details of 422 PLATFORM_TIER_PROFILE_INVALID: `ranges` or `sources`, on a RANGES layout.');

/** 409 SPORT_LEAGUE_CLUTCH_CARD_RUNNING and PROVIDER_CLUTCH_CARD_RUNNING: the Clutch Cards the change would strand. */
const ClutchCardsRunningDetailsSchema = z.object({
  ...StrandedClutchCardsShape,
}).describe('The details of 409 SPORT_LEAGUE_CLUTCH_CARD_RUNNING and PROVIDER_CLUTCH_CARD_RUNNING: the Clutch Cards not yet final that the refused change would leave unable to score, rate or tier their players.');

/** 409 PROVIDER_SWITCH_NOT_READY: what holds the sync change back, as its preview says. */
const ProviderSwitchNotReadyDetailsSchema = z.object({
  state: z.enum(SyncProviderChangeState).describe('CHECKING: the re-map onto the new provider league is queued or running; BLOCKED: `blockers` hold it back.'),
  blockers: z.array(z.enum(SyncProviderChangeBlocker)).describe('What holds the change back, each with its fix as its display string; empty while CHECKING.'),
  ...StrandedClutchCardsShape,
}).describe('The details of 409 PROVIDER_SWITCH_NOT_READY: the state and blockers of the change, and the Clutch Cards it would strand (blocker CLUTCH_CARD_RUNNING), as its preview answers them.');

/** 409 PLATFORM_TIER_PROFILE_TIER_TOO_SMALL: the playoff tier the refused profile would leave short (#4367). */
const PlayoffTierTooSmallDetailsSchema = z.object({
  ...refusedFieldShape('platformTierProfileId' satisfies keyof UpdateSportLeagueRequest),
  tierNumber: z.number().int().min(1).describe('The first tier the profile would leave with too few teams, from 1.'),
  teamCount: z.number().int().min(0).describe('How many teams the tier would hold with every place in the playoff field filled.'),
  minTeamCount: z.number().int().min(1).describe('The fewest teams a team playoff\'s tier holds.'),
}).describe('The details of 409 PLATFORM_TIER_PROFILE_TIER_TOO_SMALL: which tier of the league\'s playoff the refused tier profile would leave with too few teams.');

/** 409 LEAGUE_INVITATION_DAILY_LIMIT_REACHED: how many more the league may still send today (#4628). */
const InvitationDailyLimitDetailsSchema = z.object({
  leftToday: z.number().int().min(0).describe('How many more invitation emails the league may send today, US Eastern time; the refused request asked for more and sent none.'),
}).describe('The details of 409 LEAGUE_INVITATION_DAILY_LIMIT_REACHED, on sending and resending a league invitation and on inviting or replacing a team owner.');

registerSchema('PlanFeatureRefusalDetails', PlanFeatureRefusalDetailsSchema);
registerSchema('PlanLimitRefusalDetails', PlanLimitRefusalDetailsSchema);
registerSchema('LeagueMemberRefusalDetails', LeagueMemberRefusalDetailsSchema);
registerSchema('LeagueCodeRefusalDetails', LeagueCodeRefusalDetailsSchema);
registerSchema('LeaguePlanRefusalDetails', LeaguePlanRefusalDetailsSchema);
registerSchema('CustomPointsRefusalDetails', CustomPointsRefusalDetailsSchema);
registerSchema('PointsProfileRefusalDetails', PointsProfileRefusalDetailsSchema);
registerSchema('AccountEmailRefusalDetails', AccountEmailRefusalDetailsSchema);
registerSchema('AccountUsernameRefusalDetails', AccountUsernameRefusalDetailsSchema);
registerSchema('CurrentPasswordRefusalDetails', CurrentPasswordRefusalDetailsSchema);
registerSchema('SquadNameRefusalDetails', SquadNameRefusalDetailsSchema);
registerSchema('EntryNameRefusalDetails', EntryNameRefusalDetailsSchema);
registerSchema('EntryTiebreakerRefusalDetails', EntryTiebreakerRefusalDetailsSchema);
registerSchema('AdminOverrideNoteRefusalDetails', AdminOverrideNoteRefusalDetailsSchema);
registerSchema('SyncFindingWaiveNoteRefusalDetails', SyncFindingWaiveNoteRefusalDetailsSchema);
registerSchema('TimeZoneRefusalDetails', TimeZoneRefusalDetailsSchema);
registerSchema('LocaleRefusalDetails', LocaleRefusalDetailsSchema);
registerSchema('ProfileFirstSourcesRefusalDetails', ProfileFirstSourcesRefusalDetailsSchema);
registerSchema('TierProfileLayoutRefusalDetails', TierProfileLayoutRefusalDetailsSchema);
registerSchema('ClutchCardsRunningDetails', ClutchCardsRunningDetailsSchema);
registerSchema('ProviderSwitchNotReadyDetails', ProviderSwitchNotReadyDetailsSchema);
registerSchema('PlayoffTierTooSmallDetails', PlayoffTierTooSmallDetailsSchema);
registerSchema('InvitationDailyLimitDetails', InvitationDailyLimitDetailsSchema);

export type PlanFeatureRefusalDetails = z.infer<typeof PlanFeatureRefusalDetailsSchema>;
export type PlanLimitRefusalDetails = z.infer<typeof PlanLimitRefusalDetailsSchema>;
export type LeagueMemberRefusalDetails = z.infer<typeof LeagueMemberRefusalDetailsSchema>;
export type LeagueCodeRefusalDetails = z.infer<typeof LeagueCodeRefusalDetailsSchema>;
export type LeaguePlanRefusalDetails = z.infer<typeof LeaguePlanRefusalDetailsSchema>;
export type CustomPointsRefusalDetails = z.infer<typeof CustomPointsRefusalDetailsSchema>;
export type PointsProfileRefusalDetails = z.infer<typeof PointsProfileRefusalDetailsSchema>;
export type AccountEmailRefusalDetails = z.infer<typeof AccountEmailRefusalDetailsSchema>;
export type AccountUsernameRefusalDetails = z.infer<typeof AccountUsernameRefusalDetailsSchema>;
export type CurrentPasswordRefusalDetails = z.infer<typeof CurrentPasswordRefusalDetailsSchema>;
export type SquadNameRefusalDetails = z.infer<typeof SquadNameRefusalDetailsSchema>;
export type EntryNameRefusalDetails = z.infer<typeof EntryNameRefusalDetailsSchema>;
export type EntryTiebreakerRefusalDetails = z.infer<typeof EntryTiebreakerRefusalDetailsSchema>;
export type AdminOverrideNoteRefusalDetails = z.infer<typeof AdminOverrideNoteRefusalDetailsSchema>;
export type SyncFindingWaiveNoteRefusalDetails = z.infer<typeof SyncFindingWaiveNoteRefusalDetailsSchema>;
export type TimeZoneRefusalDetails = z.infer<typeof TimeZoneRefusalDetailsSchema>;
export type LocaleRefusalDetails = z.infer<typeof LocaleRefusalDetailsSchema>;
export type ProfileFirstSourcesRefusalDetails = z.infer<typeof ProfileFirstSourcesRefusalDetailsSchema>;
export type TierProfileLayoutRefusalDetails = z.infer<typeof TierProfileLayoutRefusalDetailsSchema>;
export type ClutchCardsRunningDetails = z.infer<typeof ClutchCardsRunningDetailsSchema>;
export type ProviderSwitchNotReadyDetails = z.infer<typeof ProviderSwitchNotReadyDetailsSchema>;
