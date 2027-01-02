/**
 * Each background job type's payload schema (#1439). Exhaustive over the enum, so a new type
 * without a schema fails typecheck; the schema lives with the module whose handler reads it.
 */

import type { z } from 'zod';
import type { PayloadShapeRefusals, PayloadShapesHold } from './payload-shape';
import { BackgroundJobSubjectKind, BackgroundJobType, type BackgroundJobTypeNeedingAdmin, type BackgroundJobScope, type BackgroundJobSubject } from '@poolmaster/shared/domain';
import { SyncLeagueEventsJobPayloadSchema } from '../events/league-events-sync-job';
import { EventSyncJobPayloadSchema } from '../ingestion/event-sync-job-requests';
import {
  ContestEventChangedEmailsJobPayloadSchema,
  ContestResultsCorrectedEmailsJobPayloadSchema,
  ContestSettledEmailsJobPayloadSchema,
  ContestStartedEmailsJobPayloadSchema,
} from '../notifications/contest-email-job-requests';
import { SettleContestJobPayloadSchema, SettleSlotContestsJobPayloadSchema } from '../contests/settle-slot-job-requests';
import { SettleGameContestJobPayloadSchema, SettleGameContestsJobPayloadSchema } from '../contests/settle-game-job-requests';
import { CloseResettledSlotFindingsJobPayloadSchema, ResettleContestJobPayloadSchema, ResettleSlotContestsJobPayloadSchema } from '../events/slot-resettle-job-requests';
import { ReleaseSportEventJobPayloadSchema } from '../events/release-sport-event-job';
import { ValueSyncedFieldJobPayloadSchema } from '../events/value-synced-field-job';
import { EventContestsJobPayloadSchema } from '../events/event-contests-job-requests';
import { ResolveMappedParticipantFindingsJobPayloadSchema } from '../ingestion/findings/mapped-participant-findings-job';
import { RefreshSeasonSlotDatesJobPayloadSchema } from '../events/season-slot-dates-job';
import { RefreshEventLocksJobPayloadSchema } from '../events/lock-time-job';
import { RefreshSlotTiebreakersJobPayloadSchema } from '../events/slot-tiebreaker-job';
import { RecheckRemindersJobPayloadSchema, RecheckRemindersOf } from '../notifications/recheck-reminders-job';
import { ReopenVoidedEntryWeeksJobPayloadSchema, VoidUnplayedGamePicksJobPayloadSchema } from '../selections/void-game-picks-job';
import { TellSettledEventStartJobPayloadSchema } from '../events/settled-start-job';
import { SyncLeagueRosterJobPayloadSchema } from '../ingestion/roster/league-roster-sync-job';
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
import { ContestEntryRemindersJobPayloadSchema, SendContestEntryReminderJobPayloadSchema } from '../notifications/entry-reminder-job';
import { SweepstakesDrawReceiptsJobPayloadSchema } from '../selections/draw-receipts-job';
import { CheckChampionshipYearJobPayloadSchema } from '../championship/year-check-job-requests';
import { PlanPreviewEndingJobPayloadSchema } from '../notifications/plan-preview-ending-job';
import { MemberJoinedAtOnceJobPayloadSchema, MemberJoinedNextDayJobPayloadSchema } from '../notifications/member-joined-job';
import { JoinWelcomeJobPayloadSchema } from '../leagues/join-welcome-job';
import { CommissionerNoticeJobPayloadSchema, CommissionerNoticesJobPayloadSchema, CommissionerNoticesPageJobPayloadSchema } from '../notifications/commissioner-notices-job';
import { ContestLiveStandingsJobPayloadSchema, ContestStandingsMomentJobPayloadSchema, SportEventLiveStandingsJobPayloadSchema } from '../notifications/live-standings-job-requests';
import { SportEventStillDraftEmailsJobPayloadSchema } from '../notifications/draft-event-notices-job';
import { MoveEndedPlansToFreeJobPayloadSchema } from '../plans/move-ended-plans-job';
import { ClearEventPagesJobPayloadSchema } from '../event-pages/clear-event-pages-job';
import { RaiseParticipantEventVersionsJobPayloadSchema } from '../events/participant-event-versions-job';
import { DrawSweepstakesJobPayloadSchema } from '../selections/sweepstakes-draw-job';
import { CheckProviderFindingsJobPayloadSchema } from '../ingestion/findings/provider-findings-job';

