/**
 * Each background job type's payload schema (#1439). Exhaustive over the enum, so a new type
 * without a schema fails typecheck; the schema lives with the module whose handler reads it.
 */

import type { z } from 'zod';
import { BackgroundJobType, type BackgroundJobScope, type ProviderCode } from '@poolmaster/shared/domain';
import { SyncLeagueEventsJobPayloadSchema } from '../events/league-events-sync-job';
import { EventSyncJobPayloadSchema } from '../ingestion/event-sync-job-requests';
import {
  ContestEventChangedEmailsJobPayloadSchema,
  ContestReopenedEmailsJobPayloadSchema,
  ContestResultsCorrectedEmailsJobPayloadSchema,
  ContestSettledEmailsJobPayloadSchema,
  ContestStartedEmailsJobPayloadSchema,
} from '../notifications/contest-email-job-requests';
import { SettleContestJobPayloadSchema, SettleSlotContestsJobPayloadSchema } from '../contests/settle-slot-job-requests';
import { SettleGameContestJobPayloadSchema, SettleGameContestsJobPayloadSchema } from '../contests/settle-game-job-requests';
import { CloseResettledSlotFindingsJobPayloadSchema, ResettleContestJobPayloadSchema, ResettleSlotContestsJobPayloadSchema } from '../events/slot-resettle-job-requests';
import { LeaderboardRebuildSubject, RebuildLeaderboardsJobPayloadSchema } from '../contests/leaderboard-rebuild-job-requests';
import { ReleaseSportEventJobPayloadSchema } from '../events/release-sport-event-job';
import { SyncEventGamesAndTiersJobPayloadSchema } from '../events/synced-field-follow-up-job';
import { EventContestsJobPayloadSchema } from '../events/event-contests-job-requests';
import { ResolveMappedParticipantFindingsJobPayloadSchema } from '../ingestion/findings/mapped-participant-findings-job';
import { RefreshSeasonSlotDatesJobPayloadSchema } from '../events/season-slot-dates-job';
import { RefreshEventLocksJobPayloadSchema } from '../events/lock-time-job';
import { RefreshSlotTiebreakersJobPayloadSchema } from '../events/slot-tiebreaker-job';
import { RecheckAllRemindersJobPayloadSchema, RecheckEventRemindersJobPayloadSchema } from '../notifications/recheck-reminders-job';
import { ReopenVoidedEntryWeeksJobPayloadSchema, VoidUnplayedGamePicksJobPayloadSchema } from '../selections/void-game-picks-job';
import { TellSettledEventStartJobPayloadSchema } from '../events/settled-start-job';
import { SyncLeagueRosterJobPayloadSchema } from '../ingestion/roster/league-roster-sync-job';
import { RefreshStatusJobPayloadSchema } from '../events/status-refresh-job-requests';
import { RefreshSeasonCompetitionStatusJobPayloadSchema, RefreshSeasonPhaseStatusJobPayloadSchema, SeasonCompetitionRefreshOf } from '../events/season-competition-status-job-requests';
import { SyncEventBoxScoresJobPayloadSchema } from '../ingestion/stats/event-box-score-sync-job';
import { ScoreGamePlayersJobPayloadSchema } from '../player-scores/score-game-players-job';
import { RateLeaguePlayersJobPayloadSchema } from '../player-ratings/rate-league-players-job';
import { BackfillRatingBoxScoresJobPayloadSchema } from '../player-ratings/rating-box-score-backfill-job';
import { BuildPlayerTierSetsJobPayloadSchema } from '../events/player-tier-sets-job';
import { CloseLeagueChampionshipYearJobPayloadSchema } from '../championship/year-close-job-requests';
import { YearInReviewEmailsJobPayloadSchema } from '../history/year-review-job-requests';
import { CrownDueCupsJobPayloadSchema, CrownDueCupsOf, FlagCrownedCupCorrectionJobPayloadSchema } from '../cups/cup-crowning-job-requests';
import { RemapProviderJobPayloadSchema } from '../ingestion/remap/provider-remap-job-requests';
import { DrawSquaresBoardJobPayloadSchema } from '../selections/squares-draw-job';
import { ContestEntryRemindersJobPayloadSchema } from '../notifications/entry-reminder-job';
import { SweepstakesDrawReceiptsJobPayloadSchema } from '../selections/draw-receipts-job';
import { CheckChampionshipYearJobPayloadSchema } from '../championship/year-check-job-requests';
import { PlanPreviewEndingJobPayloadSchema } from '../notifications/plan-preview-ending-job';
import { MemberJoinedNextDayJobPayloadSchema } from '../notifications/member-joined-job';
import { CommissionerNoticesJobPayloadSchema } from '../notifications/commissioner-notices-job';
import { ContestLiveStandingsJobPayloadSchema, SportEventLiveStandingsJobPayloadSchema } from '../notifications/live-standings-job-requests';
import { SportEventStillDraftEmailsJobPayloadSchema } from '../notifications/draft-event-notices-job';
import { DrawSweepstakesJobPayloadSchema } from '../selections/sweepstakes-draw-job';
import { CheckProviderFindingsJobPayloadSchema } from '../ingestion/findings/provider-findings-job';

