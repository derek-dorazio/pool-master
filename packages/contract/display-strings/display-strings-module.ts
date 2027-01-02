/**
 * The shape every display-string module has (#1956, epic #1955): the words the app shows for a
 * code, one module per language, `en-US.ts` first. Every value of every shared enum and every
 * API error code has an entry, so a module that misses one, or names a value that no longer
 * exists, fails the type check (`rules/ux-rules.md` §16 *Display Strings*).
 */
import type * as Enums from '../enums';
import type { ApiErrorCode } from '../api-error-codes';
import type { Sport } from '../enums';
import type { GenericSportWordRole, OwnSportWordRole, SportWordEntryKey } from './sport-word-roles';

/**
 * The words for one key: a plain string, or a name with a shorter form for tight spaces (a grid
 * column, a chip). A lookup that asks for the short form falls back to the name.
 */
export type DisplayEntry = string | { readonly name: string; readonly short: string };

/**
 * Every shared enum in `packages/contract/enums.ts`, by name, with its value type.
 * `rules:check:display-strings` fails when enums.ts declares an enum this list leaves out.
 */
export type SharedEnums = {
  Sport: Enums.Sport;
  ParticipantType: Enums.ParticipantType;
  ParticipantStatus: Enums.ParticipantStatus;
  ProviderHealthStatus: Enums.ProviderHealthStatus;
  ProviderCode: Enums.ProviderCode;
  ProviderWebhookEventSet: Enums.ProviderWebhookEventSet;
  ProviderPlayoffSeeds: Enums.ProviderPlayoffSeeds;
  LeaguePhase: Enums.LeaguePhase;
  SlotKind: Enums.SlotKind;
  SeriesFormat: Enums.SeriesFormat;
  EventGrouping: Enums.EventGrouping;
  EventNameSetBy: Enums.EventNameSetBy;
  CompetitionFieldSource: Enums.CompetitionFieldSource;
  ProviderEventIdKind: Enums.ProviderEventIdKind;
  SlotPairing: Enums.SlotPairing;
  PlayInOutcome: Enums.PlayInOutcome;
  CompetitionFormat: Enums.CompetitionFormat;
  SeasonSlotStatus: Enums.SeasonSlotStatus;
  SeasonScheduleState: Enums.SeasonScheduleState;
  UnplacedProviderGameReason: Enums.UnplacedProviderGameReason;
  SeasonCompetitionStatus: Enums.SeasonCompetitionStatus;
  SlotWindowStatus: Enums.SlotWindowStatus;
  LockSource: Enums.LockSource;
  PositionProviderCodeMeaning: Enums.PositionProviderCodeMeaning;
  SlotProviderMatchType: Enums.SlotProviderMatchType;
  ProviderSeasonType: Enums.ProviderSeasonType;
  MatchFormat: Enums.MatchFormat;
  PeriodUnit: Enums.PeriodUnit;
  PoolType: Enums.PoolType;
  ContestFormat: Enums.ContestFormat;
  MatchStatus: Enums.MatchStatus;
  MatchEnding: Enums.MatchEnding;
  MatchSideOutcome: Enums.MatchSideOutcome;
  LineupValue: Enums.LineupValue;
  PickWindow: Enums.PickWindow;
  LeagueChangeRefusal: Enums.LeagueChangeRefusal;
  LeagueDeleteRefusal: Enums.LeagueDeleteRefusal;
  AccountDeleteRefusal: Enums.AccountDeleteRefusal;
  InvitationSendRefusal: Enums.InvitationSendRefusal;
  SlotWindowRefusal: Enums.SlotWindowRefusal;
  SquadChangeRefusal: Enums.SquadChangeRefusal;
  SlotPicksRefusal: Enums.SlotPicksRefusal;
  PicksSubmitRefusal: Enums.PicksSubmitRefusal;
  GameSidePickRefusal: Enums.GameSidePickRefusal;
  TiebreakerGuessRefusal: Enums.TiebreakerGuessRefusal;
  ParticipantPickRefusal: Enums.ParticipantPickRefusal;
  ContestEntryRefusal: Enums.ContestEntryRefusal;
  HomeAway: Enums.HomeAway;
  PeriodKind: Enums.PeriodKind;
  SportLeagueNoun: Enums.SportLeagueNoun;
  GameSideStatus: Enums.GameSideStatus;
  PricingProfile: Enums.PricingProfile;
  ContestType: Enums.ContestType;
  TiebreakerKind: Enums.TiebreakerKind;
  ScoringDefinition: Enums.ScoringDefinition;
  TemplateCoverageMode: Enums.TemplateCoverageMode;
  LeaderboardKind: Enums.LeaderboardKind;
  ContestBoard: Enums.ContestBoard;
  ContestEntryMethod: Enums.ContestEntryMethod;
  EnteredBy: Enums.EnteredBy;
  GamePickBasis: Enums.GamePickBasis;
  PickEmMode: Enums.PickEmMode;
  SurvivorTeamReuse: Enums.SurvivorTeamReuse;
  PickOutcome: Enums.PickOutcome;
  PredictionVoidReason: Enums.PredictionVoidReason;
  SurvivorWeekOutcome: Enums.SurvivorWeekOutcome;
  SelectionStatus: Enums.SelectionStatus;
  SportEventStatus: Enums.SportEventStatus;
  ContestOpening: Enums.ContestOpening;
  ContestEventGroup: Enums.ContestEventGroup;
  ContestOpeningReason: Enums.ContestOpeningReason;
  PickPreviewRefusal: Enums.PickPreviewRefusal;
  ProviderSyncRunStatus: Enums.ProviderSyncRunStatus;
  ProviderSyncRunOutcomeCode: Enums.ProviderSyncRunOutcomeCode;
  ProviderSyncKind: Enums.ProviderSyncKind;
  SyncWriteDisposition: Enums.SyncWriteDisposition;
  SyncRowFailureReason: Enums.SyncRowFailureReason;
  SyncWriteSubject: Enums.SyncWriteSubject;
  ProviderSyncStart: Enums.ProviderSyncStart;
  SyncSeasonState: Enums.SyncSeasonState;
  AutoReleaseCheckOutcome: Enums.AutoReleaseCheckOutcome;
  ReleaseCheckKey: Enums.ReleaseCheckKey;
  BracketBlockerKind: Enums.BracketBlockerKind;
  ReleaseCheckHold: Enums.ReleaseCheckHold;
  SportLeagueSyncHealth: Enums.SportLeagueSyncHealth;
  SportLeagueIssueType: Enums.SportLeagueIssueType;
  ProviderSyncFindingReason: Enums.ProviderSyncFindingReason;
  ProviderSyncFindingSeverity: Enums.ProviderSyncFindingSeverity;
  ProviderSyncFindingStatus: Enums.ProviderSyncFindingStatus;
  ProviderSyncFindingKind: Enums.ProviderSyncFindingKind;
  AdminOverrideFact: Enums.AdminOverrideFact;
  AdminOverrideSubject: Enums.AdminOverrideSubject;
  AdminOverrideKind: Enums.AdminOverrideKind;
  AdminOverrideStatus: Enums.AdminOverrideStatus;
  AdminOverrideCloseReason: Enums.AdminOverrideCloseReason;
  AdminOverrideRemoval: Enums.AdminOverrideRemoval;
  FactCalculation: Enums.FactCalculation;
  AdminEntryReach: Enums.AdminEntryReach;
  StartWatchState: Enums.StartWatchState;
  StartWatchHorizon: Enums.StartWatchHorizon;
  StartWatchAction: Enums.StartWatchAction;
  StartPrecision: Enums.StartPrecision;
  ProviderSyncFindingAction: Enums.ProviderSyncFindingAction;
  SportEventReleaseMode: Enums.SportEventReleaseMode;
  SportEventReleaseAtKind: Enums.SportEventReleaseAtKind;
  ParticipantAddedBy: Enums.ParticipantAddedBy;
  SportLeagueSyncMode: Enums.SportLeagueSyncMode;
  SportLeagueSyncAction: Enums.SportLeagueSyncAction;
  SportLeagueSetupCheckKey: Enums.SportLeagueSetupCheckKey;
  SportLeagueSetupCheckState: Enums.SportLeagueSetupCheckState;
  SportLeagueSetupAction: Enums.SportLeagueSetupAction;
  ProviderDocumentDownload: Enums.ProviderDocumentDownload;
  SyncProviderChangeState: Enums.SyncProviderChangeState;
  SyncProviderChangeBlocker: Enums.SyncProviderChangeBlocker;
  SyncSwitchOverrideOutcome: Enums.SyncSwitchOverrideOutcome;
  SyncSwitchNewProviderValue: Enums.SyncSwitchNewProviderValue;
  SportLeagueSyncOffReason: Enums.SportLeagueSyncOffReason;
  ActivityView: Enums.ActivityView;
  SportLeagueIssueTargetType: Enums.SportLeagueIssueTargetType;
  JobTrigger: Enums.JobTrigger;
  JobErrorType: Enums.JobErrorType;
  IngestionJobStatus: Enums.IngestionJobStatus;
  RoundStatus: Enums.RoundStatus;
  ProviderGameState: Enums.ProviderGameState;
  SportEventParticipantStatus: Enums.SportEventParticipantStatus;
  ParticipantStandingStatus: Enums.ParticipantStandingStatus;
  ContestStatus: Enums.ContestStatus;
  ContestEntryStatus: Enums.ContestEntryStatus;
  LeagueRole: Enums.LeagueRole;
  LeagueMembershipStatus: Enums.LeagueMembershipStatus;
  LeagueIconKey: Enums.LeagueIconKey;
  AuthProvider: Enums.AuthProvider;
  UserStatus: Enums.UserStatus;
  AccountLimit: Enums.AccountLimit;
  TimeFormat: Enums.TimeFormat;
  ColorScheme: Enums.ColorScheme;
  ValuationSource: Enums.ValuationSource;
  TierSetKind: Enums.TierSetKind;
  FieldValueSetBy: Enums.FieldValueSetBy;
  GolfCategoryKey: Enums.GolfCategoryKey;
  GolfCutRuleType: Enums.GolfCutRuleType;
  TeamIconKey: Enums.TeamIconKey;
  SquadMembershipStatus: Enums.SquadMembershipStatus;
  SquadStatus: Enums.SquadStatus;
  LeagueStatus: Enums.LeagueStatus;
  SquadOwnerInvitationStatus: Enums.SquadOwnerInvitationStatus;
  InviteType: Enums.InviteType;
  InvitationStatus: Enums.InvitationStatus;
  InvitationState: Enums.InvitationState;
  WeekDay: Enums.WeekDay;
  TierAssignmentMode: Enums.TierAssignmentMode;
  AdminRole: Enums.AdminRole;
  AnnouncementType: Enums.AnnouncementType;
  AnnouncementTarget: Enums.AnnouncementTarget;
  Severity: Enums.Severity;
  EmailCategory: Enums.EmailCategory;
  OptionalEmailCategory: Enums.OptionalEmailCategory;
  LeaguePlan: Enums.LeaguePlan;
  PlanFeature: Enums.PlanFeature;
  PlanFeatureGroup: Enums.PlanFeatureGroup;
  RefusalOffer: Enums.RefusalOffer;
  ApiErrorKind: Enums.ApiErrorKind;
  LeaguePlanChangeReason: Enums.LeaguePlanChangeReason;
  LeaguePlanPricing: Enums.LeaguePlanPricing;
  LeaguePaymentKind: Enums.LeaguePaymentKind;
  PlanCap: Enums.PlanCap;
  EmailTemplateKey: Enums.EmailTemplateKey;
  EmailAudience: Enums.EmailAudience;
  EmailMessageStatus: Enums.EmailMessageStatus;
  ContestEventChangeKind: Enums.ContestEventChangeKind;
  EmailSubjectKind: Enums.EmailSubjectKind;
  EventNoticeStage: Enums.EventNoticeStage;
  EmailTemplateStatus: Enums.EmailTemplateStatus;
  BackgroundJobType: Enums.BackgroundJobType;
  BackgroundJobKind: Enums.BackgroundJobKind;
  BackgroundJobStatus: Enums.BackgroundJobStatus;
  BackgroundJobFinalFailure: Enums.BackgroundJobFinalFailure;
  JobItemKind: Enums.JobItemKind;
  BackgroundJobStep: Enums.BackgroundJobStep;
  JobItemStatus: Enums.JobItemStatus;
  JobRetryRuns: Enums.JobRetryRuns;
  JobItemsRun: Enums.JobItemsRun;
  BackgroundJobRerunBy: Enums.BackgroundJobRerunBy;
  JobStartedAs: Enums.JobStartedAs;
  JobSchedule: Enums.JobSchedule;
  BackgroundJobSubjectKind: Enums.BackgroundJobSubjectKind;
  FindingsRowSource: Enums.FindingsRowSource;
  EntryReminderBlock: Enums.EntryReminderBlock;
  EmailSkipReason: Enums.EmailSkipReason;
  EmailSuppressionReason: Enums.EmailSuppressionReason;
  EventEmailDelivery: Enums.EventEmailDelivery;
  EventPageOfferState: Enums.EventPageOfferState;
  EventPageOfferRefusal: Enums.EventPageOfferRefusal;
  LeagueOfferRefusal: Enums.LeagueOfferRefusal;
  LeagueFeatureSwitch: Enums.LeagueFeatureSwitch;
  LeagueSetupStep: Enums.LeagueSetupStep;
  LeagueSetupStepDoneBy: Enums.LeagueSetupStepDoneBy;
  PointsProfileKind: Enums.PointsProfileKind;
  PointsSource: Enums.PointsSource;
  ChampionshipCounting: Enums.ChampionshipCounting;
  CupContestCount: Enums.CupContestCount;
  KnockoutStanding: Enums.KnockoutStanding;
  ClosedYearFinishOutcome: Enums.ClosedYearFinishOutcome;
  ContestResultCount: Enums.ContestResultCount;
  CupStatus: Enums.CupStatus;
  ChampionshipYearStatus: Enums.ChampionshipYearStatus;
  CupCoverage: Enums.CupCoverage;
  CupName: Enums.CupName;
  CupTrophy: Enums.CupTrophy;
  PodiumPlace: Enums.PodiumPlace;
  DigestEventState: Enums.DigestEventState;
  SummaryTile: Enums.SummaryTile;
  RecordType: Enums.RecordType;
  TrophyKind: Enums.TrophyKind;
  PlatformTierProfileLastTier: Enums.PlatformTierProfileLastTier;
  TierSpread: Enums.TierSpread;
  SportStat: Enums.SportStat;
  FieldOrderBasis: Enums.FieldOrderBasis;
  TierProfileType: Enums.TierProfileType;
  ChampionshipTile: Enums.ChampionshipTile;
  PasswordResetLinkOutcome: Enums.PasswordResetLinkOutcome;
  EmailTemplateScope: Enums.EmailTemplateScope;
};