export const BACKGROUND_JOB_PAYLOADS = {
  [BackgroundJobType.SYNC_EVENT_FIELD]: EventSyncJobPayloadSchema,
  [BackgroundJobType.SYNC_EVENT_SCORES]: EventSyncJobPayloadSchema,
  [BackgroundJobType.CONTEST_STARTED_EMAILS]: ContestStartedEmailsJobPayloadSchema,
  [BackgroundJobType.CONTEST_SETTLED_EMAILS]: ContestSettledEmailsJobPayloadSchema,
  [BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS]: ContestEventChangedEmailsJobPayloadSchema,
  [BackgroundJobType.SETTLE_SLOT_CONTESTS]: SettleSlotContestsJobPayloadSchema,
  [BackgroundJobType.SETTLE_CONTEST]: SettleContestJobPayloadSchema,
  [BackgroundJobType.RESETTLE_SLOT_CONTESTS]: ResettleSlotContestsJobPayloadSchema,
  [BackgroundJobType.RESETTLE_CONTEST]: ResettleContestJobPayloadSchema,
  [BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS]: CloseResettledSlotFindingsJobPayloadSchema,
  [BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS]: ContestResultsCorrectedEmailsJobPayloadSchema,
  [BackgroundJobType.SETTLE_GAME_CONTESTS]: SettleGameContestsJobPayloadSchema,
  [BackgroundJobType.SETTLE_GAME_CONTEST]: SettleGameContestJobPayloadSchema,
  [BackgroundJobType.SYNC_LEAGUE_EVENTS]: SyncLeagueEventsJobPayloadSchema,
  [BackgroundJobType.RELEASE_SPORT_EVENT]: ReleaseSportEventJobPayloadSchema,
  [BackgroundJobType.VALUE_SYNCED_FIELD]: ValueSyncedFieldJobPayloadSchema,
  [BackgroundJobType.ACTIVATE_EVENT_CONTESTS]: EventContestsJobPayloadSchema,
  [BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS]: ResolveMappedParticipantFindingsJobPayloadSchema,
  [BackgroundJobType.REFRESH_SLOT_TIEBREAKERS]: RefreshSlotTiebreakersJobPayloadSchema,
  [BackgroundJobType.REFRESH_SEASON_SLOT_DATES]: RefreshSeasonSlotDatesJobPayloadSchema,
  [BackgroundJobType.REFRESH_EVENT_LOCKS]: RefreshEventLocksJobPayloadSchema,
  [BackgroundJobType.RECHECK_REMINDERS]: RecheckRemindersJobPayloadSchema,
  [BackgroundJobType.SYNC_LEAGUE_ROSTER]: SyncLeagueRosterJobPayloadSchema,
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
  [BackgroundJobType.SEND_CONTEST_ENTRY_REMINDER]: SendContestEntryReminderJobPayloadSchema,
  [BackgroundJobType.CHECK_PROVIDER_FINDINGS]: CheckProviderFindingsJobPayloadSchema,
  [BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS]: SweepstakesDrawReceiptsJobPayloadSchema,
  [BackgroundJobType.REOPEN_VOIDED_ENTRY_WEEKS]: ReopenVoidedEntryWeeksJobPayloadSchema,
  [BackgroundJobType.TELL_SETTLED_EVENT_START]: TellSettledEventStartJobPayloadSchema,
  [BackgroundJobType.CHECK_CHAMPIONSHIP_YEAR]: CheckChampionshipYearJobPayloadSchema,
  [BackgroundJobType.LEAGUE_PLAN_PREVIEW_ENDING_EMAILS]: PlanPreviewEndingJobPayloadSchema,
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS]: MemberJoinedNextDayJobPayloadSchema,
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAIL]: MemberJoinedAtOnceJobPayloadSchema,
  [BackgroundJobType.LEAGUE_JOIN_SUCCESS_EMAIL]: JoinWelcomeJobPayloadSchema,
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES]: CommissionerNoticesJobPayloadSchema,
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICE]: CommissionerNoticeJobPayloadSchema,
  [BackgroundJobType.COMMISSIONER_NOTICES_PAGE]: CommissionerNoticesPageJobPayloadSchema,
  [BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS]: SportEventLiveStandingsJobPayloadSchema,
  [BackgroundJobType.CONTEST_LIVE_STANDINGS]: ContestLiveStandingsJobPayloadSchema,
  [BackgroundJobType.CONTEST_STANDINGS_MOMENT]: ContestStandingsMomentJobPayloadSchema,
  [BackgroundJobType.SPORT_EVENT_STILL_DRAFT_EMAILS]: SportEventStillDraftEmailsJobPayloadSchema,
  [BackgroundJobType.MOVE_ENDED_PLANS_TO_FREE]: MoveEndedPlansToFreeJobPayloadSchema,
  [BackgroundJobType.CLEAR_EVENT_PAGES]: ClearEventPagesJobPayloadSchema,
  [BackgroundJobType.RAISE_PARTICIPANT_EVENT_VERSIONS]: RaiseParticipantEventVersionsJobPayloadSchema,
} as const satisfies Record<BackgroundJobType, z.ZodType>;