export const BACKGROUND_JOB_PAYLOADS = {
  [BackgroundJobType.SYNC_EVENT_FIELD]: EventSyncJobPayloadSchema,
  [BackgroundJobType.SYNC_EVENT_SCORES]: EventSyncJobPayloadSchema,
  [BackgroundJobType.CONTEST_STARTED_EMAILS]: ContestStartedEmailsJobPayloadSchema,
  [BackgroundJobType.CONTEST_SETTLED_EMAILS]: ContestSettledEmailsJobPayloadSchema,
  [BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS]: ContestEventChangedEmailsJobPayloadSchema,
  [BackgroundJobType.CONTEST_REOPENED_EMAILS]: ContestReopenedEmailsJobPayloadSchema,
  [BackgroundJobType.SETTLE_SLOT_CONTESTS]: SettleSlotContestsJobPayloadSchema,
  [BackgroundJobType.SETTLE_CONTEST]: SettleContestJobPayloadSchema,
  [BackgroundJobType.RESETTLE_SLOT_CONTESTS]: ResettleSlotContestsJobPayloadSchema,
  [BackgroundJobType.RESETTLE_CONTEST]: ResettleContestJobPayloadSchema,
  [BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS]: CloseResettledSlotFindingsJobPayloadSchema,
  [BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS]: ContestResultsCorrectedEmailsJobPayloadSchema,
  [BackgroundJobType.SETTLE_GAME_CONTESTS]: SettleGameContestsJobPayloadSchema,
  [BackgroundJobType.SETTLE_GAME_CONTEST]: SettleGameContestJobPayloadSchema,
  [BackgroundJobType.REBUILD_LEADERBOARDS]: RebuildLeaderboardsJobPayloadSchema,
  [BackgroundJobType.SYNC_LEAGUE_EVENTS]: SyncLeagueEventsJobPayloadSchema,
  [BackgroundJobType.RELEASE_SPORT_EVENT]: ReleaseSportEventJobPayloadSchema,
  [BackgroundJobType.SYNC_EVENT_GAMES_AND_TIERS]: SyncEventGamesAndTiersJobPayloadSchema,
  [BackgroundJobType.ACTIVATE_EVENT_CONTESTS]: EventContestsJobPayloadSchema,
  [BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS]: ResolveMappedParticipantFindingsJobPayloadSchema,
  [BackgroundJobType.REFRESH_SLOT_TIEBREAKERS]: RefreshSlotTiebreakersJobPayloadSchema,
  [BackgroundJobType.REFRESH_SEASON_SLOT_DATES]: RefreshSeasonSlotDatesJobPayloadSchema,
  [BackgroundJobType.REFRESH_EVENT_LOCKS]: RefreshEventLocksJobPayloadSchema,
  [BackgroundJobType.RECHECK_EVENT_REMINDERS]: RecheckEventRemindersJobPayloadSchema,
  [BackgroundJobType.RECHECK_ALL_REMINDERS]: RecheckAllRemindersJobPayloadSchema,
  [BackgroundJobType.SYNC_LEAGUE_ROSTER]: SyncLeagueRosterJobPayloadSchema,
  [BackgroundJobType.REFRESH_SLOT_STATUS]: RefreshStatusJobPayloadSchema,
  [BackgroundJobType.REFRESH_EVENT_STATUS]: RefreshStatusJobPayloadSchema,
  [BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS]: RefreshSeasonCompetitionStatusJobPayloadSchema,
  [BackgroundJobType.REFRESH_SEASON_PHASE_STATUS]: RefreshSeasonPhaseStatusJobPayloadSchema,
  [BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR]: CloseLeagueChampionshipYearJobPayloadSchema,
  [BackgroundJobType.YEAR_IN_REVIEW_EMAILS]: YearInReviewEmailsJobPayloadSchema,
  [BackgroundJobType.VOID_UNPLAYED_GAME_PICKS]: VoidUnplayedGamePicksJobPayloadSchema,
  [BackgroundJobType.SCORE_GAME_PLAYERS]: ScoreGamePlayersJobPayloadSchema,
  [BackgroundJobType.SYNC_EVENT_BOX_SCORES]: SyncEventBoxScoresJobPayloadSchema,
  [BackgroundJobType.RATE_LEAGUE_PLAYERS]: RateLeaguePlayersJobPayloadSchema,
  [BackgroundJobType.BACKFILL_RATING_BOX_SCORES]: BackfillRatingBoxScoresJobPayloadSchema,
  [BackgroundJobType.BUILD_PLAYER_TIER_SETS]: BuildPlayerTierSetsJobPayloadSchema,
  [BackgroundJobType.CROWN_DUE_CUPS]: CrownDueCupsJobPayloadSchema,
  [BackgroundJobType.FLAG_CROWNED_CUP_CORRECTION]: FlagCrownedCupCorrectionJobPayloadSchema,
  [BackgroundJobType.REMAP_PROVIDER]: RemapProviderJobPayloadSchema,
  [BackgroundJobType.DRAW_SQUARES_BOARD]: DrawSquaresBoardJobPayloadSchema,
  [BackgroundJobType.DRAW_SWEEPSTAKES]: DrawSweepstakesJobPayloadSchema,
  [BackgroundJobType.CONTEST_ENTRY_REMINDERS]: ContestEntryRemindersJobPayloadSchema,
  [BackgroundJobType.CHECK_PROVIDER_FINDINGS]: CheckProviderFindingsJobPayloadSchema,
  [BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS]: SweepstakesDrawReceiptsJobPayloadSchema,
  [BackgroundJobType.REOPEN_VOIDED_ENTRY_WEEKS]: ReopenVoidedEntryWeeksJobPayloadSchema,
  [BackgroundJobType.TELL_SETTLED_EVENT_START]: TellSettledEventStartJobPayloadSchema,
  [BackgroundJobType.CHECK_CHAMPIONSHIP_YEAR]: CheckChampionshipYearJobPayloadSchema,
  [BackgroundJobType.LEAGUE_PLAN_PREVIEW_ENDING_EMAILS]: PlanPreviewEndingJobPayloadSchema,
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS]: MemberJoinedNextDayJobPayloadSchema,
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES]: CommissionerNoticesJobPayloadSchema,
  [BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS]: SportEventLiveStandingsJobPayloadSchema,
  [BackgroundJobType.CONTEST_LIVE_STANDINGS]: ContestLiveStandingsJobPayloadSchema,
  [BackgroundJobType.SPORT_EVENT_STILL_DRAFT_EMAILS]: SportEventStillDraftEmailsJobPayloadSchema,
} as const satisfies Record<BackgroundJobType, z.ZodType>;

