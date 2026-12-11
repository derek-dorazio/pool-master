/**
 * DOMAIN_EVENT_HANDLERS (#1946): the one place that says what follows each kind of change. It is
 * exhaustive over `DomainEventType`, so a new event type without an entry fails typecheck; an
 * entry may be `[]`, which says on purpose that nothing follows. Each handler lives beside its
 * job's builder in the module that owns the job; this map only imports them.
 *
 * The map is pinned by `domain-event-handlers.test.ts`, and the domain event table in
 * docs/BACKGROUND-JOBS.md is generated from it (`npm run docs:domain-events`).
 */

import {
  rebuildChangedResultsLeaderboardsHandler,
  rebuildContestLeaderboardsHandler,
  rebuildCorrectedContestLeaderboardsHandler,
  rebuildDecidedGameLeaderboardsHandler,
  rebuildEventLeaderboardsHandler,
  rebuildMovedContestLeaderboardsHandler,
  rebuildScoredGamesLeaderboardsHandler,
} from '../contests/leaderboard-rebuild-job-requests';
import { settleDecidedGameContestsHandler } from '../contests/settle-game-job-requests';
import {
  rateLeagueOnPlayerFieldRowsHandler,
  rateLeagueOnScoresWrittenHandler,
  rateLeagueOnSlotCompletedHandler,
} from '../player-ratings/rate-league-players-job';
import { settleFinishedSlotContestsHandler } from '../contests/settle-slot-job-requests';
import { syncCreatedSeasonHandler } from '../events/league-events-sync-job';
import {
  tellCommissionersResultsCorrectedHandler,
  tellLeagueContestReopenedHandler,
  tellLeagueContestSettledHandler,
  tellLeagueContestStartedHandler,
  tellLeaguesEventCancelledHandler,
  tellLeaguesEventRescheduledHandler,
  tellTiebreakerGameChangedHandler,
} from '../notifications/contest-email-job-requests';
import {
  activateDecidedGameContestsHandler,
  activateEventContestsHandler,
  timeOpenedContestGoLiveHandler,
  timeRescheduledSlotsGoLiveHandler,
  timeRescheduledEventGoLiveHandler,
  timeMovedGamesGoLiveHandler,
  activatePeriodScoredContestsHandler,
  activateSlotContestsHandler,
} from '../events/event-contests-job-requests';
import { syncGamesThenTierFieldHandler } from '../events/synced-field-follow-up-job';
import { resolveMappedParticipantFindingsHandler } from '../ingestion/findings/mapped-participant-findings-job';
import { refreshDecidedGameSlotTiebreakersHandler, refreshRescheduledSlotTiebreakersHandler, refreshSlotTiebreakersHandler } from '../events/slot-tiebreaker-job';
import { refreshSeasonSlotDatesHandler } from '../events/season-slot-dates-job';
import { refreshGamesChangedLocksHandler, refreshPostponedOrMovedLocksHandler, refreshRescheduledSlotLocksHandler, refreshStatusChangedLocksHandler, refreshWindowSetLocksHandler, refreshCreatedEventLocksHandler } from '../events/lock-time-job';
import { recheckAllRemindersHandler, recheckRemindersOnGameDecidedHandler, recheckRemindersOnGamesChangedHandler, recheckRemindersOnSlotsRescheduledHandler } from '../notifications/recheck-reminders-job';
import { reopenVoidedEntryWeeksHandler, voidUnplayedGamePicksHandler } from '../selections/void-game-picks-job';
import { tellLiveStandingsOnGameDecidedHandler, tellLiveStandingsOnResultsChangedHandler } from '../notifications/live-standings-job-requests';
import { refreshFinalChampionHandler, refreshSeasonCompetitionStatusHandler, refreshSeasonPhaseStatusHandler, refreshUnplayedSlotCompetitionHandler } from '../events/season-competition-status-job-requests';
import { catchUpEventStatusHandler, refreshEventStatusHandler, refreshSlotStatusHandler, releasedEventStatusHandler } from '../events/status-refresh-job-requests';
import { crownContestCupsHandler, crownSlotCupsHandler, flagCrownedCupCorrectionHandler } from '../cups/cup-crowning-job-requests';
import { scoreChangedGamePlayersHandler, scoreUnscoredRatingGamesHandler } from '../player-scores/score-game-players-job';
import { backfillRatingBoxScoresHandler } from '../player-ratings/rating-box-score-backfill-job';
import { buildPlayerTierSetsOnRatingsHandler, buildPlayerTierSetsOnReleaseHandler } from '../events/player-tier-sets-job';
import { sendYearInReviewHandler } from '../history/year-review-job-requests';
import { resettleCorrectedSlotHandler } from '../events/slot-resettle-job-requests';
import { DomainEventType } from './domain-event';
import type { DomainEventHandlerMap } from './domain-event-handler';