/**
 * Every payload holds only ids, moments and cases (#3416): a payload that holds anything else fails
 * typecheck here, its message the job type, the field and why (`payload-shape.ts`). With two or
 * more refused at once the compiler prints the refusals' alias instead: hover `PayloadShapesHeld`
 * to list each by name.
 */
export type PayloadShapesHeld = PayloadShapesHold<PayloadShapeRefusals<typeof BACKGROUND_JOB_PAYLOADS>>;

/** What a job of type `T` carries. */
export type BackgroundJobPayload<T extends BackgroundJobType> = z.infer<(typeof BACKGROUND_JOB_PAYLOADS)[T]>;

/**
 * Each job type's scope, read from its payload when it is queued (#1819), so Activity filters
 * jobs by sport league and event on indexed columns. Exhaustive over the type, so a new type
 * must say what it is about. A job on an event names the event only; its league is the event's.
 */
export const BACKGROUND_JOB_SCOPES: {
  [T in BackgroundJobType]: (payload: BackgroundJobPayload<T>) => BackgroundJobScope;
} = {
  [BackgroundJobType.SYNC_EVENT_FIELD]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.SYNC_EVENT_SCORES]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.CONTEST_STARTED_EMAILS]: ({ sportEventId }) => ({ sportEventId }),
  // A contest's results may span several events, so the job names none.
  [BackgroundJobType.CONTEST_SETTLED_EMAILS]: () => ({}),
  [BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS]: ({ sportEventId }) => ({ sportEventId }),
  // A slot no event plays (#2644) names no event.
  [BackgroundJobType.SETTLE_SLOT_CONTESTS]: (payload) => ('sportEventId' in payload ? { sportEventId: payload.sportEventId } : {}),
  // A contest may cover several events, so the job names none.
  [BackgroundJobType.SETTLE_CONTEST]: () => ({}),
  [BackgroundJobType.RESETTLE_SLOT_CONTESTS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.RESETTLE_CONTEST]: () => ({}),
  [BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS]: () => ({}),
  [BackgroundJobType.SETTLE_GAME_CONTESTS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.SETTLE_GAME_CONTEST]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.RELEASE_SPORT_EVENT]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.SYNC_LEAGUE_EVENTS]: ({ sportLeagueId }) => ({ sportLeagueId }),
  [BackgroundJobType.VALUE_SYNCED_FIELD]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.ACTIVATE_EVENT_CONTESTS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS]: ({ sportLeagueId }) => ({ sportLeagueId }),
  [BackgroundJobType.REFRESH_SLOT_TIEBREAKERS]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.REFRESH_SEASON_SLOT_DATES]: ({ sportEventId }) => ({ sportEventId }),
  [BackgroundJobType.REFRESH_EVENT_LOCKS]: ({ sportEventId }) => ({ sportEventId }),
  // Every contest's recheck names no event.
  [BackgroundJobType.RECHECK_REMINDERS]: (payload) => (payload.of === RecheckRemindersOf.EVENT ? { sportEventId: payload.sportEventId } : {}),
  [BackgroundJobType.SYNC_LEAGUE_ROSTER]: ({ sportLeagueId }) => ({ sportLeagueId }),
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
  [BackgroundJobType.SEND_CONTEST_ENTRY_REMINDER]: () => ({}),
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
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAIL]: () => ({}),
  [BackgroundJobType.LEAGUE_JOIN_SUCCESS_EMAIL]: () => ({}),
  // An office league's notices span every sport league it hears about, so the job names none.
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES]: () => ({}),
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICE]: () => ({}),
  [BackgroundJobType.COMMISSIONER_NOTICES_PAGE]: () => ({}),
  [BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS]: ({ sportEventId }) => ({ sportEventId }),
  // A contest may cover several events, so the job names none.
  [BackgroundJobType.CONTEST_LIVE_STANDINGS]: () => ({}),
  [BackgroundJobType.CONTEST_STANDINGS_MOMENT]: () => ({}),
  [BackgroundJobType.SPORT_EVENT_STILL_DRAFT_EMAILS]: ({ sportEventId }) => ({ sportEventId }),
  // Every league whose preview has ended, whatever it plays, so the job names none.
  [BackgroundJobType.MOVE_ENDED_PLANS_TO_FREE]: () => ({}),
  // Every page, whichever league's event changed, so the job names none.
  [BackgroundJobType.CLEAR_EVENT_PAGES]: () => ({}),
  // Participants of any league, in as many events as hold them, so the job names none.
  [BackgroundJobType.RAISE_PARTICIPANT_EVENT_VERSIONS]: () => ({}),
};