/** The name of a shared enum: `'ContestStatus'`. */
export type SharedEnumName = keyof SharedEnums;

/** An entry for every value of every shared enum. */
export type EnumDisplayStrings = { readonly [E in SharedEnumName]: { readonly [V in SharedEnums[E]]: DisplayEntry } };

/**
 * One sentence about each value of a shared enum, apart from its name: what a sign-in method
 * reads as in the account header, who a plan is for, what a plan feature does. An enum that has
 * sentences has one for every value, so a screen never keeps its own map of them.
 */
export type EnumLineDisplayStrings = { readonly [E in SharedEnumName]?: { readonly [V in SharedEnums[E]]: string } };

/** One message for every API error code. */
export type ErrorDisplayStrings = { readonly [C in ApiErrorCode]: string };

/**
 * A screen's own wording for some error codes, keyed by code then context
 * (`errorContext.CONTEST_ENTRY_LOCKED.pickEm`, looked up as `error.CONTEST_ENTRY_LOCKED.pickEm`).
 * A screen names its context; a code it has no wording for reads the code's `error` message.
 */
export type ErrorContextDisplayStrings = {
  readonly [C in ApiErrorCode]?: { readonly [context: string]: string };
};

/**
 * A display-string module. `errorContext` holds a screen's own wording of an error code; `word`
 * holds generic words, with numbers or plurals in them
 * (`weekNumber: 'Week {{n}}'`, `round_one` / `round_other`), and the generic word for every sport
 * word role; `sport` holds the words that differ by sport, keyed by sport code then role
 * (`sport.GOLF.participant_one`), and a role a sport leaves out reads the generic word; every sport
 * has its own `blurb` and `sceneLabel`. Proper
 * names (teams, players, tournaments, named slots) are model columns and never go in a module.
 * `tierProfile` holds what commissioners and members read about a platform
 * profile, keyed by the profile's code (`tierProfile.SEEDS_2_5_REST.name`, #2194): a profile is
 * a model row, so its codes are data, and a reference-data test holds every seeded code to an
 * entry here. A code with no entry (a profile a root admin added on screen) reads the row's name.
 */
