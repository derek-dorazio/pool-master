import { BackgroundJobType } from '@poolmaster/shared/domain';

/**
 * Whether a job of this type still commits each write on its own (#3005): true for the jobs not
 * yet split into "fetch from the provider, then write in one unit of work", each of which calls a
 * provider, or runs for many leases, between its writes, so a failure part way keeps what it wrote.
 * #3005 part 2 splits them and turns each to false. Every other job's handler and its outcome
 * commit together in one unit of work. Exhaustive over the type, so a new type must say which.
 */
export const JOB_COMMITS_EACH_WRITE = {
  [BackgroundJobType.SYNC_EVENT_FIELD]: false,
  [BackgroundJobType.SYNC_EVENT_SCORES]: true,
  [BackgroundJobType.SYNC_LEAGUE_EVENTS]: false,
  [BackgroundJobType.SYNC_LEAGUE_ROSTER]: false,
  [BackgroundJobType.SYNC_EVENT_BOX_SCORES]: false,
  [BackgroundJobType.CONTEST_STARTED_EMAILS]: false,
  [BackgroundJobType.CONTEST_SETTLED_EMAILS]: false,
  [BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS]: false,
  [BackgroundJobType.SETTLE_SLOT_CONTESTS]: false,
  [BackgroundJobType.SETTLE_CONTEST]: false,
  [BackgroundJobType.RESETTLE_SLOT_CONTESTS]: false,
  [BackgroundJobType.RESETTLE_CONTEST]: false,
  [BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS]: false,
  [BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS]: false,
  [BackgroundJobType.SETTLE_GAME_CONTESTS]: false,
  [BackgroundJobType.SETTLE_GAME_CONTEST]: false,
  [BackgroundJobType.RELEASE_SPORT_EVENT]: false,
  [BackgroundJobType.REBUILD_LEADERBOARDS]: false,
  [BackgroundJobType.VALUE_SYNCED_FIELD]: false,
  [BackgroundJobType.ACTIVATE_EVENT_CONTESTS]: false,
  [BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS]: false,
  [BackgroundJobType.REFRESH_SLOT_TIEBREAKERS]: false,
  [BackgroundJobType.REFRESH_SEASON_SLOT_DATES]: false,
  [BackgroundJobType.REFRESH_EVENT_LOCKS]: false,
  [BackgroundJobType.RECHECK_EVENT_REMINDERS]: false,
  [BackgroundJobType.RECHECK_ALL_REMINDERS]: false,
  [BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR]: false,
  [BackgroundJobType.YEAR_IN_REVIEW_EMAILS]: false,
  [BackgroundJobType.VOID_UNPLAYED_GAME_PICKS]: false,
  [BackgroundJobType.SCORE_GAME_PLAYERS]: false,
  [BackgroundJobType.RATE_LEAGUE_PLAYERS]: false,
  [BackgroundJobType.BACKFILL_RATING_BOX_SCORES]: false,
  [BackgroundJobType.BUILD_PLAYER_TIER_SETS]: false,
  [BackgroundJobType.CROWN_DUE_CUPS]: false,
  [BackgroundJobType.FLAG_CROWNED_CUP_CORRECTION]: false,
  [BackgroundJobType.REMAP_PROVIDER]: false,
  [BackgroundJobType.DRAW_SQUARES_BOARD]: false,
  [BackgroundJobType.DRAW_SWEEPSTAKES]: false,
  [BackgroundJobType.CONTEST_ENTRY_REMINDERS]: false,
  [BackgroundJobType.CHECK_PROVIDER_FINDINGS]: false,
  [BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS]: false,
  [BackgroundJobType.REOPEN_VOIDED_ENTRY_WEEKS]: false,
  [BackgroundJobType.TELL_SETTLED_EVENT_START]: false,
  [BackgroundJobType.CHECK_CHAMPIONSHIP_YEAR]: false,
  [BackgroundJobType.LEAGUE_PLAN_PREVIEW_ENDING_EMAILS]: false,
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS]: false,
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAIL]: false,
  [BackgroundJobType.LEAGUE_JOIN_SUCCESS_EMAIL]: false,
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES]: false,
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICE]: false,
  [BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS]: false,
  [BackgroundJobType.CONTEST_LIVE_STANDINGS]: false,
  [BackgroundJobType.CONTEST_STANDINGS_MOMENT]: false,
  [BackgroundJobType.SPORT_EVENT_STILL_DRAFT_EMAILS]: false,
  [BackgroundJobType.MOVE_ENDED_PLANS_TO_FREE]: false,
} as const satisfies Record<BackgroundJobType, boolean>;

/** The reason the runner gives for a job that commits each write. */
export const COMMITS_EACH_WRITE_REASON = 'calls a provider between its writes; split into fetch then one unit of work by #3005 part 2';