export const DOMAIN_EVENT_HANDLERS = {
  [DomainEventType.SPORT_EVENT_STATUS_CHANGED]: [
    activateEventContestsHandler,
    tellLeaguesEventCancelledHandler,
    rebuildEventLeaderboardsHandler,
    releasedEventStatusHandler,
    // A released event's first slot gets its player tier set (#2030).
    buildPlayerTierSetsOnReleaseHandler,
  ],
  [DomainEventType.SPORT_EVENT_RESCHEDULED]: [tellLeaguesEventRescheduledHandler, timeRescheduledEventGoLiveHandler],
  // A results write can finish a round or settle an event or week: its live contests hear their standings (#2849).
  [DomainEventType.SPORT_EVENT_RESULTS_CHANGED]: [rebuildChangedResultsLeaderboardsHandler, tellLiveStandingsOnResultsChangedHandler],
  // A games write also dates the event's slots from their Games (#2689) and refreshes their lock times (#3077),
  // which become contests' cutoffs in #3078 in place of the slot dates.
  [DomainEventType.SPORT_EVENT_GAMES_CHANGED]: [refreshSlotTiebreakersHandler, recheckRemindersOnGamesChangedHandler, refreshSeasonSlotDatesHandler, refreshGamesChangedLocksHandler],
  // A game decided was played, so its event's contests past their cutoff go live (#2914).
  [DomainEventType.GAME_DECIDED]: [rebuildDecidedGameLeaderboardsHandler, refreshDecidedGameSlotTiebreakersHandler, recheckRemindersOnGameDecidedHandler, activateDecidedGameContestsHandler, tellLiveStandingsOnGameDecidedHandler],
  // A Game decided settles the squares contests played on it (#2019), a Saturday Wild Card game while its round plays on.
  [DomainEventType.MATCH_GAME_DECIDED]: [settleDecidedGameContestsHandler],
  // A scored period means the game is under way: a squares contest on it goes live (#711, #2914).
  [DomainEventType.GAME_PERIOD_SCORED]: [activatePeriodScoredContestsHandler],
  [DomainEventType.CONTEST_ENTRY_SLOT_STATUS_CHANGED]: [rebuildContestLeaderboardsHandler],
  // A contest opened by its commissioner (DRAFT to OPEN) has no email handler: its entry reminders
  // start from the `nextReminderAt` the move sets, and its "New contest open" email is told by
  // contest management. Every move rebuilds the contest's boards.
  [DomainEventType.CONTEST_STATUS_CHANGED]: [
    tellLeagueContestStartedHandler,
    tellLeagueContestReopenedHandler,
    tellLeagueContestSettledHandler,
    rebuildMovedContestLeaderboardsHandler,
    crownContestCupsHandler,
    timeOpenedContestGoLiveHandler,
  ],
  [DomainEventType.SPORT_EVENT_FIELD_SYNCED]: [syncGamesThenTierFieldHandler],
  [DomainEventType.PARTICIPANT_PROVIDER_MAPPED]: [resolveMappedParticipantFindingsHandler],
  // Status bubbles up (#2013): a Match that moved refreshes its event's slots, and a slot that moved
  // its event; a result written in a FINAL slot moves its competition's champion (#2158).
  [DomainEventType.MATCH_STATUS_CHANGED]: [refreshSlotStatusHandler, refreshFinalChampionHandler, refreshStatusChangedLocksHandler],
  [DomainEventType.GAMES_POSTPONED_OR_MOVED]: [voidUnplayedGamePicksHandler, timeMovedGamesGoLiveHandler, refreshPostponedOrMovedLocksHandler],
  // Each contest the void reached reopens its own weeks in a job of its own (#2916).
  [DomainEventType.GAME_PICKS_VOIDED]: [reopenVoidedEntryWeeksHandler],
  // The entries that guessed a replaced tiebreaker game are told; their guess stays (#2016).
  [DomainEventType.SLOT_TIEBREAKER_GAMES_CHANGED]: [tellTiebreakerGameChangedHandler],
  // A completed slot's Games join the rating windows (#2028). A finished slot settles the contests
  // covering it (18.A), after they go live, so each is told it went live before it is told it finished.
  // A slot that moved refreshes its Season competition, which refreshes its phase (#2158); a
  // A finished slot can crown the cups that cover it (#2036). A championship year closes after its
  // settle date, by the hourly year check (#2666), never on an event.
  [DomainEventType.SEASON_SLOT_STATUS_CHANGED]: [refreshEventStatusHandler, activateSlotContestsHandler, settleFinishedSlotContestsHandler, refreshSeasonCompetitionStatusHandler, rateLeagueOnSlotCompletedHandler, crownSlotCupsHandler],
  [DomainEventType.SEASON_COMPETITION_STATUS_CHANGED]: [refreshSeasonPhaseStatusHandler],
  // A slot that moves reopens no contest: a passed lock stays (#3078). Any change of a slot's dates
  // rechecks its event's reminders and tiebreakers (#2689) and its lock, while that lock is ahead.
  [DomainEventType.SEASON_SLOTS_RESCHEDULED]: [recheckRemindersOnSlotsRescheduledHandler, refreshRescheduledSlotTiebreakersHandler, timeRescheduledSlotsGoLiveHandler, refreshRescheduledSlotLocksHandler],
  // A root admin's window moves the fallback lock of a slot locked by it (#3078).
  [DomainEventType.SEASON_SLOT_WINDOW_SET]: [refreshWindowSetLocksHandler],
  // A new event's slots and Games lock once the lock-time job works them out (#3078).
  [DomainEventType.SPORT_EVENTS_CREATED]: [refreshCreatedEventLocksHandler],
  // An eventless, uncovered week the feed lists no game in is cancelled (26.4c): its competition follows.
  [DomainEventType.SEASON_SLOT_FOUND_UNPLAYED]: [refreshUnplayedSlotCompetitionHandler],
  [DomainEventType.SPORT_EVENT_AUTO_LIFECYCLE_SWITCHED_ON]: [catchUpEventStatusHandler],
  // A Game's new box score rescores its players' composites (#2027).
  [DomainEventType.GAME_PLAYER_STATS_CHANGED]: [scoreChangedGamePlayersHandler],
  // Scores of a completed slot's Games, and a player field built, rate the league's players again
  // (#2028); scores a running contest reads rebuild its event's boards (#2681).
  [DomainEventType.GAME_PLAYER_SCORES_WRITTEN]: [rateLeagueOnScoresWrittenHandler, rebuildScoredGamesLeaderboardsHandler],
  [DomainEventType.PLAYER_FIELD_ROWS_WRITTEN]: [rateLeagueOnPlayerFieldRowsHandler],
  // A rating run that found Games unscored under the league's composite has them scored (#2028),
  // and the slot after the one rated gets its player tier set (#2030).
  [DomainEventType.PLAYER_RATINGS_WRITTEN]: [scoreUnscoredRatingGamesHandler, backfillRatingBoxScoresHandler, buildPlayerTierSetsOnRatingsHandler],
  // Each contest a root admin's Re-settle settles again (18.B) rebuilds its boards and tells its
  // league's commissioners; a crowned cup that counts it stays as crowned and raises a finding (#2036).
  [DomainEventType.CONTEST_RESULTS_CORRECTED]: [rebuildCorrectedContestLeaderboardsHandler, tellCommissionersResultsCorrectedHandler, flagCrownedCupCorrectionHandler],
  // A correction to a settled slot re-settles it by itself a quiet window later (#3060).
  [DomainEventType.SETTLED_SLOT_CORRECTED]: [resettleCorrectedSlotHandler],
  // A root admin's new Season has its slate read at once (#1995).
  [DomainEventType.SPORT_LEAGUE_SEASON_CREATED]: [syncCreatedSeasonHandler],
  // New reminder hours have every open and live contest's next reminder worked out again (#1366).
  [DomainEventType.ENTRY_REMINDER_HOURS_CHANGED]: [recheckAllRemindersHandler],
  // A closed year's review goes out by itself (#2666): no commissioner sends it.
  [DomainEventType.LEAGUE_CHAMPIONSHIP_YEAR_CLOSED]: [sendYearInReviewHandler],
} as const satisfies DomainEventHandlerMap;