export type DisplayStringsModule = {
  readonly enum: EnumDisplayStrings;
  readonly enumLine: EnumLineDisplayStrings;
  readonly error: ErrorDisplayStrings;
  readonly errorContext: ErrorContextDisplayStrings;
  readonly word: { readonly [key: string]: DisplayEntry } & { readonly [K in SportWordEntryKey<GenericSportWordRole>]: DisplayEntry };
  readonly sport: { readonly [S in Sport]: { readonly [K in SportWordEntryKey]?: DisplayEntry } & { readonly [K in OwnSportWordRole]: DisplayEntry } };
  readonly tierProfile: ProfileDisplayStrings;
  /** A scoring profile (#2027) also carries its (?) text: how the composite is worked out. */
  readonly scoringProfile: ProfileDisplayStrings;
  /** A rating profile (#2028). */
  readonly ratingProfile: ProfileDisplayStrings;
  /** A platform points profile (#2035); a league's own custom points have no code and no entry. */
  readonly pointsProfile: ProfileDisplayStrings;
  /** A championship profile (#2035): which finishes the championship counts. */
  readonly championshipProfile: ProfileDisplayStrings;
  /**
   * A cup's name and its one line for members (#2036), by its definition's name kind. NAMED fills
   * `{{name}}` from the definition's proper name, which stays untranslated data.
   */
  readonly cupName: { readonly [K in Enums.CupName]: ProfileDisplayEntry };
  /**
   * A page's sentences (#1962): headings, button text, dialog text, empty and loading states and
   * help, keyed by the page's feature folder then its own key
   * (`page.contests.makeYourPicks`), with `{{name}}` placeholders and `_one` / `_other` plurals as
   * in `word`. Root admin pages are not localized and have none (rules/ux-rules.md §16 item 3).
   */
  readonly page: { readonly [feature: string]: { readonly [key: string]: DisplayEntry } };
  /**
   * An email's sentences to a member or commissioner (#1962): its subject, heading, body, buttons
   * and labels, keyed by its template (`EmailTemplateKey` in camel case) then its own key
   * (`email.leagueMemberInvite.subject`); the pieces every email shares (the footer) under
   * `email.common`. Placeholders and plurals as in `word`. Emails only root admins get are not
   * localized and have none (rules/ux-rules.md §16 item 3).
   */
  readonly email: { readonly [template: string]: { readonly [key: string]: DisplayEntry } };
};

/** What a profile is called on screen and one line on what it does for a contest, by profile code. */
export type ProfileDisplayStrings = { readonly [code: string]: ProfileDisplayEntry };

/** A profile's name and its one line for commissioners and members. */
export type ProfileDisplayEntry = { readonly name: string; readonly description: string; readonly help?: string };

/** The module sections keyed by a platform profile's code. */
export type ProfileDisplaySection = 'tierProfile' | 'scoringProfile' | 'ratingProfile' | 'pointsProfile' | 'championshipProfile';
