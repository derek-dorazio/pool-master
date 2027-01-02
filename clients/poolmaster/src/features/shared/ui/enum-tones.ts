import {
  AccountLimit,
  AdminOverrideStatus,
  BackgroundJobStatus,
  ChampionshipYearStatus,
  ContestEntryStatus,
  ContestResultCount,
  ContestStatus,
  CupContestCount,
  EmailTemplateStatus,
  EventPageOfferState,
  InvitationState,
  KnockoutStanding,
  MatchStatus,
  PickOutcome,
  ProviderHealthStatus,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  RoundStatus,
  SeasonCompetitionStatus,
  SeasonSlotStatus,
  SportEventParticipantStatus,
  SportEventStatus,
  SportLeagueSyncHealth,
  SquadStatus,
  StartPrecision,
  StartWatchState,
  SurvivorWeekOutcome,
  SyncWriteDisposition,
  UserStatus,
} from "@poolmaster/contract";
import type { SharedEnumName, SharedEnums } from "@poolmaster/contract/display-strings";
import type { StatusBadgeProps } from "./status-badge";

type Tone = NonNullable<StatusBadgeProps["tone"]>;

/**
 * The colour of every enum status the app draws, one table per enum: the one place a status gets
 * its colour, as `enumLabel` is the one place it gets its words. A colour is how the web shows a
 * status, not a fact about it, so it lives here and not in the contract.
 *
 * One status is one colour in every table: play under way is `live`, whether of a contest, an event,
 * a round or a match. Two tables may differ only where one word names two facts: a team out of its
 * event is grey, while the survivor week that put an entry out is red.
 *
 * Only `EnumBadge` reads it. Each table covers every value of its enum, so a new value does not
 * compile until it has a colour, and an enum with no table cannot be given to `EnumBadge`: add
 * its table here, never a colour on a page.
 */