/** What a job of type `T` carries. */
export type BackgroundJobPayload<T extends BackgroundJobType> = z.infer<(typeof BACKGROUND_JOB_PAYLOADS)[T]>;

/**
 * Each job type's scope, read from its payload when it is queued (#1819), so Activity filters
 * jobs by sport league and event on indexed columns. Exhaustive over the type, so a new type
 * must say what it is about. A job on an event names the event only; its league is the event's.
 */
export const BACKGROUND_JOB_SCOPES: {
  [T in BackgroundJobType]: (payload: BackgroundJobPayload<T>) => BackgroundJobScope & { providerCode?: ProviderCode };
} = {
  // An event sync's Provider is named by whoever queues it (#2040, #2009): its payload holds our ids only.
  [BackgroundJobType.SYNC_EVENT_FIELD]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.SYNC_EVENT_SCORES]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.CONTEST_STARTED_EMAILS]: ({ sportEventId }) => ({ sportEventId }),
  // A contest's results may span several events, so the job names none.
  [BackgroundJobType.CONTEST_SETTLED_EMAILS]: () => ({}),
  [BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.CONTEST_REOPENED_EMAILS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.SETTLE_SLOT_CONTESTS]: ({ sportEventId }) => ({ sportEventId }),
  // A contest may cover several events, so the job names none.
  [BackgroundJobType.SETTLE_CONTEST]: () => ({}),
  [BackgroundJobType.RESETTLE_SLOT_CONTESTS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.RESETTLE_CONTEST]: () => ({}),
  [BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS]: () => ({}),
  [BackgroundJobType.SETTLE_GAME_CONTESTS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.SETTLE_GAME_CONTEST]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.REBUILD_LEADERBOARDS]: ({ subject, id }) => (subject === LeaderboardRebuildSubject.EVENT ? { sportEventId: id } : {}),
  [BackgroundJobType.RELEASE_SPORT_EVENT]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.SYNC_LEAGUE_EVENTS]: ({ sportLeagueId }) => ({ sportLeagueId }),
  [BackgroundJobType.SYNC_EVENT_GAMES_AND_TIERS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.ACTIVATE_EVENT_CONTESTS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS]: ({ sportLeagueId }) => ({ sportLeagueId }),
  [BackgroundJobType.REFRESH_SLOT_TIEBREAKERS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.REFRESH_SEASON_SLOT_DATES]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.REFRESH_EVENT_LOCKS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.RECHECK_EVENT_REMINDERS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.RECHECK_ALL_REMINDERS]: () => ({}),
  [BackgroundJobType.SYNC_LEAGUE_ROSTER]: ({ sportLeagueId }) => ({ sportLeagueId }),
  [BackgroundJobType.REFRESH_SLOT_STATUS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.REFRESH_EVENT_STATUS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS]: (payload) => (payload.of === SeasonCompetitionRefreshOf.EVENT_FINALS ? { sportEventId: payload.sportEventId } : { sportLeagueId: payload.sportLeagueId }),
  [BackgroundJobType.REFRESH_SEASON_PHASE_STATUS]: ({ sportLeagueId }) => ({ sportLeagueId }),
  // A league's year spans its sports leagues and events, so the job names none.
  [BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR]: () => ({}),
  // A league's year in review spans its sports leagues too.
  [BackgroundJobType.YEAR_IN_REVIEW_EMAILS]: () => ({}),
  [BackgroundJobType.VOID_UNPLAYED_GAME_PICKS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.SCORE_GAME_PLAYERS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.SYNC_EVENT_BOX_SCORES]: ({ sportLeagueId, sportEventId }) => ({ sportLeagueId, sportEventId }),
  [BackgroundJobType.RATE_LEAGUE_PLAYERS]: ({ sportLeagueId }) => ({ sportLeagueId }),
  // Its Provider is named by whoever queues it: the rating run's league, or the backfill's own next run.
  [BackgroundJobType.BACKFILL_RATING_BOX_SCORES]: ({ sportLeagueId }) => ({ sportLeagueId }),
  [BackgroundJobType.BUILD_PLAYER_TIER_SETS]: ({ sportLeagueId }) => ({ sportLeagueId }),
  // A contest's cups are one league's; a slot's reach every league with a cup on its Season.
  [BackgroundJobType.CROWN_DUE_CUPS]: (payload) => (payload.of === CrownDueCupsOf.CONTEST ? {} : { sportLeagueId: payload.sportLeagueId }),
  [BackgroundJobType.FLAG_CROWNED_CUP_CORRECTION]: () => ({}),
  [BackgroundJobType.REMAP_PROVIDER]: ({ sportLeagueId }) => ({ sportLeagueId }),
  // The sweep reads only the board's contest, so the job names no event.
  [BackgroundJobType.DRAW_SQUARES_BOARD]: () => ({}),
  // The sweep reads only the contest, so the job names no event.
  [BackgroundJobType.DRAW_SWEEPSTAKES]: () => ({}),
  // The sweep reads only the contest, so the job names no event.
  [BackgroundJobType.CONTEST_ENTRY_REMINDERS]: () => ({}),
  // One provider's leagues, so the job names no one league; it is keyed to its Provider row.
  [BackgroundJobType.CHECK_PROVIDER_FINDINGS]: () => ({}),
  // The sweep reads only the contest's draw, so the job names no event.
  [BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS]: () => ({}),
  [BackgroundJobType.REOPEN_VOIDED_ENTRY_WEEKS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.TELL_SETTLED_EVENT_START]: ({ sportEventId }) => ({ sportEventId }),
  // A championship year spans every sport league, so the job names none.
  [BackgroundJobType.CHECK_CHAMPIONSHIP_YEAR]: () => ({}),
  // An office league's plan names no sport league or event.
  [BackgroundJobType.LEAGUE_PLAN_PREVIEW_ENDING_EMAILS]: () => ({}),
  // An office league's joins name no sport league or event.
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS]: () => ({}),
  // An office league's notices span every sport league it hears about, so the job names none.
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES]: () => ({}),
  [BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS]: ({ sportEventId }) => ({ sportEventId }),
  // A contest may cover several events, so the job names none.
  [BackgroundJobType.CONTEST_LIVE_STANDINGS]: () => ({}),
  [BackgroundJobType.SPORT_EVENT_STILL_DRAFT_EMAILS]: ({ sportEventId }) => ({ sportEventId }),
};
