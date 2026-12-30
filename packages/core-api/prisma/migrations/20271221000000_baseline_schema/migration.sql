-- Baseline: the whole migration history squashed on 2026-11-04 (#1429), again on 2026-11-11,
-- 2026-11-12, 2026-11-19, 2026-12-04, 2026-12-25 (#2033) and 2026-12-30 (#4197), each just before a QA reset.
-- The history before each squash is in git (at 7bff210, and at the parent of each later squash commit)
-- under packages/core-api/prisma/migrations. Generated from schema.prisma with `prisma migrate diff
-- --from-empty --to-schema-datamodel`, enum labels kept in the order the history added them, plus
-- the extensions at the top and the section at the end that the schema cannot declare. Reference
-- rows are in the next migration.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";
-- Extensions come first: schema.prisma cannot declare one, and a CITEXT column needs its
-- extension before its table. pg_trgm serves the trigram search indexes; citext the names that
-- ignore case (squads, contest entries).
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS citext;

-- CreateEnum
CREATE TYPE "UserAuthProvider" AS ENUM ('email', 'google', 'apple');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "UserTimeFormat" AS ENUM ('12H', '24H');

-- CreateEnum
CREATE TYPE "UserColorScheme" AS ENUM ('DEVICE', 'LIGHT', 'DARK');

-- CreateEnum
CREATE TYPE "PrismaLeagueIconKey" AS ENUM ('GOLF_FLAG', 'GOLF_BALL', 'FOOTBALL', 'FOOTBALL_HELMET', 'BASKETBALL', 'BASKETBALL_HOOP', 'CHECKERED_FLAG', 'RACING_WHEEL', 'TENNIS_BALL', 'TENNIS_RACKET', 'HORSESHOE', 'SOCCER_BALL', 'HOCKEY_STICK', 'HOCKEY_PUCK', 'BASEBALL', 'BASEBALL_BAT', 'FIGHT_GLOVE', 'TROPHY', 'WHISTLE', 'STOPWATCH');

-- CreateEnum
CREATE TYPE "PrismaLeagueRole" AS ENUM ('COMMISSIONER', 'MEMBER');

-- CreateEnum
CREATE TYPE "PrismaLeagueMembershipStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "PrismaSquadIconKey" AS ENUM ('CAPTAIN_SMILE_SUNSET', 'CAPTAIN_SMILE_FIELD', 'CAPTAIN_SMILE_OCEAN', 'CAPTAIN_SMILE_MIDNIGHT', 'CAPTAIN_SMILE_CANDY', 'CAPTAIN_WINK_SUNSET', 'CAPTAIN_WINK_FIELD', 'CAPTAIN_WINK_OCEAN', 'CAPTAIN_WINK_MIDNIGHT', 'CAPTAIN_WINK_CANDY', 'CHAMPION_BEARD_SUNSET', 'CHAMPION_BEARD_FIELD', 'CHAMPION_BEARD_OCEAN', 'CHAMPION_BEARD_MIDNIGHT', 'CHAMPION_BEARD_CANDY', 'MAVERICK_MASK_SUNSET', 'MAVERICK_MASK_FIELD', 'MAVERICK_MASK_OCEAN', 'MAVERICK_MASK_MIDNIGHT', 'MAVERICK_MASK_CANDY', 'STARFACE_SUNSET', 'STARFACE_FIELD', 'STARFACE_OCEAN', 'STARFACE_MIDNIGHT', 'STARFACE_CANDY', 'HELMET_STRIPE_SUNSET', 'HELMET_STRIPE_FIELD', 'HELMET_STRIPE_OCEAN', 'HELMET_STRIPE_MIDNIGHT', 'HELMET_STRIPE_CANDY', 'HELMET_BOLT_SUNSET', 'HELMET_BOLT_FIELD', 'HELMET_BOLT_OCEAN', 'HELMET_BOLT_MIDNIGHT', 'HELMET_BOLT_CANDY', 'HELMET_HORN_SUNSET', 'HELMET_HORN_FIELD', 'HELMET_HORN_OCEAN', 'HELMET_HORN_MIDNIGHT', 'HELMET_HORN_CANDY', 'HELMET_WING_SUNSET', 'HELMET_WING_FIELD', 'HELMET_WING_OCEAN', 'HELMET_WING_MIDNIGHT', 'HELMET_WING_CANDY', 'HELMET_GRID_SUNSET', 'HELMET_GRID_FIELD', 'HELMET_GRID_OCEAN', 'HELMET_GRID_MIDNIGHT', 'HELMET_GRID_CANDY', 'GOLF_BAG_SUNSET', 'GOLF_BAG_FIELD', 'GOLF_BAG_OCEAN', 'GOLF_BAG_MIDNIGHT', 'GOLF_BAG_CANDY', 'WHISTLE_BADGE_SUNSET', 'WHISTLE_BADGE_FIELD', 'WHISTLE_BADGE_OCEAN', 'WHISTLE_BADGE_MIDNIGHT', 'WHISTLE_BADGE_CANDY', 'STOPWATCH_BADGE_SUNSET', 'STOPWATCH_BADGE_FIELD', 'STOPWATCH_BADGE_OCEAN', 'STOPWATCH_BADGE_MIDNIGHT', 'STOPWATCH_BADGE_CANDY', 'MEGAPHONE_SUNSET', 'MEGAPHONE_FIELD', 'MEGAPHONE_OCEAN', 'MEGAPHONE_MIDNIGHT', 'MEGAPHONE_CANDY', 'FOAM_FINGER_SUNSET', 'FOAM_FINGER_FIELD', 'FOAM_FINGER_OCEAN', 'FOAM_FINGER_MIDNIGHT', 'FOAM_FINGER_CANDY', 'BULL_HEAD_SUNSET', 'BULL_HEAD_FIELD', 'BULL_HEAD_OCEAN', 'BULL_HEAD_MIDNIGHT', 'BULL_HEAD_CANDY', 'LUCKY_DUCK_SUNSET', 'LUCKY_DUCK_FIELD', 'LUCKY_DUCK_OCEAN', 'LUCKY_DUCK_MIDNIGHT', 'LUCKY_DUCK_CANDY', 'TURBO_TURTLE_SUNSET', 'TURBO_TURTLE_FIELD', 'TURBO_TURTLE_OCEAN', 'TURBO_TURTLE_MIDNIGHT', 'TURBO_TURTLE_CANDY', 'FIRE_PIZZA_SUNSET', 'FIRE_PIZZA_FIELD', 'FIRE_PIZZA_OCEAN', 'FIRE_PIZZA_MIDNIGHT', 'FIRE_PIZZA_CANDY', 'BANANA_BAT_SUNSET', 'BANANA_BAT_FIELD', 'BANANA_BAT_OCEAN', 'BANANA_BAT_MIDNIGHT', 'BANANA_BAT_CANDY');

-- CreateEnum
CREATE TYPE "PrismaSquadMembershipStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "PrismaSquadStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "PrismaLeagueStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "PrismaLeagueInviteType" AS ENUM ('EMAIL', 'LINK');

-- CreateEnum
CREATE TYPE "PrismaLeagueInvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED');

-- CreateEnum
CREATE TYPE "PrismaEmailTemplateKey" AS ENUM ('LEAGUE_MEMBER_INVITE', 'LEAGUE_JOIN_SUCCESS', 'CONTEST_ENTRY_COMPLETED', 'CONTEST_STARTED_SUMMARY', 'PASSWORD_RESET', 'PASSWORD_CHANGED', 'CONTEST_ENTRY_REMINDER', 'CONTEST_OPENED', 'CONTEST_STANDINGS', 'CONTEST_RESULTS', 'CONTEST_EVENT_CHANGED', 'EVENT_COMING_UP', 'EVENT_READY_FOR_CONTESTS', 'CONTEST_NOT_OPEN', 'EVENT_STILL_DRAFT', 'SQUAD_OWNER_INVITE', 'SQUAD_OWNER_ADDED', 'EMAIL_TEST', 'YEAR_IN_REVIEW', 'EVENT_WEEKLY_DIGEST', 'LEAGUE_MEMBER_JOINED', 'CONTEST_EXPANDED', 'EMAIL_CHANGED', 'LEAGUE_PLAN_PREVIEW_ENDING', 'CONTEST_RESULTS_CORRECTED', 'SLOT_RESETTLED_AUTOMATICALLY');

-- CreateEnum
CREATE TYPE "PrismaEmailMessageStatus" AS ENUM ('QUEUED', 'SENDING', 'SENT', 'FAILED', 'SKIPPED', 'DELIVERED', 'BOUNCED', 'COMPLAINED');

-- CreateEnum
CREATE TYPE "PrismaBackgroundJobType" AS ENUM ('SYNC_EVENT_FIELD', 'SYNC_EVENT_SCORES', 'CONTEST_STARTED_EMAILS', 'CONTEST_SETTLED_EMAILS', 'CONTEST_EVENT_CHANGED_EMAILS', 'SETTLE_GAME_CONTESTS', 'SYNC_LEAGUE_EVENTS', 'RELEASE_SPORT_EVENT', 'VALUE_SYNCED_FIELD', 'ACTIVATE_EVENT_CONTESTS', 'RESOLVE_MAPPED_PARTICIPANT_FINDINGS', 'REFRESH_SLOT_TIEBREAKERS', 'SYNC_LEAGUE_ROSTER', 'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR', 'YEAR_IN_REVIEW_EMAILS', 'SCORE_GAME_PLAYERS', 'SYNC_EVENT_BOX_SCORES', 'RATE_LEAGUE_PLAYERS', 'VOID_UNPLAYED_GAME_PICKS', 'BACKFILL_RATING_BOX_SCORES', 'SETTLE_SLOT_CONTESTS', 'SETTLE_CONTEST', 'RECHECK_EVENT_REMINDERS', 'RESETTLE_SLOT_CONTESTS', 'RESETTLE_CONTEST', 'CLOSE_RESETTLED_SLOT_FINDINGS', 'CONTEST_RESULTS_CORRECTED_EMAILS', 'BUILD_PLAYER_TIER_SETS', 'CROWN_DUE_CUPS', 'FLAG_CROWNED_CUP_CORRECTION', 'REMAP_PROVIDER', 'DRAW_SQUARES_BOARD', 'RECHECK_ALL_REMINDERS', 'REFRESH_SEASON_SLOT_DATES', 'SETTLE_GAME_CONTEST', 'DRAW_SWEEPSTAKES', 'CONTEST_ENTRY_REMINDERS', 'CHECK_CHAMPIONSHIP_YEAR', 'REOPEN_VOIDED_ENTRY_WEEKS', 'SWEEPSTAKES_DRAW_RECEIPTS', 'CHECK_PROVIDER_FINDINGS', 'LEAGUE_PLAN_PREVIEW_ENDING_EMAILS', 'LEAGUE_MEMBER_JOINED_EMAILS', 'LEAGUE_MEMBER_JOINED_EMAIL', 'LEAGUE_JOIN_SUCCESS_EMAIL', 'LEAGUE_COMMISSIONER_NOTICES', 'SPORT_EVENT_LIVE_STANDINGS', 'CONTEST_LIVE_STANDINGS', 'SPORT_EVENT_STILL_DRAFT_EMAILS', 'REFRESH_EVENT_LOCKS', 'TELL_SETTLED_EVENT_START', 'MOVE_ENDED_PLANS_TO_FREE', 'CONTEST_STANDINGS_MOMENT', 'LEAGUE_COMMISSIONER_NOTICE', 'CLEAR_EVENT_PAGES', 'RAISE_PARTICIPANT_EVENT_VERSIONS', 'COMMISSIONER_NOTICES_PAGE', 'SEND_CONTEST_ENTRY_REMINDER');

-- CreateEnum
CREATE TYPE "PrismaBackgroundJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CLOSED');

-- CreateEnum
CREATE TYPE "PrismaBackgroundJobSubjectKind" AS ENUM ('CONTEST', 'SEASON_SLOT', 'SPORT_EVENT', 'SPORT_LEAGUE', 'GAME', 'CUP', 'SPORT_LEAGUE_SEASON');

-- CreateEnum
CREATE TYPE "PrismaContestConfigurationKind" AS ENUM ('TEMPLATE', 'CONTEST');

-- CreateEnum
CREATE TYPE "PrismaEmailSubjectKind" AS ENUM ('NONE', 'LEAGUE_INVITATION_CODE', 'LEAGUE_INVITATION', 'OWNER_INVITATION_CODE', 'OWNER_INVITATION', 'PASSWORD_RESET_TOKEN', 'EMAIL_CHANGE_UNDO_TOKEN', 'LEAGUE_YEAR', 'CONTEST', 'CONTEST_EVENT', 'CONTEST_ENTRIES_LIMIT', 'CONTEST_RESETTLE', 'ENTRY', 'ENTRY_SUBMISSION', 'CONTEST_ROUND', 'CONTEST_EVENT_RESCHEDULED', 'CONTEST_EVENT_START', 'CONTEST_TIEBREAKER_GAME', 'CONTEST_SLOT_COUNTDOWN', 'CONTEST_EVENT_COUNTDOWN', 'CONTEST_SLOT', 'LEAGUE_SLOT_SET', 'LEAGUE_DAY', 'LEAGUE_MEMBERSHIP', 'LEAGUE_PLAN_RENEWAL', 'EVENT_COUNTDOWN', 'SLOT_RESETTLE', 'CONTEST_LOCK_MOVED', 'CONTEST_ENTRY_REMINDER_SEND');

-- CreateEnum
CREATE TYPE "PrismaEmailSkipReason" AS ENUM ('EMAIL_DISABLED', 'TEMPLATE_DISABLED', 'NOT_ALLOWED_IN_ENVIRONMENT', 'SUPPRESSED', 'OPTED_OUT', 'NOT_IN_PLAN');

-- CreateEnum
CREATE TYPE "PrismaOptionalEmailCategory" AS ENUM ('COMMISSIONER_UPDATES', 'CONTEST_UPDATES', 'LIVE_STANDINGS', 'RESULTS', 'RECEIPTS');

-- CreateEnum
CREATE TYPE "PrismaEmailSuppressionReason" AS ENUM ('BOUNCE', 'COMPLAINT');

-- CreateEnum
CREATE TYPE "PrismaSquadOwnerInvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED');

-- CreateEnum
CREATE TYPE "PrismaParticipantType" AS ENUM ('INDIVIDUAL', 'TEAM');

-- CreateEnum
CREATE TYPE "PrismaParticipantStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'RETIRED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "PrismaSportEventStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SportEventParticipantStatus" AS ENUM ('ACTIVE', 'WITHDRAWN', 'ELIMINATED', 'DISQUALIFIED');

-- CreateEnum
CREATE TYPE "TierSetKind" AS ENUM ('FIELD', 'PLAYER');

-- CreateEnum
CREATE TYPE "ValuationSource" AS ENUM ('AUTO_ODDS', 'AUTO_RANKING', 'AUTO_SEED', 'AUTO_RATING');

-- CreateEnum
CREATE TYPE "ParticipantStandingStatus" AS ENUM ('ACTIVE', 'IN_PROGRESS', 'COMPLETE', 'WITHDRAWN', 'ELIMINATED');

-- CreateEnum
CREATE TYPE "PrismaSport" AS ENUM ('GOLF', 'HORSE_RACING', 'AUTO_RACING', 'CYCLING', 'RUNNING', 'BASKETBALL', 'FOOTBALL', 'HOCKEY', 'BASEBALL', 'SOCCER', 'TENNIS');

-- CreateEnum
CREATE TYPE "PrismaMatchStatus" AS ENUM ('SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'POSTPONED');

-- CreateEnum
CREATE TYPE "PrismaMatchSideOutcome" AS ENUM ('PENDING', 'WON', 'LOST', 'TIED');

-- CreateEnum
CREATE TYPE "PrismaHomeAway" AS ENUM ('HOME', 'AWAY', 'NONE');

-- CreateEnum
CREATE TYPE "PrismaPeriodKind" AS ENUM ('REGULAR', 'OVERTIME', 'SHOOTOUT');

-- CreateEnum
CREATE TYPE "PrismaStartPrecision" AS ENUM ('DATE', 'DATE_TIME');

-- CreateEnum
CREATE TYPE "PrismaMatchEnding" AS ENUM ('PLAYED', 'RETIREMENT', 'WALKOVER', 'DEFAULT');

-- CreateEnum
CREATE TYPE "PrismaSportLeagueNoun" AS ENUM ('LEAGUE');

-- CreateEnum
CREATE TYPE "PrismaScoringFamily" AS ENUM ('STROKE_PLAY', 'FINISH_POSITION', 'HEAD_TO_HEAD');

-- CreateEnum
CREATE TYPE "GameSideStatus" AS ENUM ('FINISHED', 'DID_NOT_FINISH', 'DISQUALIFIED', 'DID_NOT_START');

-- CreateEnum
CREATE TYPE "PrismaContestStatus" AS ENUM ('DRAFT', 'OPEN', 'ACTIVE', 'COMPLETED');

-- CreateEnum
CREATE TYPE "PrismaTemplateCoverageMode" AS ENUM ('ONE_SLOT', 'ALL_LISTED', 'FROM_SLOT', 'SEASON');

-- CreateEnum
CREATE TYPE "PrismaScoringDefinition" AS ENUM ('STROKES_TO_PAR_TOTAL', 'FINISH_POSITION_POINTS', 'KNOCKOUT_ROUND_POINTS', 'COMPOSITE_TOTAL', 'CORRECT_PICK', 'SQUARES_PERIOD_WIN');

-- CreateEnum
CREATE TYPE "PrismaPickEmMode" AS ENUM ('STRAIGHT_UP', 'CONFIDENCE');

-- CreateEnum
CREATE TYPE "PrismaSurvivorTeamReuse" AS ENUM ('NEVER', 'AGAIN_ONCE_ALL_USED');

-- CreateEnum
CREATE TYPE "PrismaSettledPickResult" AS ENUM ('CORRECT', 'BUSTED', 'PUSH');

-- CreateEnum
CREATE TYPE "PrismaRosterPickResult" AS ENUM ('COUNTED', 'DROPPED', 'NOT_SCORED');

-- CreateEnum
CREATE TYPE "PrismaSettledSurvivorWeekOutcome" AS ENUM ('SURVIVED', 'LIFE_LOST', 'ELIMINATED');

-- CreateEnum
CREATE TYPE "PrismaSurvivorWeekCause" AS ENUM ('PICK', 'NO_PICK');

-- CreateEnum
CREATE TYPE "PrismaGamePickBasis" AS ENUM ('STRAIGHT_UP', 'AGAINST_THE_SPREAD');

-- CreateEnum
CREATE TYPE "PrismaTiebreakerKind" AS ENUM ('WINNING_SCORE_TO_PAR', 'GAME_TOTAL_POINTS');

-- CreateEnum
CREATE TYPE "PrismaContestType" AS ENUM ('TIERED', 'BUDGET_PICK', 'RANDOM_DRAW', 'PICK_EM', 'BRACKET', 'SURVIVOR', 'SQUARES', 'CLUTCH_CARD');

-- CreateEnum
CREATE TYPE "PrismaEventEmailDelivery" AS ENUM ('PER_EVENT', 'WEEKLY_DIGEST');

-- CreateEnum
CREATE TYPE "PrismaLeagueFeatureSwitch" AS ENUM ('ON', 'OFF');

-- CreateEnum
CREATE TYPE "PrismaPointsProfileKind" AS ENUM ('TABLE', 'FIELD_BEATEN');

-- CreateEnum
CREATE TYPE "PrismaChampionshipCounting" AS ENUM ('ALL_FINISHES', 'CUP_CONTESTS');

-- CreateEnum
CREATE TYPE "PrismaLeaguePlan" AS ENUM ('FREE', 'PRO', 'PREMIUM', 'PLATINUM');

-- CreateEnum
CREATE TYPE "PrismaLeaguePlanChangeReason" AS ENUM ('CHOSEN', 'PREVIEW_ENDED', 'GIFT_RESTORED');

-- CreateEnum
CREATE TYPE "PrismaLeaguePaymentKind" AS ENUM ('CONTEST_EXPANSION_PAYMENTS_OFF', 'CONTEST_EXPANSION_GRANT');

-- CreateEnum
CREATE TYPE "PrismaChampionshipYearStatus" AS ENUM ('OPEN', 'CLOSING', 'SETTLED');

-- CreateEnum
CREATE TYPE "PrismaCupStatus" AS ENUM ('OPEN', 'CROWNED');

-- CreateEnum
CREATE TYPE "PrismaCupCoverage" AS ENUM ('ALL_SLOTS', 'LISTED_SLOTS');

-- CreateEnum
CREATE TYPE "PrismaCupName" AS ENUM ('SEASON', 'CLUTCH', 'MARGIN', 'MAJORS', 'GRAND_SLAM', 'NAMED');

-- CreateEnum
CREATE TYPE "PrismaContestResultCount" AS ENUM ('COUNTED', 'NOT_COUNTED', 'NO_RESULT', 'NOT_IN_CHAMPIONSHIP');

-- CreateEnum
CREATE TYPE "PrismaClosedYearFinishOutcome" AS ENUM ('PLACED', 'ENTERED_NOT_PLACED');

-- CreateEnum
CREATE TYPE "PrismaCupTrophy" AS ENUM ('CHAMPION', 'RUNNER_UP', 'THIRD');

-- CreateEnum
CREATE TYPE "PrismaContestEntryStatus" AS ENUM ('DRAFT', 'SUBMITTED');

-- CreateEnum
CREATE TYPE "PrismaProviderSyncRunStatus" AS ENUM ('SUBMITTED', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PrismaProviderSyncRunOutcomeCode" AS ENUM ('NOTHING_MAPPED', 'NO_PLAYER_STATS', 'INTERRUPTED');

-- CreateEnum
CREATE TYPE "PrismaProviderSyncKind" AS ENUM ('EVENTS', 'FIELD', 'SCORES', 'ROSTER', 'BOX_SCORES');

-- CreateEnum
CREATE TYPE "PrismaProviderSyncFindingSeverity" AS ENUM ('ERROR', 'WARNING', 'INFO');

-- CreateEnum
CREATE TYPE "PrismaProviderSyncFindingReason" AS ENUM ('POSITION_NOT_AT_TARGET', 'CONFERENCE_NOT_AT_TARGET', 'DIVISION_NOT_AT_TARGET', 'SEASON_NOT_AT_TARGET', 'SLOT_NOT_AT_TARGET', 'SEED_GROUP_NOT_AT_TARGET', 'SCORED_FORMAT_NOT_AT_TARGET', 'SESSION_TYPE_NOT_AT_TARGET', 'TEAM_NOT_AT_TARGET', 'EVENT_NOT_AT_TARGET', 'PLAYER_NOT_AT_TARGET', 'GAME_TEAM_ID_MISSING', 'GAME_DATE_MISSING', 'GAME_SHARED', 'GAME_NONE_ON_DAY', 'GAME_AMBIGUOUS_ON_DAY', 'SLOT_GAME_NOT_MATCHED', 'ROUNDS_NOT_SCORED', 'RESULTS_DIFFER_FROM_STORED', 'RESULT_LOCKED_BY_NEXT_MATCH', 'MATCH_SIDES_NOT_SET', 'MATCH_RESULT_INVALID', 'WEEK_POLL_WAITING', 'CHAMPIONSHIP_YEAR_CLOSED');

-- CreateEnum
CREATE TYPE "PrismaProviderSyncFindingStatus" AS ENUM ('OPEN', 'RESOLVED', 'WAIVED');

-- CreateEnum
CREATE TYPE "PrismaAdminOverrideFact" AS ENUM ('GAME_KICKOFF', 'GAME_PERIOD_SCORES', 'GAME_SIDE_SCORE', 'FIELD_ROW_RANKING', 'FIELD_ROW_SEED', 'FIELD_ROW_ODDS_TO_WIN', 'FIELD_ROW_STATUS', 'SEASON_SCHEDULE_STATE', 'PARTICIPANT_NAME', 'PARTICIPANT_NATIONALITY', 'PARTICIPANT_STATUS', 'STROKE_PLAY_ROUND', 'SLOT_VALUATION_TIER', 'SLOT_VALUATION_PRICE', 'EVENT_NAME', 'EVENT_VENUE', 'SEASON_SLOT_START', 'GAME_STATUS', 'RACE_RESULT', 'FIELD_ROW_PLACE', 'GAME_PLAYER_STAT', 'EVENT_LOCATION', 'WEEK_POLL');

-- CreateEnum
CREATE TYPE "PrismaAdminOverrideKind" AS ENUM ('FILL', 'CORRECTION');

-- CreateEnum
CREATE TYPE "PrismaAdminOverrideStatus" AS ENUM ('OPEN', 'KEPT_OVER_FEED', 'CLOSED');

-- CreateEnum
CREATE TYPE "PrismaAdminOverrideCloseReason" AS ENUM ('FEED_STATED', 'FEED_AGREED', 'RELEASED_BY_ADMIN', 'SUPERSEDED_BY_ADMIN');

-- CreateEnum
CREATE TYPE "PrismaProviderSyncFindingKind" AS ENUM ('PROVIDER_RATE_LIMITED', 'UNMAPPED_PARTICIPANT', 'WEBHOOK_SECRET_MISSING', 'NO_PROVIDER_PARTICIPANTS', 'NO_PROVIDER_LIVE_SCORES', 'GAMES_NOT_SYNCED', 'SEASON_MISSING', 'SLOT_VALUE_UNMAPPED', 'PROVIDER_LEAGUE_UNKNOWN', 'SLOT_NAME_UNMATCHED', 'SLOT_NAME_AMBIGUOUS', 'SLOT_SEASON_COMPETITION_MISSING', 'SLOT_OUTSIDE_SEASON', 'GAMES_UNPLACED', 'SLOT_DATES_NEEDED', 'FIELD_HAS_NO_ORDER', 'GAME_UNKNOWN', 'GAME_ID_REISSUED', 'GAME_MOVED', 'TIEBREAKER_GAME_REPLACED', 'FIELD_TEAM_WITHOUT_GAME', 'SYNC_FAILED', 'CONFERENCE_UNMAPPED', 'DIVISION_UNMAPPED', 'CONFERENCE_TEAMS_MISSING', 'PROVIDER_PLAN_HAS_NO_STATS', 'BOX_SCORE_PLAYER_NOT_IN_GAME', 'GAME_OVERDUE', 'GAME_POSTPONED_NO_DATE', 'SLOT_CHANGED_AFTER_COMPLETED', 'FIELD_CONTEST_CANNOT_OPEN', 'STATS_CHANGED_AFTER_SETTLEMENT', 'FINAL_BOX_SCORE_MISSING', 'BRACKET_SEATS_EMPTY', 'BRACKET_SEATS_UNREADABLE', 'PLAYER_RATING_HISTORY_MISSING', 'GAME_PLACEMENT_CONFLICT', 'THIRD_PLACE_SOURCE_MISMATCH', 'GAME_MATCH_AMBIGUOUS', 'RESULT_CHANGED_AFTER_SETTLEMENT', 'EVENT_ROUNDS_UNLISTED', 'SLOT_HAS_NO_GAMES', 'SEED_GROUP_UNMAPPED', 'EVENT_FORMAT_NOT_SCORED', 'COVERED_EVENT_UNLISTED', 'CHAMPION_UNDETERMINED', 'CHAMPION_CHANGED', 'EVENT_NAME_MISSING', 'ROSTER_TEAM_NOT_IN_SEASON', 'PERIOD_SCORES_DISAGREE', 'CUP_CHANGED_AFTER_CROWNING', 'CUP_WAITING_ON_CONTEST', 'FIRST_GAME_NOT_FOUND', 'REMAP_MAPPING_MISSING', 'REMAP_GAME_UNMATCHED', 'REMAP_PLAYER_UNMATCHED', 'EVENT_START_FLAPPING', 'CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST', 'SWEEPSTAKES_CANNOT_DRAW', 'ROSTER_PLAYER_TEAMS_UNSTATED', 'SEASON_TEAMS_UNSOURCED', 'CONTEST_NOT_LIVE_AT_SETTLE', 'START_TIME_MISSING', 'GAME_KICKOFF_MISSING', 'SLOT_GAMES_NOT_PLACED_AT_START', 'GAME_NOT_STARTED_AT_KICKOFF', 'SLOT_NOT_SETTLED', 'NEXT_SEASON_MISSING', 'FEED_DISAGREES_WITH_OVERRIDE', 'ADMIN_FILL_REPLACED', 'PROVIDER_LOAD_OVERDUE', 'EVENT_ROUND_NOT_SCORED', 'ROSTER_PLAYER_POSITION_UNSTATED', 'POSITION_UNMAPPED', 'SEASON_SCHEDULE_NOT_COMPLETE', 'SLOT_NOT_PLAYED', 'EVENT_LISTED_FOR_FINISHED_SLOT', 'EVENT_ROUNDS_MISMATCH', 'SERIES_GAMES_DO_NOT_FIT', 'FEED_RESULT_NOT_APPLIED', 'POLL_MISSING');

-- CreateEnum
CREATE TYPE "PrismaSportStat" AS ENUM ('PASSING_TOUCHDOWNS', 'RUSHING_TOUCHDOWNS', 'RECEIVING_TOUCHDOWNS', 'RECEPTIONS', 'PASSING_YARDS', 'RUSHING_YARDS', 'RECEIVING_YARDS', 'POINTS', 'REBOUNDS', 'ASSISTS', 'GOALS', 'SHOTS_ON_GOAL', 'SHOTS_ON_TARGET', 'TOTAL_BASES', 'RUNS', 'RUNS_BATTED_IN', 'WALKS', 'STOLEN_BASES');

-- CreateEnum
CREATE TYPE "PrismaAutoReleaseCheckOutcome" AS ENUM ('RELEASED', 'HELD');

-- CreateEnum
CREATE TYPE "PrismaReleaseCheckKey" AS ENUM ('ROUNDS_SCHEDULED', 'FIELD_LOADED', 'TIERS_ASSIGNED', 'TIERS_FILLED', 'PRICES_ASSIGNED', 'BRACKET_COMPLETE', 'SEATS_FILLED', 'CONTEST_SETUPS_ON', 'FORMAT_SCORED');

-- CreateEnum
CREATE TYPE "PrismaJobTrigger" AS ENUM ('SCHEDULE', 'WEBHOOK', 'ADMIN', 'COMMISSIONER', 'SYSTEM');

-- CreateEnum
CREATE TYPE "PrismaJobErrorType" AS ENUM ('RATE_LIMITED', 'TIMEOUT', 'PROVIDER_ERROR', 'BAD_DATA', 'CHECK_FAILED', 'OTHER');

-- CreateEnum
CREATE TYPE "PrismaTierSpread" AS ENUM ('FIXED_SIZE', 'EVEN');

-- CreateEnum
CREATE TYPE "PrismaPlatformTierProfileLastTier" AS ENUM ('ALL_REMAINING', 'CAPPED');

-- CreateEnum
CREATE TYPE "PrismaPredictionVoidReason" AS ENUM ('GAME_MOVED', 'GAME_POSTPONED', 'PLAY_IN_LINK_CHANGED');

-- CreateEnum
CREATE TYPE "PrismaFieldOrderBasis" AS ENUM ('ODDS', 'SEED', 'RANKING', 'RATING');

-- CreateEnum
CREATE TYPE "PrismaTierProfileType" AS ENUM ('EQUAL_GROUPS', 'RANGES');

-- CreateEnum
CREATE TYPE "PrismaProviderCode" AS ENUM ('BALLDONTLIE', 'POOLMASTER', 'TEST_DATA');

-- CreateEnum
CREATE TYPE "PrismaProviderSyncStart" AS ENUM ('SCHEDULED', 'ON_LOAD');

-- CreateEnum
CREATE TYPE "PrismaProviderWebhookEventSet" AS ENUM ('GAME_PERIODS', 'GAME_HALVES', 'GOLF_ROUNDS', 'NONE');

-- CreateEnum
CREATE TYPE "PrismaProviderPlayoffSeeds" AS ENUM ('SENT', 'NOT_SENT');

-- CreateEnum
CREATE TYPE "PrismaLeaguePhase" AS ENUM ('PRESEASON', 'REGULAR', 'POSTSEASON_CONFERENCE', 'POSTSEASON');

-- CreateEnum
CREATE TYPE "PrismaSeasonCompetitionStatus" AS ENUM ('SCHEDULED', 'IN_PROGRESS', 'COMPLETED');

-- CreateEnum
CREATE TYPE "PrismaSlotKind" AS ENUM ('WEEK', 'PLAY_IN', 'ROUND_OF_64', 'ROUND_OF_32', 'ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'THIRD_PLACE', 'FINAL', 'TOURNAMENT');

-- CreateEnum
CREATE TYPE "PrismaSeriesFormat" AS ENUM ('SINGLE_GAME', 'BEST_OF', 'AGGREGATE');

-- CreateEnum
CREATE TYPE "PrismaCompetitionFormat" AS ENUM ('INDIVIDUAL_SCORE', 'INDIVIDUAL_MATCH', 'TEAM_SCORE', 'TEAM_MATCH', 'OTHER');

-- CreateEnum
CREATE TYPE "PrismaSlotPairing" AS ENUM ('FIXED', 'RESEEDED');

-- CreateEnum
CREATE TYPE "PrismaPlayInOutcome" AS ENUM ('WINNER', 'LOSER');

-- CreateEnum
CREATE TYPE "PrismaEventGrouping" AS ENUM ('ONE_EVENT', 'EVENT_PER_SLOT');

-- CreateEnum
CREATE TYPE "PrismaCompetitionFieldSource" AS ENUM ('FEED', 'SEATS');

-- CreateEnum
CREATE TYPE "PrismaSeasonScheduleState" AS ENUM ('INCOMPLETE', 'COMPLETE');

-- CreateEnum
CREATE TYPE "PrismaSeasonSlotStatus" AS ENUM ('SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PrismaPositionProviderCodeMeaning" AS ENUM ('NAMES_POSITION', 'STATES_NO_POSITION');

-- CreateEnum
CREATE TYPE "PrismaSlotProviderMatchType" AS ENUM ('PROVIDER_CODE', 'SEASON_PLACE', 'NAME_PATTERN', 'DATE_WINDOW', 'CALENDAR_WEEK', 'REST_OF_PHASE');

-- CreateEnum
CREATE TYPE "PrismaProviderSeasonType" AS ENUM ('REGULAR_SEASON', 'PLAY_IN', 'POSTSEASON', 'WHOLE_SEASON');

-- CreateEnum
CREATE TYPE "PrismaLockSource" AS ENUM ('WINDOW', 'START_DATE', 'START_TIME', 'ADMIN');

-- CreateEnum
CREATE TYPE "PrismaSlotWindowStatus" AS ENUM ('TENTATIVE', 'CONFIRMED');

-- CreateEnum
CREATE TYPE "PrismaMatchFormat" AS ENUM ('HEAD_TO_HEAD', 'FIELD');

-- CreateEnum
CREATE TYPE "PrismaPeriodUnit" AS ENUM ('QUARTER', 'HALF', 'PERIOD', 'INNING', 'HOLE');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" VARCHAR(254) NOT NULL,
    "username" VARCHAR(100) NOT NULL,
    "password_hash" TEXT,
    "first_name" VARCHAR(100) NOT NULL,
    "last_name" VARCHAR(100) NOT NULL,
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "auth_provider" "UserAuthProvider",
    "is_root_admin" BOOLEAN NOT NULL DEFAULT false,
    "timezone" VARCHAR(50),
    "locale" VARCHAR(10) DEFAULT 'en-US',
    "time_format" "UserTimeFormat" DEFAULT '12H',
    "color_scheme" "UserColorScheme",
    "last_sign_in_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "token_hash" CHAR(64) NOT NULL,
    "session_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "revoked_at" TIMESTAMPTZ,
    "rotated_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_reset_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "used_at" TIMESTAMPTZ,
    "cancelled_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_change_undo_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "old_email" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "used_at" TIMESTAMPTZ,
    "cancelled_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_change_undo_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "leagues" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_code" VARCHAR(16) NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "PrismaLeagueStatus" NOT NULL DEFAULT 'ACTIVE',
    "icon_key" "PrismaLeagueIconKey" NOT NULL DEFAULT 'TROPHY',
    "platform_points_profile_id" UUID NOT NULL DEFAULT 'a0000000-0000-4000-8000-000000000001'::uuid,
    "platform_championship_profile_id" UUID NOT NULL DEFAULT 'b0000000-0000-4000-8000-000000000001'::uuid,
    "cup_name" TEXT NOT NULL,
    "hall_of_lame_visible" BOOLEAN NOT NULL DEFAULT true,
    "plan" "PrismaLeaguePlan" NOT NULL DEFAULT 'PREMIUM',
    "plan_renews_at" TIMESTAMPTZ NOT NULL DEFAULT (now() + '6 mons'::interval),
    "event_email_delivery" "PrismaEventEmailDelivery" NOT NULL DEFAULT 'PER_EVENT',
    "setup_guide_reviewed_at" TIMESTAMPTZ,
    "setup_guide_dismissed_at" TIMESTAMPTZ,
    "championship_switch" "PrismaLeagueFeatureSwitch" NOT NULL DEFAULT 'ON',
    "cups_switch" "PrismaLeagueFeatureSwitch" NOT NULL DEFAULT 'ON',
    "setup_guide_championships_chosen_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "leagues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_payments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "contest_id" UUID,
    "payer_id" UUID,
    "kind" "PrismaLeaguePaymentKind" NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "paid_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "league_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_payment_grants" (
    "league_payment_id" UUID NOT NULL,
    "kind" "PrismaLeaguePaymentKind" NOT NULL,
    "reason" TEXT NOT NULL,

    CONSTRAINT "league_payment_grants_pkey" PRIMARY KEY ("league_payment_id")
);

-- CreateTable
CREATE TABLE "contest_expansions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "entries_per_contest" INTEGER NOT NULL,
    "payment_id" UUID NOT NULL,
    "expanded_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contest_expansions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_plan_changes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "from_plan" "PrismaLeaguePlan" NOT NULL,
    "to_plan" "PrismaLeaguePlan" NOT NULL,
    "change_reason" "PrismaLeaguePlanChangeReason" NOT NULL,
    "changed_by_id" UUID,
    "changed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "league_plan_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_plan_renewal_changes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "from_renews_at" TIMESTAMPTZ NOT NULL,
    "to_renews_at" TIMESTAMPTZ NOT NULL,
    "changed_by_id" UUID,
    "changed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "league_plan_renewal_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_memberships" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "PrismaLeagueRole" NOT NULL DEFAULT 'MEMBER',
    "status" "PrismaLeagueMembershipStatus" NOT NULL DEFAULT 'ACTIVE',
    "joined_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "league_memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "squads" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "name" CITEXT NOT NULL,
    "icon_key" "PrismaSquadIconKey" NOT NULL DEFAULT 'CAPTAIN_SMILE_FIELD',
    "status" "PrismaSquadStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "squads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "squad_memberships" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "squad_id" UUID NOT NULL,
    "league_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "PrismaSquadMembershipStatus" NOT NULL DEFAULT 'ACTIVE',
    "joined_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "squad_memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_favorite_sport_leagues" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "sport_league_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "league_favorite_sport_leagues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_invitations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "email" VARCHAR(255),
    "invite_code" VARCHAR(100) NOT NULL,
    "invite_type" "PrismaLeagueInviteType" NOT NULL DEFAULT 'EMAIL',
    "status" "PrismaLeagueInvitationStatus" NOT NULL DEFAULT 'PENDING',
    "max_uses" INTEGER NOT NULL DEFAULT 1,
    "current_uses" INTEGER NOT NULL DEFAULT 0,
    "invited_by" UUID,
    "expires_at" TIMESTAMPTZ,
    "accepted_at" TIMESTAMPTZ,
    "accepted_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "league_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_user_id" UUID,
    "recipient_email" VARCHAR(255) NOT NULL,
    "league_id" UUID,
    "contest_id" UUID,
    "entry_id" UUID,
    "invitation_id" UUID,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "admin_copy_of_email_message_id" UUID,
    "from_name" VARCHAR(255) NOT NULL,
    "from_address" VARCHAR(255) NOT NULL,
    "subject" TEXT,
    "text_body" TEXT,
    "html_body" TEXT,
    "list_unsubscribe_url" TEXT,
    "status" "PrismaEmailMessageStatus" NOT NULL,
    "skip_reason" "PrismaEmailSkipReason",
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ,
    "last_error" TEXT,
    "provider_message_id" VARCHAR(255),
    "sent_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "email_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_subject_league_invitation_codes" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "league_invitation_id" UUID NOT NULL,
    "invite_code" VARCHAR(100) NOT NULL,

    CONSTRAINT "email_subject_league_invitation_codes_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_league_invitations" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "league_invitation_id" UUID NOT NULL,

    CONSTRAINT "email_subject_league_invitations_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_owner_invitation_codes" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "squad_owner_invitation_id" UUID NOT NULL,
    "invite_code" VARCHAR(100) NOT NULL,

    CONSTRAINT "email_subject_owner_invitation_codes_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_owner_invitations" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "squad_owner_invitation_id" UUID NOT NULL,

    CONSTRAINT "email_subject_owner_invitations_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_password_reset_tokens" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "password_reset_token_id" UUID NOT NULL,

    CONSTRAINT "email_subject_password_reset_tokens_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_email_change_undo_tokens" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "email_change_undo_token_id" UUID NOT NULL,

    CONSTRAINT "email_subject_email_change_undo_tokens_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_league_years" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "league_id" UUID NOT NULL,
    "championship_year" INTEGER NOT NULL,

    CONSTRAINT "email_subject_league_years_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contests" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,

    CONSTRAINT "email_subject_contests_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_events" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "sport_event_id" UUID NOT NULL,

    CONSTRAINT "email_subject_contest_events_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_entries_limits" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "entries_per_contest" INTEGER NOT NULL,

    CONSTRAINT "email_subject_contest_entries_limits_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_resettles" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "season_slot_id" UUID NOT NULL,
    "day" DATE NOT NULL,

    CONSTRAINT "email_subject_contest_resettles_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_slot_resettles" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "season_slot_id" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "email_subject_slot_resettles_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_entries" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "entry_id" UUID NOT NULL,

    CONSTRAINT "email_subject_entries_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_entry_submissions" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "entry_id" UUID NOT NULL,
    "sport_event_id" UUID NOT NULL,
    "submitted_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "email_subject_entry_submissions_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_rounds" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "sport_event_round_id" UUID NOT NULL,

    CONSTRAINT "email_subject_contest_rounds_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_event_reschedules" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "sport_event_id" UUID NOT NULL,
    "background_job_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_subject_contest_event_reschedules_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_lock_moves" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "sport_event_id" UUID NOT NULL,
    "background_job_id" UUID NOT NULL,
    "locks_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_subject_contest_lock_moves_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_event_starts" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "sport_event_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "email_subject_contest_event_starts_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_tiebreaker_games" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "season_slot_id" UUID NOT NULL,
    "sport_event_round_match_game_id" UUID NOT NULL,

    CONSTRAINT "email_subject_contest_tiebreaker_games_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_entry_reminder_sends" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_entry_reminder_send_id" UUID NOT NULL,

    CONSTRAINT "email_subject_contest_entry_reminder_sends_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_slot_countdowns" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "contest_season_slot_id" UUID NOT NULL,
    "hours_before" INTEGER NOT NULL,

    CONSTRAINT "email_subject_contest_slot_countdowns_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_event_countdowns" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "sport_event_id" UUID NOT NULL,
    "hours_before" INTEGER NOT NULL,

    CONSTRAINT "email_subject_contest_event_countdowns_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_slots" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "contest_season_slot_id" UUID NOT NULL,

    CONSTRAINT "email_subject_contest_slots_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_league_slot_sets" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "league_id" UUID NOT NULL,
    "season_slot_ids" UUID[],

    CONSTRAINT "email_subject_league_slot_sets_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_league_days" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "league_id" UUID NOT NULL,
    "day" DATE NOT NULL,

    CONSTRAINT "email_subject_league_days_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_league_memberships" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "league_membership_id" UUID NOT NULL,
    "joined_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "email_subject_league_memberships_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_league_plan_renewals" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "league_id" UUID NOT NULL,
    "renews_at" TIMESTAMPTZ NOT NULL,
    "reminder_days" INTEGER NOT NULL,

    CONSTRAINT "email_subject_league_plan_renewals_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_event_countdowns" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "sport_event_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ NOT NULL,
    "days_left" INTEGER NOT NULL,

    CONSTRAINT "email_subject_event_countdowns_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_suppressions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" VARCHAR(255) NOT NULL,
    "suppression_reason" "PrismaEmailSuppressionReason" NOT NULL,
    "email_message_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "email_suppressions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "squad_owner_invitations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "squad_id" UUID NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "invite_code" VARCHAR(100) NOT NULL,
    "status" "PrismaSquadOwnerInvitationStatus" NOT NULL DEFAULT 'PENDING',
    "invited_by" UUID,
    "expires_at" TIMESTAMPTZ,
    "accepted_at" TIMESTAMPTZ,
    "accepted_by" UUID,
    "replacement_for_user_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "squad_owner_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport" "PrismaSport" NOT NULL,
    "url_segment" VARCHAR(50) NOT NULL,
    "display_order" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_leagues" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_id" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "url_segment" VARCHAR(100) NOT NULL,
    "current_season_id" UUID,
    "time_zone" VARCHAR(64) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "platform_tier_profile_id" UUID NOT NULL,
    "platform_pricing_profile_id" UUID NOT NULL,
    "platform_lock_profile_id" UUID NOT NULL,
    "platform_scoring_profile_id" UUID,
    "platform_rating_profile_id" UUID,
    "player_platform_tier_profile_id" UUID,
    "noun" "PrismaSportLeagueNoun",
    "display_order" INTEGER,
    "participant_type" "PrismaParticipantType" NOT NULL,
    "scoring_family" "PrismaScoringFamily" NOT NULL,
    "auto_release_days_before_start" INTEGER DEFAULT 7,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_leagues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_tier_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(50) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "type" "PrismaTierProfileType" NOT NULL,
    "tier_count" INTEGER,
    "tier_size" INTEGER,
    "last_tier" "PrismaPlatformTierProfileLastTier",
    "last_tier_max" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "platform_tier_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_tier_profile_sources" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "platform_tier_profile_id" UUID NOT NULL,
    "order_index" INTEGER NOT NULL,
    "basis" "PrismaFieldOrderBasis" NOT NULL,

    CONSTRAINT "platform_tier_profile_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_tier_profile_ranges" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "platform_tier_profile_id" UUID NOT NULL,
    "tier_number" INTEGER NOT NULL,
    "from_value" INTEGER NOT NULL,
    "to_value" INTEGER,

    CONSTRAINT "platform_tier_profile_ranges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_pricing_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(50) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "salary_cap" INTEGER NOT NULL,
    "unit" INTEGER NOT NULL,
    "top_share_percent" DOUBLE PRECISION NOT NULL,
    "floor_share_percent" DOUBLE PRECISION NOT NULL,
    "steepness" DOUBLE PRECISION NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "platform_pricing_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_points_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(50),
    "kind" "PrismaPointsProfileKind" NOT NULL,
    "points_after_table" INTEGER NOT NULL DEFAULT 0,
    "owner_league_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_points_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_points_profile_places" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "platform_points_profile_id" UUID NOT NULL,
    "place" INTEGER NOT NULL,
    "points" INTEGER NOT NULL,

    CONSTRAINT "platform_points_profile_places_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_championship_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(50) NOT NULL,
    "counting" "PrismaChampionshipCounting" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_championship_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_lock_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(50) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "lead_minutes" INTEGER NOT NULL,
    "fallback_days_before" INTEGER NOT NULL,
    "fallback_minute_of_day" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "platform_lock_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_rating_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(50) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "games_counted" INTEGER NOT NULL,
    "lowest_dropped" INTEGER NOT NULL,
    "baseline_fill_percent" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "platform_rating_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_scoring_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(50) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "platform_scoring_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_scoring_profile_weights" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "platform_scoring_profile_id" UUID NOT NULL,
    "stat" "PrismaSportStat" NOT NULL,
    "points" INTEGER NOT NULL,
    "per_units" INTEGER NOT NULL DEFAULT 1,
    "order_index" INTEGER NOT NULL,

    CONSTRAINT "platform_scoring_profile_weights_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_pricing_profile_sources" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "platform_pricing_profile_id" UUID NOT NULL,
    "order_index" INTEGER NOT NULL,
    "basis" "PrismaFieldOrderBasis" NOT NULL,

    CONSTRAINT "platform_pricing_profile_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_participants" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "ranking" INTEGER,
    "name" TEXT NOT NULL,
    "participant_type" "PrismaParticipantType" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "first_name" TEXT,
    "last_name" TEXT,
    "short_name" VARCHAR(100),
    "nationality" VARCHAR(10),
    "abbreviation" VARCHAR(10),
    "status" "PrismaParticipantStatus" NOT NULL DEFAULT 'ACTIVE',

    CONSTRAINT "sport_league_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_season_team_roster_players" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_season_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "season_team_id" UUID NOT NULL,
    "sport_league_position_id" UUID NOT NULL,
    "last_seen_at" TIMESTAMPTZ NOT NULL,
    "rating" DOUBLE PRECISION,
    "rating_as_of_season_slot_id" UUID,
    "rated_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_season_team_roster_players_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_season_teams" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_season_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "conference_id" UUID,
    "division_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_season_teams_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_participant_provider_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "participant_id" UUID NOT NULL,
    "sport_league_id" UUID NOT NULL,
    "participant_type" "PrismaParticipantType" NOT NULL,
    "provider_id" UUID NOT NULL,
    "external_id" VARCHAR(255) NOT NULL,
    "mapped_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_participant_provider_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "status" "PrismaContestStatus" NOT NULL DEFAULT 'DRAFT',
    "contest_type" "PrismaContestType" NOT NULL,
    "platform_scoring_profile_id" UUID,
    "opened_at" TIMESTAMPTZ,
    "ends_at" TIMESTAMPTZ,
    "settled_at" TIMESTAMPTZ,
    "resettled_at" TIMESTAMPTZ,
    "next_reminder_at" TIMESTAMPTZ,
    "sport_league_season_id" UUID NOT NULL,
    "championship_year" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_cup_definitions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "key" VARCHAR(64) NOT NULL,
    "coverage" "PrismaCupCoverage" NOT NULL,
    "name_kind" "PrismaCupName" NOT NULL,
    "proper_name" VARCHAR(100),
    "description" VARCHAR(500) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sport_league_cup_definitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_cup_definition_slots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "cup_definition_id" UUID NOT NULL,
    "sport_league_competition_slot_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sport_league_cup_definition_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_cup_definition_contest_types" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "cup_definition_id" UUID NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sport_league_cup_definition_contest_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "sport_league_id" UUID NOT NULL,
    "sport_league_season_id" UUID NOT NULL,
    "cup_definition_id" UUID NOT NULL,
    "status" "PrismaCupStatus" NOT NULL DEFAULT 'OPEN',
    "crowned_at" TIMESTAMPTZ,
    "crowned_points_profile_id" UUID,
    "crowned_championship_year" INTEGER,
    "crowned_sport_league_name" VARCHAR(200),
    "crowned_name_kind" "PrismaCupName",
    "crowned_proper_name" VARCHAR(100),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cup_standings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "cup_id" UUID NOT NULL,
    "squad_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "display_position" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "wins" INTEGER NOT NULL,
    "podiums" INTEGER NOT NULL,
    "contests_counted" INTEGER NOT NULL,
    "trophy" "PrismaCupTrophy",
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cup_standings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cup_contests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "cup_id" UUID NOT NULL,
    "contest_id" UUID,
    "contest_name" VARCHAR(200) NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "first_event_starts_at" TIMESTAMPTZ NOT NULL,
    "ended_at" TIMESTAMPTZ,
    "ranked_entry_count" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cup_contests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cup_standing_contests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "cup_id" UUID NOT NULL,
    "cup_standing_id" UUID NOT NULL,
    "cup_contest_id" UUID NOT NULL,
    "place" INTEGER NOT NULL,
    "tied_count" INTEGER NOT NULL,
    "points" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cup_standing_contests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_squad_finishes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "championship_year" INTEGER NOT NULL,
    "squad_id" UUID NOT NULL,
    "contest_id" UUID NOT NULL,
    "place" INTEGER NOT NULL,
    "tied_count" INTEGER NOT NULL,
    "ranked_entry_count" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contest_squad_finishes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "championship_years" (
    "id" INTEGER NOT NULL,
    "status" "PrismaChampionshipYearStatus" NOT NULL DEFAULT 'OPEN',
    "settled_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "championship_years_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_championship_years" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "championship_year" INTEGER NOT NULL,
    "closed_at" TIMESTAMPTZ NOT NULL,
    "platform_points_profile_id" UUID NOT NULL,
    "platform_championship_profile_id" UUID NOT NULL,
    "cup_name" TEXT NOT NULL,

    CONSTRAINT "league_championship_years_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_championship_year_standings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_championship_year_id" UUID NOT NULL,
    "squad_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "display_position" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "place_counts" INTEGER[],
    "played" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "league_championship_year_standings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_championship_year_contests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_championship_year_id" UUID NOT NULL,
    "contest_id" UUID,
    "contest_name" VARCHAR(200) NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "setup_name" VARCHAR(200),
    "trophy_template_id" UUID,
    "sport_league_id" UUID NOT NULL,
    "sport_league_name" VARCHAR(200) NOT NULL,
    "sport_league_season_id" UUID NOT NULL,
    "season_name" VARCHAR(100) NOT NULL,
    "previous_season_id" UUID,
    "event_name" VARCHAR(200),
    "event_week_number" INTEGER,
    "sole_slot_name" VARCHAR(200),
    "ended_at" TIMESTAMPTZ,
    "settled_at" TIMESTAMPTZ NOT NULL,
    "entry_count" INTEGER NOT NULL,
    "ranked_entry_count" INTEGER NOT NULL,
    "championship_count" "PrismaContestResultCount" NOT NULL,
    "counted_in_cup" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "league_championship_year_contests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_championship_year_contest_trophy_slots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_championship_year_contest_id" UUID NOT NULL,
    "sport_league_competition_slot_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "league_championship_year_contest_trophy_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_championship_year_contest_finishes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_championship_year_contest_id" UUID NOT NULL,
    "squad_id" UUID NOT NULL,
    "outcome" "PrismaClosedYearFinishOutcome" NOT NULL,
    "place" INTEGER,
    "tied_count" INTEGER,
    "points" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "league_championship_year_contest_finishes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_season_slots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "sport_league_season_id" UUID NOT NULL,
    "sport_league_season_competition_slot_id" UUID NOT NULL,
    "tiebreaker_actual" INTEGER,
    "counted_game_count" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contest_season_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_configurations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "minimum_entries" INTEGER,
    "max_entries_per_squad" INTEGER,
    "total_prize_pool_amount" DOUBLE PRECISION,
    "scoring_configuration_id" UUID NOT NULL,
    "rules_configuration_id" UUID NOT NULL,
    "configuration_kind" "PrismaContestConfigurationKind" NOT NULL DEFAULT 'CONTEST',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_configurations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_config_templates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "template_key" VARCHAR(100) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "max_entries_per_squad" INTEGER,
    "coverage_mode" "PrismaTemplateCoverageMode" NOT NULL,
    "scoring_configuration_id" UUID NOT NULL,
    "rules_configuration_id" UUID NOT NULL,
    "configuration_kind" "PrismaContestConfigurationKind" NOT NULL DEFAULT 'TEMPLATE',
    "counts_in_cups" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_config_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_config_template_slots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "sport_league_competition_slot_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contest_config_template_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_pages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "url_segment" VARCHAR(100) NOT NULL,
    "display_order" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "redirect_to_page_id" UUID,
    "sport_league_id" UUID NOT NULL,
    "sport_league_competition_slot_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "event_pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_page_offers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_page_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "event_page_offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_rules_configurations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "kind" "PrismaContestConfigurationKind" NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_rules_configurations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_rules_tier_picks" (
    "configuration_id" UUID NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "picks_per_tier" INTEGER NOT NULL,
    "counted_scores" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_rules_tier_picks_pkey" PRIMARY KEY ("configuration_id")
);

-- CreateTable
CREATE TABLE "contest_rules_budget_picks" (
    "configuration_id" UUID NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "roster_size" INTEGER NOT NULL,
    "counted_scores" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_rules_budget_picks_pkey" PRIMARY KEY ("configuration_id")
);

-- CreateTable
CREATE TABLE "contest_rules_random_draws" (
    "configuration_id" UUID NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "picks_per_entry" INTEGER NOT NULL,
    "counted_scores" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_rules_random_draws_pkey" PRIMARY KEY ("configuration_id")
);

-- CreateTable
CREATE TABLE "contest_rules_pick_ems" (
    "configuration_id" UUID NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "mode" "PrismaPickEmMode" NOT NULL,
    "ranked_top_n" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_rules_pick_ems_pkey" PRIMARY KEY ("configuration_id")
);

-- CreateTable
CREATE TABLE "contest_rules_survivors" (
    "configuration_id" UUID NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "lives" INTEGER NOT NULL,
    "team_reuse" "PrismaSurvivorTeamReuse" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_rules_survivors_pkey" PRIMARY KEY ("configuration_id")
);

-- CreateTable
CREATE TABLE "contest_rules_squares" (
    "configuration_id" UUID NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "max_squares_per_entry" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_rules_squares_pkey" PRIMARY KEY ("configuration_id")
);

-- CreateTable
CREATE TABLE "contest_scoring_configurations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "kind" "PrismaContestConfigurationKind" NOT NULL,
    "scoring_definition" "PrismaScoringDefinition" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_scoring_configurations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_scoring_strokes_to_par" (
    "configuration_id" UUID NOT NULL,
    "scoring_definition" "PrismaScoringDefinition" NOT NULL,
    "unplayed_round_to_par" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_scoring_strokes_to_par_pkey" PRIMARY KEY ("configuration_id")
);

-- CreateTable
CREATE TABLE "contest_scoring_finish_points" (
    "configuration_id" UUID NOT NULL,
    "scoring_definition" "PrismaScoringDefinition" NOT NULL,
    "did_not_finish_points" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_scoring_finish_points_pkey" PRIMARY KEY ("configuration_id")
);

-- CreateTable
CREATE TABLE "contest_scoring_finish_place_points" (
    "configuration_id" UUID NOT NULL,
    "place" INTEGER NOT NULL,
    "points" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_scoring_finish_place_points_pkey" PRIMARY KEY ("configuration_id","place")
);

-- CreateTable
CREATE TABLE "contest_scoring_game_points" (
    "configuration_id" UUID NOT NULL,
    "scoring_definition" "PrismaScoringDefinition" NOT NULL,
    "points_per_win" INTEGER NOT NULL,
    "round_multiplier" INTEGER NOT NULL,
    "upset_bonus_per_seed" INTEGER NOT NULL,
    "non_knockout_points_per_win" INTEGER,
    "pick_basis" "PrismaGamePickBasis" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_scoring_game_points_pkey" PRIMARY KEY ("configuration_id")
);

-- CreateTable
CREATE TABLE "contest_scoring_tiebreakers" (
    "configuration_id" UUID NOT NULL,
    "kind" "PrismaTiebreakerKind" NOT NULL,
    "min" INTEGER NOT NULL,
    "max" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_scoring_tiebreakers_pkey" PRIMARY KEY ("configuration_id")
);

-- CreateTable
CREATE TABLE "contest_entries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "squad_id" UUID NOT NULL,
    "entry_number" INTEGER NOT NULL DEFAULT 1,
    "name" CITEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_entry_standings_email_positions" (
    "contest_entry_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "contest_entry_standings_email_positions_pkey" PRIMARY KEY ("contest_entry_id")
);

-- CreateTable
CREATE TABLE "contest_entry_slots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_entry_id" UUID NOT NULL,
    "contest_id" UUID NOT NULL,
    "contest_season_slot_id" UUID NOT NULL,
    "status" "PrismaContestEntryStatus" NOT NULL DEFAULT 'DRAFT',
    "submitted_at" TIMESTAMPTZ,
    "tiebreaker_value" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_entry_round_match_predictions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_entry_id" UUID NOT NULL,
    "sport_event_round_match_id" UUID NOT NULL,
    "sport_event_participant_id" UUID,
    "fed_season_seat_id" UUID,
    "sport_event_round_match_side_id" UUID NOT NULL,
    "confidence" INTEGER,
    "picked_at" TIMESTAMPTZ NOT NULL,
    "voided_at" TIMESTAMPTZ,
    "void_reason" "PrismaPredictionVoidReason",
    "settled_result" "PrismaSettledPickResult",
    "settled_points" INTEGER,
    "settled_sport_event_participant_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_round_match_predictions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_entry_standings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "contest_entry_id" UUID NOT NULL,
    "position" INTEGER,
    "display_position" VARCHAR(20),
    "scored_pick_count" INTEGER NOT NULL,
    "correct_pick_count" INTEGER,
    "total_score" INTEGER,
    "as_of" TIMESTAMPTZ,
    "settled_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_standings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_entry_bracket_standings" (
    "contest_entry_standing_id" UUID NOT NULL,
    "contest_id" UUID NOT NULL,
    "champion_prediction_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_bracket_standings_pkey" PRIMARY KEY ("contest_entry_standing_id")
);

-- CreateTable
CREATE TABLE "contest_entry_survivor_standings" (
    "contest_entry_standing_id" UUID NOT NULL,
    "contest_id" UUID NOT NULL,
    "weeks_survived" INTEGER NOT NULL,
    "out_contest_season_slot_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_survivor_standings_pkey" PRIMARY KEY ("contest_entry_standing_id")
);

-- CreateTable
CREATE TABLE "contest_entry_slot_standings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "contest_entry_id" UUID NOT NULL,
    "contest_season_slot_id" UUID NOT NULL,
    "position" INTEGER,
    "display_position" VARCHAR(20),
    "scored_pick_count" INTEGER NOT NULL,
    "correct_pick_count" INTEGER,
    "total_score" INTEGER,
    "as_of" TIMESTAMPTZ,
    "settled_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_slot_standings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_entry_slot_survivor_standings" (
    "contest_entry_slot_standing_id" UUID NOT NULL,
    "outcome" "PrismaSettledSurvivorWeekOutcome" NOT NULL,
    "cause" "PrismaSurvivorWeekCause" NOT NULL,
    "lives_lost" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_slot_survivor_standings_pkey" PRIMARY KEY ("contest_entry_slot_standing_id")
);

-- CreateTable
CREATE TABLE "contest_draws" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "seed" VARCHAR(64) NOT NULL,
    "field_order" UUID[],
    "entry_order" UUID[],
    "drawn_by_user_id" UUID,
    "drawn_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "receipts_pending_contest_season_slot_id" UUID,
    "receipts_failed_attempts" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "contest_draws_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_entry_reminder_sends" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "contest_season_slot_id" UUID NOT NULL,
    "sent_at" TIMESTAMPTZ NOT NULL,
    "sent_by_user_id" UUID,

    CONSTRAINT "contest_entry_reminder_sends_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_squares_games" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "sport_event_round_match_game_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_squares_games_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_entry_squares" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "contest_entry_id" UUID NOT NULL,
    "row_index" INTEGER NOT NULL,
    "column_index" INTEGER NOT NULL,
    "claimed_by_user_id" UUID,
    "claimed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contest_entry_squares_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_squares_draws" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "seed" VARCHAR(64) NOT NULL,
    "row_digits" INTEGER[],
    "column_digits" INTEGER[],
    "drawn_by_user_id" UUID,
    "drawn_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contest_squares_draws_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_squares_winners" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "period_number" INTEGER NOT NULL,
    "is_final" BOOLEAN NOT NULL,
    "row_index" INTEGER NOT NULL,
    "column_index" INTEGER NOT NULL,
    "contest_entry_id" UUID,
    "settled_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_squares_winners_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_entry_picks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "entry_id" UUID NOT NULL,
    "sport_event_participant_id" UUID NOT NULL,
    "is_auto_picked" BOOLEAN NOT NULL DEFAULT false,
    "lineup_slot" INTEGER,
    "pick_sequence" INTEGER,
    "picked_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_picks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_entry_pick_results" (
    "contest_entry_pick_id" UUID NOT NULL,
    "contest_entry_slot_standing_id" UUID NOT NULL,
    "result" "PrismaRosterPickResult" NOT NULL,
    "scored_value" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_pick_results_pkey" PRIMARY KEY ("contest_entry_pick_id")
);

-- CreateTable
CREATE TABLE "contest_entry_season_team_picks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "entry_id" UUID NOT NULL,
    "sport_league_season_team_id" UUID NOT NULL,
    "is_auto_picked" BOOLEAN NOT NULL,
    "lineup_slot" INTEGER,
    "pick_sequence" INTEGER,
    "picked_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_season_team_picks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_entry_season_team_pick_results" (
    "contest_entry_season_team_pick_id" UUID NOT NULL,
    "contest_entry_slot_standing_id" UUID NOT NULL,
    "result" "PrismaRosterPickResult" NOT NULL,
    "scored_value" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_season_team_pick_results_pkey" PRIMARY KEY ("contest_entry_season_team_pick_id","contest_entry_slot_standing_id")
);

-- CreateTable
CREATE TABLE "sport_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(500),
    "venue" VARCHAR(500),
    "location" VARCHAR(500),
    "start_date" TIMESTAMPTZ NOT NULL,
    "end_date" TIMESTAMPTZ,
    "end_date_precision" "PrismaStartPrecision",
    "status" "PrismaSportEventStatus" NOT NULL DEFAULT 'SCHEDULED',
    "format" "PrismaCompetitionFormat",
    "sport_league_id" UUID NOT NULL,
    "sport_league_season_id" UUID NOT NULL,
    "auto_lifecycle_enabled" BOOLEAN NOT NULL DEFAULT true,
    "auto_release_checked_at" TIMESTAMPTZ,
    "auto_release_outcome" "PrismaAutoReleaseCheckOutcome",
    "auto_release_failed_checks" "PrismaReleaseCheckKey"[] DEFAULT ARRAY[]::"PrismaReleaseCheckKey"[],
    "released_at" TIMESTAMPTZ,
    "results_version" INTEGER NOT NULL DEFAULT 0,
    "schedule_version" INTEGER NOT NULL DEFAULT 0,
    "field_version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_provider_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_event_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "sport_league_provider_mapping_id" UUID NOT NULL,
    "external_id" VARCHAR(255) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_event_provider_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_slots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_event_id" UUID NOT NULL,
    "sport_league_season_id" UUID NOT NULL,
    "sport_league_season_competition_slot_id" UUID NOT NULL,
    "tiebreaker_game_id" UUID,
    "tiebreaker_game_chosen_at" TIMESTAMPTZ,
    "tiebreaker_game_chosen_by_user_id" UUID,
    "platform_tier_profile_id" UUID,
    "tier_size" INTEGER,
    "tier_spread" "PrismaTierSpread",
    "platform_pricing_profile_id" UUID,
    "salary_cap" INTEGER,
    "pricing_unit" INTEGER,
    "top_share_percent" DOUBLE PRECISION,
    "floor_share_percent" DOUBLE PRECISION,
    "steepness" DOUBLE PRECISION,
    "feed_final_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sport_event_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_participants" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_event_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "status" "SportEventParticipantStatus" NOT NULL DEFAULT 'ACTIVE',
    "ranking" INTEGER,
    "odds_to_win" DECIMAL(10,2),
    "seed_number" INTEGER,
    "team_sport_event_participant_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_event_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_rounds" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_event_id" UUID NOT NULL,
    "sport_event_slot_id" UUID NOT NULL,
    "round_number" INTEGER NOT NULL,
    "scheduled_date" TIMESTAMPTZ NOT NULL,
    "scheduled_end_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_event_rounds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_round_matches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_event_id" UUID NOT NULL,
    "sport_event_round_id" UUID NOT NULL,
    "match_number" INTEGER NOT NULL,
    "scheduled_date" TIMESTAMPTZ,
    "scheduled_date_precision" "PrismaStartPrecision",
    "status" "PrismaMatchStatus" NOT NULL DEFAULT 'SCHEDULED',
    "ending" "PrismaMatchEnding" NOT NULL DEFAULT 'PLAYED',
    "advances_to_match_id" UUID,
    "advances_to_side_number" INTEGER,
    "loser_advances_to_match_id" UUID,
    "loser_advances_to_side_number" INTEGER,
    "seed_group_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_event_round_matches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_round_match_sides" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_event_id" UUID NOT NULL,
    "sport_event_round_match_id" UUID NOT NULL,
    "side_number" INTEGER NOT NULL,
    "sport_event_participant_id" UUID,
    "spread" DECIMAL(4,1),
    "outcome" "PrismaMatchSideOutcome" NOT NULL DEFAULT 'PENDING',
    "team_set_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_event_round_match_sides_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_round_match_games" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_event_id" UUID NOT NULL,
    "sport_event_round_match_id" UUID NOT NULL,
    "sport_event_slot_id" UUID NOT NULL,
    "game_number" INTEGER NOT NULL,
    "scheduled_date" TIMESTAMPTZ,
    "scheduled_date_precision" "PrismaStartPrecision",
    "locks_at" TIMESTAMPTZ,
    "lock_source" "PrismaLockSource",
    "is_neutral_site" BOOLEAN NOT NULL DEFAULT false,
    "status" "PrismaMatchStatus" NOT NULL DEFAULT 'SCHEDULED',
    "completed_at" TIMESTAMPTZ,
    "moved_to_game_id" UUID,
    "play_started_at" TIMESTAMPTZ,
    "last_provider_notification_at" TIMESTAMPTZ,
    "final_box_score_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_event_round_match_games_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_round_match_game_provider_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_event_round_match_game_id" UUID NOT NULL,
    "sport_league_id" UUID NOT NULL,
    "sport_league_provider_mapping_id" UUID NOT NULL,
    "external_id" VARCHAR(255) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_event_round_match_game_provider_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_round_match_game_player_stats" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_event_round_match_id" UUID NOT NULL,
    "sport_event_round_match_game_id" UUID NOT NULL,
    "sport_event_round_match_side_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "stat" "PrismaSportStat" NOT NULL,
    "value" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_event_round_match_game_player_stats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_round_match_game_player_scores" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_event_round_match_id" UUID NOT NULL,
    "sport_event_round_match_game_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "platform_scoring_profile_id" UUID NOT NULL,
    "value" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_event_round_match_game_player_scores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_round_match_game_side_results" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_event_round_match_id" UUID NOT NULL,
    "sport_event_round_match_game_id" UUID NOT NULL,
    "sport_event_round_match_side_id" UUID NOT NULL,
    "score" INTEGER,
    "home_away" "PrismaHomeAway" NOT NULL DEFAULT 'NONE',
    "position" INTEGER,
    "start_position" INTEGER,
    "score_to_par" INTEGER,
    "periods_completed" INTEGER,
    "status" "GameSideStatus",
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_event_round_match_game_side_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_round_match_game_side_result_period_scores" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_event_round_match_game_side_result_id" UUID NOT NULL,
    "kind" "PrismaPeriodKind" NOT NULL,
    "period_number" INTEGER NOT NULL,
    "score" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_event_round_match_game_side_result_period_scores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_participant_standings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_event_participant_id" UUID NOT NULL,
    "position" INTEGER,
    "display_position" VARCHAR(20),
    "status" "ParticipantStandingStatus" NOT NULL DEFAULT 'ACTIVE',
    "as_of" TIMESTAMPTZ,
    "total" INTEGER,
    "score_to_par" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_event_participant_standings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_slot_tiers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_event_slot_id" UUID NOT NULL,
    "set_kind" "TierSetKind" NOT NULL DEFAULT 'FIELD',
    "tier_key" VARCHAR(50) NOT NULL,
    "tier_number" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_event_slot_tiers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_slot_participant_valuations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_event_id" UUID NOT NULL,
    "sport_event_slot_id" UUID NOT NULL,
    "sport_event_participant_id" UUID NOT NULL,
    "set_kind" "TierSetKind" NOT NULL DEFAULT 'FIELD',
    "sport_event_slot_tier_id" UUID,
    "tier_order_index" INTEGER,
    "tier_assigned_source" "ValuationSource",
    "price" DECIMAL(10,2),
    "price_assigned_source" "ValuationSource",
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_event_slot_participant_valuations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "providers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" "PrismaProviderCode" NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "sync_start" "PrismaProviderSyncStart" NOT NULL DEFAULT 'SCHEDULED',
    "base_url" VARCHAR(500),
    "requests_per_minute" INTEGER,
    "webhooks_enabled" BOOLEAN NOT NULL DEFAULT false,
    "webhook_poll_minutes" INTEGER,
    "webhook_round_poll_minutes" INTEGER,
    "names_our_keys" BOOLEAN NOT NULL DEFAULT false,
    "has_player_stats" BOOLEAN NOT NULL DEFAULT false,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_leagues" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "provider_id" UUID NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "sport_id" UUID NOT NULL,
    "webhook_event_set" "PrismaProviderWebhookEventSet" NOT NULL,
    "quiet_after_minutes" INTEGER NOT NULL,
    "typical_game_minutes" INTEGER NOT NULL,
    "stat_correction_hours" INTEGER NOT NULL,
    "final_box_score_wait_minutes" INTEGER NOT NULL DEFAULT 120,
    "playoff_seeds" "PrismaProviderPlayoffSeeds" NOT NULL,
    "poll_rank_count" INTEGER,
    "lists_players" BOOLEAN NOT NULL DEFAULT false,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "provider_leagues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_sync_providers" (
    "sport_league_id" UUID NOT NULL,
    "sync_kind" "PrismaProviderSyncKind" NOT NULL,
    "sport_league_provider_mapping_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_sync_providers_pkey" PRIMARY KEY ("sport_league_id","sync_kind")
);

-- CreateTable
CREATE TABLE "sport_league_provider_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "provider_league_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_provider_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_positions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "display_order" INTEGER NOT NULL,
    "is_field_eligible" BOOLEAN NOT NULL,
    "baseline_rating" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_positions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_position_provider_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "meaning" "PrismaPositionProviderCodeMeaning" NOT NULL,
    "sport_league_position_id" UUID,
    "sport_league_provider_mapping_id" UUID NOT NULL,
    "provider_code" VARCHAR(50) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_position_provider_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_conferences" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "display_order" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_conferences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_conference_divisions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "conference_id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "display_order" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_conference_divisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_conference_provider_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "conference_id" UUID NOT NULL,
    "sport_league_provider_mapping_id" UUID NOT NULL,
    "provider_code" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_conference_provider_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_division_provider_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "conference_id" UUID NOT NULL,
    "division_id" UUID NOT NULL,
    "sport_league_provider_mapping_id" UUID NOT NULL,
    "provider_code" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_division_provider_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_provider_mapping_scored_formats" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_provider_mapping_id" UUID NOT NULL,
    "format" "PrismaCompetitionFormat" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_provider_mapping_scored_formats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_provider_session_type_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_provider_mapping_id" UUID NOT NULL,
    "provider_session_type" VARCHAR(50) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_provider_session_type_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_phases" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "phase" "PrismaLeaguePhase" NOT NULL,
    "is_synced" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_phases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_competitions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_phase_id" UUID NOT NULL,
    "league_phase" "PrismaLeaguePhase" NOT NULL,
    "conference_id" UUID,
    "code" VARCHAR(64) NOT NULL,
    "order_index" INTEGER NOT NULL,
    "name" VARCHAR(100),
    "event_grouping" "PrismaEventGrouping" NOT NULL,
    "field_source" "PrismaCompetitionFieldSource" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_competitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_competition_seed_groups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_competition_id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "order_index" INTEGER NOT NULL,
    "conference_id" UUID,
    "named_per_season" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_competition_seed_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_competition_seed_group_provider_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_competition_id" UUID NOT NULL,
    "seed_group_id" UUID NOT NULL,
    "sport_league_provider_mapping_id" UUID NOT NULL,
    "provider_value" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_competition_seed_group_provider_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_competition_slot_bracket_seats" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_competition_id" UUID NOT NULL,
    "sport_league_competition_slot_id" UUID NOT NULL,
    "seed_group_id" UUID,
    "seed" INTEGER,
    "match_number" INTEGER,
    "starting_side_number" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_competition_slot_bracket_seats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_competition_slots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_competition_id" UUID NOT NULL,
    "key" VARCHAR(64) NOT NULL,
    "slot_kind" "PrismaSlotKind" NOT NULL,
    "week_number" INTEGER,
    "name" VARCHAR(100),
    "awards_trophy" BOOLEAN NOT NULL,
    "squares_eligible" BOOLEAN NOT NULL,
    "is_neutral_site" BOOLEAN NOT NULL,
    "series_format" "PrismaSeriesFormat" NOT NULL,
    "series_games" INTEGER NOT NULL,
    "pairing" "PrismaSlotPairing" NOT NULL,
    "match_format" "PrismaMatchFormat" NOT NULL,
    "can_end_tied" BOOLEAN NOT NULL,
    "period_unit" "PrismaPeriodUnit",
    "period_count" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_competition_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_competition_slot_provider_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_competition_slot_id" UUID NOT NULL,
    "sport_league_provider_mapping_id" UUID NOT NULL,
    "match_type" "PrismaSlotProviderMatchType" NOT NULL,
    "provider_value" VARCHAR(200),
    "provider_season_type" "PrismaProviderSeasonType",
    "provider_place" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_competition_slot_provider_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_seasons" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "name" VARCHAR(32) NOT NULL,
    "championship_year" INTEGER NOT NULL,
    "starts_at" TIMESTAMPTZ NOT NULL,
    "ends_at" TIMESTAMPTZ NOT NULL,
    "schedule_state" "PrismaSeasonScheduleState",
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_seasons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_season_provider_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_season_id" UUID NOT NULL,
    "sport_league_provider_mapping_id" UUID NOT NULL,
    "provider_season_id" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_season_provider_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_season_phases" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_season_id" UUID NOT NULL,
    "sport_league_phase_id" UUID NOT NULL,
    "status" "PrismaSeasonCompetitionStatus" NOT NULL DEFAULT 'SCHEDULED',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_season_phases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_season_competitions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_season_id" UUID NOT NULL,
    "sport_league_phase_id" UUID NOT NULL,
    "sport_league_competition_id" UUID NOT NULL,
    "status" "PrismaSeasonCompetitionStatus" NOT NULL DEFAULT 'SCHEDULED',
    "champion_participant_id" UUID,
    "first_game_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_season_competitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_season_competition_seed_groups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_season_competition_id" UUID NOT NULL,
    "sport_league_competition_id" UUID NOT NULL,
    "seed_group_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_season_competition_seed_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_season_competition_slots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_season_id" UUID NOT NULL,
    "sport_league_season_competition_id" UUID NOT NULL,
    "sport_league_competition_slot_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ,
    "starts_at_precision" "PrismaStartPrecision",
    "ends_at" TIMESTAMPTZ,
    "ends_at_precision" "PrismaStartPrecision",
    "locks_at" TIMESTAMPTZ,
    "lock_source" "PrismaLockSource",
    "window_starts_at" TIMESTAMPTZ,
    "window_ends_at" TIMESTAMPTZ,
    "window_status" "PrismaSlotWindowStatus",
    "status" "PrismaSeasonSlotStatus" NOT NULL DEFAULT 'SCHEDULED',
    "status_set_at" TIMESTAMPTZ,
    "status_set_by_user_id" UUID,
    "series_format" "PrismaSeriesFormat" NOT NULL,
    "series_games" INTEGER NOT NULL,
    "pairing" "PrismaSlotPairing" NOT NULL,
    "is_test_data" BOOLEAN NOT NULL DEFAULT false,
    "label" VARCHAR(64),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_season_competition_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_season_competition_slot_poll_ranks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "season_slot_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "rank" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sport_league_season_competition_slot_poll_ranks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_season_competition_slot_bracket_seats" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_competition_id" UUID NOT NULL,
    "sport_league_competition_slot_id" UUID NOT NULL,
    "sport_league_season_competition_slot_id" UUID NOT NULL,
    "sport_league_season_id" UUID NOT NULL,
    "sport_league_season_competition_id" UUID NOT NULL,
    "is_test_data" BOOLEAN NOT NULL,
    "definition_seat_id" UUID NOT NULL,
    "seed_group_id" UUID,
    "seed" INTEGER,
    "match_number" INTEGER,
    "starting_side_number" INTEGER,
    "season_team_id" UUID,
    "team_set_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_season_competition_slot_bracket_seats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_competition_play_in_links" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_competition_id" UUID NOT NULL,
    "slot_id" UUID NOT NULL,
    "match_number" INTEGER NOT NULL,
    "outcome" "PrismaPlayInOutcome" NOT NULL,
    "to_definition_seat_id" UUID,
    "to_match_number" INTEGER,
    "to_side_number" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_competition_play_in_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_season_competition_play_in_links" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_season_competition_id" UUID NOT NULL,
    "season_slot_id" UUID NOT NULL,
    "match_number" INTEGER NOT NULL,
    "outcome" "PrismaPlayInOutcome" NOT NULL,
    "to_season_seat_id" UUID,
    "to_match_number" INTEGER,
    "to_side_number" INTEGER,
    "definition_link_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_season_competition_play_in_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_season_competition_slot_provider_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_season_competition_slot_id" UUID NOT NULL,
    "sport_league_provider_mapping_id" UUID NOT NULL,
    "provider_value" VARCHAR(200) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_season_competition_slot_provider_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_season_competition_slot_game_provider_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_season_competition_slot_id" UUID NOT NULL,
    "sport_league_provider_mapping_id" UUID NOT NULL,
    "external_id" VARCHAR(200) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_season_competition_slot_game_provider_mapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_league_sync_expectations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "provider_league_id" UUID NOT NULL,
    "sync_kind" "PrismaProviderSyncKind" NOT NULL,
    "expected_gap_minutes" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "provider_league_sync_expectations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_documents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "provider_league_id" UUID NOT NULL,
    "sync_kind" "PrismaProviderSyncKind" NOT NULL,
    "provider_season_id" VARCHAR(64),
    "event_read_id" VARCHAR(255),
    "shape_version" INTEGER NOT NULL,
    "document" JSONB NOT NULL,
    "loaded_by_user_id" UUID,
    "loaded_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "provider_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_sync_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "provider_id" UUID NOT NULL,
    "kind" "PrismaProviderSyncKind" NOT NULL,
    "trigger" "PrismaJobTrigger" NOT NULL,
    "sport_league_id" UUID,
    "sport_event_id" UUID,
    "background_job_id" UUID,
    "status" "PrismaProviderSyncRunStatus" NOT NULL,
    "started_at" TIMESTAMPTZ,
    "completed_at" TIMESTAMPTZ,
    "outcome_code" "PrismaProviderSyncRunOutcomeCode",
    "error_message" TEXT,
    "stats" JSONB NOT NULL DEFAULT '{}',
    "changed_count" INTEGER,
    "error_count" INTEGER NOT NULL DEFAULT 0,
    "details_json" JSONB,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_overrides" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "fact" "PrismaAdminOverrideFact" NOT NULL,
    "kind" "PrismaAdminOverrideKind" NOT NULL,
    "status" "PrismaAdminOverrideStatus" NOT NULL DEFAULT 'OPEN',
    "sport_event_round_match_game_id" UUID,
    "sport_event_round_match_game_side_result_id" UUID,
    "sport_event_round_match_game_player_stat_id" UUID,
    "sport_event_participant_id" UUID,
    "sport_league_season_id" UUID,
    "season_slot_id" UUID,
    "participant_id" UUID,
    "sport_event_slot_participant_valuation_id" UUID,
    "sport_event_id" UUID,
    "entered_by_user_id" UUID,
    "entered_at" TIMESTAMPTZ NOT NULL,
    "note" TEXT NOT NULL,
    "kept_by_user_id" UUID,
    "kept_at" TIMESTAMPTZ,
    "kept_note" TEXT,
    "kept_against_feed_value" JSONB,
    "held_feed_value" JSONB,
    "held_feed_value_at" TIMESTAMPTZ,
    "closed_value" JSONB,
    "closed_at" TIMESTAMPTZ,
    "close_reason" "PrismaAdminOverrideCloseReason",
    "closed_by_user_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "admin_overrides_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_sync_findings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "kind" "PrismaProviderSyncFindingKind" NOT NULL,
    "severity" "PrismaProviderSyncFindingSeverity" NOT NULL,
    "status" "PrismaProviderSyncFindingStatus" NOT NULL DEFAULT 'OPEN',
    "sport_league_id" UUID NOT NULL,
    "sport_event_id" UUID,
    "provider_id" UUID,
    "provider_value" VARCHAR(255),
    "provider_value_name" VARCHAR(255),
    "reason" "PrismaProviderSyncFindingReason",
    "reason_count" INTEGER,
    "provider_season_type" "PrismaProviderSeasonType",
    "provider_place" INTEGER,
    "participant_id" UUID,
    "season_slot_id" UUID,
    "cup_id" UUID,
    "admin_override_id" UUID,
    "sport_league_competition_id" UUID,
    "sport_league_season_id" UUID,
    "sport_event_round_match_id" UUID,
    "sync_kind" "PrismaProviderSyncKind",
    "sync_run_id" UUID,
    "waive_note" TEXT,
    "first_seen_at" TIMESTAMPTZ NOT NULL,
    "last_seen_at" TIMESTAMPTZ NOT NULL,
    "seen_count" INTEGER NOT NULL DEFAULT 1,
    "status_changed_at" TIMESTAMPTZ NOT NULL,
    "status_changed_by_user_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "provider_sync_findings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_runtime_configs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "config_key" VARCHAR(100) NOT NULL,
    "config_json" JSONB NOT NULL,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "platform_runtime_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "background_jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "type" "PrismaBackgroundJobType" NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "PrismaBackgroundJobStatus" NOT NULL DEFAULT 'QUEUED',
    "run_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lease_until" TIMESTAMPTZ,
    "last_error" TEXT,
    "dedupe_key" VARCHAR(200),
    "subject_kind" "PrismaBackgroundJobSubjectKind",
    "subject_id" UUID,
    "sport_league_id" UUID,
    "sport_event_id" UUID,
    "result" JSONB,
    "trigger" "PrismaJobTrigger" NOT NULL,
    "started_by_user_id" UUID,
    "started_at" TIMESTAMPTZ,
    "changed_count" INTEGER,
    "error_type" "PrismaJobErrorType",
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ,
    "closed_at" TIMESTAMPTZ,
    "closed_by_user_id" UUID,

    CONSTRAINT "background_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_runtime_config_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "config_key" VARCHAR(100) NOT NULL,
    "previous_json" JSONB,
    "new_json" JSONB NOT NULL,
    "changed_by_id" UUID,
    "changed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_runtime_config_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_opt_outs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "category" "PrismaOptionalEmailCategory" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_opt_outs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

-- CreateIndex
CREATE INDEX "users_is_root_admin_status_idx" ON "users"("is_root_admin", "status");

-- CreateIndex
CREATE INDEX "users_email_trgm_idx" ON "users" USING GIN ("email" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "users_username_trgm_idx" ON "users" USING GIN ("username" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "users_first_name_trgm_idx" ON "users" USING GIN ("first_name" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "users_last_name_trgm_idx" ON "users" USING GIN ("last_name" gin_trgm_ops);

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_session_id_idx" ON "refresh_tokens"("session_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_expires_at_idx" ON "refresh_tokens"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "password_reset_tokens_token_hash_key" ON "password_reset_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "password_reset_tokens_user_id_created_at_idx" ON "password_reset_tokens"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "email_change_undo_tokens_token_hash_key" ON "email_change_undo_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "email_change_undo_tokens_user_id_created_at_idx" ON "email_change_undo_tokens"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "leagues_league_code_key" ON "leagues"("league_code");

-- CreateIndex
CREATE INDEX "leagues_plan_renews_at_idx" ON "leagues"("plan_renews_at");

-- CreateIndex
CREATE INDEX "leagues_platform_points_profile_id_idx" ON "leagues"("platform_points_profile_id");

-- CreateIndex
CREATE INDEX "leagues_platform_championship_profile_id_idx" ON "leagues"("platform_championship_profile_id");

-- CreateIndex
CREATE INDEX "leagues_name_trgm_idx" ON "leagues" USING GIN ("name" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "league_payments_league_id_paid_at_idx" ON "league_payments"("league_id", "paid_at" DESC);

-- CreateIndex
CREATE INDEX "league_payments_payer_id_paid_at_idx" ON "league_payments"("payer_id", "paid_at" DESC);

-- CreateIndex
CREATE INDEX "league_payments_contest_id_idx" ON "league_payments"("contest_id");

-- CreateIndex
CREATE UNIQUE INDEX "league_payments_id_kind_key" ON "league_payments"("id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "league_payment_grants_league_payment_id_kind_key" ON "league_payment_grants"("league_payment_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "contest_expansions_payment_id_key" ON "contest_expansions"("payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_expansions_contest_id_entries_per_contest_key" ON "contest_expansions"("contest_id", "entries_per_contest");

-- CreateIndex
CREATE INDEX "league_plan_changes_league_id_changed_at_idx" ON "league_plan_changes"("league_id", "changed_at" DESC);

-- CreateIndex
CREATE INDEX "league_plan_changes_changed_by_id_idx" ON "league_plan_changes"("changed_by_id");

-- CreateIndex
CREATE INDEX "league_plan_renewal_changes_league_id_changed_at_idx" ON "league_plan_renewal_changes"("league_id", "changed_at" DESC);

-- CreateIndex
CREATE INDEX "league_plan_renewal_changes_changed_by_id_idx" ON "league_plan_renewal_changes"("changed_by_id");

-- CreateIndex
CREATE INDEX "league_memberships_league_id_status_idx" ON "league_memberships"("league_id", "status");

-- CreateIndex
CREATE INDEX "league_memberships_user_id_status_idx" ON "league_memberships"("user_id", "status");

-- CreateIndex
CREATE INDEX "league_memberships_status_joined_at_idx" ON "league_memberships"("status", "joined_at");

-- CreateIndex
CREATE UNIQUE INDEX "league_memberships_league_id_user_id_key" ON "league_memberships"("league_id", "user_id");

-- CreateIndex
CREATE INDEX "squads_league_id_status_idx" ON "squads"("league_id", "status");

-- CreateIndex
CREATE INDEX "squads_created_by_idx" ON "squads"("created_by");

-- CreateIndex
CREATE UNIQUE INDEX "squads_league_id_name_key" ON "squads"("league_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "squads_id_league_id_key" ON "squads"("id", "league_id");

-- CreateIndex
CREATE INDEX "squad_memberships_squad_id_status_idx" ON "squad_memberships"("squad_id", "status");

-- CreateIndex
CREATE INDEX "squad_memberships_user_id_idx" ON "squad_memberships"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "squad_memberships_squad_id_user_id_key" ON "squad_memberships"("squad_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "squad_memberships_league_id_user_id_key" ON "squad_memberships"("league_id", "user_id");

-- CreateIndex
CREATE INDEX "league_favorite_sport_leagues_sport_league_id_idx" ON "league_favorite_sport_leagues"("sport_league_id");

-- CreateIndex
CREATE UNIQUE INDEX "league_favorite_sport_leagues_league_id_sport_league_id_key" ON "league_favorite_sport_leagues"("league_id", "sport_league_id");

-- CreateIndex
CREATE UNIQUE INDEX "league_invitations_invite_code_key" ON "league_invitations"("invite_code");

-- CreateIndex
CREATE INDEX "league_invitations_league_id_status_idx" ON "league_invitations"("league_id", "status");

-- CreateIndex
CREATE INDEX "league_invitations_invited_by_idx" ON "league_invitations"("invited_by");

-- CreateIndex
CREATE INDEX "league_invitations_accepted_by_idx" ON "league_invitations"("accepted_by");

-- CreateIndex
CREATE INDEX "email_messages_status_next_attempt_at_idx" ON "email_messages"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "email_messages_invitation_id_created_at_idx" ON "email_messages"("invitation_id", "created_at");

-- CreateIndex
CREATE INDEX "email_messages_created_at_idx" ON "email_messages"("created_at");

-- CreateIndex
CREATE INDEX "email_messages_provider_message_id_idx" ON "email_messages"("provider_message_id");

-- CreateIndex
CREATE INDEX "email_messages_contest_id_template_key_idx" ON "email_messages"("contest_id", "template_key");

-- CreateIndex
CREATE INDEX "email_messages_entry_id_idx" ON "email_messages"("entry_id");

-- CreateIndex
CREATE INDEX "email_messages_league_id_idx" ON "email_messages"("league_id");

-- CreateIndex
CREATE INDEX "email_messages_recipient_user_id_idx" ON "email_messages"("recipient_user_id");

-- CreateIndex
CREATE INDEX "email_messages_template_key_sent_at_idx" ON "email_messages"("template_key", "sent_at");

-- CreateIndex
CREATE INDEX "email_messages_admin_copy_of_email_message_id_idx" ON "email_messages"("admin_copy_of_email_message_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_messages_id_subject_kind_template_key_recipient_key_key" ON "email_messages"("id", "subject_kind", "template_key", "recipient_key");

-- CreateIndex
CREATE INDEX "email_subject_league_invitation_codes_league_invitation_id_idx" ON "email_subject_league_invitation_codes"("league_invitation_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_league_invitation_codes_template_key_recipien_key" ON "email_subject_league_invitation_codes"("template_key", "recipient_key", "league_invitation_id", "invite_code");

-- CreateIndex
CREATE INDEX "email_subject_league_invitations_league_invitation_id_idx" ON "email_subject_league_invitations"("league_invitation_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_league_invitations_template_key_recipient_key_key" ON "email_subject_league_invitations"("template_key", "recipient_key", "league_invitation_id");

-- CreateIndex
CREATE INDEX "email_subject_owner_invitation_codes_squad_owner_invitation_idx" ON "email_subject_owner_invitation_codes"("squad_owner_invitation_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_owner_invitation_codes_template_key_recipient_key" ON "email_subject_owner_invitation_codes"("template_key", "recipient_key", "squad_owner_invitation_id", "invite_code");

-- CreateIndex
CREATE INDEX "email_subject_owner_invitations_squad_owner_invitation_id_idx" ON "email_subject_owner_invitations"("squad_owner_invitation_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_owner_invitations_template_key_recipient_key__key" ON "email_subject_owner_invitations"("template_key", "recipient_key", "squad_owner_invitation_id");

-- CreateIndex
CREATE INDEX "email_subject_password_reset_tokens_password_reset_token_id_idx" ON "email_subject_password_reset_tokens"("password_reset_token_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_password_reset_tokens_template_key_recipient__key" ON "email_subject_password_reset_tokens"("template_key", "recipient_key", "password_reset_token_id");

-- CreateIndex
CREATE INDEX "email_subject_email_change_undo_tokens_email_change_undo_to_idx" ON "email_subject_email_change_undo_tokens"("email_change_undo_token_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_email_change_undo_tokens_template_key_recipie_key" ON "email_subject_email_change_undo_tokens"("template_key", "recipient_key", "email_change_undo_token_id");

-- CreateIndex
CREATE INDEX "email_subject_league_years_league_id_idx" ON "email_subject_league_years"("league_id");

-- CreateIndex
CREATE INDEX "email_subject_league_years_championship_year_idx" ON "email_subject_league_years"("championship_year");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_league_years_template_key_recipient_key_leagu_key" ON "email_subject_league_years"("template_key", "recipient_key", "league_id", "championship_year");

-- CreateIndex
CREATE INDEX "email_subject_contests_contest_id_idx" ON "email_subject_contests"("contest_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contests_template_key_recipient_key_contest_i_key" ON "email_subject_contests"("template_key", "recipient_key", "contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_events_contest_id_idx" ON "email_subject_contest_events"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_events_sport_event_id_idx" ON "email_subject_contest_events"("sport_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_events_template_key_recipient_key_con_key" ON "email_subject_contest_events"("template_key", "recipient_key", "contest_id", "sport_event_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_entries_limits_contest_id_idx" ON "email_subject_contest_entries_limits"("contest_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_entries_limits_template_key_recipient_key" ON "email_subject_contest_entries_limits"("template_key", "recipient_key", "contest_id", "entries_per_contest");

-- CreateIndex
CREATE INDEX "email_subject_contest_resettles_contest_id_idx" ON "email_subject_contest_resettles"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_resettles_season_slot_id_idx" ON "email_subject_contest_resettles"("season_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_resettles_template_key_recipient_key__key" ON "email_subject_contest_resettles"("template_key", "recipient_key", "contest_id", "season_slot_id", "day");

-- CreateIndex
CREATE INDEX "email_subject_slot_resettles_season_slot_id_idx" ON "email_subject_slot_resettles"("season_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_slot_resettles_template_key_recipient_key_sea_key" ON "email_subject_slot_resettles"("template_key", "recipient_key", "season_slot_id", "requested_at");

-- CreateIndex
CREATE INDEX "email_subject_entries_entry_id_idx" ON "email_subject_entries"("entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_entries_template_key_recipient_key_entry_id_key" ON "email_subject_entries"("template_key", "recipient_key", "entry_id");

-- CreateIndex
CREATE INDEX "email_subject_entry_submissions_entry_id_idx" ON "email_subject_entry_submissions"("entry_id");

-- CreateIndex
CREATE INDEX "email_subject_entry_submissions_sport_event_id_idx" ON "email_subject_entry_submissions"("sport_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_entry_submissions_template_key_recipient_key__key" ON "email_subject_entry_submissions"("template_key", "recipient_key", "entry_id", "sport_event_id", "submitted_at");

-- CreateIndex
CREATE INDEX "email_subject_contest_rounds_contest_id_idx" ON "email_subject_contest_rounds"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_rounds_sport_event_round_id_idx" ON "email_subject_contest_rounds"("sport_event_round_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_rounds_template_key_recipient_key_con_key" ON "email_subject_contest_rounds"("template_key", "recipient_key", "contest_id", "sport_event_round_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_event_reschedules_contest_id_idx" ON "email_subject_contest_event_reschedules"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_event_reschedules_sport_event_id_crea_idx" ON "email_subject_contest_event_reschedules"("sport_event_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_event_reschedules_template_key_recipi_key" ON "email_subject_contest_event_reschedules"("template_key", "recipient_key", "contest_id", "sport_event_id", "background_job_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_lock_moves_contest_id_idx" ON "email_subject_contest_lock_moves"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_lock_moves_sport_event_id_idx" ON "email_subject_contest_lock_moves"("sport_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_lock_moves_template_key_recipient_key_key" ON "email_subject_contest_lock_moves"("template_key", "recipient_key", "contest_id", "sport_event_id", "background_job_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_event_starts_contest_id_idx" ON "email_subject_contest_event_starts"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_event_starts_sport_event_id_idx" ON "email_subject_contest_event_starts"("sport_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_event_starts_template_key_recipient_k_key" ON "email_subject_contest_event_starts"("template_key", "recipient_key", "contest_id", "sport_event_id", "starts_at");

-- CreateIndex
CREATE INDEX "email_subject_contest_tiebreaker_games_contest_id_idx" ON "email_subject_contest_tiebreaker_games"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_tiebreaker_games_season_slot_id_idx" ON "email_subject_contest_tiebreaker_games"("season_slot_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_tiebreaker_games_sport_event_round_ma_idx" ON "email_subject_contest_tiebreaker_games"("sport_event_round_match_game_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_tiebreaker_games_template_key_recipie_key" ON "email_subject_contest_tiebreaker_games"("template_key", "recipient_key", "contest_id", "season_slot_id", "sport_event_round_match_game_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_entry_reminder_sends_send_idx" ON "email_subject_contest_entry_reminder_sends"("contest_entry_reminder_send_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_entry_reminder_sends_once_key" ON "email_subject_contest_entry_reminder_sends"("template_key", "recipient_key", "contest_entry_reminder_send_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_slot_countdowns_contest_id_idx" ON "email_subject_contest_slot_countdowns"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_slot_countdowns_contest_season_slot_i_idx" ON "email_subject_contest_slot_countdowns"("contest_season_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_slot_countdowns_template_key_recipien_key" ON "email_subject_contest_slot_countdowns"("template_key", "recipient_key", "contest_id", "contest_season_slot_id", "hours_before");

-- CreateIndex
CREATE INDEX "email_subject_contest_event_countdowns_contest_id_idx" ON "email_subject_contest_event_countdowns"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_event_countdowns_sport_event_id_idx" ON "email_subject_contest_event_countdowns"("sport_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_event_countdowns_template_key_recipie_key" ON "email_subject_contest_event_countdowns"("template_key", "recipient_key", "contest_id", "sport_event_id", "hours_before");

-- CreateIndex
CREATE INDEX "email_subject_contest_slots_contest_id_idx" ON "email_subject_contest_slots"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_slots_contest_season_slot_id_idx" ON "email_subject_contest_slots"("contest_season_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_slots_template_key_recipient_key_cont_key" ON "email_subject_contest_slots"("template_key", "recipient_key", "contest_id", "contest_season_slot_id");

-- CreateIndex
CREATE INDEX "email_subject_league_slot_sets_league_id_idx" ON "email_subject_league_slot_sets"("league_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_league_slot_sets_template_key_recipient_key_l_key" ON "email_subject_league_slot_sets"("template_key", "recipient_key", "league_id", "season_slot_ids");

-- CreateIndex
CREATE INDEX "email_subject_league_days_league_id_idx" ON "email_subject_league_days"("league_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_league_days_template_key_recipient_key_league_key" ON "email_subject_league_days"("template_key", "recipient_key", "league_id", "day");

-- CreateIndex
CREATE INDEX "email_subject_league_memberships_league_membership_id_idx" ON "email_subject_league_memberships"("league_membership_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_league_memberships_template_key_recipient_key_key" ON "email_subject_league_memberships"("template_key", "recipient_key", "league_membership_id", "joined_at");

-- CreateIndex
CREATE INDEX "email_subject_league_plan_renewals_league_id_idx" ON "email_subject_league_plan_renewals"("league_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_league_plan_renewals_template_key_recipient_k_key" ON "email_subject_league_plan_renewals"("template_key", "recipient_key", "league_id", "renews_at", "reminder_days");

-- CreateIndex
CREATE INDEX "email_subject_event_countdowns_sport_event_id_idx" ON "email_subject_event_countdowns"("sport_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_event_countdowns_template_key_recipient_key_s_key" ON "email_subject_event_countdowns"("template_key", "recipient_key", "sport_event_id", "starts_at", "days_left");

-- CreateIndex
CREATE UNIQUE INDEX "email_suppressions_email_key" ON "email_suppressions"("email");

-- CreateIndex
CREATE INDEX "email_suppressions_email_message_id_idx" ON "email_suppressions"("email_message_id");

-- CreateIndex
CREATE UNIQUE INDEX "squad_owner_invitations_invite_code_key" ON "squad_owner_invitations"("invite_code");

-- CreateIndex
CREATE INDEX "squad_owner_invitations_league_id_status_idx" ON "squad_owner_invitations"("league_id", "status");

-- CreateIndex
CREATE INDEX "squad_owner_invitations_squad_id_status_idx" ON "squad_owner_invitations"("squad_id", "status");

-- CreateIndex
CREATE INDEX "squad_owner_invitations_invited_by_idx" ON "squad_owner_invitations"("invited_by");

-- CreateIndex
CREATE INDEX "squad_owner_invitations_accepted_by_idx" ON "squad_owner_invitations"("accepted_by");

-- CreateIndex
CREATE INDEX "squad_owner_invitations_replacement_for_user_id_idx" ON "squad_owner_invitations"("replacement_for_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "sports_sport_key" ON "sports"("sport");

-- CreateIndex
CREATE UNIQUE INDEX "sports_url_segment_key" ON "sports"("url_segment");

-- CreateIndex
CREATE UNIQUE INDEX "sports_display_order_key" ON "sports"("display_order");

-- CreateIndex
CREATE UNIQUE INDEX "sport_leagues_url_segment_key" ON "sport_leagues"("url_segment");

-- CreateIndex
CREATE INDEX "sport_leagues_platform_tier_profile_id_idx" ON "sport_leagues"("platform_tier_profile_id");

-- CreateIndex
CREATE INDEX "sport_leagues_platform_pricing_profile_id_idx" ON "sport_leagues"("platform_pricing_profile_id");

-- CreateIndex
CREATE INDEX "sport_leagues_platform_scoring_profile_id_idx" ON "sport_leagues"("platform_scoring_profile_id");

-- CreateIndex
CREATE INDEX "sport_leagues_platform_rating_profile_id_idx" ON "sport_leagues"("platform_rating_profile_id");

-- CreateIndex
CREATE INDEX "sport_leagues_platform_lock_profile_id_idx" ON "sport_leagues"("platform_lock_profile_id");

-- CreateIndex
CREATE INDEX "sport_leagues_player_platform_tier_profile_id_idx" ON "sport_leagues"("player_platform_tier_profile_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_leagues_sport_id_name_key" ON "sport_leagues"("sport_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "sport_leagues_id_current_season_id_key" ON "sport_leagues"("id", "current_season_id");

-- CreateIndex
CREATE UNIQUE INDEX "platform_tier_profiles_code_key" ON "platform_tier_profiles"("code");

-- CreateIndex
CREATE UNIQUE INDEX "platform_tier_profiles_name_key" ON "platform_tier_profiles"("name");

-- CreateIndex
CREATE UNIQUE INDEX "platform_tier_profile_sources_order_key" ON "platform_tier_profile_sources"("platform_tier_profile_id", "order_index");

-- CreateIndex
CREATE UNIQUE INDEX "platform_tier_profile_sources_basis_key" ON "platform_tier_profile_sources"("platform_tier_profile_id", "basis");

-- CreateIndex
CREATE UNIQUE INDEX "platform_tier_profile_ranges_platform_tier_profile_id_tier__key" ON "platform_tier_profile_ranges"("platform_tier_profile_id", "tier_number");

-- CreateIndex
CREATE UNIQUE INDEX "platform_pricing_profiles_code_key" ON "platform_pricing_profiles"("code");

-- CreateIndex
CREATE UNIQUE INDEX "platform_pricing_profiles_name_key" ON "platform_pricing_profiles"("name");

-- CreateIndex
CREATE UNIQUE INDEX "platform_points_profiles_code_key" ON "platform_points_profiles"("code");

-- CreateIndex
CREATE INDEX "platform_points_profiles_owner_league_id_idx" ON "platform_points_profiles"("owner_league_id");

-- CreateIndex
CREATE UNIQUE INDEX "platform_points_profile_places_platform_points_profile_id_p_key" ON "platform_points_profile_places"("platform_points_profile_id", "place");

-- CreateIndex
CREATE UNIQUE INDEX "platform_championship_profiles_code_key" ON "platform_championship_profiles"("code");

-- CreateIndex
CREATE UNIQUE INDEX "platform_lock_profiles_code_key" ON "platform_lock_profiles"("code");

-- CreateIndex
CREATE UNIQUE INDEX "platform_rating_profiles_code_key" ON "platform_rating_profiles"("code");

-- CreateIndex
CREATE UNIQUE INDEX "platform_scoring_profiles_code_key" ON "platform_scoring_profiles"("code");

-- CreateIndex
CREATE UNIQUE INDEX "platform_scoring_profile_weights_stat_key" ON "platform_scoring_profile_weights"("platform_scoring_profile_id", "stat");

-- CreateIndex
CREATE UNIQUE INDEX "platform_scoring_profile_weights_order_key" ON "platform_scoring_profile_weights"("platform_scoring_profile_id", "order_index");

-- CreateIndex
CREATE UNIQUE INDEX "platform_pricing_profile_sources_order_key" ON "platform_pricing_profile_sources"("platform_pricing_profile_id", "order_index");

-- CreateIndex
CREATE UNIQUE INDEX "platform_pricing_profile_sources_basis_key" ON "platform_pricing_profile_sources"("platform_pricing_profile_id", "basis");

-- CreateIndex
CREATE INDEX "sport_league_participants_sport_league_id_status_idx" ON "sport_league_participants"("sport_league_id", "status");

-- CreateIndex
CREATE INDEX "sport_league_participants_sport_league_id_name_idx" ON "sport_league_participants"("sport_league_id", "name");

-- CreateIndex
CREATE INDEX "sport_league_participants_sport_league_id_ranking_idx" ON "sport_league_participants"("sport_league_id", "ranking");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_participants_sport_league_id_id_key" ON "sport_league_participants"("sport_league_id", "id");

-- CreateIndex
CREATE INDEX "sport_league_season_team_roster_players_player_idx" ON "sport_league_season_team_roster_players"("sport_league_id", "participant_id");

-- CreateIndex
CREATE INDEX "sport_league_season_team_roster_players_season_team_idx" ON "sport_league_season_team_roster_players"("sport_league_season_id", "season_team_id");

-- CreateIndex
CREATE INDEX "sport_league_season_team_roster_players_season_idx" ON "sport_league_season_team_roster_players"("sport_league_id", "sport_league_season_id");

-- CreateIndex
CREATE INDEX "sport_league_season_team_roster_players_position_idx" ON "sport_league_season_team_roster_players"("sport_league_id", "sport_league_position_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_team_roster_players_season_player_key" ON "sport_league_season_team_roster_players"("sport_league_season_id", "participant_id");

-- CreateIndex
CREATE INDEX "sport_league_season_teams_team_idx" ON "sport_league_season_teams"("sport_league_id", "participant_id");

-- CreateIndex
CREATE INDEX "sport_league_season_teams_division_idx" ON "sport_league_season_teams"("sport_league_id", "conference_id", "division_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_teams_season_team_key" ON "sport_league_season_teams"("sport_league_season_id", "participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_teams_season_id_key" ON "sport_league_season_teams"("sport_league_season_id", "id");

-- CreateIndex
CREATE INDEX "sport_league_participant_provider_mappings_sport_league_id__idx" ON "sport_league_participant_provider_mappings"("sport_league_id", "provider_id");

-- CreateIndex
CREATE INDEX "sport_league_participant_provider_mappings_participant_id_idx" ON "sport_league_participant_provider_mappings"("participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_participant_provider_mappings_provider_id_exte_key" ON "sport_league_participant_provider_mappings"("provider_id", "external_id", "sport_league_id", "participant_type");

-- CreateIndex
CREATE INDEX "contests_league_id_sport_league_season_id_idx" ON "contests"("league_id", "sport_league_season_id");

-- CreateIndex
CREATE INDEX "contests_sport_league_season_id_idx" ON "contests"("sport_league_season_id");

-- CreateIndex
CREATE INDEX "contests_status_idx" ON "contests"("status");

-- CreateIndex
CREATE INDEX "contests_championship_year_status_idx" ON "contests"("championship_year", "status");

-- CreateIndex
CREATE INDEX "contests_next_reminder_at_idx" ON "contests"("next_reminder_at");

-- CreateIndex
CREATE INDEX "contests_platform_scoring_profile_id_idx" ON "contests"("platform_scoring_profile_id");

-- CreateIndex
CREATE UNIQUE INDEX "contests_id_sport_league_season_id_key" ON "contests"("id", "sport_league_season_id");

-- CreateIndex
CREATE UNIQUE INDEX "contests_id_league_id_championship_year_key" ON "contests"("id", "league_id", "championship_year");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_cup_definitions_sport_league_id_key_key" ON "sport_league_cup_definitions"("sport_league_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_cup_definitions_sport_league_id_id_key" ON "sport_league_cup_definitions"("sport_league_id", "id");

-- CreateIndex
CREATE INDEX "sport_league_cup_definition_slots_sport_league_id_cup_defin_idx" ON "sport_league_cup_definition_slots"("sport_league_id", "cup_definition_id");

-- CreateIndex
CREATE INDEX "sport_league_cup_definition_slots_sport_league_id_sport_lea_idx" ON "sport_league_cup_definition_slots"("sport_league_id", "sport_league_competition_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_cup_definition_slots_cup_definition_id_sport_l_key" ON "sport_league_cup_definition_slots"("cup_definition_id", "sport_league_competition_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_cup_definition_contest_types_cup_definition_id_key" ON "sport_league_cup_definition_contest_types"("cup_definition_id", "contest_type");

-- CreateIndex
CREATE INDEX "cups_sport_league_id_cup_definition_id_idx" ON "cups"("sport_league_id", "cup_definition_id");

-- CreateIndex
CREATE INDEX "cups_sport_league_season_id_status_idx" ON "cups"("sport_league_season_id", "status");

-- CreateIndex
CREATE INDEX "cups_crowned_points_profile_id_idx" ON "cups"("crowned_points_profile_id");

-- CreateIndex
CREATE UNIQUE INDEX "cups_league_id_sport_league_season_id_cup_definition_id_key" ON "cups"("league_id", "sport_league_season_id", "cup_definition_id");

-- CreateIndex
CREATE UNIQUE INDEX "cups_sport_league_id_id_key" ON "cups"("sport_league_id", "id");

-- CreateIndex
CREATE INDEX "cup_standings_squad_id_idx" ON "cup_standings"("squad_id");

-- CreateIndex
CREATE UNIQUE INDEX "cup_standings_cup_id_squad_id_key" ON "cup_standings"("cup_id", "squad_id");

-- CreateIndex
CREATE UNIQUE INDEX "cup_standings_id_cup_id_key" ON "cup_standings"("id", "cup_id");

-- CreateIndex
CREATE INDEX "cup_contests_contest_id_idx" ON "cup_contests"("contest_id");

-- CreateIndex
CREATE UNIQUE INDEX "cup_contests_cup_id_contest_id_key" ON "cup_contests"("cup_id", "contest_id");

-- CreateIndex
CREATE UNIQUE INDEX "cup_contests_id_cup_id_key" ON "cup_contests"("id", "cup_id");

-- CreateIndex
CREATE INDEX "cup_standing_contests_cup_contest_id_cup_id_idx" ON "cup_standing_contests"("cup_contest_id", "cup_id");

-- CreateIndex
CREATE UNIQUE INDEX "cup_standing_contests_cup_standing_id_cup_contest_id_key" ON "cup_standing_contests"("cup_standing_id", "cup_contest_id");

-- CreateIndex
CREATE INDEX "contest_squad_finishes_league_id_championship_year_idx" ON "contest_squad_finishes"("league_id", "championship_year");

-- CreateIndex
CREATE INDEX "contest_squad_finishes_squad_id_league_id_idx" ON "contest_squad_finishes"("squad_id", "league_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_squad_finishes_contest_id_squad_id_key" ON "contest_squad_finishes"("contest_id", "squad_id");

-- CreateIndex
CREATE INDEX "league_championship_years_championship_year_idx" ON "league_championship_years"("championship_year");

-- CreateIndex
CREATE INDEX "league_championship_years_platform_points_profile_id_idx" ON "league_championship_years"("platform_points_profile_id");

-- CreateIndex
CREATE INDEX "league_championship_years_platform_championship_profile_id_idx" ON "league_championship_years"("platform_championship_profile_id");

-- CreateIndex
CREATE UNIQUE INDEX "league_championship_years_league_id_championship_year_key" ON "league_championship_years"("league_id", "championship_year");

-- CreateIndex
CREATE INDEX "league_championship_year_standings_squad_id_idx" ON "league_championship_year_standings"("squad_id");

-- CreateIndex
CREATE UNIQUE INDEX "league_championship_year_standings_league_championship_year_key" ON "league_championship_year_standings"("league_championship_year_id", "squad_id");

-- CreateIndex
CREATE UNIQUE INDEX "league_championship_year_contests_contest_id_key" ON "league_championship_year_contests"("contest_id");

-- CreateIndex
CREATE INDEX "league_championship_year_contests_league_championship_year__idx" ON "league_championship_year_contests"("league_championship_year_id", "settled_at");

-- CreateIndex
CREATE INDEX "league_championship_year_contests_trophy_template_id_idx" ON "league_championship_year_contests"("trophy_template_id");

-- CreateIndex
CREATE INDEX "league_championship_year_contests_sport_league_id_sport_lea_idx" ON "league_championship_year_contests"("sport_league_id", "sport_league_season_id");

-- CreateIndex
CREATE INDEX "league_championship_year_contests_sport_league_id_previous__idx" ON "league_championship_year_contests"("sport_league_id", "previous_season_id");

-- CreateIndex
CREATE INDEX "league_championship_year_contest_trophy_slots_sport_league__idx" ON "league_championship_year_contest_trophy_slots"("sport_league_competition_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "league_championship_year_contest_trophy_slots_league_champi_key" ON "league_championship_year_contest_trophy_slots"("league_championship_year_contest_id", "sport_league_competition_slot_id");

-- CreateIndex
CREATE INDEX "league_championship_year_contest_finishes_squad_id_idx" ON "league_championship_year_contest_finishes"("squad_id");

-- CreateIndex
CREATE UNIQUE INDEX "league_championship_year_contest_finishes_league_championsh_key" ON "league_championship_year_contest_finishes"("league_championship_year_contest_id", "squad_id");

-- CreateIndex
CREATE INDEX "contest_season_slots_sport_league_season_id_sport_league_se_idx" ON "contest_season_slots"("sport_league_season_id", "sport_league_season_competition_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_season_slots_contest_id_sport_league_season_competi_key" ON "contest_season_slots"("contest_id", "sport_league_season_competition_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_season_slots_contest_id_id_key" ON "contest_season_slots"("contest_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_configurations_contest_id_key" ON "contest_configurations"("contest_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_configurations_scoring_configuration_id_key" ON "contest_configurations"("scoring_configuration_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_configurations_rules_configuration_id_key" ON "contest_configurations"("rules_configuration_id");

-- CreateIndex
CREATE INDEX "contest_configurations_template_id_idx" ON "contest_configurations"("template_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_configurations_scoring_configuration_id_configurati_key" ON "contest_configurations"("scoring_configuration_id", "configuration_kind");

-- CreateIndex
CREATE UNIQUE INDEX "contest_configurations_rules_configuration_id_configuration_key" ON "contest_configurations"("rules_configuration_id", "configuration_kind");

-- CreateIndex
CREATE UNIQUE INDEX "contest_config_templates_scoring_configuration_id_key" ON "contest_config_templates"("scoring_configuration_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_config_templates_rules_configuration_id_key" ON "contest_config_templates"("rules_configuration_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_config_templates_sport_league_id_contest_type_templ_key" ON "contest_config_templates"("sport_league_id", "contest_type", "template_key");

-- CreateIndex
CREATE UNIQUE INDEX "contest_config_templates_sport_league_id_id_key" ON "contest_config_templates"("sport_league_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_config_templates_scoring_configuration_id_configura_key" ON "contest_config_templates"("scoring_configuration_id", "configuration_kind");

-- CreateIndex
CREATE UNIQUE INDEX "contest_config_templates_rules_configuration_id_configurati_key" ON "contest_config_templates"("rules_configuration_id", "configuration_kind", "contest_type");

-- CreateIndex
CREATE INDEX "contest_config_template_slots_sport_league_id_sport_league__idx" ON "contest_config_template_slots"("sport_league_id", "sport_league_competition_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_config_template_slots_template_id_sport_league_comp_key" ON "contest_config_template_slots"("template_id", "sport_league_competition_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "event_pages_url_segment_key" ON "event_pages"("url_segment");

-- CreateIndex
CREATE INDEX "event_pages_redirect_to_page_id_idx" ON "event_pages"("redirect_to_page_id");

-- CreateIndex
CREATE INDEX "event_pages_sport_league_id_sport_league_competition_slot_i_idx" ON "event_pages"("sport_league_id", "sport_league_competition_slot_id");

-- CreateIndex
CREATE INDEX "event_page_offers_template_id_idx" ON "event_page_offers"("template_id");

-- CreateIndex
CREATE UNIQUE INDEX "event_page_offers_event_page_id_sort_order_key" ON "event_page_offers"("event_page_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "contest_rules_configurations_id_contest_type_key" ON "contest_rules_configurations"("id", "contest_type");

-- CreateIndex
CREATE UNIQUE INDEX "contest_rules_configurations_id_kind_key" ON "contest_rules_configurations"("id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "contest_rules_configurations_id_kind_contest_type_key" ON "contest_rules_configurations"("id", "kind", "contest_type");

-- CreateIndex
CREATE UNIQUE INDEX "contest_rules_tier_picks_configuration_id_contest_type_key" ON "contest_rules_tier_picks"("configuration_id", "contest_type");

-- CreateIndex
CREATE UNIQUE INDEX "contest_rules_budget_picks_configuration_id_contest_type_key" ON "contest_rules_budget_picks"("configuration_id", "contest_type");

-- CreateIndex
CREATE UNIQUE INDEX "contest_rules_random_draws_configuration_id_contest_type_key" ON "contest_rules_random_draws"("configuration_id", "contest_type");

-- CreateIndex
CREATE UNIQUE INDEX "contest_rules_pick_ems_configuration_id_contest_type_key" ON "contest_rules_pick_ems"("configuration_id", "contest_type");

-- CreateIndex
CREATE UNIQUE INDEX "contest_rules_survivors_configuration_id_contest_type_key" ON "contest_rules_survivors"("configuration_id", "contest_type");

-- CreateIndex
CREATE UNIQUE INDEX "contest_rules_squares_configuration_id_contest_type_key" ON "contest_rules_squares"("configuration_id", "contest_type");

-- CreateIndex
CREATE UNIQUE INDEX "contest_scoring_configurations_id_definition_key" ON "contest_scoring_configurations"("id", "scoring_definition");

-- CreateIndex
CREATE UNIQUE INDEX "contest_scoring_configurations_id_kind_key" ON "contest_scoring_configurations"("id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "contest_scoring_strokes_to_par_configuration_id_scoring_def_key" ON "contest_scoring_strokes_to_par"("configuration_id", "scoring_definition");

-- CreateIndex
CREATE UNIQUE INDEX "contest_scoring_finish_points_configuration_id_scoring_defi_key" ON "contest_scoring_finish_points"("configuration_id", "scoring_definition");

-- CreateIndex
CREATE UNIQUE INDEX "contest_scoring_game_points_configuration_id_scoring_defini_key" ON "contest_scoring_game_points"("configuration_id", "scoring_definition");

-- CreateIndex
CREATE INDEX "contest_entries_squad_id_idx" ON "contest_entries"("squad_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entries_contest_id_squad_id_entry_number_key" ON "contest_entries"("contest_id", "squad_id", "entry_number");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entries_contest_id_squad_id_name_key" ON "contest_entries"("contest_id", "squad_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entries_id_contest_id_key" ON "contest_entries"("id", "contest_id");

-- CreateIndex
CREATE INDEX "contest_entry_slots_contest_season_slot_id_idx" ON "contest_entry_slots"("contest_season_slot_id");

-- CreateIndex
CREATE INDEX "contest_entry_slots_contest_id_contest_season_slot_id_idx" ON "contest_entry_slots"("contest_id", "contest_season_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entry_slots_contest_entry_id_contest_season_slot_id_key" ON "contest_entry_slots"("contest_entry_id", "contest_season_slot_id");

-- CreateIndex
CREATE INDEX "contest_entry_round_match_predictions_sport_event_round_mat_idx" ON "contest_entry_round_match_predictions"("sport_event_round_match_id", "sport_event_round_match_side_id");

-- CreateIndex
CREATE INDEX "contest_entry_round_match_predictions_sport_event_participa_idx" ON "contest_entry_round_match_predictions"("sport_event_participant_id");

-- CreateIndex
CREATE INDEX "contest_entry_round_match_predictions_settled_sport_event_p_idx" ON "contest_entry_round_match_predictions"("settled_sport_event_participant_id");

-- CreateIndex
CREATE INDEX "contest_entry_round_match_predictions_fed_season_seat_id_idx" ON "contest_entry_round_match_predictions"("fed_season_seat_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entry_round_match_predictions_contest_entry_id_spor_key" ON "contest_entry_round_match_predictions"("contest_entry_id", "sport_event_round_match_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entry_standings_contest_entry_id_key" ON "contest_entry_standings"("contest_entry_id");

-- CreateIndex
CREATE INDEX "contest_entry_standings_contest_id_position_idx" ON "contest_entry_standings"("contest_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entry_standings_id_contest_id_key" ON "contest_entry_standings"("id", "contest_id");

-- CreateIndex
CREATE INDEX "contest_entry_bracket_standings_champion_prediction_id_idx" ON "contest_entry_bracket_standings"("champion_prediction_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entry_bracket_standings_contest_entry_standing_id_c_key" ON "contest_entry_bracket_standings"("contest_entry_standing_id", "contest_id");

-- CreateIndex
CREATE INDEX "contest_entry_survivor_standings_contest_id_out_contest_sea_idx" ON "contest_entry_survivor_standings"("contest_id", "out_contest_season_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entry_survivor_standings_contest_entry_standing_id__key" ON "contest_entry_survivor_standings"("contest_entry_standing_id", "contest_id");

-- CreateIndex
CREATE INDEX "contest_entry_slot_standings_contest_id_contest_season_slot_idx" ON "contest_entry_slot_standings"("contest_id", "contest_season_slot_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entry_slot_standings_contest_entry_id_contest_seaso_key" ON "contest_entry_slot_standings"("contest_entry_id", "contest_season_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_draws_contest_id_key" ON "contest_draws"("contest_id");

-- CreateIndex
CREATE INDEX "contest_draws_drawn_by_user_id_idx" ON "contest_draws"("drawn_by_user_id");

-- CreateIndex
CREATE INDEX "contest_draws_receipts_pending_contest_season_slot_id_idx" ON "contest_draws"("receipts_pending_contest_season_slot_id");

-- CreateIndex
CREATE INDEX "contest_entry_reminder_sends_contest_id_contest_season_slot_idx" ON "contest_entry_reminder_sends"("contest_id", "contest_season_slot_id", "sent_at");

-- CreateIndex
CREATE INDEX "contest_entry_reminder_sends_sent_by_user_id_idx" ON "contest_entry_reminder_sends"("sent_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_squares_games_contest_id_key" ON "contest_squares_games"("contest_id");

-- CreateIndex
CREATE INDEX "contest_squares_games_sport_event_round_match_game_id_idx" ON "contest_squares_games"("sport_event_round_match_game_id");

-- CreateIndex
CREATE INDEX "contest_entry_squares_contest_entry_id_idx" ON "contest_entry_squares"("contest_entry_id");

-- CreateIndex
CREATE INDEX "contest_entry_squares_claimed_by_user_id_idx" ON "contest_entry_squares"("claimed_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entry_squares_contest_id_row_index_column_index_key" ON "contest_entry_squares"("contest_id", "row_index", "column_index");

-- CreateIndex
CREATE UNIQUE INDEX "contest_squares_draws_contest_id_key" ON "contest_squares_draws"("contest_id");

-- CreateIndex
CREATE INDEX "contest_squares_draws_drawn_by_user_id_idx" ON "contest_squares_draws"("drawn_by_user_id");

-- CreateIndex
CREATE INDEX "contest_squares_winners_contest_entry_id_idx" ON "contest_squares_winners"("contest_entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_squares_winners_contest_id_period_number_key" ON "contest_squares_winners"("contest_id", "period_number");

-- CreateIndex
CREATE INDEX "contest_entry_picks_sport_event_participant_id_idx" ON "contest_entry_picks"("sport_event_participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_pick_entry_participant" ON "contest_entry_picks"("entry_id", "sport_event_participant_id");

-- CreateIndex
CREATE INDEX "contest_entry_pick_results_contest_entry_slot_standing_id_idx" ON "contest_entry_pick_results"("contest_entry_slot_standing_id");

-- CreateIndex
CREATE INDEX "contest_entry_season_team_picks_sport_league_season_team_id_idx" ON "contest_entry_season_team_picks"("sport_league_season_team_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entry_season_team_picks_entry_id_sport_league_seaso_key" ON "contest_entry_season_team_picks"("entry_id", "sport_league_season_team_id");

-- CreateIndex
CREATE INDEX "contest_entry_season_team_pick_results_contest_entry_slot_s_idx" ON "contest_entry_season_team_pick_results"("contest_entry_slot_standing_id");

-- CreateIndex
CREATE INDEX "sport_events_sport_league_id_sport_league_season_id_idx" ON "sport_events"("sport_league_id", "sport_league_season_id");

-- CreateIndex
CREATE INDEX "sport_events_sport_league_season_id_idx" ON "sport_events"("sport_league_season_id");

-- CreateIndex
CREATE INDEX "sport_events_start_date_end_date_idx" ON "sport_events"("start_date", "end_date");

-- CreateIndex
CREATE INDEX "sport_events_status_idx" ON "sport_events"("status");

-- CreateIndex
CREATE INDEX "sport_events_name_trgm_idx" ON "sport_events" USING GIN ("name" gin_trgm_ops);

-- CreateIndex
CREATE UNIQUE INDEX "sport_events_id_sport_league_season_id_key" ON "sport_events"("id", "sport_league_season_id");

-- CreateIndex
CREATE INDEX "sport_event_provider_mappings_provider_id_external_id_idx" ON "sport_event_provider_mappings"("provider_id", "external_id");

-- CreateIndex
CREATE INDEX "sport_event_provider_mappings_sport_league_provider_mapping_idx" ON "sport_event_provider_mappings"("sport_league_provider_mapping_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_provider_mappings_sport_event_id_provider_id_key" ON "sport_event_provider_mappings"("sport_event_id", "provider_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_slots_tiebreaker_game_id_key" ON "sport_event_slots"("tiebreaker_game_id");

-- CreateIndex
CREATE INDEX "sport_event_slots_event_idx" ON "sport_event_slots"("sport_event_id", "sport_league_season_id");

-- CreateIndex
CREATE INDEX "sport_event_slots_tiebreaker_game_chosen_by_user_id_idx" ON "sport_event_slots"("tiebreaker_game_chosen_by_user_id");

-- CreateIndex
CREATE INDEX "sport_event_slots_platform_tier_profile_id_idx" ON "sport_event_slots"("platform_tier_profile_id");

-- CreateIndex
CREATE INDEX "sport_event_slots_platform_pricing_profile_id_idx" ON "sport_event_slots"("platform_pricing_profile_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_slots_season_slot_key" ON "sport_event_slots"("sport_league_season_id", "sport_league_season_competition_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_slots_event_id_key" ON "sport_event_slots"("sport_event_id", "id");

-- CreateIndex
CREATE INDEX "sport_event_participants_participant_id_idx" ON "sport_event_participants"("participant_id");

-- CreateIndex
CREATE INDEX "sport_event_participants_team_row_idx" ON "sport_event_participants"("sport_event_id", "team_sport_event_participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_participants_sport_event_id_participant_id_key" ON "sport_event_participants"("sport_event_id", "participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_participants_event_id_key" ON "sport_event_participants"("sport_event_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_rounds_sport_event_id_round_number_key" ON "sport_event_rounds"("sport_event_id", "round_number");

-- CreateIndex
CREATE INDEX "sport_event_round_matches_seed_group_id_idx" ON "sport_event_round_matches"("seed_group_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_matches_sport_event_round_id_match_number_key" ON "sport_event_round_matches"("sport_event_round_id", "match_number");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_matches_event_id_key" ON "sport_event_round_matches"("sport_event_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_matches_advances_to_match_id_advances_to__key" ON "sport_event_round_matches"("advances_to_match_id", "advances_to_side_number");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_matches_loser_advances_to_match_id_loser__key" ON "sport_event_round_matches"("loser_advances_to_match_id", "loser_advances_to_side_number");

-- CreateIndex
CREATE INDEX "sport_event_round_match_sides_sport_event_id_sport_event_pa_idx" ON "sport_event_round_match_sides"("sport_event_id", "sport_event_participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_match_sides_sport_event_round_match_id_si_key" ON "sport_event_round_match_sides"("sport_event_round_match_id", "side_number");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_match_sides_sport_event_round_match_id_sp_key" ON "sport_event_round_match_sides"("sport_event_round_match_id", "sport_event_participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_match_sides_match_id_key" ON "sport_event_round_match_sides"("sport_event_round_match_id", "id");

-- CreateIndex
CREATE INDEX "sport_event_round_match_games_sport_event_id_sport_event_sl_idx" ON "sport_event_round_match_games"("sport_event_id", "sport_event_slot_id");

-- CreateIndex
CREATE INDEX "sport_event_round_match_games_moved_to_game_id_idx" ON "sport_event_round_match_games"("moved_to_game_id");

-- CreateIndex
CREATE INDEX "sport_event_round_match_games_status_scheduled_date_idx" ON "sport_event_round_match_games"("status", "scheduled_date");

-- CreateIndex
CREATE INDEX "sport_event_round_match_games_locks_at_idx" ON "sport_event_round_match_games"("locks_at");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_match_games_sport_event_round_match_id_ga_key" ON "sport_event_round_match_games"("sport_event_round_match_id", "game_number");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_match_games_match_id_key" ON "sport_event_round_match_games"("sport_event_round_match_id", "id");

-- CreateIndex
CREATE INDEX "game_provider_mappings_mapping_idx" ON "sport_event_round_match_game_provider_mappings"("sport_league_id", "sport_league_provider_mapping_id");

-- CreateIndex
CREATE UNIQUE INDEX "game_provider_mappings_game_key" ON "sport_event_round_match_game_provider_mappings"("sport_league_provider_mapping_id", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "game_provider_mappings_game_mapping_key" ON "sport_event_round_match_game_provider_mappings"("sport_event_round_match_game_id", "sport_league_provider_mapping_id");

-- CreateIndex
CREATE INDEX "sport_event_round_match_game_player_stats_player_idx" ON "sport_event_round_match_game_player_stats"("sport_league_id", "participant_id");

-- CreateIndex
CREATE INDEX "sport_event_round_match_game_player_stats_game_idx" ON "sport_event_round_match_game_player_stats"("sport_event_round_match_id", "sport_event_round_match_game_id");

-- CreateIndex
CREATE INDEX "sport_event_round_match_game_player_stats_side_idx" ON "sport_event_round_match_game_player_stats"("sport_event_round_match_id", "sport_event_round_match_side_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_match_game_player_stats_game_player_stat_key" ON "sport_event_round_match_game_player_stats"("sport_event_round_match_game_id", "participant_id", "stat");

-- CreateIndex
CREATE INDEX "sport_event_round_match_game_player_scores_player_idx" ON "sport_event_round_match_game_player_scores"("sport_league_id", "participant_id");

-- CreateIndex
CREATE INDEX "sport_event_round_match_game_player_scores_game_idx" ON "sport_event_round_match_game_player_scores"("sport_event_round_match_id", "sport_event_round_match_game_id");

-- CreateIndex
CREATE INDEX "sport_event_round_match_game_player_scores_profile_idx" ON "sport_event_round_match_game_player_scores"("platform_scoring_profile_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_match_game_player_scores_key" ON "sport_event_round_match_game_player_scores"("sport_event_round_match_game_id", "participant_id", "platform_scoring_profile_id");

-- CreateIndex
CREATE INDEX "sport_event_round_match_game_side_results_sport_event_round_idx" ON "sport_event_round_match_game_side_results"("sport_event_round_match_id", "sport_event_round_match_side_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_match_game_side_results_sport_event_round_key" ON "sport_event_round_match_game_side_results"("sport_event_round_match_game_id", "sport_event_round_match_side_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_match_game_side_result_period_scores_key" ON "sport_event_round_match_game_side_result_period_scores"("sport_event_round_match_game_side_result_id", "kind", "period_number");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_participant_standings_sport_event_participant_i_key" ON "sport_event_participant_standings"("sport_event_participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_slot_tiers_sport_event_slot_id_set_kind_tier_ke_key" ON "sport_event_slot_tiers"("sport_event_slot_id", "set_kind", "tier_key");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_slot_tiers_sport_event_slot_id_set_kind_tier_nu_key" ON "sport_event_slot_tiers"("sport_event_slot_id", "set_kind", "tier_number");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_slot_tiers_slot_id_key" ON "sport_event_slot_tiers"("sport_event_slot_id", "set_kind", "id");

-- CreateIndex
CREATE INDEX "sport_event_slot_participant_valuations_sport_event_slot_ti_idx" ON "sport_event_slot_participant_valuations"("sport_event_slot_tier_id", "tier_order_index");

-- CreateIndex
CREATE INDEX "sport_event_slot_participant_valuations_sport_event_id_spor_idx" ON "sport_event_slot_participant_valuations"("sport_event_id", "sport_event_participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_slot_participant_valuations_sport_event_slot_id_key" ON "sport_event_slot_participant_valuations"("sport_event_slot_id", "sport_event_participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "providers_code_key" ON "providers"("code");

-- CreateIndex
CREATE INDEX "provider_leagues_sport_id_idx" ON "provider_leagues"("sport_id");

-- CreateIndex
CREATE UNIQUE INDEX "provider_leagues_provider_id_code_key" ON "provider_leagues"("provider_id", "code");

-- CreateIndex
CREATE INDEX "sport_league_sync_providers_mapping_idx" ON "sport_league_sync_providers"("sport_league_id", "sport_league_provider_mapping_id");

-- CreateIndex
CREATE INDEX "sport_league_provider_mappings_provider_league_id_idx" ON "sport_league_provider_mappings"("provider_league_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_provider_mappings_sport_league_id_provider_lea_key" ON "sport_league_provider_mappings"("sport_league_id", "provider_league_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_provider_mappings_sport_league_id_id_key" ON "sport_league_provider_mappings"("sport_league_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_positions_sport_league_id_code_key" ON "sport_league_positions"("sport_league_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_positions_sport_league_id_id_key" ON "sport_league_positions"("sport_league_id", "id");

-- CreateIndex
CREATE INDEX "sport_league_position_provider_mappings_sport_league_id_spo_idx" ON "sport_league_position_provider_mappings"("sport_league_id", "sport_league_position_id");

-- CreateIndex
CREATE INDEX "sport_league_position_provider_mappings_provider_mapping_idx" ON "sport_league_position_provider_mappings"("sport_league_id", "sport_league_provider_mapping_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_position_provider_mappings_sport_league_provid_key" ON "sport_league_position_provider_mappings"("sport_league_provider_mapping_id", "provider_code");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_conferences_sport_league_id_code_key" ON "sport_league_conferences"("sport_league_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_conferences_sport_league_id_id_key" ON "sport_league_conferences"("sport_league_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_conference_divisions_conference_id_code_key" ON "sport_league_conference_divisions"("conference_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_conference_divisions_sport_league_id_conferenc_key" ON "sport_league_conference_divisions"("sport_league_id", "conference_id", "id");

-- CreateIndex
CREATE INDEX "sport_league_conference_provider_mappings_sport_league_id_c_idx" ON "sport_league_conference_provider_mappings"("sport_league_id", "conference_id");

-- CreateIndex
CREATE INDEX "sport_league_conference_provider_mappings_provider_mapping_idx" ON "sport_league_conference_provider_mappings"("sport_league_id", "sport_league_provider_mapping_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_conference_provider_mappings_sport_league_prov_key" ON "sport_league_conference_provider_mappings"("sport_league_provider_mapping_id", "provider_code");

-- CreateIndex
CREATE INDEX "sport_league_division_provider_mappings_division_idx" ON "sport_league_division_provider_mappings"("sport_league_id", "conference_id", "division_id");

-- CreateIndex
CREATE INDEX "sport_league_division_provider_mappings_provider_mapping_idx" ON "sport_league_division_provider_mappings"("sport_league_id", "sport_league_provider_mapping_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_division_provider_mappings_code_key" ON "sport_league_division_provider_mappings"("sport_league_provider_mapping_id", "conference_id", "provider_code");

-- CreateIndex
CREATE INDEX "provider_scored_formats_provider_mapping_idx" ON "sport_league_provider_mapping_scored_formats"("sport_league_id", "sport_league_provider_mapping_id");

-- CreateIndex
CREATE UNIQUE INDEX "provider_scored_formats_value_key" ON "sport_league_provider_mapping_scored_formats"("sport_league_provider_mapping_id", "format");

-- CreateIndex
CREATE INDEX "provider_session_type_mappings_provider_mapping_idx" ON "sport_league_provider_session_type_mappings"("sport_league_id", "sport_league_provider_mapping_id");

-- CreateIndex
CREATE UNIQUE INDEX "provider_session_type_mappings_value_key" ON "sport_league_provider_session_type_mappings"("sport_league_provider_mapping_id", "provider_session_type");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_phases_sport_league_id_phase_key" ON "sport_league_phases"("sport_league_id", "phase");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_phases_sport_league_id_id_key" ON "sport_league_phases"("sport_league_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_phases_sport_league_id_id_phase_key" ON "sport_league_phases"("sport_league_id", "id", "phase");

-- CreateIndex
CREATE INDEX "sport_league_competitions_sport_league_id_sport_league_phas_idx" ON "sport_league_competitions"("sport_league_id", "sport_league_phase_id");

-- CreateIndex
CREATE INDEX "sport_league_competitions_sport_league_id_conference_id_idx" ON "sport_league_competitions"("sport_league_id", "conference_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competitions_sport_league_id_code_key" ON "sport_league_competitions"("sport_league_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competitions_sport_league_phase_id_order_index_key" ON "sport_league_competitions"("sport_league_phase_id", "order_index");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competitions_sport_league_id_id_key" ON "sport_league_competitions"("sport_league_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competitions_sport_league_phase_id_id_key" ON "sport_league_competitions"("sport_league_phase_id", "id");

-- CreateIndex
CREATE INDEX "sport_league_competition_seed_groups_sport_league_id_sport__idx" ON "sport_league_competition_seed_groups"("sport_league_id", "sport_league_competition_id");

-- CreateIndex
CREATE INDEX "sport_league_competition_seed_groups_sport_league_id_confer_idx" ON "sport_league_competition_seed_groups"("sport_league_id", "conference_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_seed_groups_code_key" ON "sport_league_competition_seed_groups"("sport_league_competition_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_seed_groups_competition_id_key" ON "sport_league_competition_seed_groups"("sport_league_competition_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_seed_groups_order_key" ON "sport_league_competition_seed_groups"("sport_league_competition_id", "order_index");

-- CreateIndex
CREATE INDEX "seed_group_provider_mappings_seed_group_idx" ON "sport_league_competition_seed_group_provider_mappings"("sport_league_competition_id", "seed_group_id");

-- CreateIndex
CREATE INDEX "seed_group_provider_mappings_competition_idx" ON "sport_league_competition_seed_group_provider_mappings"("sport_league_id", "sport_league_competition_id");

-- CreateIndex
CREATE INDEX "seed_group_provider_mappings_provider_mapping_idx" ON "sport_league_competition_seed_group_provider_mappings"("sport_league_id", "sport_league_provider_mapping_id");

-- CreateIndex
CREATE UNIQUE INDEX "seed_group_provider_mappings_competition_value_key" ON "sport_league_competition_seed_group_provider_mappings"("sport_league_provider_mapping_id", "sport_league_competition_id", "provider_value");

-- CreateIndex
CREATE UNIQUE INDEX "seed_group_provider_mappings_group_key" ON "sport_league_competition_seed_group_provider_mappings"("sport_league_provider_mapping_id", "seed_group_id");

-- CreateIndex
CREATE INDEX "sport_league_competition_slot_bracket_seats_seed_group_idx" ON "sport_league_competition_slot_bracket_seats"("sport_league_competition_id", "seed_group_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_slot_bracket_seats_seed_key" ON "sport_league_competition_slot_bracket_seats"("sport_league_competition_slot_id", "seed_group_id", "seed");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_slot_bracket_seats_competition_id_key" ON "sport_league_competition_slot_bracket_seats"("sport_league_competition_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_slot_bracket_seats_side_key" ON "sport_league_competition_slot_bracket_seats"("sport_league_competition_slot_id", "match_number", "starting_side_number");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_slot_bracket_seats_slot_id_key" ON "sport_league_competition_slot_bracket_seats"("sport_league_competition_id", "sport_league_competition_slot_id", "id");

-- CreateIndex
CREATE INDEX "sport_league_competition_slots_week_number_idx" ON "sport_league_competition_slots"("week_number");

-- CreateIndex
CREATE INDEX "sport_league_competition_slots_sport_league_id_sport_league_idx" ON "sport_league_competition_slots"("sport_league_id", "sport_league_competition_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_slots_sport_league_id_key_key" ON "sport_league_competition_slots"("sport_league_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_slots_sport_league_id_id_key" ON "sport_league_competition_slots"("sport_league_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_slots_competition_id_key" ON "sport_league_competition_slots"("sport_league_competition_id", "id");

-- CreateIndex
CREATE INDEX "competition_slot_provider_mappings_slot_provider_idx" ON "sport_league_competition_slot_provider_mappings"("sport_league_competition_slot_id", "sport_league_provider_mapping_id");

-- CreateIndex
CREATE INDEX "competition_slot_provider_mappings_slot_idx" ON "sport_league_competition_slot_provider_mappings"("sport_league_id", "sport_league_competition_slot_id");

-- CreateIndex
CREATE INDEX "competition_slot_provider_mappings_provider_mapping_idx" ON "sport_league_competition_slot_provider_mappings"("sport_league_id", "sport_league_provider_mapping_id");

-- CreateIndex
CREATE UNIQUE INDEX "competition_slot_provider_mappings_value_key" ON "sport_league_competition_slot_provider_mappings"("sport_league_provider_mapping_id", "match_type", "provider_value");

-- CreateIndex
CREATE INDEX "sport_league_seasons_championship_year_idx" ON "sport_league_seasons"("championship_year");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_seasons_sport_league_id_championship_year_key" ON "sport_league_seasons"("sport_league_id", "championship_year");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_seasons_sport_league_id_id_key" ON "sport_league_seasons"("sport_league_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_seasons_id_championship_year_key" ON "sport_league_seasons"("id", "championship_year");

-- CreateIndex
CREATE INDEX "sport_league_season_provider_mappings_season_idx" ON "sport_league_season_provider_mappings"("sport_league_id", "sport_league_season_id");

-- CreateIndex
CREATE INDEX "sport_league_season_provider_mappings_provider_mapping_idx" ON "sport_league_season_provider_mappings"("sport_league_id", "sport_league_provider_mapping_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_provider_mappings_value_key" ON "sport_league_season_provider_mappings"("sport_league_provider_mapping_id", "provider_season_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_provider_mappings_season_provider_key" ON "sport_league_season_provider_mappings"("sport_league_season_id", "sport_league_provider_mapping_id");

-- CreateIndex
CREATE INDEX "sport_league_season_phases_sport_league_id_sport_league_pha_idx" ON "sport_league_season_phases"("sport_league_id", "sport_league_phase_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_phases_sport_league_season_id_sport_lea_key" ON "sport_league_season_phases"("sport_league_season_id", "sport_league_phase_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_phases_sport_league_season_id_id_key" ON "sport_league_season_phases"("sport_league_season_id", "id");

-- CreateIndex
CREATE INDEX "sport_league_season_competitions_sport_league_id_sport_leag_idx" ON "sport_league_season_competitions"("sport_league_id", "sport_league_competition_id");

-- CreateIndex
CREATE INDEX "sport_league_season_competitions_sport_league_phase_id_spor_idx" ON "sport_league_season_competitions"("sport_league_phase_id", "sport_league_competition_id");

-- CreateIndex
CREATE INDEX "sport_league_season_competitions_champion_participant_id_idx" ON "sport_league_season_competitions"("champion_participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_competitions_sport_league_season_id_spo_key" ON "sport_league_season_competitions"("sport_league_season_id", "sport_league_competition_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_competitions_sport_league_season_id_id_key" ON "sport_league_season_competitions"("sport_league_season_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_competitions_competition_id_key" ON "sport_league_season_competitions"("sport_league_competition_id", "id");

-- CreateIndex
CREATE INDEX "sport_league_season_seed_groups_season_competition_idx" ON "sport_league_season_competition_seed_groups"("sport_league_competition_id", "sport_league_season_competition_id");

-- CreateIndex
CREATE INDEX "sport_league_season_seed_groups_seed_group_idx" ON "sport_league_season_competition_seed_groups"("sport_league_competition_id", "seed_group_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_seed_groups_group_key" ON "sport_league_season_competition_seed_groups"("sport_league_season_competition_id", "seed_group_id");

-- CreateIndex
CREATE INDEX "sport_league_season_competition_slots_season_competition_idx" ON "sport_league_season_competition_slots"("sport_league_season_id", "sport_league_season_competition_id");

-- CreateIndex
CREATE INDEX "sport_league_season_competition_slots_definition_idx" ON "sport_league_season_competition_slots"("sport_league_id", "sport_league_competition_slot_id");

-- CreateIndex
CREATE INDEX "sport_league_season_competition_slots_status_set_by_idx" ON "sport_league_season_competition_slots"("status_set_by_user_id");

-- CreateIndex
CREATE INDEX "sport_league_season_competition_slots_ends_at_idx" ON "sport_league_season_competition_slots"("ends_at");

-- CreateIndex
CREATE INDEX "sport_league_season_competition_slots_locks_at_idx" ON "sport_league_season_competition_slots"("locks_at");

-- CreateIndex
CREATE INDEX "sport_league_season_competition_slots_precision_starts_at_idx" ON "sport_league_season_competition_slots"("starts_at_precision", "starts_at");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_competition_slots_season_id_key" ON "sport_league_season_competition_slots"("sport_league_season_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_competition_slots_league_id_key" ON "sport_league_season_competition_slots"("sport_league_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_competition_slots_definition_id_key" ON "sport_league_season_competition_slots"("sport_league_competition_slot_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_competition_slots_seat_target_key" ON "sport_league_season_competition_slots"("sport_league_season_id", "sport_league_competition_slot_id", "sport_league_season_competition_id", "is_test_data", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_competition_slots_season_competition_id_key" ON "sport_league_season_competition_slots"("sport_league_season_competition_id", "id");

-- CreateIndex
CREATE INDEX "sport_league_season_competition_slot_poll_ranks_participant_idx" ON "sport_league_season_competition_slot_poll_ranks"("participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_competition_slot_poll_ranks_team_key" ON "sport_league_season_competition_slot_poll_ranks"("season_slot_id", "participant_id");

-- CreateIndex
CREATE INDEX "sport_league_season_slot_bracket_seats_definition_seat_idx" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_competition_id", "sport_league_competition_slot_id", "definition_seat_id");

-- CreateIndex
CREATE INDEX "sport_league_season_slot_bracket_seats_season_slot_idx" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_id", "sport_league_competition_slot_id", "sport_league_season_competition_id", "is_test_data", "sport_league_season_competition_slot_id");

-- CreateIndex
CREATE INDEX "sport_league_season_slot_bracket_seats_season_team_idx" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_id", "season_team_id");

-- CreateIndex
CREATE INDEX "sport_league_season_slot_bracket_seats_seed_group_idx" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_competition_id", "seed_group_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_slot_bracket_seats_definition_key" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_competition_slot_id", "definition_seat_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_slot_bracket_seats_seed_key" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_competition_slot_id", "seed_group_id", "seed");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_slot_bracket_seats_side_key" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_competition_slot_id", "match_number", "starting_side_number");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_slot_bracket_seats_team_key" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_competition_slot_id", "season_team_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_slot_bracket_seats_competition_id_key" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_competition_id", "id");

-- CreateIndex
CREATE INDEX "sport_league_competition_play_in_links_slot_idx" ON "sport_league_competition_play_in_links"("sport_league_competition_id", "slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_play_in_links_source_key" ON "sport_league_competition_play_in_links"("slot_id", "match_number", "outcome");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_play_in_links_side_key" ON "sport_league_competition_play_in_links"("slot_id", "to_match_number", "to_side_number");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_play_in_links_seat_key" ON "sport_league_competition_play_in_links"("sport_league_competition_id", "to_definition_seat_id");

-- CreateIndex
CREATE INDEX "sport_league_season_play_in_links_season_slot_idx" ON "sport_league_season_competition_play_in_links"("sport_league_season_competition_id", "season_slot_id");

-- CreateIndex
CREATE INDEX "sport_league_season_play_in_links_definition_link_idx" ON "sport_league_season_competition_play_in_links"("definition_link_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_play_in_links_source_key" ON "sport_league_season_competition_play_in_links"("season_slot_id", "match_number", "outcome");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_play_in_links_side_key" ON "sport_league_season_competition_play_in_links"("season_slot_id", "to_match_number", "to_side_number");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_play_in_links_seat_key" ON "sport_league_season_competition_play_in_links"("sport_league_season_competition_id", "to_season_seat_id");

-- CreateIndex
CREATE INDEX "season_competition_slot_provider_mappings_slot_idx" ON "sport_league_season_competition_slot_provider_mappings"("sport_league_id", "sport_league_season_competition_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "season_competition_slot_provider_mappings_slot_key" ON "sport_league_season_competition_slot_provider_mappings"("sport_league_season_competition_slot_id", "sport_league_provider_mapping_id");

-- CreateIndex
CREATE UNIQUE INDEX "season_competition_slot_provider_mappings_value_key" ON "sport_league_season_competition_slot_provider_mappings"("sport_league_provider_mapping_id", "provider_value");

-- CreateIndex
CREATE INDEX "season_slot_game_provider_mappings_slot_idx" ON "sport_league_season_competition_slot_game_provider_mappings"("sport_league_id", "sport_league_season_competition_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "season_slot_game_provider_mappings_game_key" ON "sport_league_season_competition_slot_game_provider_mappings"("sport_league_provider_mapping_id", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "provider_league_sync_expectations_league_kind_key" ON "provider_league_sync_expectations"("provider_league_id", "sync_kind");

-- CreateIndex
CREATE INDEX "provider_documents_newest_idx" ON "provider_documents"("provider_league_id", "sync_kind", "provider_season_id", "event_read_id", "loaded_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "provider_documents_loaded_by_user_idx" ON "provider_documents"("loaded_by_user_id");

-- CreateIndex
CREATE INDEX "provider_documents_loaded_at_idx" ON "provider_documents"("loaded_at", "id");

-- CreateIndex
CREATE INDEX "provider_sync_runs_created_at_idx" ON "provider_sync_runs"("created_at" DESC);

-- CreateIndex
CREATE INDEX "provider_sync_runs_provider_id_created_at_idx" ON "provider_sync_runs"("provider_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "provider_sync_runs_background_job_id_idx" ON "provider_sync_runs"("background_job_id");

-- CreateIndex
CREATE INDEX "provider_sync_runs_sport_league_id_kind_created_at_idx" ON "provider_sync_runs"("sport_league_id", "kind", "created_at" DESC);

-- CreateIndex
CREATE INDEX "provider_sync_runs_sport_event_id_kind_created_at_idx" ON "provider_sync_runs"("sport_event_id", "kind", "created_at" DESC);

-- CreateIndex
CREATE INDEX "admin_overrides_sport_event_round_match_game_id_fact_idx" ON "admin_overrides"("sport_event_round_match_game_id", "fact");

-- CreateIndex
CREATE INDEX "admin_overrides_side_result_fact_idx" ON "admin_overrides"("sport_event_round_match_game_side_result_id", "fact");

-- CreateIndex
CREATE INDEX "admin_overrides_player_stat_fact_idx" ON "admin_overrides"("sport_event_round_match_game_player_stat_id", "fact");

-- CreateIndex
CREATE INDEX "admin_overrides_sport_event_participant_id_fact_idx" ON "admin_overrides"("sport_event_participant_id", "fact");

-- CreateIndex
CREATE INDEX "admin_overrides_sport_league_season_id_fact_idx" ON "admin_overrides"("sport_league_season_id", "fact");

-- CreateIndex
CREATE INDEX "admin_overrides_season_slot_id_fact_idx" ON "admin_overrides"("season_slot_id", "fact");

-- CreateIndex
CREATE INDEX "admin_overrides_participant_id_fact_idx" ON "admin_overrides"("participant_id", "fact");

-- CreateIndex
CREATE INDEX "admin_overrides_valuation_fact_idx" ON "admin_overrides"("sport_event_slot_participant_valuation_id", "fact");

-- CreateIndex
CREATE INDEX "admin_overrides_sport_event_id_fact_idx" ON "admin_overrides"("sport_event_id", "fact");

-- CreateIndex
CREATE INDEX "admin_overrides_entered_by_user_id_idx" ON "admin_overrides"("entered_by_user_id");

-- CreateIndex
CREATE INDEX "admin_overrides_kept_by_user_id_idx" ON "admin_overrides"("kept_by_user_id");

-- CreateIndex
CREATE INDEX "admin_overrides_closed_by_user_id_idx" ON "admin_overrides"("closed_by_user_id");

-- CreateIndex
CREATE INDEX "admin_overrides_status_entered_at_id_idx" ON "admin_overrides"("status", "entered_at", "id");

-- CreateIndex
CREATE INDEX "provider_sync_findings_sport_league_id_status_severity_idx" ON "provider_sync_findings"("sport_league_id", "status", "severity");

-- CreateIndex
CREATE INDEX "provider_sync_findings_provider_id_idx" ON "provider_sync_findings"("provider_id");

-- CreateIndex
CREATE INDEX "provider_sync_findings_sync_run_id_idx" ON "provider_sync_findings"("sync_run_id");

-- CreateIndex
CREATE INDEX "provider_sync_findings_participant_id_idx" ON "provider_sync_findings"("participant_id");

-- CreateIndex
CREATE INDEX "provider_sync_findings_season_slot_id_idx" ON "provider_sync_findings"("season_slot_id");

-- CreateIndex
CREATE INDEX "provider_sync_findings_cup_id_idx" ON "provider_sync_findings"("cup_id");

-- CreateIndex
CREATE INDEX "provider_sync_findings_admin_override_id_idx" ON "provider_sync_findings"("admin_override_id");

-- CreateIndex
CREATE INDEX "provider_sync_findings_competition_idx" ON "provider_sync_findings"("sport_league_id", "sport_league_competition_id");

-- CreateIndex
CREATE INDEX "provider_sync_findings_season_idx" ON "provider_sync_findings"("sport_league_id", "sport_league_season_id");

-- CreateIndex
CREATE INDEX "provider_sync_findings_series_match_idx" ON "provider_sync_findings"("sport_event_id", "sport_event_round_match_id");

-- CreateIndex
CREATE INDEX "provider_sync_findings_status_changed_by_user_id_idx" ON "provider_sync_findings"("status_changed_by_user_id");

-- CreateIndex
CREATE INDEX "provider_sync_findings_status_status_changed_at_idx" ON "provider_sync_findings"("status", "status_changed_at");

-- CreateIndex
CREATE UNIQUE INDEX "provider_sync_findings_subject_key" ON "provider_sync_findings"("kind", "sport_league_id", "sport_event_id", "provider_id", "provider_value", "provider_season_type", "provider_place", "sync_kind", "participant_id", "season_slot_id", "cup_id", "admin_override_id", "sport_league_competition_id", "sport_league_season_id", "sport_event_round_match_id");

-- CreateIndex
CREATE UNIQUE INDEX "platform_runtime_configs_config_key_key" ON "platform_runtime_configs"("config_key");

-- CreateIndex
CREATE INDEX "platform_runtime_configs_updated_by_id_idx" ON "platform_runtime_configs"("updated_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "background_jobs_dedupe_key_key" ON "background_jobs"("dedupe_key");

-- CreateIndex
CREATE INDEX "background_jobs_status_run_at_idx" ON "background_jobs"("status", "run_at");

-- CreateIndex
CREATE INDEX "background_jobs_status_lease_until_idx" ON "background_jobs"("status", "lease_until");

-- CreateIndex
CREATE INDEX "background_jobs_status_completed_at_idx" ON "background_jobs"("status", "completed_at");

-- CreateIndex
CREATE INDEX "background_jobs_created_at_idx" ON "background_jobs"("created_at" DESC);

-- CreateIndex
CREATE INDEX "background_jobs_sport_league_id_created_at_idx" ON "background_jobs"("sport_league_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "background_jobs_sport_event_id_created_at_idx" ON "background_jobs"("sport_event_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "background_jobs_started_by_user_id_idx" ON "background_jobs"("started_by_user_id");

-- CreateIndex
CREATE INDEX "background_jobs_closed_by_user_id_idx" ON "background_jobs"("closed_by_user_id");

-- CreateIndex
CREATE INDEX "background_jobs_subject_kind_subject_id_type_status_idx" ON "background_jobs"("subject_kind", "subject_id", "type", "status");

-- CreateIndex
CREATE INDEX "platform_runtime_config_history_config_key_changed_at_idx" ON "platform_runtime_config_history"("config_key", "changed_at" DESC);

-- CreateIndex
CREATE INDEX "platform_runtime_config_history_changed_by_id_idx" ON "platform_runtime_config_history"("changed_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_opt_outs_user_id_category_key" ON "email_opt_outs"("user_id", "category");

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_change_undo_tokens" ADD CONSTRAINT "email_change_undo_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leagues" ADD CONSTRAINT "leagues_platform_points_profile_id_fkey" FOREIGN KEY ("platform_points_profile_id") REFERENCES "platform_points_profiles"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leagues" ADD CONSTRAINT "leagues_platform_championship_profile_id_fkey" FOREIGN KEY ("platform_championship_profile_id") REFERENCES "platform_championship_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_payments" ADD CONSTRAINT "league_payments_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_payments" ADD CONSTRAINT "league_payments_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_payments" ADD CONSTRAINT "league_payments_payer_id_fkey" FOREIGN KEY ("payer_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_payment_grants" ADD CONSTRAINT "league_payment_grants_league_payment_fkey" FOREIGN KEY ("league_payment_id", "kind") REFERENCES "league_payments"("id", "kind") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_expansions" ADD CONSTRAINT "contest_expansions_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_expansions" ADD CONSTRAINT "contest_expansions_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "league_payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_plan_changes" ADD CONSTRAINT "league_plan_changes_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_plan_changes" ADD CONSTRAINT "league_plan_changes_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_plan_renewal_changes" ADD CONSTRAINT "league_plan_renewal_changes_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_plan_renewal_changes" ADD CONSTRAINT "league_plan_renewal_changes_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_memberships" ADD CONSTRAINT "league_memberships_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_memberships" ADD CONSTRAINT "league_memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "squads" ADD CONSTRAINT "squads_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "squads" ADD CONSTRAINT "squads_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "squad_memberships" ADD CONSTRAINT "squad_memberships_squad_id_fkey" FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "squad_memberships" ADD CONSTRAINT "squad_memberships_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "squad_memberships" ADD CONSTRAINT "squad_memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_favorite_sport_leagues" ADD CONSTRAINT "league_favorite_sport_leagues_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_favorite_sport_leagues" ADD CONSTRAINT "league_favorite_sport_leagues_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_invitations" ADD CONSTRAINT "league_invitations_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_invitations" ADD CONSTRAINT "league_invitations_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_invitations" ADD CONSTRAINT "league_invitations_accepted_by_fkey" FOREIGN KEY ("accepted_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "contest_entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_invitation_id_fkey" FOREIGN KEY ("invitation_id") REFERENCES "league_invitations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_admin_copy_of_email_message_id_fkey" FOREIGN KEY ("admin_copy_of_email_message_id") REFERENCES "email_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_invitation_codes" ADD CONSTRAINT "email_subject_league_invitation_codes_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_invitation_codes" ADD CONSTRAINT "email_subject_league_invitation_codes_league_invitation_id_fkey" FOREIGN KEY ("league_invitation_id") REFERENCES "league_invitations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_invitations" ADD CONSTRAINT "email_subject_league_invitations_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_invitations" ADD CONSTRAINT "email_subject_league_invitations_league_invitation_id_fkey" FOREIGN KEY ("league_invitation_id") REFERENCES "league_invitations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_owner_invitation_codes" ADD CONSTRAINT "email_subject_owner_invitation_codes_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_owner_invitation_codes" ADD CONSTRAINT "email_subject_owner_invitation_codes_squad_owner_invitatio_fkey" FOREIGN KEY ("squad_owner_invitation_id") REFERENCES "squad_owner_invitations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_owner_invitations" ADD CONSTRAINT "email_subject_owner_invitations_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_owner_invitations" ADD CONSTRAINT "email_subject_owner_invitations_squad_owner_invitation_id_fkey" FOREIGN KEY ("squad_owner_invitation_id") REFERENCES "squad_owner_invitations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_password_reset_tokens" ADD CONSTRAINT "email_subject_password_reset_tokens_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_password_reset_tokens" ADD CONSTRAINT "email_subject_password_reset_tokens_password_reset_token_i_fkey" FOREIGN KEY ("password_reset_token_id") REFERENCES "password_reset_tokens"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_email_change_undo_tokens" ADD CONSTRAINT "email_subject_email_change_undo_tokens_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_email_change_undo_tokens" ADD CONSTRAINT "email_subject_email_change_undo_tokens_email_change_undo_t_fkey" FOREIGN KEY ("email_change_undo_token_id") REFERENCES "email_change_undo_tokens"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_years" ADD CONSTRAINT "email_subject_league_years_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_years" ADD CONSTRAINT "email_subject_league_years_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_years" ADD CONSTRAINT "email_subject_league_years_championship_year_fkey" FOREIGN KEY ("championship_year") REFERENCES "championship_years"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contests" ADD CONSTRAINT "email_subject_contests_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contests" ADD CONSTRAINT "email_subject_contests_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_events" ADD CONSTRAINT "email_subject_contest_events_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_events" ADD CONSTRAINT "email_subject_contest_events_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_events" ADD CONSTRAINT "email_subject_contest_events_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_entries_limits" ADD CONSTRAINT "email_subject_contest_entries_limits_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_entries_limits" ADD CONSTRAINT "email_subject_contest_entries_limits_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_resettles" ADD CONSTRAINT "email_subject_contest_resettles_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_resettles" ADD CONSTRAINT "email_subject_contest_resettles_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_resettles" ADD CONSTRAINT "email_subject_contest_resettles_season_slot_id_fkey" FOREIGN KEY ("season_slot_id") REFERENCES "sport_league_season_competition_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_slot_resettles" ADD CONSTRAINT "email_subject_slot_resettles_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_slot_resettles" ADD CONSTRAINT "email_subject_slot_resettles_season_slot_id_fkey" FOREIGN KEY ("season_slot_id") REFERENCES "sport_league_season_competition_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_entries" ADD CONSTRAINT "email_subject_entries_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_entries" ADD CONSTRAINT "email_subject_entries_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "contest_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_entry_submissions" ADD CONSTRAINT "email_subject_entry_submissions_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_entry_submissions" ADD CONSTRAINT "email_subject_entry_submissions_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "contest_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_entry_submissions" ADD CONSTRAINT "email_subject_entry_submissions_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_rounds" ADD CONSTRAINT "email_subject_contest_rounds_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_rounds" ADD CONSTRAINT "email_subject_contest_rounds_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_rounds" ADD CONSTRAINT "email_subject_contest_rounds_sport_event_round_id_fkey" FOREIGN KEY ("sport_event_round_id") REFERENCES "sport_event_rounds"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_reschedules" ADD CONSTRAINT "email_subject_contest_event_reschedules_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_reschedules" ADD CONSTRAINT "email_subject_contest_event_reschedules_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_reschedules" ADD CONSTRAINT "email_subject_contest_event_reschedules_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_lock_moves" ADD CONSTRAINT "email_subject_contest_lock_moves_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_lock_moves" ADD CONSTRAINT "email_subject_contest_lock_moves_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_lock_moves" ADD CONSTRAINT "email_subject_contest_lock_moves_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_starts" ADD CONSTRAINT "email_subject_contest_event_starts_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_starts" ADD CONSTRAINT "email_subject_contest_event_starts_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_starts" ADD CONSTRAINT "email_subject_contest_event_starts_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_tiebreaker_games" ADD CONSTRAINT "email_subject_contest_tiebreaker_games_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_tiebreaker_games" ADD CONSTRAINT "email_subject_contest_tiebreaker_games_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_tiebreaker_games" ADD CONSTRAINT "email_subject_contest_tiebreaker_games_season_slot_id_fkey" FOREIGN KEY ("season_slot_id") REFERENCES "sport_league_season_competition_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_tiebreaker_games" ADD CONSTRAINT "email_subject_contest_tiebreaker_games_sport_event_round_m_fkey" FOREIGN KEY ("sport_event_round_match_game_id") REFERENCES "sport_event_round_match_games"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_entry_reminder_sends" ADD CONSTRAINT "email_subject_contest_entry_reminder_sends_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_entry_reminder_sends" ADD CONSTRAINT "email_subject_contest_entry_reminder_sends_send_fkey" FOREIGN KEY ("contest_entry_reminder_send_id") REFERENCES "contest_entry_reminder_sends"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_slot_countdowns" ADD CONSTRAINT "email_subject_contest_slot_countdowns_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_slot_countdowns" ADD CONSTRAINT "email_subject_contest_slot_countdowns_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_slot_countdowns" ADD CONSTRAINT "email_subject_contest_slot_countdowns_contest_season_slot__fkey" FOREIGN KEY ("contest_season_slot_id") REFERENCES "contest_season_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_countdowns" ADD CONSTRAINT "email_subject_contest_event_countdowns_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_countdowns" ADD CONSTRAINT "email_subject_contest_event_countdowns_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_countdowns" ADD CONSTRAINT "email_subject_contest_event_countdowns_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_slots" ADD CONSTRAINT "email_subject_contest_slots_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_slots" ADD CONSTRAINT "email_subject_contest_slots_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_slots" ADD CONSTRAINT "email_subject_contest_slots_contest_season_slot_id_fkey" FOREIGN KEY ("contest_season_slot_id") REFERENCES "contest_season_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_slot_sets" ADD CONSTRAINT "email_subject_league_slot_sets_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_slot_sets" ADD CONSTRAINT "email_subject_league_slot_sets_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_days" ADD CONSTRAINT "email_subject_league_days_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_days" ADD CONSTRAINT "email_subject_league_days_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_memberships" ADD CONSTRAINT "email_subject_league_memberships_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_memberships" ADD CONSTRAINT "email_subject_league_memberships_league_membership_id_fkey" FOREIGN KEY ("league_membership_id") REFERENCES "league_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_plan_renewals" ADD CONSTRAINT "email_subject_league_plan_renewals_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_plan_renewals" ADD CONSTRAINT "email_subject_league_plan_renewals_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_event_countdowns" ADD CONSTRAINT "email_subject_event_countdowns_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_event_countdowns" ADD CONSTRAINT "email_subject_event_countdowns_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_suppressions" ADD CONSTRAINT "email_suppressions_email_message_id_fkey" FOREIGN KEY ("email_message_id") REFERENCES "email_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "squad_owner_invitations" ADD CONSTRAINT "squad_owner_invitations_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "squad_owner_invitations" ADD CONSTRAINT "squad_owner_invitations_squad_id_fkey" FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "squad_owner_invitations" ADD CONSTRAINT "squad_owner_invitations_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "squad_owner_invitations" ADD CONSTRAINT "squad_owner_invitations_accepted_by_fkey" FOREIGN KEY ("accepted_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "squad_owner_invitations" ADD CONSTRAINT "squad_owner_invitations_replacement_for_user_id_fkey" FOREIGN KEY ("replacement_for_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_leagues" ADD CONSTRAINT "sport_leagues_sport_id_fkey" FOREIGN KEY ("sport_id") REFERENCES "sports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_leagues" ADD CONSTRAINT "sport_leagues_platform_tier_profile_id_fkey" FOREIGN KEY ("platform_tier_profile_id") REFERENCES "platform_tier_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_leagues" ADD CONSTRAINT "sport_leagues_player_platform_tier_profile_id_fkey" FOREIGN KEY ("player_platform_tier_profile_id") REFERENCES "platform_tier_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_leagues" ADD CONSTRAINT "sport_leagues_platform_pricing_profile_id_fkey" FOREIGN KEY ("platform_pricing_profile_id") REFERENCES "platform_pricing_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_leagues" ADD CONSTRAINT "sport_leagues_platform_lock_profile_id_fkey" FOREIGN KEY ("platform_lock_profile_id") REFERENCES "platform_lock_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_leagues" ADD CONSTRAINT "sport_leagues_platform_scoring_profile_id_fkey" FOREIGN KEY ("platform_scoring_profile_id") REFERENCES "platform_scoring_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_leagues" ADD CONSTRAINT "sport_leagues_platform_rating_profile_id_fkey" FOREIGN KEY ("platform_rating_profile_id") REFERENCES "platform_rating_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_leagues" ADD CONSTRAINT "sport_leagues_current_season_fkey" FOREIGN KEY ("id", "current_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "platform_tier_profile_sources" ADD CONSTRAINT "platform_tier_profile_sources_platform_tier_profile_id_fkey" FOREIGN KEY ("platform_tier_profile_id") REFERENCES "platform_tier_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_tier_profile_ranges" ADD CONSTRAINT "platform_tier_profile_ranges_platform_tier_profile_id_fkey" FOREIGN KEY ("platform_tier_profile_id") REFERENCES "platform_tier_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_points_profiles" ADD CONSTRAINT "platform_points_profiles_owner_league_id_fkey" FOREIGN KEY ("owner_league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_points_profile_places" ADD CONSTRAINT "platform_points_profile_places_platform_points_profile_id_fkey" FOREIGN KEY ("platform_points_profile_id") REFERENCES "platform_points_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_scoring_profile_weights" ADD CONSTRAINT "platform_scoring_profile_weights_platform_scoring_profile__fkey" FOREIGN KEY ("platform_scoring_profile_id") REFERENCES "platform_scoring_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_pricing_profile_sources" ADD CONSTRAINT "platform_pricing_profile_sources_platform_pricing_profile__fkey" FOREIGN KEY ("platform_pricing_profile_id") REFERENCES "platform_pricing_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_participants" ADD CONSTRAINT "sport_league_participants_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_team_roster_players" ADD CONSTRAINT "sport_league_season_team_roster_players_season_fkey" FOREIGN KEY ("sport_league_id", "sport_league_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_team_roster_players" ADD CONSTRAINT "sport_league_season_team_roster_players_rating_as_of_fkey" FOREIGN KEY ("sport_league_id", "rating_as_of_season_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_team_roster_players" ADD CONSTRAINT "sport_league_season_team_roster_players_player_fkey" FOREIGN KEY ("sport_league_id", "participant_id") REFERENCES "sport_league_participants"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_team_roster_players" ADD CONSTRAINT "sport_league_season_team_roster_players_season_team_fkey" FOREIGN KEY ("sport_league_season_id", "season_team_id") REFERENCES "sport_league_season_teams"("sport_league_season_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_team_roster_players" ADD CONSTRAINT "sport_league_season_team_roster_players_position_fkey" FOREIGN KEY ("sport_league_id", "sport_league_position_id") REFERENCES "sport_league_positions"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_teams" ADD CONSTRAINT "sport_league_season_teams_season_fkey" FOREIGN KEY ("sport_league_id", "sport_league_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_teams" ADD CONSTRAINT "sport_league_season_teams_team_fkey" FOREIGN KEY ("sport_league_id", "participant_id") REFERENCES "sport_league_participants"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_teams" ADD CONSTRAINT "sport_league_season_teams_conference_fkey" FOREIGN KEY ("sport_league_id", "conference_id") REFERENCES "sport_league_conferences"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_teams" ADD CONSTRAINT "sport_league_season_teams_division_fkey" FOREIGN KEY ("sport_league_id", "conference_id", "division_id") REFERENCES "sport_league_conference_divisions"("sport_league_id", "conference_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_participant_provider_mappings" ADD CONSTRAINT "sport_league_participant_provider_mappings_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "sport_league_participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_participant_provider_mappings" ADD CONSTRAINT "sport_league_participant_provider_mappings_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_participant_provider_mappings" ADD CONSTRAINT "sport_league_participant_provider_mappings_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contests" ADD CONSTRAINT "contests_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contests" ADD CONSTRAINT "contests_season_year_fkey" FOREIGN KEY ("sport_league_season_id", "championship_year") REFERENCES "sport_league_seasons"("id", "championship_year") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contests" ADD CONSTRAINT "contests_platform_scoring_profile_id_fkey" FOREIGN KEY ("platform_scoring_profile_id") REFERENCES "platform_scoring_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_cup_definitions" ADD CONSTRAINT "sport_league_cup_definitions_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_cup_definition_slots" ADD CONSTRAINT "sport_league_cup_definition_slots_definition_fkey" FOREIGN KEY ("sport_league_id", "cup_definition_id") REFERENCES "sport_league_cup_definitions"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_cup_definition_slots" ADD CONSTRAINT "sport_league_cup_definition_slots_slot_fkey" FOREIGN KEY ("sport_league_id", "sport_league_competition_slot_id") REFERENCES "sport_league_competition_slots"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_cup_definition_contest_types" ADD CONSTRAINT "sport_league_cup_definition_contest_types_cup_definition_i_fkey" FOREIGN KEY ("cup_definition_id") REFERENCES "sport_league_cup_definitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cups" ADD CONSTRAINT "cups_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cups" ADD CONSTRAINT "cups_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cups" ADD CONSTRAINT "cups_season_fkey" FOREIGN KEY ("sport_league_id", "sport_league_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cups" ADD CONSTRAINT "cups_definition_fkey" FOREIGN KEY ("sport_league_id", "cup_definition_id") REFERENCES "sport_league_cup_definitions"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cups" ADD CONSTRAINT "cups_crowned_points_profile_id_fkey" FOREIGN KEY ("crowned_points_profile_id") REFERENCES "platform_points_profiles"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cup_standings" ADD CONSTRAINT "cup_standings_cup_id_fkey" FOREIGN KEY ("cup_id") REFERENCES "cups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cup_standings" ADD CONSTRAINT "cup_standings_squad_id_fkey" FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cup_contests" ADD CONSTRAINT "cup_contests_cup_id_fkey" FOREIGN KEY ("cup_id") REFERENCES "cups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cup_contests" ADD CONSTRAINT "cup_contests_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cup_standing_contests" ADD CONSTRAINT "cup_standing_contests_standing_fkey" FOREIGN KEY ("cup_standing_id", "cup_id") REFERENCES "cup_standings"("id", "cup_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cup_standing_contests" ADD CONSTRAINT "cup_standing_contests_contest_fkey" FOREIGN KEY ("cup_contest_id", "cup_id") REFERENCES "cup_contests"("id", "cup_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_squad_finishes" ADD CONSTRAINT "contest_squad_finishes_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_squad_finishes" ADD CONSTRAINT "contest_squad_finishes_squad_fkey" FOREIGN KEY ("squad_id", "league_id") REFERENCES "squads"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_squad_finishes" ADD CONSTRAINT "contest_squad_finishes_contest_fkey" FOREIGN KEY ("contest_id", "league_id", "championship_year") REFERENCES "contests"("id", "league_id", "championship_year") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_years" ADD CONSTRAINT "league_championship_years_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_years" ADD CONSTRAINT "league_championship_years_championship_year_fkey" FOREIGN KEY ("championship_year") REFERENCES "championship_years"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_years" ADD CONSTRAINT "league_championship_years_platform_points_profile_id_fkey" FOREIGN KEY ("platform_points_profile_id") REFERENCES "platform_points_profiles"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_years" ADD CONSTRAINT "league_championship_years_platform_championship_profile_id_fkey" FOREIGN KEY ("platform_championship_profile_id") REFERENCES "platform_championship_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_standings" ADD CONSTRAINT "league_championship_year_standings_league_championship_yea_fkey" FOREIGN KEY ("league_championship_year_id") REFERENCES "league_championship_years"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_standings" ADD CONSTRAINT "league_championship_year_standings_squad_id_fkey" FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contests" ADD CONSTRAINT "league_championship_year_contests_league_championship_year_fkey" FOREIGN KEY ("league_championship_year_id") REFERENCES "league_championship_years"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contests" ADD CONSTRAINT "league_championship_year_contests_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contests" ADD CONSTRAINT "league_championship_year_contests_trophy_template_id_fkey" FOREIGN KEY ("trophy_template_id") REFERENCES "contest_config_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contests" ADD CONSTRAINT "league_championship_year_contests_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contests" ADD CONSTRAINT "league_championship_year_contests_season_fkey" FOREIGN KEY ("sport_league_id", "sport_league_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contests" ADD CONSTRAINT "league_championship_year_contests_previous_season_fkey" FOREIGN KEY ("sport_league_id", "previous_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contest_trophy_slots" ADD CONSTRAINT "league_championship_year_contest_trophy_slots_league_champ_fkey" FOREIGN KEY ("league_championship_year_contest_id") REFERENCES "league_championship_year_contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contest_trophy_slots" ADD CONSTRAINT "league_championship_year_contest_trophy_slots_sport_league_fkey" FOREIGN KEY ("sport_league_competition_slot_id") REFERENCES "sport_league_competition_slots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contest_finishes" ADD CONSTRAINT "league_championship_year_contest_finishes_league_champions_fkey" FOREIGN KEY ("league_championship_year_contest_id") REFERENCES "league_championship_year_contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contest_finishes" ADD CONSTRAINT "league_championship_year_contest_finishes_squad_id_fkey" FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_season_slots" ADD CONSTRAINT "contest_season_slots_contest_fkey" FOREIGN KEY ("contest_id", "sport_league_season_id") REFERENCES "contests"("id", "sport_league_season_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_season_slots" ADD CONSTRAINT "contest_season_slots_season_slot_fkey" FOREIGN KEY ("sport_league_season_id", "sport_league_season_competition_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_season_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_configurations" ADD CONSTRAINT "contest_configurations_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_configurations" ADD CONSTRAINT "contest_configurations_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "contest_config_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_configurations" ADD CONSTRAINT "contest_configurations_scoring_configuration_id_configurat_fkey" FOREIGN KEY ("scoring_configuration_id", "configuration_kind") REFERENCES "contest_scoring_configurations"("id", "kind") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_configurations" ADD CONSTRAINT "contest_configurations_rules_configuration_id_configuratio_fkey" FOREIGN KEY ("rules_configuration_id", "configuration_kind") REFERENCES "contest_rules_configurations"("id", "kind") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_config_templates" ADD CONSTRAINT "contest_config_templates_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_config_templates" ADD CONSTRAINT "contest_config_templates_scoring_configuration_id_configur_fkey" FOREIGN KEY ("scoring_configuration_id", "configuration_kind") REFERENCES "contest_scoring_configurations"("id", "kind") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_config_templates" ADD CONSTRAINT "contest_config_templates_rules_configuration_id_configurat_fkey" FOREIGN KEY ("rules_configuration_id", "configuration_kind", "contest_type") REFERENCES "contest_rules_configurations"("id", "kind", "contest_type") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_config_template_slots" ADD CONSTRAINT "contest_config_template_slots_template_fkey" FOREIGN KEY ("sport_league_id", "template_id") REFERENCES "contest_config_templates"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_config_template_slots" ADD CONSTRAINT "contest_config_template_slots_definition_fkey" FOREIGN KEY ("sport_league_id", "sport_league_competition_slot_id") REFERENCES "sport_league_competition_slots"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_pages" ADD CONSTRAINT "event_pages_redirect_to_page_id_fkey" FOREIGN KEY ("redirect_to_page_id") REFERENCES "event_pages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_pages" ADD CONSTRAINT "event_pages_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_pages" ADD CONSTRAINT "event_pages_definition_fkey" FOREIGN KEY ("sport_league_id", "sport_league_competition_slot_id") REFERENCES "sport_league_competition_slots"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_page_offers" ADD CONSTRAINT "event_page_offers_event_page_id_fkey" FOREIGN KEY ("event_page_id") REFERENCES "event_pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_page_offers" ADD CONSTRAINT "event_page_offers_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "contest_config_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_rules_tier_picks" ADD CONSTRAINT "contest_rules_tier_picks_configuration_id_contest_type_fkey" FOREIGN KEY ("configuration_id", "contest_type") REFERENCES "contest_rules_configurations"("id", "contest_type") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_rules_budget_picks" ADD CONSTRAINT "contest_rules_budget_picks_configuration_id_contest_type_fkey" FOREIGN KEY ("configuration_id", "contest_type") REFERENCES "contest_rules_configurations"("id", "contest_type") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_rules_random_draws" ADD CONSTRAINT "contest_rules_random_draws_configuration_id_contest_type_fkey" FOREIGN KEY ("configuration_id", "contest_type") REFERENCES "contest_rules_configurations"("id", "contest_type") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_rules_pick_ems" ADD CONSTRAINT "contest_rules_pick_ems_configuration_id_contest_type_fkey" FOREIGN KEY ("configuration_id", "contest_type") REFERENCES "contest_rules_configurations"("id", "contest_type") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_rules_survivors" ADD CONSTRAINT "contest_rules_survivors_configuration_id_contest_type_fkey" FOREIGN KEY ("configuration_id", "contest_type") REFERENCES "contest_rules_configurations"("id", "contest_type") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_rules_squares" ADD CONSTRAINT "contest_rules_squares_configuration_id_contest_type_fkey" FOREIGN KEY ("configuration_id", "contest_type") REFERENCES "contest_rules_configurations"("id", "contest_type") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_scoring_strokes_to_par" ADD CONSTRAINT "contest_scoring_strokes_to_par_configuration_id_scoring_de_fkey" FOREIGN KEY ("configuration_id", "scoring_definition") REFERENCES "contest_scoring_configurations"("id", "scoring_definition") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_scoring_finish_points" ADD CONSTRAINT "contest_scoring_finish_points_configuration_id_scoring_def_fkey" FOREIGN KEY ("configuration_id", "scoring_definition") REFERENCES "contest_scoring_configurations"("id", "scoring_definition") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_scoring_finish_place_points" ADD CONSTRAINT "contest_scoring_finish_place_points_configuration_id_fkey" FOREIGN KEY ("configuration_id") REFERENCES "contest_scoring_finish_points"("configuration_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_scoring_game_points" ADD CONSTRAINT "contest_scoring_game_points_configuration_id_scoring_defin_fkey" FOREIGN KEY ("configuration_id", "scoring_definition") REFERENCES "contest_scoring_configurations"("id", "scoring_definition") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_scoring_tiebreakers" ADD CONSTRAINT "contest_scoring_tiebreakers_configuration_id_fkey" FOREIGN KEY ("configuration_id") REFERENCES "contest_scoring_configurations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entries" ADD CONSTRAINT "contest_entries_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entries" ADD CONSTRAINT "contest_entries_squad_id_fkey" FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_standings_email_positions" ADD CONSTRAINT "contest_entry_standings_email_positions_contest_entry_id_fkey" FOREIGN KEY ("contest_entry_id") REFERENCES "contest_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_slots" ADD CONSTRAINT "contest_entry_slots_entry_fkey" FOREIGN KEY ("contest_entry_id", "contest_id") REFERENCES "contest_entries"("id", "contest_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_slots" ADD CONSTRAINT "contest_entry_slots_contest_season_slot_fkey" FOREIGN KEY ("contest_id", "contest_season_slot_id") REFERENCES "contest_season_slots"("contest_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_round_match_predictions" ADD CONSTRAINT "contest_entry_round_match_predictions_contest_entry_id_fkey" FOREIGN KEY ("contest_entry_id") REFERENCES "contest_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_round_match_predictions" ADD CONSTRAINT "contest_entry_round_match_predictions_sport_event_round_ma_fkey" FOREIGN KEY ("sport_event_round_match_id") REFERENCES "sport_event_round_matches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_round_match_predictions" ADD CONSTRAINT "contest_entry_round_match_predictions_sport_event_particip_fkey" FOREIGN KEY ("sport_event_participant_id") REFERENCES "sport_event_participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_round_match_predictions" ADD CONSTRAINT "contest_entry_round_match_predictions_settled_sport_event__fkey" FOREIGN KEY ("settled_sport_event_participant_id") REFERENCES "sport_event_participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_round_match_predictions" ADD CONSTRAINT "contest_entry_round_match_predictions_fed_season_seat_id_fkey" FOREIGN KEY ("fed_season_seat_id") REFERENCES "sport_league_season_competition_slot_bracket_seats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_round_match_predictions" ADD CONSTRAINT "contest_entry_round_match_predictions_side_fkey" FOREIGN KEY ("sport_event_round_match_id", "sport_event_round_match_side_id") REFERENCES "sport_event_round_match_sides"("sport_event_round_match_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_standings" ADD CONSTRAINT "contest_entry_standings_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_standings" ADD CONSTRAINT "contest_entry_standings_contest_entry_id_fkey" FOREIGN KEY ("contest_entry_id") REFERENCES "contest_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_bracket_standings" ADD CONSTRAINT "contest_entry_bracket_standings_standing_fkey" FOREIGN KEY ("contest_entry_standing_id", "contest_id") REFERENCES "contest_entry_standings"("id", "contest_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_bracket_standings" ADD CONSTRAINT "contest_entry_bracket_standings_champion_prediction_id_fkey" FOREIGN KEY ("champion_prediction_id") REFERENCES "contest_entry_round_match_predictions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_survivor_standings" ADD CONSTRAINT "contest_entry_survivor_standings_standing_fkey" FOREIGN KEY ("contest_entry_standing_id", "contest_id") REFERENCES "contest_entry_standings"("id", "contest_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_survivor_standings" ADD CONSTRAINT "contest_entry_survivor_standings_out_week_fkey" FOREIGN KEY ("contest_id", "out_contest_season_slot_id") REFERENCES "contest_season_slots"("contest_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_slot_standings" ADD CONSTRAINT "contest_entry_slot_standings_entry_fkey" FOREIGN KEY ("contest_entry_id", "contest_id") REFERENCES "contest_entries"("id", "contest_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_slot_standings" ADD CONSTRAINT "contest_entry_slot_standings_slot_fkey" FOREIGN KEY ("contest_id", "contest_season_slot_id") REFERENCES "contest_season_slots"("contest_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_slot_survivor_standings" ADD CONSTRAINT "contest_entry_slot_survivor_standings_contest_entry_slot_s_fkey" FOREIGN KEY ("contest_entry_slot_standing_id") REFERENCES "contest_entry_slot_standings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_draws" ADD CONSTRAINT "contest_draws_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_draws" ADD CONSTRAINT "contest_draws_drawn_by_user_id_fkey" FOREIGN KEY ("drawn_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_draws" ADD CONSTRAINT "contest_draws_receipts_pending_contest_season_slot_id_fkey" FOREIGN KEY ("receipts_pending_contest_season_slot_id") REFERENCES "contest_season_slots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_reminder_sends" ADD CONSTRAINT "contest_entry_reminder_sends_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_reminder_sends" ADD CONSTRAINT "contest_entry_reminder_sends_season_slot_fkey" FOREIGN KEY ("contest_id", "contest_season_slot_id") REFERENCES "contest_season_slots"("contest_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_reminder_sends" ADD CONSTRAINT "contest_entry_reminder_sends_sent_by_user_id_fkey" FOREIGN KEY ("sent_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_squares_games" ADD CONSTRAINT "contest_squares_games_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_squares_games" ADD CONSTRAINT "contest_squares_games_sport_event_round_match_game_id_fkey" FOREIGN KEY ("sport_event_round_match_game_id") REFERENCES "sport_event_round_match_games"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_squares" ADD CONSTRAINT "contest_entry_squares_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_squares" ADD CONSTRAINT "contest_entry_squares_contest_entry_id_contest_id_fkey" FOREIGN KEY ("contest_entry_id", "contest_id") REFERENCES "contest_entries"("id", "contest_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_squares" ADD CONSTRAINT "contest_entry_squares_claimed_by_user_id_fkey" FOREIGN KEY ("claimed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_squares_draws" ADD CONSTRAINT "contest_squares_draws_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_squares_draws" ADD CONSTRAINT "contest_squares_draws_drawn_by_user_id_fkey" FOREIGN KEY ("drawn_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_squares_winners" ADD CONSTRAINT "contest_squares_winners_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_squares_winners" ADD CONSTRAINT "contest_squares_winners_contest_entry_id_fkey" FOREIGN KEY ("contest_entry_id") REFERENCES "contest_entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_picks" ADD CONSTRAINT "contest_entry_picks_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "contest_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_picks" ADD CONSTRAINT "contest_entry_picks_sport_event_participant_id_fkey" FOREIGN KEY ("sport_event_participant_id") REFERENCES "sport_event_participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_pick_results" ADD CONSTRAINT "contest_entry_pick_results_contest_entry_pick_id_fkey" FOREIGN KEY ("contest_entry_pick_id") REFERENCES "contest_entry_picks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_pick_results" ADD CONSTRAINT "contest_entry_pick_results_contest_entry_slot_standing_id_fkey" FOREIGN KEY ("contest_entry_slot_standing_id") REFERENCES "contest_entry_slot_standings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_season_team_picks" ADD CONSTRAINT "contest_entry_season_team_picks_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "contest_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_season_team_picks" ADD CONSTRAINT "contest_entry_season_team_picks_sport_league_season_team_i_fkey" FOREIGN KEY ("sport_league_season_team_id") REFERENCES "sport_league_season_teams"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_season_team_pick_results" ADD CONSTRAINT "contest_entry_season_team_pick_results_contest_entry_seaso_fkey" FOREIGN KEY ("contest_entry_season_team_pick_id") REFERENCES "contest_entry_season_team_picks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_season_team_pick_results" ADD CONSTRAINT "contest_entry_season_team_pick_results_contest_entry_slot__fkey" FOREIGN KEY ("contest_entry_slot_standing_id") REFERENCES "contest_entry_slot_standings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_events" ADD CONSTRAINT "sport_events_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_events" ADD CONSTRAINT "sport_events_season_fkey" FOREIGN KEY ("sport_league_id", "sport_league_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_provider_mappings" ADD CONSTRAINT "sport_event_provider_mappings_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_provider_mappings" ADD CONSTRAINT "sport_event_provider_mappings_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_provider_mappings" ADD CONSTRAINT "sport_event_provider_mappings_sport_league_provider_mappin_fkey" FOREIGN KEY ("sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_slots" ADD CONSTRAINT "sport_event_slots_event_fkey" FOREIGN KEY ("sport_event_id", "sport_league_season_id") REFERENCES "sport_events"("id", "sport_league_season_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_slots" ADD CONSTRAINT "sport_event_slots_season_slot_fkey" FOREIGN KEY ("sport_league_season_id", "sport_league_season_competition_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_season_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_slots" ADD CONSTRAINT "sport_event_slots_tiebreaker_game_id_fkey" FOREIGN KEY ("tiebreaker_game_id") REFERENCES "sport_event_round_match_games"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_slots" ADD CONSTRAINT "sport_event_slots_tiebreaker_game_chosen_by_user_id_fkey" FOREIGN KEY ("tiebreaker_game_chosen_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_slots" ADD CONSTRAINT "sport_event_slots_platform_tier_profile_id_fkey" FOREIGN KEY ("platform_tier_profile_id") REFERENCES "platform_tier_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_slots" ADD CONSTRAINT "sport_event_slots_platform_pricing_profile_id_fkey" FOREIGN KEY ("platform_pricing_profile_id") REFERENCES "platform_pricing_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_participants" ADD CONSTRAINT "sport_event_participants_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_participants" ADD CONSTRAINT "sport_event_participants_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "sport_league_participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_participants" ADD CONSTRAINT "sport_event_participants_team_row_fkey" FOREIGN KEY ("sport_event_id", "team_sport_event_participant_id") REFERENCES "sport_event_participants"("sport_event_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_rounds" ADD CONSTRAINT "sport_event_rounds_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_rounds" ADD CONSTRAINT "sport_event_rounds_event_slot_fkey" FOREIGN KEY ("sport_event_id", "sport_event_slot_id") REFERENCES "sport_event_slots"("sport_event_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_matches" ADD CONSTRAINT "sport_event_round_matches_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_matches" ADD CONSTRAINT "sport_event_round_matches_sport_event_round_id_fkey" FOREIGN KEY ("sport_event_round_id") REFERENCES "sport_event_rounds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_matches" ADD CONSTRAINT "sport_event_round_matches_seed_group_id_fkey" FOREIGN KEY ("seed_group_id") REFERENCES "sport_league_competition_seed_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_matches" ADD CONSTRAINT "sport_event_round_matches_advances_to_match_id_fkey" FOREIGN KEY ("advances_to_match_id") REFERENCES "sport_event_round_matches"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_matches" ADD CONSTRAINT "sport_event_round_matches_loser_advances_to_fkey" FOREIGN KEY ("sport_event_id", "loser_advances_to_match_id") REFERENCES "sport_event_round_matches"("sport_event_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_sides" ADD CONSTRAINT "sport_event_round_match_sides_match_fkey" FOREIGN KEY ("sport_event_id", "sport_event_round_match_id") REFERENCES "sport_event_round_matches"("sport_event_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_sides" ADD CONSTRAINT "sport_event_round_match_sides_participant_fkey" FOREIGN KEY ("sport_event_id", "sport_event_participant_id") REFERENCES "sport_event_participants"("sport_event_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_games" ADD CONSTRAINT "sport_event_round_match_games_match_fkey" FOREIGN KEY ("sport_event_id", "sport_event_round_match_id") REFERENCES "sport_event_round_matches"("sport_event_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_games" ADD CONSTRAINT "sport_event_round_match_games_event_slot_fkey" FOREIGN KEY ("sport_event_id", "sport_event_slot_id") REFERENCES "sport_event_slots"("sport_event_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_games" ADD CONSTRAINT "sport_event_round_match_games_moved_to_game_id_fkey" FOREIGN KEY ("moved_to_game_id") REFERENCES "sport_event_round_match_games"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_provider_mappings" ADD CONSTRAINT "sport_event_round_match_game_provider_mappings_sport_event_fkey" FOREIGN KEY ("sport_event_round_match_game_id") REFERENCES "sport_event_round_match_games"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_provider_mappings" ADD CONSTRAINT "game_provider_mappings_mapping_fkey" FOREIGN KEY ("sport_league_id", "sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_player_stats" ADD CONSTRAINT "sport_event_round_match_game_player_stats_game_fkey" FOREIGN KEY ("sport_event_round_match_id", "sport_event_round_match_game_id") REFERENCES "sport_event_round_match_games"("sport_event_round_match_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_player_stats" ADD CONSTRAINT "sport_event_round_match_game_player_stats_side_fkey" FOREIGN KEY ("sport_event_round_match_id", "sport_event_round_match_side_id") REFERENCES "sport_event_round_match_sides"("sport_event_round_match_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_player_stats" ADD CONSTRAINT "sport_event_round_match_game_player_stats_player_fkey" FOREIGN KEY ("sport_league_id", "participant_id") REFERENCES "sport_league_participants"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_player_scores" ADD CONSTRAINT "sport_event_round_match_game_player_scores_game_fkey" FOREIGN KEY ("sport_event_round_match_id", "sport_event_round_match_game_id") REFERENCES "sport_event_round_match_games"("sport_event_round_match_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_player_scores" ADD CONSTRAINT "sport_event_round_match_game_player_scores_player_fkey" FOREIGN KEY ("sport_league_id", "participant_id") REFERENCES "sport_league_participants"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_player_scores" ADD CONSTRAINT "sport_event_round_match_game_player_scores_platform_scorin_fkey" FOREIGN KEY ("platform_scoring_profile_id") REFERENCES "platform_scoring_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_side_results" ADD CONSTRAINT "sport_event_round_match_game_side_results_game_fkey" FOREIGN KEY ("sport_event_round_match_id", "sport_event_round_match_game_id") REFERENCES "sport_event_round_match_games"("sport_event_round_match_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_side_results" ADD CONSTRAINT "sport_event_round_match_game_side_results_side_fkey" FOREIGN KEY ("sport_event_round_match_id", "sport_event_round_match_side_id") REFERENCES "sport_event_round_match_sides"("sport_event_round_match_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_side_result_period_scores" ADD CONSTRAINT "sport_event_round_match_game_side_result_period_scores_spo_fkey" FOREIGN KEY ("sport_event_round_match_game_side_result_id") REFERENCES "sport_event_round_match_game_side_results"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_participant_standings" ADD CONSTRAINT "sport_event_participant_standings_sport_event_participant__fkey" FOREIGN KEY ("sport_event_participant_id") REFERENCES "sport_event_participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_slot_tiers" ADD CONSTRAINT "sport_event_slot_tiers_sport_event_slot_id_fkey" FOREIGN KEY ("sport_event_slot_id") REFERENCES "sport_event_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_slot_participant_valuations" ADD CONSTRAINT "sport_event_slot_valuations_slot_fkey" FOREIGN KEY ("sport_event_id", "sport_event_slot_id") REFERENCES "sport_event_slots"("sport_event_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_slot_participant_valuations" ADD CONSTRAINT "sport_event_slot_valuations_field_row_fkey" FOREIGN KEY ("sport_event_id", "sport_event_participant_id") REFERENCES "sport_event_participants"("sport_event_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_slot_participant_valuations" ADD CONSTRAINT "sport_event_slot_valuations_tier_fkey" FOREIGN KEY ("sport_event_slot_id", "set_kind", "sport_event_slot_tier_id") REFERENCES "sport_event_slot_tiers"("sport_event_slot_id", "set_kind", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_leagues" ADD CONSTRAINT "provider_leagues_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_leagues" ADD CONSTRAINT "provider_leagues_sport_id_fkey" FOREIGN KEY ("sport_id") REFERENCES "sports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_sync_providers" ADD CONSTRAINT "sport_league_sync_providers_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_sync_providers" ADD CONSTRAINT "sport_league_sync_providers_mapping_fkey" FOREIGN KEY ("sport_league_id", "sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "sport_league_provider_mappings" ADD CONSTRAINT "sport_league_provider_mappings_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_provider_mappings" ADD CONSTRAINT "sport_league_provider_mappings_provider_league_id_fkey" FOREIGN KEY ("provider_league_id") REFERENCES "provider_leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_positions" ADD CONSTRAINT "sport_league_positions_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_position_provider_mappings" ADD CONSTRAINT "sport_league_position_provider_mappings_position_fkey" FOREIGN KEY ("sport_league_id", "sport_league_position_id") REFERENCES "sport_league_positions"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_position_provider_mappings" ADD CONSTRAINT "sport_league_position_provider_mappings_provider_mapping_fkey" FOREIGN KEY ("sport_league_id", "sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_conferences" ADD CONSTRAINT "sport_league_conferences_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_conference_divisions" ADD CONSTRAINT "sport_league_conference_divisions_conference_fkey" FOREIGN KEY ("sport_league_id", "conference_id") REFERENCES "sport_league_conferences"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_conference_provider_mappings" ADD CONSTRAINT "sport_league_conference_provider_mappings_conference_fkey" FOREIGN KEY ("sport_league_id", "conference_id") REFERENCES "sport_league_conferences"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_conference_provider_mappings" ADD CONSTRAINT "sport_league_conference_provider_mappings_provider_mapping_fkey" FOREIGN KEY ("sport_league_id", "sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_division_provider_mappings" ADD CONSTRAINT "sport_league_division_provider_mappings_division_fkey" FOREIGN KEY ("sport_league_id", "conference_id", "division_id") REFERENCES "sport_league_conference_divisions"("sport_league_id", "conference_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_division_provider_mappings" ADD CONSTRAINT "sport_league_division_provider_mappings_provider_mapping_fkey" FOREIGN KEY ("sport_league_id", "sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_provider_mapping_scored_formats" ADD CONSTRAINT "provider_scored_formats_provider_mapping_fkey" FOREIGN KEY ("sport_league_id", "sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_provider_session_type_mappings" ADD CONSTRAINT "provider_session_type_mappings_provider_mapping_fkey" FOREIGN KEY ("sport_league_id", "sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_phases" ADD CONSTRAINT "sport_league_phases_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competitions" ADD CONSTRAINT "sport_league_competitions_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competitions" ADD CONSTRAINT "sport_league_competitions_phase_fkey" FOREIGN KEY ("sport_league_id", "sport_league_phase_id", "league_phase") REFERENCES "sport_league_phases"("sport_league_id", "id", "phase") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competitions" ADD CONSTRAINT "sport_league_competitions_conference_fkey" FOREIGN KEY ("sport_league_id", "conference_id") REFERENCES "sport_league_conferences"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_seed_groups" ADD CONSTRAINT "sport_league_competition_seed_groups_competition_fkey" FOREIGN KEY ("sport_league_id", "sport_league_competition_id") REFERENCES "sport_league_competitions"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_seed_groups" ADD CONSTRAINT "sport_league_competition_seed_groups_conference_fkey" FOREIGN KEY ("sport_league_id", "conference_id") REFERENCES "sport_league_conferences"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_seed_group_provider_mappings" ADD CONSTRAINT "seed_group_provider_mappings_competition_fkey" FOREIGN KEY ("sport_league_id", "sport_league_competition_id") REFERENCES "sport_league_competitions"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_seed_group_provider_mappings" ADD CONSTRAINT "seed_group_provider_mappings_seed_group_fkey" FOREIGN KEY ("sport_league_competition_id", "seed_group_id") REFERENCES "sport_league_competition_seed_groups"("sport_league_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_seed_group_provider_mappings" ADD CONSTRAINT "seed_group_provider_mappings_provider_mapping_fkey" FOREIGN KEY ("sport_league_id", "sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_competition_slot_bracket_seats_slot_fkey" FOREIGN KEY ("sport_league_competition_id", "sport_league_competition_slot_id") REFERENCES "sport_league_competition_slots"("sport_league_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_competition_slot_bracket_seats_seed_group_fkey" FOREIGN KEY ("sport_league_competition_id", "seed_group_id") REFERENCES "sport_league_competition_seed_groups"("sport_league_competition_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_slots" ADD CONSTRAINT "sport_league_competition_slots_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_slots" ADD CONSTRAINT "sport_league_competition_slots_sport_league_id_sport_leagu_fkey" FOREIGN KEY ("sport_league_id", "sport_league_competition_id") REFERENCES "sport_league_competitions"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_slot_provider_mappings" ADD CONSTRAINT "competition_slot_provider_mappings_slot_fkey" FOREIGN KEY ("sport_league_id", "sport_league_competition_slot_id") REFERENCES "sport_league_competition_slots"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_slot_provider_mappings" ADD CONSTRAINT "competition_slot_provider_mappings_provider_mapping_fkey" FOREIGN KEY ("sport_league_id", "sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_seasons" ADD CONSTRAINT "sport_league_seasons_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_seasons" ADD CONSTRAINT "sport_league_seasons_championship_year_fkey" FOREIGN KEY ("championship_year") REFERENCES "championship_years"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_provider_mappings" ADD CONSTRAINT "sport_league_season_provider_mappings_season_fkey" FOREIGN KEY ("sport_league_id", "sport_league_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_provider_mappings" ADD CONSTRAINT "sport_league_season_provider_mappings_provider_mapping_fkey" FOREIGN KEY ("sport_league_id", "sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_phases" ADD CONSTRAINT "sport_league_season_phases_season_fkey" FOREIGN KEY ("sport_league_id", "sport_league_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_phases" ADD CONSTRAINT "sport_league_season_phases_phase_fkey" FOREIGN KEY ("sport_league_id", "sport_league_phase_id") REFERENCES "sport_league_phases"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competitions" ADD CONSTRAINT "sport_league_season_competitions_season_fkey" FOREIGN KEY ("sport_league_id", "sport_league_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competitions" ADD CONSTRAINT "sport_league_season_competitions_season_phase_fkey" FOREIGN KEY ("sport_league_season_id", "sport_league_phase_id") REFERENCES "sport_league_season_phases"("sport_league_season_id", "sport_league_phase_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competitions" ADD CONSTRAINT "sport_league_season_competitions_competition_fkey" FOREIGN KEY ("sport_league_phase_id", "sport_league_competition_id") REFERENCES "sport_league_competitions"("sport_league_phase_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competitions" ADD CONSTRAINT "sport_league_season_competitions_champion_fkey" FOREIGN KEY ("champion_participant_id") REFERENCES "sport_league_participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_seed_groups" ADD CONSTRAINT "sport_league_season_seed_groups_season_competition_fkey" FOREIGN KEY ("sport_league_competition_id", "sport_league_season_competition_id") REFERENCES "sport_league_season_competitions"("sport_league_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_seed_groups" ADD CONSTRAINT "sport_league_season_seed_groups_seed_group_fkey" FOREIGN KEY ("sport_league_competition_id", "seed_group_id") REFERENCES "sport_league_competition_seed_groups"("sport_league_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slots" ADD CONSTRAINT "sport_league_season_competition_slots_season_fkey" FOREIGN KEY ("sport_league_id", "sport_league_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slots" ADD CONSTRAINT "sport_league_season_competition_slots_season_competition_fkey" FOREIGN KEY ("sport_league_season_id", "sport_league_season_competition_id") REFERENCES "sport_league_season_competitions"("sport_league_season_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slots" ADD CONSTRAINT "sport_league_season_competition_slots_definition_fkey" FOREIGN KEY ("sport_league_id", "sport_league_competition_slot_id") REFERENCES "sport_league_competition_slots"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slots" ADD CONSTRAINT "sport_league_season_competition_slots_status_set_by_user_i_fkey" FOREIGN KEY ("status_set_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slot_poll_ranks" ADD CONSTRAINT "sport_league_season_competition_slot_poll_ranks_season_slo_fkey" FOREIGN KEY ("season_slot_id") REFERENCES "sport_league_season_competition_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slot_poll_ranks" ADD CONSTRAINT "sport_league_season_competition_slot_poll_ranks_participan_fkey" FOREIGN KEY ("participant_id") REFERENCES "sport_league_participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_season_slot_fkey" FOREIGN KEY ("sport_league_season_id", "sport_league_competition_slot_id", "sport_league_season_competition_id", "is_test_data", "sport_league_season_competition_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_season_id", "sport_league_competition_slot_id", "sport_league_season_competition_id", "is_test_data", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_definition_seat_fkey" FOREIGN KEY ("sport_league_competition_id", "sport_league_competition_slot_id", "definition_seat_id") REFERENCES "sport_league_competition_slot_bracket_seats"("sport_league_competition_id", "sport_league_competition_slot_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_seed_group_fkey" FOREIGN KEY ("sport_league_competition_id", "seed_group_id") REFERENCES "sport_league_competition_seed_groups"("sport_league_competition_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_season_team_fkey" FOREIGN KEY ("sport_league_season_id", "season_team_id") REFERENCES "sport_league_season_teams"("sport_league_season_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_play_in_links" ADD CONSTRAINT "sport_league_competition_play_in_links_slot_fkey" FOREIGN KEY ("sport_league_competition_id", "slot_id") REFERENCES "sport_league_competition_slots"("sport_league_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_play_in_links" ADD CONSTRAINT "sport_league_competition_play_in_links_to_seat_fkey" FOREIGN KEY ("sport_league_competition_id", "to_definition_seat_id") REFERENCES "sport_league_competition_slot_bracket_seats"("sport_league_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_play_in_links" ADD CONSTRAINT "sport_league_season_play_in_links_season_slot_fkey" FOREIGN KEY ("sport_league_season_competition_id", "season_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_season_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_play_in_links" ADD CONSTRAINT "sport_league_season_play_in_links_to_seat_fkey" FOREIGN KEY ("sport_league_season_competition_id", "to_season_seat_id") REFERENCES "sport_league_season_competition_slot_bracket_seats"("sport_league_season_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_play_in_links" ADD CONSTRAINT "sport_league_season_play_in_links_definition_link_fkey" FOREIGN KEY ("definition_link_id") REFERENCES "sport_league_competition_play_in_links"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slot_provider_mappings" ADD CONSTRAINT "season_competition_slot_provider_mappings_slot_fkey" FOREIGN KEY ("sport_league_id", "sport_league_season_competition_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slot_provider_mappings" ADD CONSTRAINT "season_competition_slot_provider_mappings_mapping_fkey" FOREIGN KEY ("sport_league_id", "sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slot_game_provider_mappings" ADD CONSTRAINT "season_slot_game_provider_mappings_slot_fkey" FOREIGN KEY ("sport_league_id", "sport_league_season_competition_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slot_game_provider_mappings" ADD CONSTRAINT "season_slot_game_provider_mappings_mapping_fkey" FOREIGN KEY ("sport_league_id", "sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_league_sync_expectations" ADD CONSTRAINT "provider_league_sync_expectations_provider_league_id_fkey" FOREIGN KEY ("provider_league_id") REFERENCES "provider_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_documents" ADD CONSTRAINT "provider_documents_provider_league_id_fkey" FOREIGN KEY ("provider_league_id") REFERENCES "provider_leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_documents" ADD CONSTRAINT "provider_documents_loaded_by_user_id_fkey" FOREIGN KEY ("loaded_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_runs" ADD CONSTRAINT "provider_sync_runs_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_runs" ADD CONSTRAINT "provider_sync_runs_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_runs" ADD CONSTRAINT "provider_sync_runs_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_sport_event_round_match_game_id_fkey" FOREIGN KEY ("sport_event_round_match_game_id") REFERENCES "sport_event_round_match_games"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_side_result_fkey" FOREIGN KEY ("sport_event_round_match_game_side_result_id") REFERENCES "sport_event_round_match_game_side_results"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_player_stat_fkey" FOREIGN KEY ("sport_event_round_match_game_player_stat_id") REFERENCES "sport_event_round_match_game_player_stats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_sport_event_participant_id_fkey" FOREIGN KEY ("sport_event_participant_id") REFERENCES "sport_event_participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_sport_league_season_id_fkey" FOREIGN KEY ("sport_league_season_id") REFERENCES "sport_league_seasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_season_slot_id_fkey" FOREIGN KEY ("season_slot_id") REFERENCES "sport_league_season_competition_slots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "sport_league_participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_valuation_fkey" FOREIGN KEY ("sport_event_slot_participant_valuation_id") REFERENCES "sport_event_slot_participant_valuations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_entered_by_user_id_fkey" FOREIGN KEY ("entered_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_kept_by_user_id_fkey" FOREIGN KEY ("kept_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_closed_by_user_id_fkey" FOREIGN KEY ("closed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_sync_run_id_fkey" FOREIGN KEY ("sync_run_id") REFERENCES "provider_sync_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_status_changed_by_user_id_fkey" FOREIGN KEY ("status_changed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_participant_id_fkey" FOREIGN KEY ("sport_league_id", "participant_id") REFERENCES "sport_league_participants"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_season_slot_id_fkey" FOREIGN KEY ("sport_league_id", "season_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_cup_id_fkey" FOREIGN KEY ("sport_league_id", "cup_id") REFERENCES "cups"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_admin_override_id_fkey" FOREIGN KEY ("admin_override_id") REFERENCES "admin_overrides"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_sport_league_competition_id_fkey" FOREIGN KEY ("sport_league_id", "sport_league_competition_id") REFERENCES "sport_league_competitions"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_sport_league_season_id_fkey" FOREIGN KEY ("sport_league_id", "sport_league_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_sport_event_round_match_id_fkey" FOREIGN KEY ("sport_event_id", "sport_event_round_match_id") REFERENCES "sport_event_round_matches"("sport_event_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_runtime_configs" ADD CONSTRAINT "platform_runtime_configs_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "background_jobs" ADD CONSTRAINT "background_jobs_started_by_user_id_fkey" FOREIGN KEY ("started_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "background_jobs" ADD CONSTRAINT "background_jobs_closed_by_user_id_fkey" FOREIGN KEY ("closed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_runtime_config_history" ADD CONSTRAINT "platform_runtime_config_history_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_opt_outs" ADD CONSTRAINT "email_opt_outs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- What schema.prisma cannot declare. Everything above is generated from the schema (bar the
-- extensions); everything below was built by the pre-squash history by hand and is kept here
-- verbatim from that database.
-- ---------------------------------------------------------------------------------------------

-- Partial unique indexes.
CREATE UNIQUE INDEX admin_overrides_standing_event_key ON public.admin_overrides USING btree (fact, sport_event_id) WHERE ((status <> 'CLOSED'::"PrismaAdminOverrideStatus") AND (sport_event_id IS NOT NULL));
CREATE UNIQUE INDEX admin_overrides_standing_field_row_key ON public.admin_overrides USING btree (fact, sport_event_participant_id) WHERE ((status <> 'CLOSED'::"PrismaAdminOverrideStatus") AND (sport_event_participant_id IS NOT NULL));
CREATE UNIQUE INDEX admin_overrides_standing_game_key ON public.admin_overrides USING btree (fact, sport_event_round_match_game_id) WHERE ((status <> 'CLOSED'::"PrismaAdminOverrideStatus") AND (sport_event_round_match_game_id IS NOT NULL));
CREATE UNIQUE INDEX admin_overrides_standing_participant_key ON public.admin_overrides USING btree (fact, participant_id) WHERE ((status <> 'CLOSED'::"PrismaAdminOverrideStatus") AND (participant_id IS NOT NULL));
CREATE UNIQUE INDEX admin_overrides_standing_player_stat_key ON public.admin_overrides USING btree (fact, sport_event_round_match_game_player_stat_id) WHERE ((status <> 'CLOSED'::"PrismaAdminOverrideStatus") AND (sport_event_round_match_game_player_stat_id IS NOT NULL));
CREATE UNIQUE INDEX admin_overrides_standing_season_key ON public.admin_overrides USING btree (fact, sport_league_season_id) WHERE ((status <> 'CLOSED'::"PrismaAdminOverrideStatus") AND (sport_league_season_id IS NOT NULL));
CREATE UNIQUE INDEX admin_overrides_standing_season_slot_key ON public.admin_overrides USING btree (fact, season_slot_id) WHERE ((status <> 'CLOSED'::"PrismaAdminOverrideStatus") AND (season_slot_id IS NOT NULL));
CREATE UNIQUE INDEX admin_overrides_standing_side_result_key ON public.admin_overrides USING btree (fact, sport_event_round_match_game_side_result_id) WHERE ((status <> 'CLOSED'::"PrismaAdminOverrideStatus") AND (sport_event_round_match_game_side_result_id IS NOT NULL));
CREATE UNIQUE INDEX admin_overrides_standing_valuation_key ON public.admin_overrides USING btree (fact, sport_event_slot_participant_valuation_id) WHERE ((status <> 'CLOSED'::"PrismaAdminOverrideStatus") AND (sport_event_slot_participant_valuation_id IS NOT NULL));
CREATE UNIQUE INDEX contest_config_templates_one_default ON public.contest_config_templates USING btree (sport_league_id, contest_type) WHERE is_default;
CREATE UNIQUE INDEX event_page_offers_one_primary_key ON public.event_page_offers USING btree (event_page_id) WHERE is_primary;
CREATE UNIQUE INDEX league_invitations_one_pending_per_email ON public.league_invitations USING btree (league_id, email) WHERE (status = 'PENDING'::"PrismaLeagueInvitationStatus");
CREATE UNIQUE INDEX provider_sync_findings_one_per_override ON public.provider_sync_findings USING btree (kind, admin_override_id) WHERE (admin_override_id IS NOT NULL);
CREATE UNIQUE INDEX competition_slot_provider_mappings_one_per_provider ON public.sport_league_competition_slot_provider_mappings USING btree (sport_league_competition_slot_id, sport_league_provider_mapping_id) WHERE (match_type <> 'NAME_PATTERN'::"PrismaSlotProviderMatchType");
CREATE UNIQUE INDEX competition_slot_provider_mappings_season_place_key ON public.sport_league_competition_slot_provider_mappings USING btree (sport_league_provider_mapping_id, provider_season_type, provider_place) NULLS NOT DISTINCT WHERE (match_type = 'SEASON_PLACE'::"PrismaSlotProviderMatchType");
CREATE UNIQUE INDEX sport_league_competition_slots_one_of_kind ON public.sport_league_competition_slots USING btree (sport_league_competition_id, slot_kind) WHERE (slot_kind <> ALL (ARRAY['WEEK'::"PrismaSlotKind", 'TOURNAMENT'::"PrismaSlotKind"]));
CREATE UNIQUE INDEX sport_league_competition_slots_one_week ON public.sport_league_competition_slots USING btree (sport_league_competition_id, week_number) WHERE (slot_kind = 'WEEK'::"PrismaSlotKind");
CREATE UNIQUE INDEX sport_league_season_slot_bracket_seats_competition_team_key ON public.sport_league_season_competition_slot_bracket_seats USING btree (sport_league_season_competition_id, season_team_id) WHERE (NOT is_test_data);
CREATE UNIQUE INDEX sport_league_season_competition_slots_one_synced ON public.sport_league_season_competition_slots USING btree (sport_league_season_id, sport_league_competition_slot_id) WHERE (NOT is_test_data);
CREATE UNIQUE INDEX sport_league_season_competition_slots_test_label_key ON public.sport_league_season_competition_slots USING btree (sport_league_season_id, sport_league_competition_slot_id, label) WHERE is_test_data;
CREATE UNIQUE INDEX squad_owner_invitations_one_pending_per_email ON public.squad_owner_invitations USING btree (league_id, email) WHERE (status = 'PENDING'::"PrismaSquadOwnerInvitationStatus");

-- Unique indexes that treat nulls as equal (NULLS NOT DISTINCT); schema.prisma cannot say so.
DROP INDEX "provider_sync_findings_subject_key";
CREATE UNIQUE INDEX provider_sync_findings_subject_key ON public.provider_sync_findings USING btree (kind, sport_league_id, sport_event_id, provider_id, provider_value, provider_season_type, provider_place, sync_kind, participant_id, season_slot_id, cup_id, admin_override_id, sport_league_competition_id, sport_league_season_id, sport_event_round_match_id) NULLS NOT DISTINCT;

-- CHECK constraints.
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_closed_fields CHECK ((((status = 'CLOSED'::"PrismaAdminOverrideStatus") = (closed_at IS NOT NULL)) AND ((status = 'CLOSED'::"PrismaAdminOverrideStatus") = (close_reason IS NOT NULL))));
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_closed_value_only_closed CHECK (((status = 'CLOSED'::"PrismaAdminOverrideStatus") OR (closed_value IS NULL)));
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_event_subject CHECK ((((fact)::text = ANY (ARRAY['EVENT_NAME'::text, 'EVENT_VENUE'::text, 'EVENT_LOCATION'::text])) = (sport_event_id IS NOT NULL)));
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_field_row_subject CHECK ((((fact)::text = ANY (ARRAY['FIELD_ROW_RANKING'::text, 'FIELD_ROW_SEED'::text, 'FIELD_ROW_ODDS_TO_WIN'::text, 'FIELD_ROW_STATUS'::text, 'FIELD_ROW_PLACE'::text])) = (sport_event_participant_id IS NOT NULL)));
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_fill_holds_no_feed_value CHECK (((kind <> 'FILL'::"PrismaAdminOverrideKind") OR (held_feed_value IS NULL)));
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_held_feed_value_at CHECK (((held_feed_value IS NULL) = (held_feed_value_at IS NULL)));
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_kept_fields CHECK (((status <> 'KEPT_OVER_FEED'::"PrismaAdminOverrideStatus") OR ((kind = 'CORRECTION'::"PrismaAdminOverrideKind") AND (kept_at IS NOT NULL) AND (kept_note IS NOT NULL) AND (length(btrim(kept_note)) > 0) AND (kept_against_feed_value IS NOT NULL))));
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_kickoff_subject CHECK ((((fact)::text = ANY (ARRAY['GAME_KICKOFF'::text, 'GAME_STATUS'::text])) = (sport_event_round_match_game_id IS NOT NULL)));
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_note_required CHECK ((length(btrim(note)) > 0));
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_one_subject CHECK ((num_nonnulls(sport_event_round_match_game_id, sport_event_round_match_game_side_result_id, sport_event_round_match_game_player_stat_id, sport_event_participant_id, sport_league_season_id, participant_id, sport_event_slot_participant_valuation_id, sport_event_id, season_slot_id) = 1));
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_participant_subject CHECK ((((fact)::text = ANY (ARRAY['PARTICIPANT_NAME'::text, 'PARTICIPANT_NATIONALITY'::text, 'PARTICIPANT_STATUS'::text])) = (participant_id IS NOT NULL)));
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_player_stat_subject CHECK ((((fact)::text = 'GAME_PLAYER_STAT'::text) = (sport_event_round_match_game_player_stat_id IS NOT NULL)));
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_season_slot_subject CHECK ((((fact)::text = ANY (ARRAY['SEASON_SLOT_START'::text, 'WEEK_POLL'::text])) = (season_slot_id IS NOT NULL)));
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_season_subject CHECK ((((fact)::text = 'SEASON_SCHEDULE_STATE'::text) = (sport_league_season_id IS NOT NULL)));
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_side_result_subject CHECK ((((fact)::text = ANY (ARRAY['GAME_PERIOD_SCORES'::text, 'GAME_SIDE_SCORE'::text, 'STROKE_PLAY_ROUND'::text, 'RACE_RESULT'::text])) = (sport_event_round_match_game_side_result_id IS NOT NULL)));
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_valuation_subject CHECK ((((fact)::text = ANY (ARRAY['SLOT_VALUATION_TIER'::text, 'SLOT_VALUATION_PRICE'::text])) = (sport_event_slot_participant_valuation_id IS NOT NULL)));
ALTER TABLE background_jobs ADD CONSTRAINT background_jobs_closed_at_check CHECK ((((status)::text = 'CLOSED'::text) = (closed_at IS NOT NULL)));
ALTER TABLE background_jobs ADD CONSTRAINT background_jobs_completed_when_finished CHECK (((status <> ALL (ARRAY['SUCCEEDED'::"PrismaBackgroundJobStatus", 'FAILED'::"PrismaBackgroundJobStatus"])) OR (completed_at IS NOT NULL)));
ALTER TABLE background_jobs ADD CONSTRAINT background_jobs_leased_when_running CHECK (((status <> 'RUNNING'::"PrismaBackgroundJobStatus") OR (lease_until IS NOT NULL)));
ALTER TABLE background_jobs ADD CONSTRAINT background_jobs_subject_check CHECK (((subject_kind IS NULL) = (subject_id IS NULL)));
ALTER TABLE contest_config_templates ADD CONSTRAINT contest_config_templates_configuration_kind_check CHECK ((configuration_kind = 'TEMPLATE'::"PrismaContestConfigurationKind"));
ALTER TABLE contest_config_templates ADD CONSTRAINT contest_config_templates_max_entries_per_squad_check CHECK (((max_entries_per_squad IS NULL) OR (max_entries_per_squad >= 1)));
ALTER TABLE contest_configurations ADD CONSTRAINT contest_configurations_configuration_kind_check CHECK ((configuration_kind = 'CONTEST'::"PrismaContestConfigurationKind"));
ALTER TABLE contest_entry_pick_results ADD CONSTRAINT contest_entry_pick_results_scored_value_check CHECK (((result = 'NOT_SCORED'::"PrismaRosterPickResult") = (scored_value IS NULL)));
ALTER TABLE contest_entry_round_match_predictions ADD CONSTRAINT contest_entry_round_match_predictions_confidence_positive CHECK (((confidence IS NULL) OR (confidence >= 1)));
ALTER TABLE contest_entry_round_match_predictions ADD CONSTRAINT contest_entry_round_match_predictions_holder_check CHECK ((num_nonnulls(sport_event_participant_id, fed_season_seat_id) = 1));
ALTER TABLE contest_entry_round_match_predictions ADD CONSTRAINT contest_entry_round_match_predictions_settled_points_check CHECK (((settled_points IS NULL) OR (settled_result IS NOT NULL)));
ALTER TABLE contest_entry_round_match_predictions ADD CONSTRAINT contest_entry_round_match_predictions_settled_team_check CHECK (((settled_result IS NULL) = (settled_sport_event_participant_id IS NULL)));
ALTER TABLE contest_entry_round_match_predictions ADD CONSTRAINT contest_entry_round_match_predictions_void_together CHECK (((voided_at IS NULL) = (void_reason IS NULL)));
ALTER TABLE contest_entry_season_team_pick_results ADD CONSTRAINT contest_entry_season_team_pick_results_scored_value_check CHECK (((result = 'NOT_SCORED'::"PrismaRosterPickResult") = (scored_value IS NULL)));
ALTER TABLE contest_entry_squares ADD CONSTRAINT contest_entry_squares_position_check CHECK (((row_index >= 0) AND (row_index <= 9) AND ((column_index >= 0) AND (column_index <= 9))));
ALTER TABLE contest_expansions ADD CONSTRAINT contest_expansions_entries_per_contest_positive CHECK ((entries_per_contest >= 1));
ALTER TABLE contest_rules_budget_picks ADD CONSTRAINT contest_rules_budget_picks_range_check CHECK (((roster_size >= 1) AND (roster_size <= 12) AND (counted_scores >= 1)));
ALTER TABLE contest_rules_budget_picks ADD CONSTRAINT contest_rules_budget_picks_type_check CHECK ((contest_type = 'BUDGET_PICK'::"PrismaContestType"));
ALTER TABLE contest_rules_pick_ems ADD CONSTRAINT contest_rules_pick_ems_ranked_top_n_check CHECK (((ranked_top_n IS NULL) OR (ranked_top_n >= 1)));
ALTER TABLE contest_rules_pick_ems ADD CONSTRAINT contest_rules_pick_ems_type_check CHECK ((contest_type = 'PICK_EM'::"PrismaContestType"));
ALTER TABLE contest_rules_random_draws ADD CONSTRAINT contest_rules_random_draws_range_check CHECK (((picks_per_entry >= 1) AND (picks_per_entry <= 12) AND (counted_scores >= 1)));
ALTER TABLE contest_rules_random_draws ADD CONSTRAINT contest_rules_random_draws_type_check CHECK ((contest_type = 'RANDOM_DRAW'::"PrismaContestType"));
ALTER TABLE contest_rules_squares ADD CONSTRAINT contest_rules_squares_range_check CHECK (((max_squares_per_entry >= 1) AND (max_squares_per_entry <= 100)));
ALTER TABLE contest_rules_squares ADD CONSTRAINT contest_rules_squares_type_check CHECK ((contest_type = 'SQUARES'::"PrismaContestType"));
ALTER TABLE contest_rules_survivors ADD CONSTRAINT contest_rules_survivors_range_check CHECK (((lives >= 1) AND (lives <= 2)));
ALTER TABLE contest_rules_survivors ADD CONSTRAINT contest_rules_survivors_type_check CHECK ((contest_type = 'SURVIVOR'::"PrismaContestType"));
ALTER TABLE contest_rules_tier_picks ADD CONSTRAINT contest_rules_tier_picks_range_check CHECK (((picks_per_tier >= 1) AND (counted_scores >= 1)));
ALTER TABLE contest_rules_tier_picks ADD CONSTRAINT contest_rules_tier_picks_type_check CHECK ((contest_type = ANY (ARRAY['TIERED'::"PrismaContestType", 'CLUTCH_CARD'::"PrismaContestType"])));
ALTER TABLE contest_scoring_finish_place_points ADD CONSTRAINT contest_scoring_finish_place_points_range_check CHECK (((place >= 1) AND (points >= 0)));
ALTER TABLE contest_scoring_finish_points ADD CONSTRAINT contest_scoring_finish_points_definition_check CHECK ((scoring_definition = 'FINISH_POSITION_POINTS'::"PrismaScoringDefinition"));
ALTER TABLE contest_scoring_finish_points ADD CONSTRAINT contest_scoring_finish_points_range_check CHECK ((did_not_finish_points >= 0));
ALTER TABLE contest_scoring_game_points ADD CONSTRAINT contest_scoring_game_points_correct_pick_check CHECK (((scoring_definition <> 'CORRECT_PICK'::"PrismaScoringDefinition") OR ((round_multiplier = 1) AND (upset_bonus_per_seed = 0))));
ALTER TABLE contest_scoring_game_points ADD CONSTRAINT contest_scoring_game_points_definition_check CHECK ((scoring_definition = ANY (ARRAY['KNOCKOUT_ROUND_POINTS'::"PrismaScoringDefinition", 'CORRECT_PICK'::"PrismaScoringDefinition"])));
ALTER TABLE contest_scoring_game_points ADD CONSTRAINT contest_scoring_game_points_knockout_straight_up_check CHECK (((scoring_definition <> 'KNOCKOUT_ROUND_POINTS'::"PrismaScoringDefinition") OR (pick_basis = 'STRAIGHT_UP'::"PrismaGamePickBasis")));
ALTER TABLE contest_scoring_game_points ADD CONSTRAINT contest_scoring_game_points_non_knockout_check CHECK (((non_knockout_points_per_win IS NULL) OR ((non_knockout_points_per_win >= 1) AND (scoring_definition = 'KNOCKOUT_ROUND_POINTS'::"PrismaScoringDefinition"))));
ALTER TABLE contest_scoring_game_points ADD CONSTRAINT contest_scoring_game_points_range_check CHECK (((points_per_win >= 1) AND (round_multiplier >= 1) AND (upset_bonus_per_seed >= 0)));
ALTER TABLE contest_scoring_strokes_to_par ADD CONSTRAINT contest_scoring_strokes_to_par_definition_check CHECK ((scoring_definition = 'STROKES_TO_PAR_TOTAL'::"PrismaScoringDefinition"));
ALTER TABLE contest_scoring_strokes_to_par ADD CONSTRAINT contest_scoring_strokes_to_par_range_check CHECK (((unplayed_round_to_par >= 0) AND (unplayed_round_to_par <= 20)));
ALTER TABLE contest_scoring_tiebreakers ADD CONSTRAINT contest_scoring_tiebreakers_range_check CHECK ((min <= max));
ALTER TABLE contest_squares_draws ADD CONSTRAINT contest_squares_draws_digits_check CHECK (((array_length(row_digits, 1) = 10) AND (row_digits @> ARRAY[0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) AND (array_length(column_digits, 1) = 10) AND (column_digits @> ARRAY[0, 1, 2, 3, 4, 5, 6, 7, 8, 9])));
ALTER TABLE cups ADD CONSTRAINT cups_crowned_check CHECK ((((status = 'CROWNED'::"PrismaCupStatus") = (crowned_at IS NOT NULL)) AND ((status = 'CROWNED'::"PrismaCupStatus") = (crowned_points_profile_id IS NOT NULL)) AND ((status = 'CROWNED'::"PrismaCupStatus") = (crowned_championship_year IS NOT NULL)) AND ((status = 'CROWNED'::"PrismaCupStatus") = (crowned_sport_league_name IS NOT NULL)) AND ((status = 'CROWNED'::"PrismaCupStatus") = (crowned_name_kind IS NOT NULL)) AND ((status = 'CROWNED'::"PrismaCupStatus") OR (crowned_proper_name IS NULL))));
ALTER TABLE email_messages ADD CONSTRAINT email_messages_admin_copy_subject_check CHECK (((admin_copy_of_email_message_id IS NULL) OR (subject_kind = 'NONE'::"PrismaEmailSubjectKind")));
ALTER TABLE email_messages ADD CONSTRAINT email_messages_due_when_queued CHECK (((status <> ALL (ARRAY['QUEUED'::"PrismaEmailMessageStatus", 'SENDING'::"PrismaEmailMessageStatus"])) OR (next_attempt_at IS NOT NULL)));
ALTER TABLE email_messages ADD CONSTRAINT email_messages_skip_reason_when_skipped CHECK (((status = 'SKIPPED'::"PrismaEmailMessageStatus") = (skip_reason IS NOT NULL)));
ALTER TABLE email_messages ADD CONSTRAINT email_messages_subject_kind_check CHECK (((((subject_kind)::text = 'NONE'::text) AND (((template_key)::text = ANY (ARRAY['PASSWORD_CHANGED'::text, 'EMAIL_TEST'::text])) OR (admin_copy_of_email_message_id IS NOT NULL))) OR ((((template_key)::text = 'LEAGUE_MEMBER_INVITE'::text) AND ((subject_kind)::text = 'LEAGUE_INVITATION_CODE'::text)) OR (((template_key)::text = 'LEAGUE_JOIN_SUCCESS'::text) AND ((subject_kind)::text = 'LEAGUE_INVITATION'::text)) OR (((template_key)::text = 'SQUAD_OWNER_INVITE'::text) AND ((subject_kind)::text = 'OWNER_INVITATION_CODE'::text)) OR (((template_key)::text = 'SQUAD_OWNER_ADDED'::text) AND ((subject_kind)::text = 'OWNER_INVITATION'::text)) OR (((template_key)::text = 'PASSWORD_RESET'::text) AND ((subject_kind)::text = 'PASSWORD_RESET_TOKEN'::text)) OR (((template_key)::text = 'EMAIL_CHANGED'::text) AND ((subject_kind)::text = 'EMAIL_CHANGE_UNDO_TOKEN'::text)) OR (((template_key)::text = 'YEAR_IN_REVIEW'::text) AND ((subject_kind)::text = 'LEAGUE_YEAR'::text)) OR (((template_key)::text = 'CONTEST_ENTRY_COMPLETED'::text) AND ((subject_kind)::text = 'ENTRY'::text)) OR (((template_key)::text = 'CONTEST_ENTRY_COMPLETED'::text) AND ((subject_kind)::text = 'ENTRY_SUBMISSION'::text)) OR (((template_key)::text = 'CONTEST_OPENED'::text) AND ((subject_kind)::text = 'CONTEST'::text)) OR (((template_key)::text = 'CONTEST_RESULTS'::text) AND ((subject_kind)::text = 'CONTEST'::text)) OR (((template_key)::text = 'CONTEST_NOT_OPEN'::text) AND ((subject_kind)::text = 'CONTEST'::text)) OR (((template_key)::text = 'CONTEST_STARTED_SUMMARY'::text) AND ((subject_kind)::text = 'CONTEST_EVENT'::text)) OR (((template_key)::text = 'CONTEST_STANDINGS'::text) AND ((subject_kind)::text = 'CONTEST_EVENT'::text)) OR (((template_key)::text = 'CONTEST_STANDINGS'::text) AND ((subject_kind)::text = 'CONTEST_ROUND'::text)) OR (((template_key)::text = 'CONTEST_STANDINGS'::text) AND ((subject_kind)::text = 'CONTEST_SLOT'::text)) OR (((template_key)::text = 'CONTEST_EXPANDED'::text) AND ((subject_kind)::text = 'CONTEST_ENTRIES_LIMIT'::text)) OR (((template_key)::text = 'CONTEST_RESULTS_CORRECTED'::text) AND ((subject_kind)::text = 'CONTEST_RESETTLE'::text)) OR (((template_key)::text = 'CONTEST_EVENT_CHANGED'::text) AND ((subject_kind)::text = 'CONTEST_EVENT_RESCHEDULED'::text)) OR (((template_key)::text = 'CONTEST_EVENT_CHANGED'::text) AND ((subject_kind)::text = 'CONTEST_EVENT_START'::text)) OR (((template_key)::text = 'CONTEST_EVENT_CHANGED'::text) AND ((subject_kind)::text = 'CONTEST_TIEBREAKER_GAME'::text)) OR (((template_key)::text = 'CONTEST_ENTRY_REMINDER'::text) AND ((subject_kind)::text = 'CONTEST_SLOT_COUNTDOWN'::text)) OR (((template_key)::text = 'CONTEST_ENTRY_REMINDER'::text) AND ((subject_kind)::text = 'CONTEST_EVENT_COUNTDOWN'::text)) OR ((((template_key)::text = 'CONTEST_ENTRY_REMINDER'::text) AND ((subject_kind)::text = 'CONTEST_SLOT'::text)) OR (((template_key)::text = 'CONTEST_ENTRY_REMINDER'::text) AND ((subject_kind)::text = 'CONTEST_ENTRY_REMINDER_SEND'::text))) OR (((template_key)::text = 'EVENT_COMING_UP'::text) AND ((subject_kind)::text = 'LEAGUE_SLOT_SET'::text)) OR (((template_key)::text = 'EVENT_READY_FOR_CONTESTS'::text) AND ((subject_kind)::text = 'LEAGUE_SLOT_SET'::text)) OR (((template_key)::text = 'EVENT_WEEKLY_DIGEST'::text) AND ((subject_kind)::text = 'LEAGUE_DAY'::text)) OR (((template_key)::text = 'LEAGUE_MEMBER_JOINED'::text) AND ((subject_kind)::text = 'LEAGUE_MEMBERSHIP'::text)) OR (((template_key)::text = 'LEAGUE_MEMBER_JOINED'::text) AND ((subject_kind)::text = 'LEAGUE_DAY'::text)) OR (((template_key)::text = 'LEAGUE_PLAN_PREVIEW_ENDING'::text) AND ((subject_kind)::text = 'LEAGUE_PLAN_RENEWAL'::text)) OR (((template_key)::text = 'EVENT_STILL_DRAFT'::text) AND ((subject_kind)::text = 'EVENT_COUNTDOWN'::text)) OR (((template_key)::text = 'SLOT_RESETTLED_AUTOMATICALLY'::text) AND ((subject_kind)::text = 'SLOT_RESETTLE'::text)) OR (((template_key)::text = 'CONTEST_EVENT_CHANGED'::text) AND ((subject_kind)::text = 'CONTEST_LOCK_MOVED'::text))))) NOT VALID;
ALTER TABLE email_subject_contest_entries_limits ADD CONSTRAINT email_subject_contest_entries_limits_subject_kind_check CHECK ((subject_kind = 'CONTEST_ENTRIES_LIMIT'::"PrismaEmailSubjectKind"));
ALTER TABLE email_subject_contest_entry_reminder_sends ADD CONSTRAINT email_subject_contest_entry_reminder_sends_subject_kind_check CHECK (((subject_kind)::text = 'CONTEST_ENTRY_REMINDER_SEND'::text));
ALTER TABLE email_subject_contest_event_countdowns ADD CONSTRAINT email_subject_contest_event_countdowns_subject_kind_check CHECK (((subject_kind)::text = 'CONTEST_EVENT_COUNTDOWN'::text));
ALTER TABLE email_subject_contest_event_reschedules ADD CONSTRAINT email_subject_contest_event_reschedules_subject_kind_check CHECK (((subject_kind)::text = 'CONTEST_EVENT_RESCHEDULED'::text));
ALTER TABLE email_subject_contest_event_starts ADD CONSTRAINT email_subject_contest_event_starts_subject_kind_check CHECK (((subject_kind)::text = 'CONTEST_EVENT_START'::text));
ALTER TABLE email_subject_contest_events ADD CONSTRAINT email_subject_contest_events_subject_kind_check CHECK ((subject_kind = 'CONTEST_EVENT'::"PrismaEmailSubjectKind"));
ALTER TABLE email_subject_contest_lock_moves ADD CONSTRAINT email_subject_contest_lock_moves_subject_kind_check CHECK (((subject_kind)::text = 'CONTEST_LOCK_MOVED'::text));
ALTER TABLE email_subject_contest_resettles ADD CONSTRAINT email_subject_contest_resettles_subject_kind_check CHECK ((subject_kind = 'CONTEST_RESETTLE'::"PrismaEmailSubjectKind"));
ALTER TABLE email_subject_contest_rounds ADD CONSTRAINT email_subject_contest_rounds_subject_kind_check CHECK (((subject_kind)::text = 'CONTEST_ROUND'::text));
ALTER TABLE email_subject_contest_slot_countdowns ADD CONSTRAINT email_subject_contest_slot_countdowns_subject_kind_check CHECK (((subject_kind)::text = 'CONTEST_SLOT_COUNTDOWN'::text));
ALTER TABLE email_subject_contest_slots ADD CONSTRAINT email_subject_contest_slots_subject_kind_check CHECK (((subject_kind)::text = 'CONTEST_SLOT'::text));
ALTER TABLE email_subject_contest_tiebreaker_games ADD CONSTRAINT email_subject_contest_tiebreaker_games_subject_kind_check CHECK (((subject_kind)::text = 'CONTEST_TIEBREAKER_GAME'::text));
ALTER TABLE email_subject_contests ADD CONSTRAINT email_subject_contests_subject_kind_check CHECK ((subject_kind = 'CONTEST'::"PrismaEmailSubjectKind"));
ALTER TABLE email_subject_email_change_undo_tokens ADD CONSTRAINT email_subject_email_change_undo_tokens_subject_kind_check CHECK ((subject_kind = 'EMAIL_CHANGE_UNDO_TOKEN'::"PrismaEmailSubjectKind"));
ALTER TABLE email_subject_entries ADD CONSTRAINT email_subject_entries_subject_kind_check CHECK ((subject_kind = 'ENTRY'::"PrismaEmailSubjectKind"));
ALTER TABLE email_subject_entry_submissions ADD CONSTRAINT email_subject_entry_submissions_subject_kind_check CHECK ((subject_kind = 'ENTRY_SUBMISSION'::"PrismaEmailSubjectKind"));
ALTER TABLE email_subject_event_countdowns ADD CONSTRAINT email_subject_event_countdowns_subject_kind_check CHECK (((subject_kind)::text = 'EVENT_COUNTDOWN'::text));
ALTER TABLE email_subject_league_days ADD CONSTRAINT email_subject_league_days_subject_kind_check CHECK (((subject_kind)::text = 'LEAGUE_DAY'::text));
ALTER TABLE email_subject_league_invitation_codes ADD CONSTRAINT email_subject_league_invitation_codes_subject_kind_check CHECK ((subject_kind = 'LEAGUE_INVITATION_CODE'::"PrismaEmailSubjectKind"));
ALTER TABLE email_subject_league_invitations ADD CONSTRAINT email_subject_league_invitations_subject_kind_check CHECK ((subject_kind = 'LEAGUE_INVITATION'::"PrismaEmailSubjectKind"));
ALTER TABLE email_subject_league_memberships ADD CONSTRAINT email_subject_league_memberships_subject_kind_check CHECK (((subject_kind)::text = 'LEAGUE_MEMBERSHIP'::text));
ALTER TABLE email_subject_league_plan_renewals ADD CONSTRAINT email_subject_league_plan_renewals_subject_kind_check CHECK (((subject_kind)::text = 'LEAGUE_PLAN_RENEWAL'::text));
ALTER TABLE email_subject_league_slot_sets ADD CONSTRAINT email_subject_league_slot_sets_season_slot_ids_check CHECK (((season_slot_ids IS NOT NULL) AND (cardinality(season_slot_ids) > 0) AND (array_position(season_slot_ids, NULL::uuid) IS NULL)));
ALTER TABLE email_subject_league_slot_sets ADD CONSTRAINT email_subject_league_slot_sets_subject_kind_check CHECK (((subject_kind)::text = 'LEAGUE_SLOT_SET'::text));
ALTER TABLE email_subject_league_years ADD CONSTRAINT email_subject_league_years_subject_kind_check CHECK ((subject_kind = 'LEAGUE_YEAR'::"PrismaEmailSubjectKind"));
ALTER TABLE email_subject_owner_invitation_codes ADD CONSTRAINT email_subject_owner_invitation_codes_subject_kind_check CHECK ((subject_kind = 'OWNER_INVITATION_CODE'::"PrismaEmailSubjectKind"));
ALTER TABLE email_subject_owner_invitations ADD CONSTRAINT email_subject_owner_invitations_subject_kind_check CHECK ((subject_kind = 'OWNER_INVITATION'::"PrismaEmailSubjectKind"));
ALTER TABLE email_subject_password_reset_tokens ADD CONSTRAINT email_subject_password_reset_tokens_subject_kind_check CHECK ((subject_kind = 'PASSWORD_RESET_TOKEN'::"PrismaEmailSubjectKind"));
ALTER TABLE email_subject_slot_resettles ADD CONSTRAINT email_subject_slot_resettles_subject_kind_check CHECK (((subject_kind)::text = 'SLOT_RESETTLE'::text));
ALTER TABLE email_suppressions ADD CONSTRAINT email_suppressions_email_lower_case CHECK (((email)::text = lower((email)::text)));
ALTER TABLE event_pages ADD CONSTRAINT event_pages_redirect_check CHECK (((redirect_to_page_id IS NULL) OR (redirect_to_page_id <> id)));
ALTER TABLE event_pages ADD CONSTRAINT event_pages_url_segment_check CHECK (((url_segment)::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text));
ALTER TABLE league_championship_year_contest_finishes ADD CONSTRAINT league_championship_year_contest_finishes_outcome_check CHECK ((((outcome = 'PLACED'::"PrismaClosedYearFinishOutcome") = (place IS NOT NULL)) AND ((outcome = 'PLACED'::"PrismaClosedYearFinishOutcome") = (tied_count IS NOT NULL)) AND ((outcome = 'PLACED'::"PrismaClosedYearFinishOutcome") = (points IS NOT NULL))));
ALTER TABLE league_championship_year_contests ADD CONSTRAINT league_championship_year_contests_event_name_check CHECK (((event_name IS NULL) OR (event_week_number IS NULL)));
ALTER TABLE league_championship_year_contests ADD CONSTRAINT league_championship_year_contests_trophy_setup_check CHECK (((trophy_template_id IS NULL) OR (setup_name IS NOT NULL)));
ALTER TABLE league_championship_year_standings ADD CONSTRAINT league_championship_year_standings_place_counts_check CHECK (((place_counts IS NOT NULL) AND (cardinality(place_counts) = 10)));
ALTER TABLE league_payment_grants ADD CONSTRAINT league_payment_grants_kind_check CHECK (((kind)::text = 'CONTEST_EXPANSION_GRANT'::text));
ALTER TABLE league_payments ADD CONSTRAINT league_payments_amount_cents_not_negative CHECK ((amount_cents >= 0));
ALTER TABLE platform_lock_profiles ADD CONSTRAINT platform_lock_profiles_fallback_days_before_check CHECK ((fallback_days_before >= 0));
ALTER TABLE platform_lock_profiles ADD CONSTRAINT platform_lock_profiles_fallback_minute_of_day_check CHECK (((fallback_minute_of_day >= 0) AND (fallback_minute_of_day < 1440)));
ALTER TABLE platform_lock_profiles ADD CONSTRAINT platform_lock_profiles_lead_minutes_check CHECK ((lead_minutes >= 0));
ALTER TABLE platform_points_profile_places ADD CONSTRAINT platform_points_profile_places_range_check CHECK (((place >= 1) AND (points >= 0)));
ALTER TABLE platform_points_profiles ADD CONSTRAINT platform_points_profiles_after_check CHECK ((points_after_table >= 0));
ALTER TABLE platform_points_profiles ADD CONSTRAINT platform_points_profiles_owner_check CHECK (((owner_league_id IS NULL) = (code IS NOT NULL)));
ALTER TABLE platform_pricing_profile_sources ADD CONSTRAINT platform_pricing_profile_sources_order_index CHECK ((order_index >= 0));
ALTER TABLE platform_pricing_profiles ADD CONSTRAINT platform_pricing_profiles_code_format CHECK (((code)::text ~ '^[A-Z][A-Z0-9_]*$'::text));
ALTER TABLE platform_pricing_profiles ADD CONSTRAINT platform_pricing_profiles_values_range CHECK (((salary_cap >= 1) AND (unit >= 1) AND (top_share_percent > (0)::double precision) AND (floor_share_percent > (0)::double precision) AND (floor_share_percent <= top_share_percent) AND (steepness > (0)::double precision)));
ALTER TABLE platform_rating_profiles ADD CONSTRAINT platform_rating_profiles_baseline_fill_percent_check CHECK (((baseline_fill_percent >= 0) AND (baseline_fill_percent <= 100)));
ALTER TABLE platform_rating_profiles ADD CONSTRAINT platform_rating_profiles_games_counted_check CHECK (((games_counted >= 1) AND (games_counted <= 20)));
ALTER TABLE platform_rating_profiles ADD CONSTRAINT platform_rating_profiles_lowest_dropped_check CHECK (((lowest_dropped >= 0) AND (lowest_dropped < games_counted)));
ALTER TABLE platform_scoring_profile_weights ADD CONSTRAINT platform_scoring_profile_weights_order_index_check CHECK ((order_index >= 1));
ALTER TABLE platform_scoring_profile_weights ADD CONSTRAINT platform_scoring_profile_weights_per_units_check CHECK ((per_units >= 1));
ALTER TABLE platform_tier_profile_ranges ADD CONSTRAINT platform_tier_profile_ranges_values CHECK (((tier_number >= 1) AND (from_value >= 1) AND ((to_value IS NULL) OR (to_value >= from_value))));
ALTER TABLE platform_tier_profile_sources ADD CONSTRAINT platform_tier_profile_sources_order_index CHECK ((order_index >= 0));
ALTER TABLE platform_tier_profiles ADD CONSTRAINT platform_tier_profiles_code_format CHECK (((code)::text ~ '^[A-Z][A-Z0-9_]*$'::text));
ALTER TABLE platform_tier_profiles ADD CONSTRAINT platform_tier_profiles_last_tier_max_when_capped CHECK ((((last_tier = 'CAPPED'::"PrismaPlatformTierProfileLastTier") = (last_tier_max IS NOT NULL)) AND ((last_tier_max IS NULL) OR ((last_tier_max >= 1) AND (last_tier_max <= 500)))));
ALTER TABLE platform_tier_profiles ADD CONSTRAINT platform_tier_profiles_tier_count_range CHECK (((tier_count >= 1) AND (tier_count <= 20)));
ALTER TABLE platform_tier_profiles ADD CONSTRAINT platform_tier_profiles_tier_size_range CHECK (((tier_size >= 1) AND (tier_size <= 500)));
ALTER TABLE platform_tier_profiles ADD CONSTRAINT platform_tier_profiles_type_columns CHECK ((((type = 'EQUAL_GROUPS'::"PrismaTierProfileType") AND (tier_count IS NOT NULL) AND (tier_size IS NOT NULL) AND (last_tier IS NOT NULL)) OR ((type = 'RANGES'::"PrismaTierProfileType") AND (tier_count IS NULL) AND (tier_size IS NULL) AND (last_tier IS NULL) AND (last_tier_max IS NULL))));
ALTER TABLE provider_documents ADD CONSTRAINT provider_documents_scope_check CHECK ((((sync_kind = ANY (ARRAY['EVENTS'::"PrismaProviderSyncKind", 'ROSTER'::"PrismaProviderSyncKind"])) AND (provider_season_id IS NOT NULL) AND (event_read_id IS NULL)) OR ((sync_kind = ANY (ARRAY['FIELD'::"PrismaProviderSyncKind", 'SCORES'::"PrismaProviderSyncKind", 'BOX_SCORES'::"PrismaProviderSyncKind"])) AND (event_read_id IS NOT NULL) AND (provider_season_id IS NULL))));
ALTER TABLE provider_league_sync_expectations ADD CONSTRAINT provider_league_sync_expectations_gap_check CHECK (((expected_gap_minutes >= 1) AND (expected_gap_minutes <= 43200)));
ALTER TABLE provider_leagues ADD CONSTRAINT provider_leagues_poll_rank_count_check CHECK (((poll_rank_count IS NULL) OR (poll_rank_count >= 1)));
ALTER TABLE provider_leagues ADD CONSTRAINT provider_leagues_quiet_after_minutes_range CHECK (((quiet_after_minutes >= 1) AND (quiet_after_minutes <= 1440)));
ALTER TABLE provider_leagues ADD CONSTRAINT provider_leagues_stat_correction_hours_range CHECK (((stat_correction_hours >= 1) AND (stat_correction_hours <= 720)));
ALTER TABLE provider_leagues ADD CONSTRAINT provider_leagues_typical_game_minutes_range CHECK (((typical_game_minutes >= 1) AND (typical_game_minutes <= 1440)));
ALTER TABLE provider_sync_findings ADD CONSTRAINT provider_sync_findings_competition_check CHECK (((kind = 'SEED_GROUP_UNMAPPED'::"PrismaProviderSyncFindingKind") = (sport_league_competition_id IS NOT NULL)));
ALTER TABLE provider_sync_findings ADD CONSTRAINT provider_sync_findings_override_kind_check CHECK (((kind <> ALL (ARRAY['FEED_DISAGREES_WITH_OVERRIDE'::"PrismaProviderSyncFindingKind", 'ADMIN_FILL_REPLACED'::"PrismaProviderSyncFindingKind"])) OR ((provider_id IS NULL) AND (admin_override_id IS NOT NULL))));
ALTER TABLE provider_sync_findings ADD CONSTRAINT provider_sync_findings_place_has_season_type CHECK (((provider_place IS NULL) OR (provider_season_type IS NOT NULL)));
ALTER TABLE provider_sync_findings ADD CONSTRAINT provider_sync_findings_season_check CHECK ((((kind)::text = 'SEASON_SCHEDULE_NOT_COMPLETE'::text) = (sport_league_season_id IS NOT NULL)));
ALTER TABLE provider_sync_findings ADD CONSTRAINT provider_sync_findings_season_place CHECK (((provider_season_type IS NULL) OR (provider_value IS NULL)));
ALTER TABLE provider_sync_findings ADD CONSTRAINT provider_sync_findings_seen_count_positive CHECK ((seen_count >= 1));
ALTER TABLE provider_sync_findings ADD CONSTRAINT provider_sync_findings_series_match_check CHECK (((((kind)::text <> 'SERIES_GAMES_DO_NOT_FIT'::text) OR (sport_event_round_match_id IS NOT NULL)) AND (((kind)::text = ANY (ARRAY['SERIES_GAMES_DO_NOT_FIT'::text, 'FEED_RESULT_NOT_APPLIED'::text])) OR (sport_event_round_match_id IS NULL))));
ALTER TABLE provider_sync_findings ADD CONSTRAINT provider_sync_findings_sync_kind_check CHECK ((((kind)::text = ANY (ARRAY['SYNC_FAILED'::text, 'PROVIDER_LOAD_OVERDUE'::text])) = (sync_kind IS NOT NULL)));
ALTER TABLE provider_sync_findings ADD CONSTRAINT provider_sync_findings_waive_note_required CHECK (((status <> 'WAIVED'::"PrismaProviderSyncFindingStatus") OR (length(btrim(waive_note)) > 0)));
ALTER TABLE provider_sync_runs ADD CONSTRAINT provider_sync_runs_changed_count_check CHECK (((changed_count IS NULL) OR (changed_count >= 0)));
ALTER TABLE provider_sync_runs ADD CONSTRAINT provider_sync_runs_error_count_check CHECK ((error_count >= 0));
ALTER TABLE provider_sync_runs ADD CONSTRAINT provider_sync_runs_error_message_failed CHECK (((error_message IS NULL) OR (status = 'FAILED'::"PrismaProviderSyncRunStatus")));
ALTER TABLE providers ADD CONSTRAINT providers_connection_whole_check CHECK ((num_nulls(base_url, requests_per_minute, webhook_poll_minutes, webhook_round_poll_minutes) = ANY (ARRAY[0, 4])));
ALTER TABLE providers ADD CONSTRAINT providers_requests_per_minute_range CHECK (((requests_per_minute >= 1) AND (requests_per_minute <= 6000)));
ALTER TABLE providers ADD CONSTRAINT providers_scheduled_has_connection_check CHECK (((sync_start <> 'SCHEDULED'::"PrismaProviderSyncStart") OR (base_url IS NOT NULL)));
ALTER TABLE providers ADD CONSTRAINT providers_webhook_poll_minutes_range CHECK (((webhook_poll_minutes >= 1) AND (webhook_poll_minutes <= 240)));
ALTER TABLE providers ADD CONSTRAINT providers_webhook_round_poll_minutes_range CHECK (((webhook_round_poll_minutes >= 1) AND (webhook_round_poll_minutes <= 240)));
ALTER TABLE providers ADD CONSTRAINT providers_webhooks_need_connection_check CHECK (((NOT webhooks_enabled) OR (base_url IS NOT NULL)));
ALTER TABLE sport_event_round_match_game_side_result_period_scores ADD CONSTRAINT sport_event_round_match_game_side_result_period_scores_check CHECK (((period_number >= 1) AND (score >= 0) AND ((kind <> 'SHOOTOUT'::"PrismaPeriodKind") OR (period_number = 1))));
ALTER TABLE sport_event_round_match_game_side_results ADD CONSTRAINT sport_event_round_match_game_side_results_periods_completed_che CHECK (((periods_completed IS NULL) OR (periods_completed >= 0)));
ALTER TABLE sport_event_round_match_game_side_results ADD CONSTRAINT sport_event_round_match_game_side_results_place_only_when_finis CHECK ((("position" IS NULL) OR (status = 'FINISHED'::"GameSideStatus")));
ALTER TABLE sport_event_round_match_game_side_results ADD CONSTRAINT sport_event_round_match_game_side_results_position_check CHECK ((("position" IS NULL) OR ("position" >= 1)));
ALTER TABLE sport_event_round_match_game_side_results ADD CONSTRAINT sport_event_round_match_game_side_results_score_check CHECK (((score IS NULL) OR (score >= 0)));
ALTER TABLE sport_event_round_match_game_side_results ADD CONSTRAINT sport_event_round_match_game_side_results_start_position_check CHECK (((start_position IS NULL) OR (start_position >= 1)));
ALTER TABLE sport_event_round_match_games ADD CONSTRAINT sport_event_round_match_games_lock_check CHECK (((locks_at IS NULL) = (lock_source IS NULL)));
ALTER TABLE sport_event_round_match_games ADD CONSTRAINT sport_event_round_match_games_play_started_at_check CHECK (((status <> 'SCHEDULED'::"PrismaMatchStatus") OR (play_started_at IS NULL)));
ALTER TABLE sport_event_round_match_games ADD CONSTRAINT sport_event_round_match_games_scheduled_date_precision_check CHECK (((scheduled_date IS NULL) = (scheduled_date_precision IS NULL)));
ALTER TABLE sport_event_round_match_sides ADD CONSTRAINT sport_event_round_match_sides_side_number_check CHECK ((side_number >= 1));
ALTER TABLE sport_event_round_match_sides ADD CONSTRAINT sport_event_round_match_sides_spread_half_points_check CHECK (((spread IS NULL) OR ((spread * (2)::numeric) = trunc((spread * (2)::numeric)))));
ALTER TABLE sport_event_round_match_sides ADD CONSTRAINT sport_event_round_match_sides_spread_side_one_check CHECK (((spread IS NULL) OR (side_number = 1)));
ALTER TABLE sport_event_round_matches ADD CONSTRAINT sport_event_round_matches_advances_elsewhere CHECK (((advances_to_match_id IS NULL) OR (advances_to_match_id <> id)));
ALTER TABLE sport_event_round_matches ADD CONSTRAINT sport_event_round_matches_advances_to_side_number_check CHECK ((((advances_to_match_id IS NULL) = (advances_to_side_number IS NULL)) AND ((advances_to_side_number IS NULL) OR (advances_to_side_number = ANY (ARRAY[1, 2])))));
ALTER TABLE sport_event_round_matches ADD CONSTRAINT sport_event_round_matches_ending_check CHECK (((ending = 'PLAYED'::"PrismaMatchEnding") OR (status = 'COMPLETED'::"PrismaMatchStatus")));
ALTER TABLE sport_event_round_matches ADD CONSTRAINT sport_event_round_matches_loser_advances_elsewhere CHECK (((loser_advances_to_match_id IS NULL) OR (loser_advances_to_match_id <> id)));
ALTER TABLE sport_event_round_matches ADD CONSTRAINT sport_event_round_matches_loser_advances_to_side_number_check CHECK ((((loser_advances_to_match_id IS NULL) = (loser_advances_to_side_number IS NULL)) AND ((loser_advances_to_side_number IS NULL) OR (loser_advances_to_side_number = ANY (ARRAY[1, 2])))));
ALTER TABLE sport_event_round_matches ADD CONSTRAINT sport_event_round_matches_match_number_positive CHECK ((match_number >= 1));
ALTER TABLE sport_event_round_matches ADD CONSTRAINT sport_event_round_matches_scheduled_date_precision_check CHECK (((scheduled_date IS NULL) = (scheduled_date_precision IS NULL)));
ALTER TABLE sport_event_slots ADD CONSTRAINT sport_event_slots_pricing_together CHECK ((((platform_pricing_profile_id IS NULL) AND (salary_cap IS NULL) AND (pricing_unit IS NULL) AND (top_share_percent IS NULL) AND (floor_share_percent IS NULL) AND (steepness IS NULL)) OR ((platform_pricing_profile_id IS NOT NULL) AND (salary_cap IS NOT NULL) AND (pricing_unit IS NOT NULL) AND (top_share_percent IS NOT NULL) AND (floor_share_percent IS NOT NULL) AND (steepness IS NOT NULL))));
ALTER TABLE sport_event_slots ADD CONSTRAINT sport_event_slots_tiebreaker_chooser_check CHECK (((tiebreaker_game_chosen_by_user_id IS NULL) OR (tiebreaker_game_chosen_at IS NOT NULL)));
ALTER TABLE sport_event_slots ADD CONSTRAINT sport_event_slots_tier_size_with_profile CHECK (((tier_size IS NULL) OR (platform_tier_profile_id IS NOT NULL)));
ALTER TABLE sport_events ADD CONSTRAINT sport_events_auto_release_check_complete CHECK (((auto_release_checked_at IS NULL) = (auto_release_outcome IS NULL)));
ALTER TABLE sport_events ADD CONSTRAINT sport_events_auto_release_released_has_no_failed_checks CHECK (((auto_release_outcome IS DISTINCT FROM 'RELEASED'::"PrismaAutoReleaseCheckOutcome") OR (cardinality(auto_release_failed_checks) = 0)));
ALTER TABLE sport_events ADD CONSTRAINT sport_events_end_date_precision_check CHECK (((end_date IS NULL) = (end_date_precision IS NULL)));
ALTER TABLE sport_league_competition_play_in_links ADD CONSTRAINT sport_league_competition_play_in_links_target_check CHECK ((((to_match_number IS NULL) = (to_side_number IS NULL)) AND (num_nonnulls(to_definition_seat_id, to_match_number) = 1) AND ((outcome = 'WINNER'::"PrismaPlayInOutcome") OR (to_definition_seat_id IS NULL)) AND (match_number >= 1) AND ((to_match_number IS NULL) OR (to_match_number >= 1)) AND ((to_side_number IS NULL) OR (to_side_number = ANY (ARRAY[1, 2])))));
ALTER TABLE sport_league_competition_seed_groups ADD CONSTRAINT sport_league_competition_seed_groups_code_format CHECK (((code)::text ~ '^[A-Z][A-Z0-9_]*$'::text));
ALTER TABLE sport_league_competition_seed_groups ADD CONSTRAINT sport_league_competition_seed_groups_order_positive CHECK ((order_index >= 1));
ALTER TABLE sport_league_competition_slot_bracket_seats ADD CONSTRAINT sport_league_competition_slot_bracket_seats_match_and_side CHECK ((((match_number IS NULL) = (starting_side_number IS NULL)) AND ((match_number IS NULL) OR ((match_number >= 1) AND (starting_side_number >= 1)))));
ALTER TABLE sport_league_competition_slot_bracket_seats ADD CONSTRAINT sport_league_competition_slot_bracket_seats_seed_line_check CHECK (((seed IS NOT NULL) OR (seed_group_id IS NULL)));
ALTER TABLE sport_league_competition_slot_bracket_seats ADD CONSTRAINT sport_league_competition_slot_bracket_seats_seed_positive CHECK ((seed >= 1));
ALTER TABLE sport_league_competition_slot_provider_mappings ADD CONSTRAINT competition_slot_provider_mappings_place CHECK (((match_type = 'SEASON_PLACE'::"PrismaSlotProviderMatchType") OR (provider_place IS NULL)));
ALTER TABLE sport_league_competition_slot_provider_mappings ADD CONSTRAINT competition_slot_provider_mappings_season_type CHECK (((match_type = 'SEASON_PLACE'::"PrismaSlotProviderMatchType") = (provider_season_type IS NOT NULL)));
ALTER TABLE sport_league_competition_slot_provider_mappings ADD CONSTRAINT competition_slot_provider_mappings_value CHECK (((match_type = ANY (ARRAY['PROVIDER_CODE'::"PrismaSlotProviderMatchType", 'NAME_PATTERN'::"PrismaSlotProviderMatchType"])) = (provider_value IS NOT NULL)));
ALTER TABLE sport_league_competition_slots ADD CONSTRAINT sport_league_competition_slots_key_format CHECK (((key)::text ~ '^[A-Z][A-Z0-9_]*$'::text));
ALTER TABLE sport_league_competition_slots ADD CONSTRAINT sport_league_competition_slots_periods CHECK ((((period_unit IS NULL) = (period_count IS NULL)) AND ((period_count IS NULL) OR (period_count >= 1))));
ALTER TABLE sport_league_competition_slots ADD CONSTRAINT sport_league_competition_slots_series_games CHECK ((((series_format = 'SINGLE_GAME'::"PrismaSeriesFormat") AND (series_games = 1)) OR ((series_format = 'BEST_OF'::"PrismaSeriesFormat") AND (series_games >= 3) AND ((series_games % 2) = 1)) OR ((series_format = 'AGGREGATE'::"PrismaSeriesFormat") AND (series_games >= 2))));
ALTER TABLE sport_league_competition_slots ADD CONSTRAINT sport_league_competition_slots_squares_single_game_check CHECK (((NOT squares_eligible) OR ((series_format = 'SINGLE_GAME'::"PrismaSeriesFormat") AND (slot_kind <> 'WEEK'::"PrismaSlotKind"))));
ALTER TABLE sport_league_competition_slots ADD CONSTRAINT sport_league_competition_slots_week_number CHECK ((((slot_kind = 'WEEK'::"PrismaSlotKind") = (week_number IS NOT NULL)) AND ((week_number IS NULL) OR (week_number >= 1))));
ALTER TABLE sport_league_competitions ADD CONSTRAINT sport_league_competitions_code_format CHECK (((code)::text ~ '^[A-Z][A-Z0-9_]*$'::text));
ALTER TABLE sport_league_competitions ADD CONSTRAINT sport_league_competitions_conference_phase CHECK (((conference_id IS NULL) OR (league_phase = 'POSTSEASON_CONFERENCE'::"PrismaLeaguePhase")));
ALTER TABLE sport_league_competitions ADD CONSTRAINT sport_league_competitions_order_index CHECK ((order_index >= 1));
ALTER TABLE sport_league_conference_divisions ADD CONSTRAINT sport_league_conference_divisions_code_format CHECK (((code)::text ~ '^[A-Z][A-Z0-9_]*$'::text));
ALTER TABLE sport_league_conferences ADD CONSTRAINT sport_league_conferences_code_format CHECK (((code)::text ~ '^[A-Z][A-Z0-9_]*$'::text));
ALTER TABLE sport_league_cup_definitions ADD CONSTRAINT sport_league_cup_definitions_proper_name_check CHECK (((name_kind = 'NAMED'::"PrismaCupName") = (proper_name IS NOT NULL)));
ALTER TABLE sport_league_position_provider_mappings ADD CONSTRAINT sport_league_position_provider_mappings_meaning_position_check CHECK (((meaning = 'NAMES_POSITION'::"PrismaPositionProviderCodeMeaning") = (sport_league_position_id IS NOT NULL)));
ALTER TABLE sport_league_positions ADD CONSTRAINT sport_league_positions_code_check CHECK (((code)::text ~ '^[A-Z0-9][A-Z0-9_]*$'::text));
ALTER TABLE sport_league_season_competition_play_in_links ADD CONSTRAINT sport_league_season_play_in_links_target_check CHECK ((((to_match_number IS NULL) = (to_side_number IS NULL)) AND (num_nonnulls(to_season_seat_id, to_match_number) = 1) AND ((outcome = 'WINNER'::"PrismaPlayInOutcome") OR (to_season_seat_id IS NULL)) AND (match_number >= 1) AND ((to_match_number IS NULL) OR (to_match_number >= 1)) AND ((to_side_number IS NULL) OR (to_side_number = ANY (ARRAY[1, 2])))));
ALTER TABLE sport_league_season_competition_seed_groups ADD CONSTRAINT sport_league_season_seed_groups_name_present CHECK ((btrim((name)::text) <> ''::text));
ALTER TABLE sport_league_season_competition_slot_bracket_seats ADD CONSTRAINT sport_league_season_slot_bracket_seats_match_and_side CHECK ((((match_number IS NULL) = (starting_side_number IS NULL)) AND ((match_number IS NULL) OR ((match_number >= 1) AND (starting_side_number >= 1)))));
ALTER TABLE sport_league_season_competition_slot_bracket_seats ADD CONSTRAINT sport_league_season_slot_bracket_seats_seed_line_check CHECK (((seed IS NOT NULL) OR (seed_group_id IS NULL)));
ALTER TABLE sport_league_season_competition_slot_bracket_seats ADD CONSTRAINT sport_league_season_slot_bracket_seats_seed_positive CHECK ((seed >= 1));
ALTER TABLE sport_league_season_competition_slot_poll_ranks ADD CONSTRAINT sport_league_season_competition_slot_poll_ranks_rank_check CHECK ((rank >= 1));
ALTER TABLE sport_league_season_competition_slots ADD CONSTRAINT sport_league_season_competition_slots_dates CHECK (((starts_at IS NULL) OR (ends_at IS NULL) OR (ends_at >= starts_at)));
ALTER TABLE sport_league_season_competition_slots ADD CONSTRAINT sport_league_season_competition_slots_ends_at_precision_check CHECK (((ends_at IS NULL) = (ends_at_precision IS NULL)));
ALTER TABLE sport_league_season_competition_slots ADD CONSTRAINT sport_league_season_competition_slots_lock_check CHECK (((locks_at IS NULL) = (lock_source IS NULL)));
ALTER TABLE sport_league_season_competition_slots ADD CONSTRAINT sport_league_season_competition_slots_series_games CHECK ((((series_format = 'SINGLE_GAME'::"PrismaSeriesFormat") AND (series_games = 1)) OR ((series_format = 'BEST_OF'::"PrismaSeriesFormat") AND (series_games >= 3) AND ((series_games % 2) = 1)) OR ((series_format = 'AGGREGATE'::"PrismaSeriesFormat") AND (series_games >= 2))));
ALTER TABLE sport_league_season_competition_slots ADD CONSTRAINT sport_league_season_competition_slots_starts_at_precision_check CHECK (((starts_at IS NULL) = (starts_at_precision IS NULL)));
ALTER TABLE sport_league_season_competition_slots ADD CONSTRAINT sport_league_season_competition_slots_test_label CHECK ((is_test_data = (label IS NOT NULL)));
ALTER TABLE sport_league_season_competition_slots ADD CONSTRAINT sport_league_season_competition_slots_window CHECK ((((window_starts_at IS NULL) = (window_ends_at IS NULL)) AND ((window_starts_at IS NULL) = (window_status IS NULL)) AND ((window_starts_at IS NULL) OR (window_ends_at > window_starts_at))));
ALTER TABLE sport_league_season_competitions ADD CONSTRAINT sport_league_season_competitions_champion_when_completed CHECK (((champion_participant_id IS NULL) OR (status = 'COMPLETED'::"PrismaSeasonCompetitionStatus")));
ALTER TABLE sport_league_season_teams ADD CONSTRAINT sport_league_season_teams_division_needs_conference_check CHECK (((division_id IS NULL) OR (conference_id IS NOT NULL)));
ALTER TABLE sport_league_seasons ADD CONSTRAINT sport_league_seasons_span CHECK ((ends_at > starts_at));
ALTER TABLE sport_leagues ADD CONSTRAINT sport_leagues_auto_release_days_before_start_range CHECK (((auto_release_days_before_start IS NULL) OR ((auto_release_days_before_start >= 1) AND (auto_release_days_before_start <= 30))));
ALTER TABLE sport_leagues ADD CONSTRAINT sport_leagues_url_segment_check CHECK (((url_segment)::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text));
ALTER TABLE sports ADD CONSTRAINT sports_url_segment_check CHECK (((url_segment)::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text));