/**
 * What replaces a job's failure for good, for a type whose failure needs a root admin (#3309):
 * a newer success of the same type and subject (the subject read from the typed payload), or
 * nothing, so each failed job stands alone and leaves Findings only by a retry or a close.
 */
const FailedJobReplacedBy = {
  NEWER_SUCCESS_OF_SUBJECT: 'NEWER_SUCCESS_OF_SUBJECT',
  NOTHING: 'NOTHING',
} as const;

/** A NEEDS_ADMIN type's definition: what replaces its failure, and for a subject, how its payload names it. */
type NeedsAdminFailure<T extends BackgroundJobType> =
  | { replacedBy: typeof FailedJobReplacedBy.NOTHING }
  | { replacedBy: typeof FailedJobReplacedBy.NEWER_SUCCESS_OF_SUBJECT; subjectOf: (payload: BackgroundJobPayload<T>) => BackgroundJobSubject | undefined };

const nothing = { replacedBy: FailedJobReplacedBy.NOTHING } as const;
const NEWER_SUCCESS = FailedJobReplacedBy.NEWER_SUCCESS_OF_SUBJECT;
const ofContest = (id: string): BackgroundJobSubject => ({ kind: BackgroundJobSubjectKind.CONTEST, id });
const ofSlot = (id: string): BackgroundJobSubject => ({ kind: BackgroundJobSubjectKind.SEASON_SLOT, id });
const ofEvent = (id: string): BackgroundJobSubject => ({ kind: BackgroundJobSubjectKind.SPORT_EVENT, id });
const ofSportLeague = (id: string): BackgroundJobSubject => ({ kind: BackgroundJobSubjectKind.SPORT_LEAGUE, id });

/**
 * Each job type's subject (#3309), the other half of its final failure: for a NEEDS_ADMIN type, the
 * thing whose work a newer success of the same type would have done, read from its typed payload
 * (none where the payload names no one thing), or nothing when no later job does the same work; null for a type its next run replaces. Typed
 * against the type's `finalFailure` (`BackgroundJobTypeNeedingAdmin`, #4422), so a NEEDS_ADMIN type does not compile without saying
 * which, and a NEXT_RUN_REPLACES type cannot name one. Never read from the dedupe key.
 */