export const ENUM_TONES = {
  /** An account hidden from its leagues is set aside by its member, as an inactive one is. */
  AccountLimit: {
    [AccountLimit.HIDDEN_FROM_LEAGUES]: "inactive",
  },
  AdminOverrideStatus: {
    [AdminOverrideStatus.OPEN]: "info",
    [AdminOverrideStatus.KEPT_OVER_FEED]: "warning",
    [AdminOverrideStatus.CLOSED]: "neutral",
  },
  BackgroundJobStatus: {
    [BackgroundJobStatus.QUEUED]: "neutral",
    [BackgroundJobStatus.RUNNING]: "info",
    [BackgroundJobStatus.SUCCEEDED]: "success",
    [BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS]: "warning",
    [BackgroundJobStatus.FAILED]: "failed",
    [BackgroundJobStatus.CLOSED]: "neutral",
  },
  /** A year in progress is a season being counted, not play under way, so it is gold and not the red of live play. */
  ChampionshipYearStatus: {
    [ChampionshipYearStatus.OPEN]: "active",
    [ChampionshipYearStatus.CLOSING]: "warning",
    [ChampionshipYearStatus.SETTLED]: "final",
  },
  ContestResultCount: {
    [ContestResultCount.COUNTED]: "neutral",
    [ContestResultCount.NOT_COUNTED]: "neutral",
    [ContestResultCount.NO_RESULT]: "neutral",
    [ContestResultCount.NOT_IN_CHAMPIONSHIP]: "neutral",
  },
  /** Live and Final each have a colour no other contest status has. */
  ContestStatus: {
    [ContestStatus.DRAFT]: "neutral",
    [ContestStatus.OPEN]: "active",
    [ContestStatus.ACTIVE]: "live",
    [ContestStatus.COMPLETED]: "final",
  },
  /** The colours its mark has on the entry's own page: picks still to hand in are a warning. */
  ContestEntryStatus: {
    [ContestEntryStatus.DRAFT]: "warning",
    [ContestEntryStatus.SUBMITTED]: "active",
  },
  /** As the contest's own status is coloured; one that counted for nothing is grey. */
  CupContestCount: {
    [CupContestCount.OPEN]: "active",
    [CupContestCount.LIVE]: "live",
    [CupContestCount.COUNTED]: "final",
    [CupContestCount.NO_RESULT]: "neutral",
  },
  /** A team out of its event is grey, as `SportEventParticipantStatus` colours one. */
  KnockoutStanding: {
    [KnockoutStanding.IN]: "active",
    [KnockoutStanding.OUT]: "neutral",
    [KnockoutStanding.CHAMPION]: "success",
    [KnockoutStanding.WITHDRAWN]: "neutral",
  },
  EmailTemplateStatus: {
    [EmailTemplateStatus.ON]: "success",
    [EmailTemplateStatus.OFF]: "neutral",
    [EmailTemplateStatus.ALWAYS_ON]: "info",
  },
  EventPageOfferState: {
    [EventPageOfferState.OPEN]: "active",
    [EventPageOfferState.NOT_YET]: "neutral",
  },
  InvitationState: {
    [InvitationState.PENDING]: "active",
    [InvitationState.ACTIVE]: "active",
    [InvitationState.ACCEPTED]: "success",
    [InvitationState.EXPIRED]: "neutral",
    [InvitationState.REVOKED]: "neutral",
  },
  /** Postponed is gold because it is still to come; cancelled is over, so it is grey. */
  MatchStatus: {
    [MatchStatus.SCHEDULED]: "neutral",
    [MatchStatus.IN_PROGRESS]: "live",
    [MatchStatus.COMPLETED]: "final",
    [MatchStatus.CANCELLED]: "neutral",
    [MatchStatus.POSTPONED]: "warning",
  },
  PickOutcome: {
    [PickOutcome.CORRECT]: "success",
    [PickOutcome.BUSTED]: "danger",
    [PickOutcome.PUSH]: "neutral",
    [PickOutcome.PENDING]: "neutral",
  },
  ProviderHealthStatus: {
    [ProviderHealthStatus.HEALTHY]: "success",
    [ProviderHealthStatus.DEGRADED]: "warning",
    [ProviderHealthStatus.DOWN]: "danger",
  },
  ProviderSyncFindingSeverity: {
    [ProviderSyncFindingSeverity.ERROR]: "failed",
    [ProviderSyncFindingSeverity.WARNING]: "info",
    [ProviderSyncFindingSeverity.INFO]: "neutral",
  },
  ProviderSyncFindingStatus: {
    [ProviderSyncFindingStatus.OPEN]: "active",
    [ProviderSyncFindingStatus.RESOLVED]: "completed",
    [ProviderSyncFindingStatus.WAIVED]: "inactive",
  },
  RoundStatus: {
    [RoundStatus.SCHEDULED]: "neutral",
    [RoundStatus.IN_PROGRESS]: "live",
    [RoundStatus.COMPLETED]: "completed",
  },
  // A phase, a competition, a slot and a round are each not started, under way or finished, and look the same.
  SeasonCompetitionStatus: {
    [SeasonCompetitionStatus.SCHEDULED]: "neutral",
    [SeasonCompetitionStatus.IN_PROGRESS]: "live",
    [SeasonCompetitionStatus.COMPLETED]: "completed",
  },
  SeasonSlotStatus: {
    [SeasonSlotStatus.SCHEDULED]: "neutral",
    [SeasonSlotStatus.IN_PROGRESS]: "live",
    [SeasonSlotStatus.COMPLETED]: "completed",
    [SeasonSlotStatus.CANCELLED]: "neutral",
  },
  SportEventParticipantStatus: {
    [SportEventParticipantStatus.ACTIVE]: "active",
    [SportEventParticipantStatus.WITHDRAWN]: "neutral",
    [SportEventParticipantStatus.ELIMINATED]: "neutral",
    [SportEventParticipantStatus.DISQUALIFIED]: "neutral",
  },
  SportEventStatus: {
    [SportEventStatus.DRAFT]: "neutral",
    [SportEventStatus.SCHEDULED]: "neutral",
    [SportEventStatus.IN_PROGRESS]: "live",
    [SportEventStatus.COMPLETED]: "completed",
    [SportEventStatus.CANCELLED]: "neutral",
  },
  SportLeagueSyncHealth: {
    [SportLeagueSyncHealth.OK]: "success",
    [SportLeagueSyncHealth.ERROR]: "danger",
    [SportLeagueSyncHealth.NOT_RUN_YET]: "neutral",
    [SportLeagueSyncHealth.OFF]: "inactive",
  },
  SquadStatus: {
    [SquadStatus.ACTIVE]: "active",
    [SquadStatus.INACTIVE]: "inactive",
  },
  StartPrecision: {
    [StartPrecision.DATE]: "warning",
    [StartPrecision.DATE_TIME]: "neutral",
  },
  /** Red for the alarms and gold within the hour, as the lines of Starting soon are tinted; live and postponed are coloured as a match's are. */
  StartWatchState: {
    [StartWatchState.START_MISSING]: "danger",
    [StartWatchState.NOT_LIVE_AFTER_START]: "danger",
    [StartWatchState.NOT_RELEASED]: "warning",
    [StartWatchState.STARTS_WITHIN_HOUR]: "warning",
    [StartWatchState.UPCOMING]: "neutral",
    [StartWatchState.LIVE]: "live",
    [StartWatchState.POSTPONED]: "warning",
    [StartWatchState.CANCELLED]: "inactive",
    [StartWatchState.FINAL]: "final",
  },
  SurvivorWeekOutcome: {
    [SurvivorWeekOutcome.SURVIVED]: "success",
    [SurvivorWeekOutcome.LIFE_LOST]: "danger",
    [SurvivorWeekOutcome.ELIMINATED]: "danger",
    [SurvivorWeekOutcome.PENDING]: "neutral",
  },
  /** A row the sync left alone reads quietly; one it wrote, or could not match, stands out. */
  SyncWriteDisposition: {
    [SyncWriteDisposition.UNCHANGED]: "neutral",
    [SyncWriteDisposition.CREATED]: "warning",
    [SyncWriteDisposition.UPDATED]: "warning",
    [SyncWriteDisposition.DELETED]: "warning",
    [SyncWriteDisposition.WITHDRAWN]: "warning",
    [SyncWriteDisposition.NOT_MATCHED]: "warning",
    [SyncWriteDisposition.HELD]: "neutral",
    [SyncWriteDisposition.ENTRY_AGREED]: "neutral",
    [SyncWriteDisposition.ENTRY_REPLACED]: "warning",
    [SyncWriteDisposition.YEAR_CLOSED]: "neutral",
    [SyncWriteDisposition.FAILED]: "danger",
  },
  UserStatus: {
    [UserStatus.ACTIVE]: "active",
    [UserStatus.INACTIVE]: "inactive",
    [UserStatus.SUSPENDED]: "danger",
  },
} as const satisfies { readonly [E in SharedEnumName]?: Readonly<Record<SharedEnums[E], Tone>> };

/** The name of an enum that has its colours: `'ContestStatus'`. */
export type TonedEnum = keyof typeof ENUM_TONES;
