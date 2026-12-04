-- Baseline: the whole migration history squashed on 2026-11-04 (#1429), again on 2026-11-11,
-- 2026-11-12, 2026-11-19 and 2026-12-04 (#2033), each just before a QA reset. The history before
-- each squash is in git (at 7bff210, and at the parent of each later squash commit) under
-- packages/core-api/prisma/migrations. Generated from schema.prisma with `prisma migrate diff
-- --from-empty --to-schema-datamodel`, enum labels kept in the order the history added them, plus
-- the section at the end that the schema cannot declare. Reference rows are in the next migration.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";
-- Trigram search indexes need pg_trgm; schema.prisma cannot declare an extension.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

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
CREATE TYPE "PrismaLeagueInviteType" AS ENUM ('EMAIL', 'LINK');

-- CreateEnum
CREATE TYPE "PrismaLeagueInvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED');

-- CreateEnum
CREATE TYPE "PrismaEmailTemplateKey" AS ENUM ('LEAGUE_MEMBER_INVITE', 'LEAGUE_JOIN_SUCCESS', 'CONTEST_ENTRY_COMPLETED', 'CONTEST_STARTED_SUMMARY', 'PASSWORD_RESET', 'PASSWORD_CHANGED', 'CONTEST_ENTRY_REMINDER', 'CONTEST_OPENED', 'CONTEST_STANDINGS', 'CONTEST_RESULTS', 'CONTEST_EVENT_CHANGED', 'EVENT_COMING_UP', 'EVENT_READY_FOR_CONTESTS', 'CONTEST_NOT_OPEN', 'EVENT_STILL_DRAFT', 'SQUAD_OWNER_INVITE', 'SQUAD_OWNER_ADDED', 'EMAIL_TEST', 'YEAR_IN_REVIEW', 'EVENT_WEEKLY_DIGEST', 'LEAGUE_MEMBER_JOINED', 'CONTEST_EXPANDED', 'EMAIL_CHANGED', 'LEAGUE_PLAN_PREVIEW_ENDING', 'CONTEST_REOPENED', 'CONTEST_RESULTS_CORRECTED');

-- CreateEnum
CREATE TYPE "PrismaEmailMessageStatus" AS ENUM ('QUEUED', 'SENDING', 'SENT', 'FAILED', 'SKIPPED', 'DELIVERED', 'BOUNCED', 'COMPLAINED');

-- CreateEnum
CREATE TYPE "PrismaBackgroundJobType" AS ENUM ('SYNC_EVENT_FIELD', 'SYNC_EVENT_SCORES', 'CONTEST_STARTED_EMAILS', 'CONTEST_SETTLED_EMAILS', 'CONTEST_EVENT_CHANGED_EMAILS', 'SETTLE_GAME_CONTESTS', 'REBUILD_LEADERBOARDS', 'CONTEST_REOPENED_EMAILS', 'SYNC_LEAGUE_EVENTS', 'RELEASE_SPORT_EVENT', 'SYNC_EVENT_GAMES_AND_TIERS', 'ACTIVATE_EVENT_CONTESTS', 'RESOLVE_MAPPED_PARTICIPANT_FINDINGS', 'REFRESH_SLOT_TIEBREAKERS', 'SYNC_LEAGUE_ROSTER', 'REFRESH_SLOT_STATUS', 'REFRESH_EVENT_STATUS', 'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR', 'CLOSE_SEASON_CHAMPIONSHIP_YEARS', 'REOPEN_EVENT_CONTESTS', 'SCORE_GAME_PLAYERS', 'SYNC_EVENT_BOX_SCORES', 'RATE_LEAGUE_PLAYERS', 'VOID_UNPLAYED_GAME_PICKS', 'BACKFILL_RATING_BOX_SCORES', 'SETTLE_SLOT_CONTESTS', 'SETTLE_CONTEST', 'RECHECK_EVENT_REMINDERS', 'RESETTLE_SLOT_CONTESTS', 'RESETTLE_CONTEST', 'CLOSE_RESETTLED_SLOT_FINDINGS', 'CONTEST_RESULTS_CORRECTED_EMAILS', 'REFRESH_SEASON_COMPETITION_STATUS', 'REFRESH_SEASON_PHASE_STATUS', 'BUILD_PLAYER_TIER_SETS', 'CROWN_DUE_CUPS', 'FLAG_CROWNED_CUP_CORRECTION', 'REMAP_PROVIDER');

-- CreateEnum
CREATE TYPE "PrismaBackgroundJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED');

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
CREATE TYPE "PrismaParticipantFormTrend" AS ENUM ('RISING', 'STABLE', 'FALLING');

-- CreateEnum
CREATE TYPE "PrismaSportEventStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SportEventParticipantStatus" AS ENUM ('ACTIVE', 'WITHDRAWN', 'ELIMINATED', 'DISQUALIFIED');

-- CreateEnum
CREATE TYPE "TierSetKind" AS ENUM ('FIELD', 'PLAYER');

-- CreateEnum
CREATE TYPE "ValuationSource" AS ENUM ('AUTO_ODDS', 'AUTO_RANKING', 'MANUAL', 'AUTO_SEED', 'AUTO_RATING');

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
CREATE TYPE "PrismaTemplateCoverageMode" AS ENUM ('ONE_SLOT', 'ALL_LISTED', 'FROM_SLOT');

-- CreateEnum
CREATE TYPE "PrismaScoringDefinition" AS ENUM ('STROKES_TO_PAR_TOTAL', 'FINISH_POSITION_POINTS', 'KNOCKOUT_ROUND_POINTS', 'COMPOSITE_TOTAL', 'CORRECT_PICK', 'SQUARES_PERIOD_WIN');

-- CreateEnum
CREATE TYPE "PrismaGamePickBasis" AS ENUM ('STRAIGHT_UP', 'AGAINST_THE_SPREAD');

-- CreateEnum
CREATE TYPE "PrismaTiebreakerKind" AS ENUM ('WINNING_SCORE_TO_PAR', 'GAME_TOTAL_POINTS');

-- CreateEnum
CREATE TYPE "PrismaContestType" AS ENUM ('TIERED', 'BUDGET_PICK', 'RANDOM_DRAW', 'PICK_EM', 'BRACKET', 'SURVIVOR', 'SQUARES', 'CLUTCH_CARD');

-- CreateEnum
CREATE TYPE "PrismaEventEmailDelivery" AS ENUM ('PER_EVENT', 'WEEKLY_DIGEST');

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
CREATE TYPE "PrismaCupStatus" AS ENUM ('OPEN', 'CROWNED');

-- CreateEnum
CREATE TYPE "PrismaCupCoverage" AS ENUM ('ALL_SLOTS', 'LISTED_SLOTS');

-- CreateEnum
CREATE TYPE "PrismaCupName" AS ENUM ('SEASON', 'CLUTCH', 'MARGIN', 'MAJORS', 'GRAND_SLAM', 'NAMED');

-- CreateEnum
CREATE TYPE "PrismaCupTrophy" AS ENUM ('CHAMPION', 'RUNNER_UP', 'THIRD');

-- CreateEnum
CREATE TYPE "PrismaContestEntryStatus" AS ENUM ('DRAFT', 'SUBMITTED');

-- CreateEnum
CREATE TYPE "PrismaProviderSyncRunStatus" AS ENUM ('SUBMITTED', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PrismaProviderSyncKind" AS ENUM ('EVENTS', 'FIELD', 'SCORES', 'ROSTER', 'BOX_SCORES');

-- CreateEnum
CREATE TYPE "PrismaProviderSyncFindingSeverity" AS ENUM ('ERROR', 'WARNING', 'INFO');

-- CreateEnum
CREATE TYPE "PrismaProviderSyncFindingStatus" AS ENUM ('OPEN', 'RESOLVED', 'WAIVED');

-- CreateEnum
CREATE TYPE "PrismaProviderSyncFindingKind" AS ENUM ('PROVIDER_RATE_LIMITED', 'UNMAPPED_PARTICIPANT', 'WEBHOOK_SECRET_MISSING', 'NO_PROVIDER_PARTICIPANTS', 'NO_PROVIDER_LIVE_SCORES', 'GAMES_NOT_SYNCED', 'SEASON_MISSING', 'SLOT_VALUE_UNMAPPED', 'PROVIDER_LEAGUE_UNKNOWN', 'SLOT_NAME_UNMATCHED', 'SLOT_NAME_AMBIGUOUS', 'SLOT_SEASON_COMPETITION_MISSING', 'SLOT_OUTSIDE_SEASON', 'GAMES_UNPLACED', 'SLOT_DATES_NEEDED', 'FIELD_HAS_NO_ORDER', 'GAME_UNKNOWN', 'GAME_ID_REISSUED', 'GAME_MOVED', 'TIEBREAKER_GAME_REPLACED', 'FIELD_TEAM_WITHOUT_GAME', 'SYNC_FAILED', 'CONFERENCE_UNMAPPED', 'DIVISION_UNMAPPED', 'CONFERENCE_TEAMS_MISSING', 'PROVIDER_PLAN_HAS_NO_STATS', 'BOX_SCORE_PLAYER_NOT_IN_GAME', 'GAME_OVERDUE', 'GAME_POSTPONED_NO_DATE', 'SLOT_CHANGED_AFTER_COMPLETED', 'FIELD_CONTEST_CANNOT_OPEN', 'STATS_CHANGED_AFTER_SETTLEMENT', 'BRACKET_SEATS_EMPTY', 'BRACKET_SEATS_UNREADABLE', 'PLAYER_RATING_HISTORY_MISSING', 'GAME_PLACEMENT_CONFLICT', 'THIRD_PLACE_SOURCE_MISMATCH', 'GAME_MATCH_AMBIGUOUS', 'RESULT_CHANGED_AFTER_SETTLEMENT', 'EVENT_ROUNDS_UNLISTED', 'SLOT_HAS_NO_GAMES', 'SEED_GROUP_UNMAPPED', 'EVENT_FORMAT_NOT_SCORED', 'COVERED_EVENT_UNLISTED', 'CHAMPION_UNDETERMINED', 'CHAMPION_CHANGED', 'EVENT_NAME_MISSING', 'ROSTER_TEAM_NOT_IN_SEASON', 'PERIOD_SCORES_DISAGREE', 'CUP_CHANGED_AFTER_CROWNING', 'CUP_WAITING_ON_CONTEST', 'FIRST_GAME_NOT_FOUND', 'REMAP_MAPPING_MISSING', 'REMAP_GAME_UNMATCHED', 'REMAP_PLAYER_UNMATCHED');

-- CreateEnum
CREATE TYPE "PrismaSportStat" AS ENUM ('PASSING_TOUCHDOWNS', 'RUSHING_TOUCHDOWNS', 'RECEIVING_TOUCHDOWNS', 'RECEPTIONS', 'PASSING_YARDS', 'RUSHING_YARDS', 'RECEIVING_YARDS', 'POINTS', 'REBOUNDS', 'ASSISTS', 'GOALS', 'SHOTS_ON_GOAL', 'SHOTS_ON_TARGET', 'TOTAL_BASES', 'RUNS', 'RUNS_BATTED_IN', 'WALKS', 'STOLEN_BASES');

-- CreateEnum
CREATE TYPE "PrismaAutoReleaseCheckOutcome" AS ENUM ('RELEASED', 'HELD');

-- CreateEnum
CREATE TYPE "PrismaReleaseCheckKey" AS ENUM ('ROUNDS_SCHEDULED', 'FIELD_LOADED', 'TIERS_ASSIGNED', 'TIERS_FILLED', 'PRICES_ASSIGNED', 'BRACKET_COMPLETE', 'SEEDS_PRESENT', 'SEATS_FILLED', 'CONTEST_SETUPS_ON', 'FORMAT_SCORED');

-- CreateEnum
CREATE TYPE "PrismaJobTrigger" AS ENUM ('SCHEDULE', 'WEBHOOK', 'ADMIN', 'COMMISSIONER', 'SYSTEM');

-- CreateEnum
CREATE TYPE "PrismaJobErrorType" AS ENUM ('RATE_LIMITED', 'TIMEOUT', 'PROVIDER_ERROR', 'BAD_DATA', 'CHECK_FAILED', 'OTHER');

-- CreateEnum
CREATE TYPE "PrismaPlatformTierProfileLastTier" AS ENUM ('ALL_REMAINING', 'CAPPED');

-- CreateEnum
CREATE TYPE "PrismaPredictionVoidReason" AS ENUM ('GAME_MOVED', 'GAME_POSTPONED', 'PLAY_IN_LINK_CHANGED');

-- CreateEnum
CREATE TYPE "PrismaFieldOrderBasis" AS ENUM ('ODDS', 'SEED', 'RANKING', 'RATING');

-- CreateEnum
CREATE TYPE "PrismaTierProfileType" AS ENUM ('EQUAL_GROUPS', 'RANGES');

-- CreateEnum
CREATE TYPE "PrismaProviderCode" AS ENUM ('BALLDONTLIE');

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
CREATE TYPE "PrismaSeasonSlotStatus" AS ENUM ('SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PrismaSlotProviderMatchType" AS ENUM ('PROVIDER_CODE', 'SEASON_PLACE', 'NAME_PATTERN', 'DATE_WINDOW', 'CALENDAR_WEEK', 'REST_OF_PHASE');

-- CreateEnum
CREATE TYPE "PrismaProviderSeasonType" AS ENUM ('REGULAR_SEASON', 'PLAY_IN', 'POSTSEASON');

-- CreateEnum
CREATE TYPE "PrismaSlotWindowStatus" AS ENUM ('TENTATIVE', 'CONFIRMED');

-- CreateEnum
CREATE TYPE "PrismaMatchFormat" AS ENUM ('HEAD_TO_HEAD', 'FIELD');

-- CreateEnum
CREATE TYPE "PrismaPeriodUnit" AS ENUM ('QUARTER', 'HALF', 'PERIOD', 'INNING', 'HOLE');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" TEXT NOT NULL,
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
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "icon_key" "PrismaLeagueIconKey" NOT NULL DEFAULT 'TROPHY',
    "platform_points_profile_id" UUID NOT NULL DEFAULT 'a0000000-0000-4000-8000-000000000001'::uuid,
    "platform_championship_profile_id" UUID NOT NULL DEFAULT 'b0000000-0000-4000-8000-000000000001'::uuid,
    "cup_name" TEXT NOT NULL,
    "hall_of_lame_visible" BOOLEAN NOT NULL DEFAULT true,
    "plan" "PrismaLeaguePlan" NOT NULL DEFAULT 'PREMIUM',
    "plan_renews_at" TIMESTAMPTZ NOT NULL DEFAULT (now() + '6 mons'::interval),
    "muted_sport_league_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "event_email_delivery" "PrismaEventEmailDelivery" NOT NULL DEFAULT 'PER_EVENT',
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
    "name" TEXT NOT NULL,
    "icon_key" "PrismaSquadIconKey" NOT NULL DEFAULT 'CAPTAIN_SMILE_FIELD',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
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
    "idempotency_key" TEXT NOT NULL,
    "notice_about" VARCHAR(200),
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
    "platform_scoring_profile_id" UUID,
    "platform_rating_profile_id" UUID,
    "player_platform_tier_profile_id" UUID,
    "noun" "PrismaSportLeagueNoun",
    "display_order" INTEGER,
    "participant_type" "PrismaParticipantType" NOT NULL,
    "scoring_family" "PrismaScoringFamily" NOT NULL,
    "selected_provider_mapping_id" UUID,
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
CREATE TABLE "participants" (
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
    "injury_status" JSONB NOT NULL DEFAULT '{"status": "HEALTHY"}',
    "is_test_data" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_season_participant_teams" (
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

    CONSTRAINT "sport_league_season_participant_teams_pkey" PRIMARY KEY ("id")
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
CREATE TABLE "participant_provider_mappings" (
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

    CONSTRAINT "participant_provider_mappings_pkey" PRIMARY KEY ("id")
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
CREATE TABLE "league_year_reviews" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "championship_year" INTEGER NOT NULL,
    "sent_by_user_id" UUID,
    "sent_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "league_year_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_championship_years" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "championship_year" INTEGER NOT NULL,
    "closed_at" TIMESTAMPTZ NOT NULL,
    "platform_points_profile_id" UUID NOT NULL,
    "platform_championship_profile_id" UUID NOT NULL,

    CONSTRAINT "league_championship_years_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_season_slots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "sport_league_season_id" UUID NOT NULL,
    "sport_league_season_competition_slot_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contest_season_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_configurations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "config_json" JSONB,
    "minimum_entries" INTEGER,
    "max_entries_per_squad" INTEGER,
    "total_prize_pool_amount" DOUBLE PRECISION,
    "scoring_configuration_id" UUID NOT NULL,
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
    "config_json" JSONB NOT NULL,
    "coverage_mode" "PrismaTemplateCoverageMode" NOT NULL,
    "scoring_configuration_id" UUID NOT NULL,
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
CREATE TABLE "contest_scoring_configurations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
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
    "name" TEXT NOT NULL,
    "last_standings_email_position" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entries_pkey" PRIMARY KEY ("id")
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
    "total_score" INTEGER,
    "as_of" TIMESTAMPTZ,
    "settled_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_standings_pkey" PRIMARY KEY ("id")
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
    "total_score" INTEGER,
    "as_of" TIMESTAMPTZ,
    "settled_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_slot_standings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_leaderboard_snapshots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "contest_season_slot_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "board_format" INTEGER NOT NULL DEFAULT 0,
    "computed_from" TIMESTAMPTZ NOT NULL,
    "contest_updated_at" TIMESTAMPTZ NOT NULL,
    "valid_until" TIMESTAMPTZ,
    "board" JSONB NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_leaderboard_snapshots_pkey" PRIMARY KEY ("id")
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

    CONSTRAINT "contest_draws_pkey" PRIMARY KEY ("id")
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
CREATE TABLE "sport_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(500) NOT NULL,
    "venue" VARCHAR(500),
    "location" VARCHAR(500),
    "start_date" TIMESTAMPTZ NOT NULL,
    "end_date" TIMESTAMPTZ,
    "status" "PrismaSportEventStatus" NOT NULL DEFAULT 'SCHEDULED',
    "format" "PrismaCompetitionFormat",
    "sport_league_id" UUID NOT NULL,
    "sport_league_season_id" UUID NOT NULL,
    "auto_lifecycle_enabled" BOOLEAN NOT NULL DEFAULT true,
    "auto_release_checked_at" TIMESTAMPTZ,
    "auto_release_outcome" "PrismaAutoReleaseCheckOutcome",
    "auto_release_failed_checks" "PrismaReleaseCheckKey"[] DEFAULT ARRAY[]::"PrismaReleaseCheckKey"[],
    "released_at" TIMESTAMPTZ,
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
    "is_neutral_site" BOOLEAN NOT NULL DEFAULT false,
    "status" "PrismaMatchStatus" NOT NULL DEFAULT 'SCHEDULED',
    "completed_at" TIMESTAMPTZ,
    "moved_to_game_id" UUID,
    "last_provider_notification_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_event_round_match_games_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_round_match_game_provider_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_event_round_match_game_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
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
    "value" INTEGER NOT NULL,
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
    "base_url" VARCHAR(500) NOT NULL,
    "requests_per_minute" INTEGER NOT NULL,
    "webhooks_enabled" BOOLEAN NOT NULL DEFAULT false,
    "webhook_poll_minutes" INTEGER NOT NULL,
    "webhook_round_poll_minutes" INTEGER NOT NULL,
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
    "playoff_seeds" "PrismaProviderPlayoffSeeds" NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "provider_leagues_pkey" PRIMARY KEY ("id")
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
    "sport_league_position_id" UUID NOT NULL,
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
    "ends_at" TIMESTAMPTZ,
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
    "summary" TEXT NOT NULL DEFAULT '',
    "stats" JSONB NOT NULL DEFAULT '{}',
    "changed_count" INTEGER,
    "error_count" INTEGER NOT NULL DEFAULT 0,
    "details_json" JSONB,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_sync_runs_pkey" PRIMARY KEY ("id")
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
    "provider_season_type" "PrismaProviderSeasonType",
    "provider_place" INTEGER,
    "participant_id" UUID,
    "season_slot_id" UUID,
    "cup_id" UUID,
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
    "sport_league_id" UUID,
    "sport_event_id" UUID,
    "provider_id" UUID,
    "result" JSONB,
    "trigger" "PrismaJobTrigger" NOT NULL,
    "started_by_user_id" UUID,
    "started_at" TIMESTAMPTZ,
    "changed_count" INTEGER,
    "error_type" "PrismaJobErrorType",
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ,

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
CREATE INDEX "squads_league_id_is_active_idx" ON "squads"("league_id", "is_active");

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
CREATE UNIQUE INDEX "league_invitations_invite_code_key" ON "league_invitations"("invite_code");

-- CreateIndex
CREATE INDEX "league_invitations_league_id_status_idx" ON "league_invitations"("league_id", "status");

-- CreateIndex
CREATE INDEX "league_invitations_invited_by_idx" ON "league_invitations"("invited_by");

-- CreateIndex
CREATE INDEX "league_invitations_accepted_by_idx" ON "league_invitations"("accepted_by");

-- CreateIndex
CREATE UNIQUE INDEX "email_messages_idempotency_key_key" ON "email_messages"("idempotency_key");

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
CREATE INDEX "email_messages_template_key_notice_about_league_id_idx" ON "email_messages"("template_key", "notice_about", "league_id");

-- CreateIndex
CREATE INDEX "email_messages_entry_id_idx" ON "email_messages"("entry_id");

-- CreateIndex
CREATE INDEX "email_messages_league_id_idx" ON "email_messages"("league_id");

-- CreateIndex
CREATE INDEX "email_messages_recipient_user_id_idx" ON "email_messages"("recipient_user_id");

-- CreateIndex
CREATE INDEX "email_messages_template_key_sent_at_idx" ON "email_messages"("template_key", "sent_at");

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
CREATE INDEX "sport_leagues_player_platform_tier_profile_id_idx" ON "sport_leagues"("player_platform_tier_profile_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_leagues_sport_id_name_key" ON "sport_leagues"("sport_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "sport_leagues_id_selected_provider_mapping_id_key" ON "sport_leagues"("id", "selected_provider_mapping_id");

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
CREATE INDEX "participants_sport_league_id_status_idx" ON "participants"("sport_league_id", "status");

-- CreateIndex
CREATE INDEX "participants_sport_league_id_name_idx" ON "participants"("sport_league_id", "name");

-- CreateIndex
CREATE INDEX "participants_sport_league_id_ranking_idx" ON "participants"("sport_league_id", "ranking");

-- CreateIndex
CREATE INDEX "participants_name_trgm_idx" ON "participants" USING GIN ("name" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "participants_first_name_trgm_idx" ON "participants" USING GIN ("first_name" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "participants_last_name_trgm_idx" ON "participants" USING GIN ("last_name" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "participants_short_name_trgm_idx" ON "participants" USING GIN ("short_name" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "participants_abbreviation_trgm_idx" ON "participants" USING GIN ("abbreviation" gin_trgm_ops);

-- CreateIndex
CREATE UNIQUE INDEX "participants_sport_league_id_id_key" ON "participants"("sport_league_id", "id");

-- CreateIndex
CREATE INDEX "sport_league_season_participant_teams_player_idx" ON "sport_league_season_participant_teams"("sport_league_id", "participant_id");

-- CreateIndex
CREATE INDEX "sport_league_season_participant_teams_season_team_idx" ON "sport_league_season_participant_teams"("sport_league_season_id", "season_team_id");

-- CreateIndex
CREATE INDEX "sport_league_season_participant_teams_season_idx" ON "sport_league_season_participant_teams"("sport_league_id", "sport_league_season_id");

-- CreateIndex
CREATE INDEX "sport_league_season_participant_teams_position_idx" ON "sport_league_season_participant_teams"("sport_league_id", "sport_league_position_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_participant_teams_season_player_key" ON "sport_league_season_participant_teams"("sport_league_season_id", "participant_id");

-- CreateIndex
CREATE INDEX "sport_league_season_teams_team_idx" ON "sport_league_season_teams"("sport_league_id", "participant_id");

-- CreateIndex
CREATE INDEX "sport_league_season_teams_division_idx" ON "sport_league_season_teams"("sport_league_id", "conference_id", "division_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_teams_season_team_key" ON "sport_league_season_teams"("sport_league_season_id", "participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_teams_season_id_key" ON "sport_league_season_teams"("sport_league_season_id", "id");

-- CreateIndex
CREATE INDEX "participant_provider_mappings_sport_league_id_provider_id_idx" ON "participant_provider_mappings"("sport_league_id", "provider_id");

-- CreateIndex
CREATE INDEX "participant_provider_mappings_participant_id_idx" ON "participant_provider_mappings"("participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "participant_provider_mappings_provider_id_external_id_sport_key" ON "participant_provider_mappings"("provider_id", "external_id", "sport_league_id", "participant_type");

-- CreateIndex
CREATE INDEX "contests_league_id_sport_league_season_id_idx" ON "contests"("league_id", "sport_league_season_id");

-- CreateIndex
CREATE INDEX "contests_sport_league_season_id_idx" ON "contests"("sport_league_season_id");

-- CreateIndex
CREATE INDEX "contests_status_idx" ON "contests"("status");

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
CREATE INDEX "contest_squad_finishes_league_id_championship_year_idx" ON "contest_squad_finishes"("league_id", "championship_year");

-- CreateIndex
CREATE INDEX "contest_squad_finishes_squad_id_league_id_idx" ON "contest_squad_finishes"("squad_id", "league_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_squad_finishes_contest_id_squad_id_key" ON "contest_squad_finishes"("contest_id", "squad_id");

-- CreateIndex
CREATE INDEX "league_year_reviews_sent_by_user_id_idx" ON "league_year_reviews"("sent_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "league_year_reviews_league_id_championship_year_key" ON "league_year_reviews"("league_id", "championship_year");

-- CreateIndex
CREATE INDEX "league_championship_years_platform_points_profile_id_idx" ON "league_championship_years"("platform_points_profile_id");

-- CreateIndex
CREATE INDEX "league_championship_years_platform_championship_profile_id_idx" ON "league_championship_years"("platform_championship_profile_id");

-- CreateIndex
CREATE UNIQUE INDEX "league_championship_years_league_id_championship_year_key" ON "league_championship_years"("league_id", "championship_year");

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
CREATE INDEX "contest_configurations_template_id_idx" ON "contest_configurations"("template_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_config_templates_scoring_configuration_id_key" ON "contest_config_templates"("scoring_configuration_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_config_templates_sport_league_id_contest_type_templ_key" ON "contest_config_templates"("sport_league_id", "contest_type", "template_key");

-- CreateIndex
CREATE UNIQUE INDEX "contest_config_templates_sport_league_id_id_key" ON "contest_config_templates"("sport_league_id", "id");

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
CREATE UNIQUE INDEX "contest_scoring_configurations_id_definition_key" ON "contest_scoring_configurations"("id", "scoring_definition");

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
CREATE INDEX "contest_entry_round_match_predictions_fed_season_seat_id_idx" ON "contest_entry_round_match_predictions"("fed_season_seat_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entry_round_match_predictions_contest_entry_id_spor_key" ON "contest_entry_round_match_predictions"("contest_entry_id", "sport_event_round_match_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entry_standings_contest_entry_id_key" ON "contest_entry_standings"("contest_entry_id");

-- CreateIndex
CREATE INDEX "contest_entry_standings_contest_id_position_idx" ON "contest_entry_standings"("contest_id", "position");

-- CreateIndex
CREATE INDEX "contest_entry_slot_standings_contest_id_contest_season_slot_idx" ON "contest_entry_slot_standings"("contest_id", "contest_season_slot_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entry_slot_standings_contest_entry_id_contest_seaso_key" ON "contest_entry_slot_standings"("contest_entry_id", "contest_season_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_leaderboard_snapshots_contest_id_contest_season_slo_key" ON "contest_leaderboard_snapshots"("contest_id", "contest_season_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_draws_contest_id_key" ON "contest_draws"("contest_id");

-- CreateIndex
CREATE INDEX "contest_draws_drawn_by_user_id_idx" ON "contest_draws"("drawn_by_user_id");

-- CreateIndex
CREATE INDEX "contest_draws_receipts_pending_contest_season_slot_id_idx" ON "contest_draws"("receipts_pending_contest_season_slot_id");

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
CREATE UNIQUE INDEX "sport_event_round_match_games_sport_event_round_match_id_ga_key" ON "sport_event_round_match_games"("sport_event_round_match_id", "game_number");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_match_games_match_id_key" ON "sport_event_round_match_games"("sport_event_round_match_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_match_game_provider_mappings_provider_id__key" ON "sport_event_round_match_game_provider_mappings"("provider_id", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_match_game_provider_mappings_sport_event__key" ON "sport_event_round_match_game_provider_mappings"("sport_event_round_match_game_id", "provider_id");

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
CREATE UNIQUE INDEX "seed_group_provider_mappings_value_key" ON "sport_league_competition_seed_group_provider_mappings"("sport_league_provider_mapping_id", "provider_value");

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
CREATE INDEX "provider_sync_runs_created_at_idx" ON "provider_sync_runs"("created_at" DESC);

-- CreateIndex
CREATE INDEX "provider_sync_runs_provider_id_created_at_idx" ON "provider_sync_runs"("provider_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "provider_sync_runs_status_created_at_idx" ON "provider_sync_runs"("status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "provider_sync_runs_background_job_id_idx" ON "provider_sync_runs"("background_job_id");

-- CreateIndex
CREATE INDEX "provider_sync_runs_sport_league_id_kind_created_at_idx" ON "provider_sync_runs"("sport_league_id", "kind", "created_at" DESC);

-- CreateIndex
CREATE INDEX "provider_sync_runs_sport_event_id_kind_created_at_idx" ON "provider_sync_runs"("sport_event_id", "kind", "created_at" DESC);

-- CreateIndex
CREATE INDEX "provider_sync_findings_sport_league_id_status_severity_idx" ON "provider_sync_findings"("sport_league_id", "status", "severity");

-- CreateIndex
CREATE INDEX "provider_sync_findings_sport_event_id_idx" ON "provider_sync_findings"("sport_event_id");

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
CREATE INDEX "provider_sync_findings_status_changed_by_user_id_idx" ON "provider_sync_findings"("status_changed_by_user_id");

-- CreateIndex
CREATE INDEX "provider_sync_findings_status_status_changed_at_idx" ON "provider_sync_findings"("status", "status_changed_at");

-- CreateIndex
CREATE UNIQUE INDEX "provider_sync_findings_subject_key" ON "provider_sync_findings"("kind", "sport_league_id", "sport_event_id", "provider_id", "provider_value", "provider_season_type", "provider_place", "sync_kind", "participant_id", "season_slot_id", "cup_id");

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
CREATE INDEX "background_jobs_provider_id_idx" ON "background_jobs"("provider_id");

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
ALTER TABLE "sport_leagues" ADD CONSTRAINT "sport_leagues_platform_scoring_profile_id_fkey" FOREIGN KEY ("platform_scoring_profile_id") REFERENCES "platform_scoring_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_leagues" ADD CONSTRAINT "sport_leagues_platform_rating_profile_id_fkey" FOREIGN KEY ("platform_rating_profile_id") REFERENCES "platform_rating_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_leagues" ADD CONSTRAINT "sport_leagues_current_season_fkey" FOREIGN KEY ("id", "current_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "sport_leagues" ADD CONSTRAINT "sport_leagues_id_selected_provider_mapping_id_fkey" FOREIGN KEY ("id", "selected_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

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
ALTER TABLE "participants" ADD CONSTRAINT "participants_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_participant_teams" ADD CONSTRAINT "sport_league_season_participant_teams_season_fkey" FOREIGN KEY ("sport_league_id", "sport_league_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_participant_teams" ADD CONSTRAINT "sport_league_season_participant_teams_rating_as_of_fkey" FOREIGN KEY ("sport_league_id", "rating_as_of_season_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_participant_teams" ADD CONSTRAINT "sport_league_season_participant_teams_player_fkey" FOREIGN KEY ("sport_league_id", "participant_id") REFERENCES "participants"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_participant_teams" ADD CONSTRAINT "sport_league_season_participant_teams_season_team_fkey" FOREIGN KEY ("sport_league_season_id", "season_team_id") REFERENCES "sport_league_season_teams"("sport_league_season_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_participant_teams" ADD CONSTRAINT "sport_league_season_participant_teams_position_fkey" FOREIGN KEY ("sport_league_id", "sport_league_position_id") REFERENCES "sport_league_positions"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_teams" ADD CONSTRAINT "sport_league_season_teams_season_fkey" FOREIGN KEY ("sport_league_id", "sport_league_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_teams" ADD CONSTRAINT "sport_league_season_teams_team_fkey" FOREIGN KEY ("sport_league_id", "participant_id") REFERENCES "participants"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_teams" ADD CONSTRAINT "sport_league_season_teams_conference_fkey" FOREIGN KEY ("sport_league_id", "conference_id") REFERENCES "sport_league_conferences"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_teams" ADD CONSTRAINT "sport_league_season_teams_division_fkey" FOREIGN KEY ("sport_league_id", "conference_id", "division_id") REFERENCES "sport_league_conference_divisions"("sport_league_id", "conference_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "participant_provider_mappings" ADD CONSTRAINT "participant_provider_mappings_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "participant_provider_mappings" ADD CONSTRAINT "participant_provider_mappings_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "participant_provider_mappings" ADD CONSTRAINT "participant_provider_mappings_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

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
ALTER TABLE "cup_standings" ADD CONSTRAINT "cup_standings_squad_id_fkey" FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_squad_finishes" ADD CONSTRAINT "contest_squad_finishes_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_squad_finishes" ADD CONSTRAINT "contest_squad_finishes_squad_fkey" FOREIGN KEY ("squad_id", "league_id") REFERENCES "squads"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_squad_finishes" ADD CONSTRAINT "contest_squad_finishes_contest_fkey" FOREIGN KEY ("contest_id", "league_id", "championship_year") REFERENCES "contests"("id", "league_id", "championship_year") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_year_reviews" ADD CONSTRAINT "league_year_reviews_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_year_reviews" ADD CONSTRAINT "league_year_reviews_sent_by_user_id_fkey" FOREIGN KEY ("sent_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_years" ADD CONSTRAINT "league_championship_years_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_years" ADD CONSTRAINT "league_championship_years_platform_points_profile_id_fkey" FOREIGN KEY ("platform_points_profile_id") REFERENCES "platform_points_profiles"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_years" ADD CONSTRAINT "league_championship_years_platform_championship_profile_id_fkey" FOREIGN KEY ("platform_championship_profile_id") REFERENCES "platform_championship_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_season_slots" ADD CONSTRAINT "contest_season_slots_contest_fkey" FOREIGN KEY ("contest_id", "sport_league_season_id") REFERENCES "contests"("id", "sport_league_season_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_season_slots" ADD CONSTRAINT "contest_season_slots_season_slot_fkey" FOREIGN KEY ("sport_league_season_id", "sport_league_season_competition_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_season_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_configurations" ADD CONSTRAINT "contest_configurations_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_configurations" ADD CONSTRAINT "contest_configurations_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "contest_config_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_configurations" ADD CONSTRAINT "contest_configurations_scoring_configuration_id_fkey" FOREIGN KEY ("scoring_configuration_id") REFERENCES "contest_scoring_configurations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_config_templates" ADD CONSTRAINT "contest_config_templates_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_config_templates" ADD CONSTRAINT "contest_config_templates_scoring_configuration_id_fkey" FOREIGN KEY ("scoring_configuration_id") REFERENCES "contest_scoring_configurations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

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
ALTER TABLE "contest_entry_round_match_predictions" ADD CONSTRAINT "contest_entry_round_match_predictions_fed_season_seat_id_fkey" FOREIGN KEY ("fed_season_seat_id") REFERENCES "sport_league_season_competition_slot_bracket_seats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_round_match_predictions" ADD CONSTRAINT "contest_entry_round_match_predictions_side_fkey" FOREIGN KEY ("sport_event_round_match_id", "sport_event_round_match_side_id") REFERENCES "sport_event_round_match_sides"("sport_event_round_match_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_standings" ADD CONSTRAINT "contest_entry_standings_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_standings" ADD CONSTRAINT "contest_entry_standings_contest_entry_id_fkey" FOREIGN KEY ("contest_entry_id") REFERENCES "contest_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_slot_standings" ADD CONSTRAINT "contest_entry_slot_standings_entry_fkey" FOREIGN KEY ("contest_entry_id", "contest_id") REFERENCES "contest_entries"("id", "contest_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_slot_standings" ADD CONSTRAINT "contest_entry_slot_standings_slot_fkey" FOREIGN KEY ("contest_id", "contest_season_slot_id") REFERENCES "contest_season_slots"("contest_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_leaderboard_snapshots" ADD CONSTRAINT "contest_leaderboard_snapshots_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_leaderboard_snapshots" ADD CONSTRAINT "contest_leaderboard_snapshots_slot_fkey" FOREIGN KEY ("contest_id", "contest_season_slot_id") REFERENCES "contest_season_slots"("contest_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_draws" ADD CONSTRAINT "contest_draws_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_draws" ADD CONSTRAINT "contest_draws_drawn_by_user_id_fkey" FOREIGN KEY ("drawn_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_draws" ADD CONSTRAINT "contest_draws_receipts_pending_contest_season_slot_id_fkey" FOREIGN KEY ("receipts_pending_contest_season_slot_id") REFERENCES "contest_season_slots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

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
ALTER TABLE "sport_event_participants" ADD CONSTRAINT "sport_event_participants_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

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
ALTER TABLE "sport_event_round_match_game_provider_mappings" ADD CONSTRAINT "sport_event_round_match_game_provider_mappings_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_player_stats" ADD CONSTRAINT "sport_event_round_match_game_player_stats_game_fkey" FOREIGN KEY ("sport_event_round_match_id", "sport_event_round_match_game_id") REFERENCES "sport_event_round_match_games"("sport_event_round_match_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_player_stats" ADD CONSTRAINT "sport_event_round_match_game_player_stats_side_fkey" FOREIGN KEY ("sport_event_round_match_id", "sport_event_round_match_side_id") REFERENCES "sport_event_round_match_sides"("sport_event_round_match_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_player_stats" ADD CONSTRAINT "sport_event_round_match_game_player_stats_player_fkey" FOREIGN KEY ("sport_league_id", "participant_id") REFERENCES "participants"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_player_scores" ADD CONSTRAINT "sport_event_round_match_game_player_scores_game_fkey" FOREIGN KEY ("sport_event_round_match_id", "sport_event_round_match_game_id") REFERENCES "sport_event_round_match_games"("sport_event_round_match_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_player_scores" ADD CONSTRAINT "sport_event_round_match_game_player_scores_player_fkey" FOREIGN KEY ("sport_league_id", "participant_id") REFERENCES "participants"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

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
ALTER TABLE "sport_league_season_competitions" ADD CONSTRAINT "sport_league_season_competitions_champion_fkey" FOREIGN KEY ("champion_participant_id") REFERENCES "participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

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
ALTER TABLE "provider_sync_runs" ADD CONSTRAINT "provider_sync_runs_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_runs" ADD CONSTRAINT "provider_sync_runs_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_runs" ADD CONSTRAINT "provider_sync_runs_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE SET NULL ON UPDATE CASCADE;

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
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_participant_id_fkey" FOREIGN KEY ("sport_league_id", "participant_id") REFERENCES "participants"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_season_slot_id_fkey" FOREIGN KEY ("sport_league_id", "season_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_cup_id_fkey" FOREIGN KEY ("sport_league_id", "cup_id") REFERENCES "cups"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_runtime_configs" ADD CONSTRAINT "platform_runtime_configs_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "background_jobs" ADD CONSTRAINT "background_jobs_started_by_user_id_fkey" FOREIGN KEY ("started_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "background_jobs" ADD CONSTRAINT "background_jobs_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_runtime_config_history" ADD CONSTRAINT "platform_runtime_config_history_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_opt_outs" ADD CONSTRAINT "email_opt_outs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------------------------
-- What schema.prisma cannot declare. Everything above is generated from the schema; everything
-- below was built by the pre-squash history by hand and is kept here verbatim from that database.
-- ---------------------------------------------------------------------------------------------

-- Scalar lists: Prisma never emits NOT NULL for them, but the history made these NOT NULL.
ALTER TABLE "leagues" ALTER COLUMN "muted_sport_league_ids" SET NOT NULL;

-- Partial unique indexes.
CREATE UNIQUE INDEX contest_config_templates_one_default ON public.contest_config_templates USING btree (sport_league_id, contest_type) WHERE is_default;
CREATE UNIQUE INDEX event_page_offers_one_primary_key ON public.event_page_offers USING btree (event_page_id) WHERE is_primary;
CREATE UNIQUE INDEX competition_slot_provider_mappings_one_per_provider ON public.sport_league_competition_slot_provider_mappings USING btree (sport_league_competition_slot_id, sport_league_provider_mapping_id) WHERE (match_type <> 'NAME_PATTERN'::"PrismaSlotProviderMatchType");
CREATE UNIQUE INDEX competition_slot_provider_mappings_season_place_key ON public.sport_league_competition_slot_provider_mappings USING btree (sport_league_provider_mapping_id, provider_season_type, provider_place) NULLS NOT DISTINCT WHERE (match_type = 'SEASON_PLACE'::"PrismaSlotProviderMatchType");
CREATE UNIQUE INDEX sport_league_competition_slots_one_of_kind ON public.sport_league_competition_slots USING btree (sport_league_competition_id, slot_kind) WHERE (slot_kind <> ALL (ARRAY['WEEK'::"PrismaSlotKind", 'TOURNAMENT'::"PrismaSlotKind"]));
CREATE UNIQUE INDEX sport_league_competition_slots_one_week ON public.sport_league_competition_slots USING btree (sport_league_competition_id, week_number) WHERE (slot_kind = 'WEEK'::"PrismaSlotKind");
CREATE UNIQUE INDEX sport_league_season_slot_bracket_seats_competition_team_key ON public.sport_league_season_competition_slot_bracket_seats USING btree (sport_league_season_competition_id, season_team_id) WHERE (NOT is_test_data);
CREATE UNIQUE INDEX sport_league_season_competition_slots_one_synced ON public.sport_league_season_competition_slots USING btree (sport_league_season_id, sport_league_competition_slot_id) WHERE (NOT is_test_data);
CREATE UNIQUE INDEX sport_league_season_competition_slots_test_label_key ON public.sport_league_season_competition_slots USING btree (sport_league_season_id, sport_league_competition_slot_id, label) WHERE is_test_data;

-- Unique indexes that treat nulls as equal (NULLS NOT DISTINCT); schema.prisma cannot say so.
DROP INDEX "contest_leaderboard_snapshots_contest_id_contest_season_slo_key";
CREATE UNIQUE INDEX contest_leaderboard_snapshots_contest_id_contest_season_slo_key ON public.contest_leaderboard_snapshots USING btree (contest_id, contest_season_slot_id) NULLS NOT DISTINCT;
DROP INDEX "provider_sync_findings_subject_key";
CREATE UNIQUE INDEX provider_sync_findings_subject_key ON public.provider_sync_findings USING btree (kind, sport_league_id, sport_event_id, provider_id, provider_value, provider_season_type, provider_place, sync_kind, participant_id, season_slot_id, cup_id) NULLS NOT DISTINCT;

-- CHECK constraints.
ALTER TABLE "background_jobs" ADD CONSTRAINT background_jobs_completed_when_finished CHECK (((status <> ALL (ARRAY['SUCCEEDED'::"PrismaBackgroundJobStatus", 'FAILED'::"PrismaBackgroundJobStatus"])) OR (completed_at IS NOT NULL)));
ALTER TABLE "background_jobs" ADD CONSTRAINT background_jobs_leased_when_running CHECK (((status <> 'RUNNING'::"PrismaBackgroundJobStatus") OR (lease_until IS NOT NULL)));
ALTER TABLE "contest_entry_round_match_predictions" ADD CONSTRAINT contest_entry_round_match_predictions_confidence_positive CHECK (((confidence IS NULL) OR (confidence >= 1)));
ALTER TABLE "contest_entry_round_match_predictions" ADD CONSTRAINT contest_entry_round_match_predictions_holder_check CHECK ((num_nonnulls(sport_event_participant_id, fed_season_seat_id) = 1));
ALTER TABLE "contest_entry_round_match_predictions" ADD CONSTRAINT contest_entry_round_match_predictions_void_together CHECK (((voided_at IS NULL) = (void_reason IS NULL)));
ALTER TABLE "contest_entry_squares" ADD CONSTRAINT contest_entry_squares_position_check CHECK (((row_index >= 0) AND (row_index <= 9) AND ((column_index >= 0) AND (column_index <= 9))));
ALTER TABLE "contest_expansions" ADD CONSTRAINT contest_expansions_entries_per_contest_positive CHECK ((entries_per_contest >= 1));
ALTER TABLE "contest_scoring_finish_place_points" ADD CONSTRAINT contest_scoring_finish_place_points_range_check CHECK (((place >= 1) AND (points >= 0)));
ALTER TABLE "contest_scoring_finish_points" ADD CONSTRAINT contest_scoring_finish_points_definition_check CHECK ((scoring_definition = 'FINISH_POSITION_POINTS'::"PrismaScoringDefinition"));
ALTER TABLE "contest_scoring_finish_points" ADD CONSTRAINT contest_scoring_finish_points_range_check CHECK ((did_not_finish_points >= 0));
ALTER TABLE "contest_scoring_game_points" ADD CONSTRAINT contest_scoring_game_points_correct_pick_check CHECK (((scoring_definition <> 'CORRECT_PICK'::"PrismaScoringDefinition") OR ((round_multiplier = 1) AND (upset_bonus_per_seed = 0))));
ALTER TABLE "contest_scoring_game_points" ADD CONSTRAINT contest_scoring_game_points_definition_check CHECK ((scoring_definition = ANY (ARRAY['KNOCKOUT_ROUND_POINTS'::"PrismaScoringDefinition", 'CORRECT_PICK'::"PrismaScoringDefinition"])));
ALTER TABLE "contest_scoring_game_points" ADD CONSTRAINT contest_scoring_game_points_knockout_straight_up_check CHECK (((scoring_definition <> 'KNOCKOUT_ROUND_POINTS'::"PrismaScoringDefinition") OR (pick_basis = 'STRAIGHT_UP'::"PrismaGamePickBasis")));
ALTER TABLE "contest_scoring_game_points" ADD CONSTRAINT contest_scoring_game_points_range_check CHECK (((points_per_win >= 1) AND (round_multiplier >= 1) AND (upset_bonus_per_seed >= 0)));
ALTER TABLE "contest_scoring_strokes_to_par" ADD CONSTRAINT contest_scoring_strokes_to_par_definition_check CHECK ((scoring_definition = 'STROKES_TO_PAR_TOTAL'::"PrismaScoringDefinition"));
ALTER TABLE "contest_scoring_strokes_to_par" ADD CONSTRAINT contest_scoring_strokes_to_par_range_check CHECK (((unplayed_round_to_par >= 0) AND (unplayed_round_to_par <= 20)));
ALTER TABLE "contest_scoring_tiebreakers" ADD CONSTRAINT contest_scoring_tiebreakers_range_check CHECK ((min <= max));
ALTER TABLE "contest_squares_draws" ADD CONSTRAINT contest_squares_draws_digits_check CHECK (((array_length(row_digits, 1) = 10) AND (row_digits @> ARRAY[0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) AND (array_length(column_digits, 1) = 10) AND (column_digits @> ARRAY[0, 1, 2, 3, 4, 5, 6, 7, 8, 9])));
ALTER TABLE "cups" ADD CONSTRAINT cups_crowned_check CHECK ((((status = 'CROWNED'::"PrismaCupStatus") = (crowned_at IS NOT NULL)) AND ((status = 'CROWNED'::"PrismaCupStatus") = (crowned_points_profile_id IS NOT NULL))));
ALTER TABLE "email_messages" ADD CONSTRAINT email_messages_due_when_queued CHECK (((status <> ALL (ARRAY['QUEUED'::"PrismaEmailMessageStatus", 'SENDING'::"PrismaEmailMessageStatus"])) OR (next_attempt_at IS NOT NULL)));
ALTER TABLE "email_messages" ADD CONSTRAINT email_messages_skip_reason_when_skipped CHECK (((status = 'SKIPPED'::"PrismaEmailMessageStatus") = (skip_reason IS NOT NULL)));
ALTER TABLE "email_suppressions" ADD CONSTRAINT email_suppressions_email_lower_case CHECK (((email)::text = lower((email)::text)));
ALTER TABLE "event_pages" ADD CONSTRAINT event_pages_redirect_check CHECK (((redirect_to_page_id IS NULL) OR (redirect_to_page_id <> id)));
ALTER TABLE "event_pages" ADD CONSTRAINT event_pages_url_segment_check CHECK (((url_segment)::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text));
ALTER TABLE "league_payments" ADD CONSTRAINT league_payments_amount_cents_not_negative CHECK ((amount_cents >= 0));
ALTER TABLE "platform_points_profile_places" ADD CONSTRAINT platform_points_profile_places_range_check CHECK (((place >= 1) AND (points >= 0)));
ALTER TABLE "platform_points_profiles" ADD CONSTRAINT platform_points_profiles_after_check CHECK ((points_after_table >= 0));
ALTER TABLE "platform_points_profiles" ADD CONSTRAINT platform_points_profiles_owner_check CHECK (((owner_league_id IS NULL) = (code IS NOT NULL)));
ALTER TABLE "platform_pricing_profile_sources" ADD CONSTRAINT platform_pricing_profile_sources_order_index CHECK ((order_index >= 0));
ALTER TABLE "platform_pricing_profiles" ADD CONSTRAINT platform_pricing_profiles_code_format CHECK (((code)::text ~ '^[A-Z][A-Z0-9_]*$'::text));
ALTER TABLE "platform_pricing_profiles" ADD CONSTRAINT platform_pricing_profiles_values_range CHECK (((salary_cap >= 1) AND (unit >= 1) AND (top_share_percent > (0)::double precision) AND (floor_share_percent > (0)::double precision) AND (floor_share_percent <= top_share_percent) AND (steepness > (0)::double precision)));
ALTER TABLE "platform_rating_profiles" ADD CONSTRAINT platform_rating_profiles_baseline_fill_percent_check CHECK (((baseline_fill_percent >= 0) AND (baseline_fill_percent <= 100)));
ALTER TABLE "platform_rating_profiles" ADD CONSTRAINT platform_rating_profiles_games_counted_check CHECK (((games_counted >= 1) AND (games_counted <= 20)));
ALTER TABLE "platform_rating_profiles" ADD CONSTRAINT platform_rating_profiles_lowest_dropped_check CHECK (((lowest_dropped >= 0) AND (lowest_dropped < games_counted)));
ALTER TABLE "platform_scoring_profile_weights" ADD CONSTRAINT platform_scoring_profile_weights_order_index_check CHECK ((order_index >= 1));
ALTER TABLE "platform_scoring_profile_weights" ADD CONSTRAINT platform_scoring_profile_weights_per_units_check CHECK ((per_units >= 1));
ALTER TABLE "platform_tier_profile_ranges" ADD CONSTRAINT platform_tier_profile_ranges_values CHECK (((tier_number >= 1) AND (from_value >= 1) AND ((to_value IS NULL) OR (to_value >= from_value))));
ALTER TABLE "platform_tier_profile_sources" ADD CONSTRAINT platform_tier_profile_sources_order_index CHECK ((order_index >= 0));
ALTER TABLE "platform_tier_profiles" ADD CONSTRAINT platform_tier_profiles_code_format CHECK (((code)::text ~ '^[A-Z][A-Z0-9_]*$'::text));
ALTER TABLE "platform_tier_profiles" ADD CONSTRAINT platform_tier_profiles_last_tier_max_when_capped CHECK ((((last_tier = 'CAPPED'::"PrismaPlatformTierProfileLastTier") = (last_tier_max IS NOT NULL)) AND ((last_tier_max IS NULL) OR ((last_tier_max >= 1) AND (last_tier_max <= 500)))));
ALTER TABLE "platform_tier_profiles" ADD CONSTRAINT platform_tier_profiles_tier_count_range CHECK (((tier_count >= 1) AND (tier_count <= 20)));
ALTER TABLE "platform_tier_profiles" ADD CONSTRAINT platform_tier_profiles_tier_size_range CHECK (((tier_size >= 1) AND (tier_size <= 500)));
ALTER TABLE "platform_tier_profiles" ADD CONSTRAINT platform_tier_profiles_type_columns CHECK ((((type = 'EQUAL_GROUPS'::"PrismaTierProfileType") AND (tier_count IS NOT NULL) AND (tier_size IS NOT NULL) AND (last_tier IS NOT NULL)) OR ((type = 'RANGES'::"PrismaTierProfileType") AND (tier_count IS NULL) AND (tier_size IS NULL) AND (last_tier IS NULL) AND (last_tier_max IS NULL))));
ALTER TABLE "provider_leagues" ADD CONSTRAINT provider_leagues_quiet_after_minutes_range CHECK (((quiet_after_minutes >= 1) AND (quiet_after_minutes <= 1440)));
ALTER TABLE "provider_leagues" ADD CONSTRAINT provider_leagues_stat_correction_hours_range CHECK (((stat_correction_hours >= 1) AND (stat_correction_hours <= 720)));
ALTER TABLE "provider_leagues" ADD CONSTRAINT provider_leagues_typical_game_minutes_range CHECK (((typical_game_minutes >= 1) AND (typical_game_minutes <= 1440)));
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT provider_sync_findings_place_has_season_type CHECK (((provider_place IS NULL) OR (provider_season_type IS NOT NULL)));
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT provider_sync_findings_season_place CHECK (((provider_season_type IS NULL) OR (provider_value IS NULL)));
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT provider_sync_findings_seen_count_positive CHECK ((seen_count >= 1));
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT provider_sync_findings_sync_kind_check CHECK ((((kind)::text = 'SYNC_FAILED'::text) = (sync_kind IS NOT NULL)));
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT provider_sync_findings_waive_note_required CHECK (((status <> 'WAIVED'::"PrismaProviderSyncFindingStatus") OR (length(btrim(waive_note)) > 0)));
ALTER TABLE "provider_sync_runs" ADD CONSTRAINT provider_sync_runs_changed_count_check CHECK (((changed_count IS NULL) OR (changed_count >= 0)));
ALTER TABLE "provider_sync_runs" ADD CONSTRAINT provider_sync_runs_error_count_check CHECK ((error_count >= 0));
ALTER TABLE "providers" ADD CONSTRAINT providers_requests_per_minute_range CHECK (((requests_per_minute >= 1) AND (requests_per_minute <= 6000)));
ALTER TABLE "providers" ADD CONSTRAINT providers_webhook_poll_minutes_range CHECK (((webhook_poll_minutes >= 1) AND (webhook_poll_minutes <= 240)));
ALTER TABLE "providers" ADD CONSTRAINT providers_webhook_round_poll_minutes_range CHECK (((webhook_round_poll_minutes >= 1) AND (webhook_round_poll_minutes <= 240)));
ALTER TABLE "sport_event_round_match_game_side_result_period_scores" ADD CONSTRAINT sport_event_round_match_game_side_result_period_scores_check CHECK (((period_number >= 1) AND (score >= 0) AND ((kind <> 'SHOOTOUT'::"PrismaPeriodKind") OR (period_number = 1))));
ALTER TABLE "sport_event_round_match_game_side_results" ADD CONSTRAINT sport_event_round_match_game_side_results_periods_completed_che CHECK (((periods_completed IS NULL) OR (periods_completed >= 0)));
ALTER TABLE "sport_event_round_match_game_side_results" ADD CONSTRAINT sport_event_round_match_game_side_results_place_only_when_finis CHECK ((("position" IS NULL) OR (status = 'FINISHED'::"GameSideStatus")));
ALTER TABLE "sport_event_round_match_game_side_results" ADD CONSTRAINT sport_event_round_match_game_side_results_position_check CHECK ((("position" IS NULL) OR ("position" >= 1)));
ALTER TABLE "sport_event_round_match_game_side_results" ADD CONSTRAINT sport_event_round_match_game_side_results_score_check CHECK (((score IS NULL) OR (score >= 0)));
ALTER TABLE "sport_event_round_match_game_side_results" ADD CONSTRAINT sport_event_round_match_game_side_results_start_position_check CHECK (((start_position IS NULL) OR (start_position >= 1)));
ALTER TABLE "sport_event_round_match_sides" ADD CONSTRAINT sport_event_round_match_sides_side_number_check CHECK ((side_number >= 1));
ALTER TABLE "sport_event_round_match_sides" ADD CONSTRAINT sport_event_round_match_sides_spread_half_points_check CHECK (((spread IS NULL) OR ((spread * (2)::numeric) = trunc((spread * (2)::numeric)))));
ALTER TABLE "sport_event_round_match_sides" ADD CONSTRAINT sport_event_round_match_sides_spread_side_one_check CHECK (((spread IS NULL) OR (side_number = 1)));
ALTER TABLE "sport_event_round_matches" ADD CONSTRAINT sport_event_round_matches_advances_elsewhere CHECK (((advances_to_match_id IS NULL) OR (advances_to_match_id <> id)));
ALTER TABLE "sport_event_round_matches" ADD CONSTRAINT sport_event_round_matches_advances_to_side_number_check CHECK ((((advances_to_match_id IS NULL) = (advances_to_side_number IS NULL)) AND ((advances_to_side_number IS NULL) OR (advances_to_side_number = ANY (ARRAY[1, 2])))));
ALTER TABLE "sport_event_round_matches" ADD CONSTRAINT sport_event_round_matches_ending_check CHECK (((ending = 'PLAYED'::"PrismaMatchEnding") OR (status = 'COMPLETED'::"PrismaMatchStatus")));
ALTER TABLE "sport_event_round_matches" ADD CONSTRAINT sport_event_round_matches_loser_advances_elsewhere CHECK (((loser_advances_to_match_id IS NULL) OR (loser_advances_to_match_id <> id)));
ALTER TABLE "sport_event_round_matches" ADD CONSTRAINT sport_event_round_matches_loser_advances_to_side_number_check CHECK ((((loser_advances_to_match_id IS NULL) = (loser_advances_to_side_number IS NULL)) AND ((loser_advances_to_side_number IS NULL) OR (loser_advances_to_side_number = ANY (ARRAY[1, 2])))));
ALTER TABLE "sport_event_round_matches" ADD CONSTRAINT sport_event_round_matches_match_number_positive CHECK ((match_number >= 1));
ALTER TABLE "sport_event_slots" ADD CONSTRAINT sport_event_slots_pricing_together CHECK ((((platform_pricing_profile_id IS NULL) AND (salary_cap IS NULL) AND (pricing_unit IS NULL) AND (top_share_percent IS NULL) AND (floor_share_percent IS NULL) AND (steepness IS NULL)) OR ((platform_pricing_profile_id IS NOT NULL) AND (salary_cap IS NOT NULL) AND (pricing_unit IS NOT NULL) AND (top_share_percent IS NOT NULL) AND (floor_share_percent IS NOT NULL) AND (steepness IS NOT NULL))));
ALTER TABLE "sport_event_slots" ADD CONSTRAINT sport_event_slots_tiebreaker_chooser_check CHECK (((tiebreaker_game_chosen_by_user_id IS NULL) OR (tiebreaker_game_chosen_at IS NOT NULL)));
ALTER TABLE "sport_event_slots" ADD CONSTRAINT sport_event_slots_tier_size_with_profile CHECK (((tier_size IS NULL) OR (platform_tier_profile_id IS NOT NULL)));
ALTER TABLE "sport_events" ADD CONSTRAINT sport_events_auto_release_check_complete CHECK (((auto_release_checked_at IS NULL) = (auto_release_outcome IS NULL)));
ALTER TABLE "sport_events" ADD CONSTRAINT sport_events_auto_release_released_has_no_failed_checks CHECK (((auto_release_outcome IS DISTINCT FROM 'RELEASED'::"PrismaAutoReleaseCheckOutcome") OR (cardinality(auto_release_failed_checks) = 0)));
ALTER TABLE "sport_league_competition_play_in_links" ADD CONSTRAINT sport_league_competition_play_in_links_target_check CHECK ((((to_match_number IS NULL) = (to_side_number IS NULL)) AND (num_nonnulls(to_definition_seat_id, to_match_number) = 1) AND ((outcome = 'WINNER'::"PrismaPlayInOutcome") OR (to_definition_seat_id IS NULL)) AND (match_number >= 1) AND ((to_match_number IS NULL) OR (to_match_number >= 1)) AND ((to_side_number IS NULL) OR (to_side_number = ANY (ARRAY[1, 2])))));
ALTER TABLE "sport_league_competition_seed_groups" ADD CONSTRAINT sport_league_competition_seed_groups_code_format CHECK (((code)::text ~ '^[A-Z][A-Z0-9_]*$'::text));
ALTER TABLE "sport_league_competition_seed_groups" ADD CONSTRAINT sport_league_competition_seed_groups_order_positive CHECK ((order_index >= 1));
ALTER TABLE "sport_league_competition_slot_bracket_seats" ADD CONSTRAINT sport_league_competition_slot_bracket_seats_match_and_side CHECK ((((match_number IS NULL) = (starting_side_number IS NULL)) AND ((match_number IS NULL) OR ((match_number >= 1) AND (starting_side_number >= 1)))));
ALTER TABLE "sport_league_competition_slot_bracket_seats" ADD CONSTRAINT sport_league_competition_slot_bracket_seats_seed_line_check CHECK (((seed IS NOT NULL) OR (seed_group_id IS NULL)));
ALTER TABLE "sport_league_competition_slot_bracket_seats" ADD CONSTRAINT sport_league_competition_slot_bracket_seats_seed_positive CHECK ((seed >= 1));
ALTER TABLE "sport_league_competition_slot_provider_mappings" ADD CONSTRAINT competition_slot_provider_mappings_place CHECK (((match_type = 'SEASON_PLACE'::"PrismaSlotProviderMatchType") OR (provider_place IS NULL)));
ALTER TABLE "sport_league_competition_slot_provider_mappings" ADD CONSTRAINT competition_slot_provider_mappings_season_type CHECK (((match_type = 'SEASON_PLACE'::"PrismaSlotProviderMatchType") = (provider_season_type IS NOT NULL)));
ALTER TABLE "sport_league_competition_slot_provider_mappings" ADD CONSTRAINT competition_slot_provider_mappings_value CHECK (((match_type = ANY (ARRAY['PROVIDER_CODE'::"PrismaSlotProviderMatchType", 'NAME_PATTERN'::"PrismaSlotProviderMatchType"])) = (provider_value IS NOT NULL)));
ALTER TABLE "sport_league_competition_slots" ADD CONSTRAINT sport_league_competition_slots_key_format CHECK (((key)::text ~ '^[A-Z][A-Z0-9_]*$'::text));
ALTER TABLE "sport_league_competition_slots" ADD CONSTRAINT sport_league_competition_slots_periods CHECK ((((period_unit IS NULL) = (period_count IS NULL)) AND ((period_count IS NULL) OR (period_count >= 1))));
ALTER TABLE "sport_league_competition_slots" ADD CONSTRAINT sport_league_competition_slots_series_games CHECK ((((series_format = 'SINGLE_GAME'::"PrismaSeriesFormat") AND (series_games = 1)) OR ((series_format = 'BEST_OF'::"PrismaSeriesFormat") AND (series_games >= 3) AND ((series_games % 2) = 1)) OR ((series_format = 'AGGREGATE'::"PrismaSeriesFormat") AND (series_games >= 2))));
ALTER TABLE "sport_league_competition_slots" ADD CONSTRAINT sport_league_competition_slots_squares_single_game_check CHECK (((NOT squares_eligible) OR ((series_format = 'SINGLE_GAME'::"PrismaSeriesFormat") AND (slot_kind <> 'WEEK'::"PrismaSlotKind"))));
ALTER TABLE "sport_league_competition_slots" ADD CONSTRAINT sport_league_competition_slots_week_number CHECK ((((slot_kind = 'WEEK'::"PrismaSlotKind") = (week_number IS NOT NULL)) AND ((week_number IS NULL) OR (week_number >= 1))));
ALTER TABLE "sport_league_competitions" ADD CONSTRAINT sport_league_competitions_code_format CHECK (((code)::text ~ '^[A-Z][A-Z0-9_]*$'::text));
ALTER TABLE "sport_league_competitions" ADD CONSTRAINT sport_league_competitions_conference_phase CHECK (((conference_id IS NULL) OR (league_phase = 'POSTSEASON_CONFERENCE'::"PrismaLeaguePhase")));
ALTER TABLE "sport_league_competitions" ADD CONSTRAINT sport_league_competitions_order_index CHECK ((order_index >= 1));
ALTER TABLE "sport_league_conference_divisions" ADD CONSTRAINT sport_league_conference_divisions_code_format CHECK (((code)::text ~ '^[A-Z][A-Z0-9_]*$'::text));
ALTER TABLE "sport_league_conferences" ADD CONSTRAINT sport_league_conferences_code_format CHECK (((code)::text ~ '^[A-Z][A-Z0-9_]*$'::text));
ALTER TABLE "sport_league_cup_definitions" ADD CONSTRAINT sport_league_cup_definitions_proper_name_check CHECK (((name_kind = 'NAMED'::"PrismaCupName") = (proper_name IS NOT NULL)));
ALTER TABLE "sport_league_positions" ADD CONSTRAINT sport_league_positions_code_check CHECK (((code)::text ~ '^[A-Z0-9][A-Z0-9_]*$'::text));
ALTER TABLE "sport_league_season_competition_play_in_links" ADD CONSTRAINT sport_league_season_play_in_links_target_check CHECK ((((to_match_number IS NULL) = (to_side_number IS NULL)) AND (num_nonnulls(to_season_seat_id, to_match_number) = 1) AND ((outcome = 'WINNER'::"PrismaPlayInOutcome") OR (to_season_seat_id IS NULL)) AND (match_number >= 1) AND ((to_match_number IS NULL) OR (to_match_number >= 1)) AND ((to_side_number IS NULL) OR (to_side_number = ANY (ARRAY[1, 2])))));
ALTER TABLE "sport_league_season_competition_seed_groups" ADD CONSTRAINT sport_league_season_seed_groups_name_present CHECK ((btrim((name)::text) <> ''::text));
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT sport_league_season_slot_bracket_seats_match_and_side CHECK ((((match_number IS NULL) = (starting_side_number IS NULL)) AND ((match_number IS NULL) OR ((match_number >= 1) AND (starting_side_number >= 1)))));
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT sport_league_season_slot_bracket_seats_seed_line_check CHECK (((seed IS NOT NULL) OR (seed_group_id IS NULL)));
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT sport_league_season_slot_bracket_seats_seed_positive CHECK ((seed >= 1));
ALTER TABLE "sport_league_season_competition_slots" ADD CONSTRAINT sport_league_season_competition_slots_dates CHECK (((starts_at IS NULL) OR (ends_at IS NULL) OR (ends_at >= starts_at)));
ALTER TABLE "sport_league_season_competition_slots" ADD CONSTRAINT sport_league_season_competition_slots_series_games CHECK ((((series_format = 'SINGLE_GAME'::"PrismaSeriesFormat") AND (series_games = 1)) OR ((series_format = 'BEST_OF'::"PrismaSeriesFormat") AND (series_games >= 3) AND ((series_games % 2) = 1)) OR ((series_format = 'AGGREGATE'::"PrismaSeriesFormat") AND (series_games >= 2))));
ALTER TABLE "sport_league_season_competition_slots" ADD CONSTRAINT sport_league_season_competition_slots_test_label CHECK ((is_test_data = (label IS NOT NULL)));
ALTER TABLE "sport_league_season_competition_slots" ADD CONSTRAINT sport_league_season_competition_slots_window CHECK ((((window_starts_at IS NULL) = (window_ends_at IS NULL)) AND ((window_starts_at IS NULL) = (window_status IS NULL)) AND ((window_starts_at IS NULL) OR (window_ends_at > window_starts_at))));
ALTER TABLE "sport_league_season_competitions" ADD CONSTRAINT sport_league_season_competitions_champion_when_completed CHECK (((champion_participant_id IS NULL) OR (status = 'COMPLETED'::"PrismaSeasonCompetitionStatus")));
ALTER TABLE "sport_league_season_teams" ADD CONSTRAINT sport_league_season_teams_division_needs_conference_check CHECK (((division_id IS NULL) OR (conference_id IS NOT NULL)));
ALTER TABLE "sport_league_seasons" ADD CONSTRAINT sport_league_seasons_span CHECK ((ends_at > starts_at));
ALTER TABLE "sport_leagues" ADD CONSTRAINT sport_leagues_auto_release_days_before_start_range CHECK (((auto_release_days_before_start IS NULL) OR ((auto_release_days_before_start >= 1) AND (auto_release_days_before_start <= 30))));
ALTER TABLE "sport_leagues" ADD CONSTRAINT sport_leagues_url_segment_check CHECK (((url_segment)::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text));
ALTER TABLE "sports" ADD CONSTRAINT sports_url_segment_check CHECK (((url_segment)::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text));