const BACKGROUND_JOB_SUBJECTS: {
  [T in BackgroundJobType]: T extends BackgroundJobTypeNeedingAdmin ? NeedsAdminFailure<T> : null;
} = {
  [BackgroundJobType.SYNC_EVENT_FIELD]: null,
  [BackgroundJobType.SYNC_EVENT_SCORES]: null,
  [BackgroundJobType.SYNC_LEAGUE_EVENTS]: null,
  [BackgroundJobType.SYNC_LEAGUE_ROSTER]: null,
  [BackgroundJobType.SYNC_EVENT_BOX_SCORES]: null,
  // One "Contest is live" and one results email per contest: a later job for it sends what was owed.
  [BackgroundJobType.CONTEST_STARTED_EMAILS]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ contestId }) => ofContest(contestId) },
  [BackgroundJobType.CONTEST_SETTLED_EMAILS]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ contestId }) => ofContest(contestId) },
  // Each tells of its own change: a later change's email does not tell of this one.
  [BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS]: nothing,
  // A settle reads the slot, contest or Game as it stands when it runs, so a later one does it all.
  [BackgroundJobType.SETTLE_SLOT_CONTESTS]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ seasonSlotId }) => ofSlot(seasonSlotId) },
  [BackgroundJobType.SETTLE_CONTEST]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ contestId }) => ofContest(contestId) },
  [BackgroundJobType.RESETTLE_SLOT_CONTESTS]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ seasonSlotId }) => ofSlot(seasonSlotId) },
  // A later Re-settle of the contest settles it again from the slot as it stands.
  [BackgroundJobType.RESETTLE_CONTEST]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ contestId }) => ofContest(contestId) },
  // A later run resolves the slot's findings last seen before its own, later, request: every finding
  // an earlier run would have closed.
  [BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ seasonSlotId }) => ofSlot(seasonSlotId) },
  // Each is keyed to its own Re-settle: a later one's email tells of that one.
  [BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS]: nothing,
  [BackgroundJobType.SETTLE_GAME_CONTESTS]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ sportEventRoundMatchGameId }) => ({ kind: BackgroundJobSubjectKind.GAME, id: sportEventRoundMatchGameId }) },
  // One contest on one Game: two things, so no one subject a later job shares.
  [BackgroundJobType.SETTLE_GAME_CONTEST]: nothing,
  [BackgroundJobType.RELEASE_SPORT_EVENT]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ sportEventId }) => ofEvent(sportEventId) },
  [BackgroundJobType.VALUE_SYNCED_FIELD]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ sportEventId }) => ofEvent(sportEventId) },
  [BackgroundJobType.ACTIVATE_EVENT_CONTESTS]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ sportEventId }) => ofEvent(sportEventId) },
  // Each carries its own mapped ids, and no other run resolves those findings.
  [BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS]: nothing,
  [BackgroundJobType.REFRESH_SLOT_TIEBREAKERS]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ sportEventId }) => ofEvent(sportEventId) },
  [BackgroundJobType.REFRESH_SEASON_SLOT_DATES]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ sportEventId }) => ofEvent(sportEventId) },
  [BackgroundJobType.REFRESH_EVENT_LOCKS]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ sportEventId }) => ofEvent(sportEventId) },
  // The recheck of every contest is about no one event, so its failure stands alone.
  [BackgroundJobType.RECHECK_REMINDERS]: { replacedBy: NEWER_SUCCESS, subjectOf: (payload) => (payload.of === RecheckRemindersOf.EVENT ? ofEvent(payload.sportEventId) : undefined) },
  // One office league's championship year: two things, so no one subject.
  [BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR]: nothing,
  [BackgroundJobType.YEAR_IN_REVIEW_EMAILS]: nothing,
  // Reads every postponed or moved Game of the event as they stand.
  [BackgroundJobType.VOID_UNPLAYED_GAME_PICKS]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ sportEventId }) => ofEvent(sportEventId) },
  // Scores the Games it names, which a later job need not name.
  [BackgroundJobType.SCORE_GAME_PLAYERS]: nothing,
  [BackgroundJobType.RATE_LEAGUE_PLAYERS]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ sportLeagueId }) => ofSportLeague(sportLeagueId) },
  [BackgroundJobType.BACKFILL_RATING_BOX_SCORES]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ sportLeagueId }) => ofSportLeague(sportLeagueId) },
  // Builds the set of one slot, which a later job of the league need not build.
  [BackgroundJobType.BUILD_PLAYER_TIER_SETS]: nothing,
  [BackgroundJobType.CROWN_DUE_CUPS]: { replacedBy: NEWER_SUCCESS, subjectOf: (payload) => {
    switch (payload.of) {
      case CrownDueCupsOf.CONTEST:
        return ofContest(payload.contestId);
      case CrownDueCupsOf.SEASON_SLOT:
        return ofSlot(payload.seasonSlotId);
      case CrownDueCupsOf.CUP:
        return { kind: BackgroundJobSubjectKind.CUP, id: payload.cupId };
      case CrownDueCupsOf.SEASON:
        return { kind: BackgroundJobSubjectKind.SPORT_LEAGUE_SEASON, id: payload.sportLeagueSeasonId };
    }
  } },
  // Each flags one Re-settle's correction.
  [BackgroundJobType.FLAG_CROWNED_CUP_CORRECTION]: nothing,
  // A re-map onto one mapping from another: no one subject.
  [BackgroundJobType.REMAP_PROVIDER]: nothing,
  [BackgroundJobType.DRAW_SQUARES_BOARD]: null,
  [BackgroundJobType.DRAW_SWEEPSTAKES]: null,
  [BackgroundJobType.CONTEST_ENTRY_REMINDERS]: null,
  // One press of the button: no later job sends it.
  [BackgroundJobType.SEND_CONTEST_ENTRY_REMINDER]: nothing,
  [BackgroundJobType.CHECK_PROVIDER_FINDINGS]: null,
  // One draw, made once: no later job sends its receipts.
  [BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS]: nothing,
  // One contest's weeks on one event: two things, so no one subject.
  [BackgroundJobType.REOPEN_VOIDED_ENTRY_WEEKS]: nothing,
  [BackgroundJobType.TELL_SETTLED_EVENT_START]: { replacedBy: NEWER_SUCCESS, subjectOf: ({ sportEventId }) => ofEvent(sportEventId) },
  [BackgroundJobType.CHECK_CHAMPIONSHIP_YEAR]: null,
  [BackgroundJobType.LEAGUE_PLAN_PREVIEW_ENDING_EMAILS]: null,
  // One office league's day of joins: no later job covers that day.
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS]: nothing,
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAIL]: null,
  // One invitation and one joiner: no later job sends it.
  [BackgroundJobType.LEAGUE_JOIN_SUCCESS_EMAIL]: nothing,
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES]: null,
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICE]: null,
  [BackgroundJobType.COMMISSIONER_NOTICES_PAGE]: null,
  [BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS]: null,
  [BackgroundJobType.CONTEST_LIVE_STANDINGS]: null,
  [BackgroundJobType.CONTEST_STANDINGS_MOMENT]: null,
  [BackgroundJobType.SPORT_EVENT_STILL_DRAFT_EMAILS]: null,
  [BackgroundJobType.MOVE_ENDED_PLANS_TO_FREE]: null,
  [BackgroundJobType.CLEAR_EVENT_PAGES]: null,
  [BackgroundJobType.RAISE_PARTICIPANT_EVENT_VERSIONS]: nothing,
};

/**
 * The subject of a job of `type` with this schema-checked payload (#3309): what its type's definition reads
 * from it, or undefined for a type that names none.
 */
export function backgroundJobSubjectOf(type: BackgroundJobType, payload: unknown): BackgroundJobSubject | undefined {
  // The registry is exhaustive over the type, and the payload was checked against the type's
  // schema, so the definition for `type` reads this payload.
  const definition = BACKGROUND_JOB_SUBJECTS[type] as { replacedBy: typeof FailedJobReplacedBy.NOTHING } | { replacedBy: typeof NEWER_SUCCESS; subjectOf: (payload: unknown) => BackgroundJobSubject | undefined } | null;
  return definition !== null && definition.replacedBy === FailedJobReplacedBy.NEWER_SUCCESS_OF_SUBJECT ? definition.subjectOf(payload) : undefined;
}
