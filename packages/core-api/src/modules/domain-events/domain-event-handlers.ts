/**
 * DOMAIN_EVENT_HANDLERS (#1946): the one place that says what follows each kind of change. It is
 * exhaustive over `DomainEventType`, so a new event type without an entry fails typecheck; an
 * entry may be `[]`, which says on purpose that nothing follows. Each handler lives beside its
 * job's builder in the module that owns the job; this map only imports them.
 *
 * The map is pinned by `domain-event-handlers.test.ts`, and the domain event table in
 * docs/BACKGROUND-JOBS.md is generated from it (`npm run docs:domain-events`).
 */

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
  tellLeagueContestSettledHandler,
  tellLeagueContestStartedHandler,
  tellLeaguesEventCancelledHandler,
  tellLeaguesEventRescheduledHandler,
  tellContestsLockMovedHandler,
  tellTiebreakerGameChangedHandler,
} from '../notifications/contest-email-job-requests';
import {
  timeMovedLocksGoLiveHandler,
  timeOpenedContestGoLiveHandler,
} from '../events/event-contests-job-requests';
import { valueSyncedFieldHandler } from '../events/value-synced-field-job';
import { raiseParticipantEventVersionsHandler } from '../events/participant-event-versions-job';
import { refreshBracketWrittenLocksHandler, refreshLockProfileLocksHandler } from '../events/lock-time-job';
import { refreshBracketWrittenSlotDatesHandler } from '../events/season-slot-dates-job';
import { refreshBracketWrittenSlotTiebreakersHandler } from '../events/slot-tiebreaker-job';
import { resolveMappedParticipantFindingsHandler } from '../ingestion/findings/mapped-participant-findings-job';
import { recheckAllRemindersHandler, recheckRemindersOnGameDecidedHandler, recheckRemindersOnGamesChangedHandler, recheckRemindersOnLocksMovedHandler } from '../notifications/recheck-reminders-job';
import { sendSweepstakesDrawReceiptsHandler } from '../selections/draw-receipts-job';
import { reopenVoidedEntryWeeksHandler, voidUnplayedGamePicksHandler } from '../selections/void-game-picks-job';
import { tellLiveStandingsOnGameDecidedHandler, tellLiveStandingsOnResultsChangedHandler, tellLiveStandingsOnStandingsFrozenHandler } from '../notifications/live-standings-job-requests';
import { checkCorrectedContestCupsHandler, crownContestCupsHandler, crownSeasonCupsHandler, crownSlotCupsHandler } from '../cups/cup-crowning-job-requests';
import { scoreUnscoredRatingGamesHandler } from '../player-scores/score-game-players-job';
import { backfillRatingBoxScoresHandler } from '../player-ratings/rating-box-score-backfill-job';
import { buildPlayerTierSetsOnRatingsHandler, buildPlayerTierSetsOnReleaseHandler } from '../events/player-tier-sets-job';
import { sendYearInReviewHandler } from '../history/year-review-job-requests';
import { sendContestEntryReminderHandler } from '../notifications/entry-reminder-job';
import { tellMemberJoinedHandler } from '../notifications/member-joined-job';
import { welcomeJoinerHandler } from '../leagues/join-welcome-job';
import { resettleCorrectedSlotHandler } from '../events/slot-resettle-job-requests';
import { syncFieldOfPlaceableMatchesHandler, syncScoresOfLatePlacedGamesHandler } from '../ingestion/event-sync-job-requests';
import { CLEAR_EVENT_PAGES_ON } from '../event-pages/clear-event-pages-job';
import { DomainEventType } from './domain-event';
import type { DomainEventHandlerMap } from './domain-event-handler';

export const DOMAIN_EVENT_HANDLERS = {
  // An event's status takes no contest live: contests go live at their locks (#3078).
  // An event page shows whether its offers open, which the event's status moves (#3884).
  [DomainEventType.SPORT_EVENT_STATUS_CHANGED]: [
    tellLeaguesEventCancelledHandler,
    // A released event's first slot gets its player tier set (#2030).
    buildPlayerTierSetsOnReleaseHandler,
    CLEAR_EVENT_PAGES_ON.SPORT_EVENT_STATUS_CHANGED,
  ],
  [DomainEventType.SPORT_EVENT_RESCHEDULED]: [tellLeaguesEventRescheduledHandler, CLEAR_EVENT_PAGES_ON.SPORT_EVENT_RESCHEDULED],
  // A results write can finish a round: its live contests hear their standings (#2849). Its boards
  // need nothing: the event's results version moved, so their next read computes them (#3114).
  [DomainEventType.SPORT_EVENT_RESULTS_CHANGED]: [tellLiveStandingsOnResultsChangedHandler],
  // A games write's slot dates, lock times and tiebreaker games are derived in its own unit of work
  // (`EventDerivations`, #3111); its contests' reminders are rechecked.
  [DomainEventType.SPORT_EVENT_GAMES_CHANGED]: [recheckRemindersOnGamesChangedHandler, CLEAR_EVENT_PAGES_ON.SPORT_EVENT_GAMES_CHANGED],
  // A root admin's bracket write dates its slots and works out its locks and tiebreaker games by job.
  [DomainEventType.SPORT_EVENT_BRACKET_WRITTEN]: [refreshBracketWrittenSlotDatesHandler, refreshBracketWrittenLocksHandler, refreshBracketWrittenSlotTiebreakersHandler],
  // Games a feed placed after their scores window have their scores read at once (#3278).
  [DomainEventType.GAMES_PLACED_PAST_SCORES_WINDOW]: [syncScoresOfLatePlacedGamesHandler],
  // A result that finishes the round before an open reseeded round reads the event's field again (#3724).
  [DomainEventType.MATCHES_PLACEABLE]: [syncFieldOfPlaceableMatchesHandler],
  [DomainEventType.GAME_DECIDED]: [recheckRemindersOnGameDecidedHandler, tellLiveStandingsOnGameDecidedHandler],
  // A Game decided settles the squares contests played on it (#2019), a Saturday Wild Card game while its round plays on.
  [DomainEventType.MATCH_GAME_DECIDED]: [settleDecidedGameContestsHandler],
  // A week submitted or sent back to draft is in its contest's leaderboard key (#3114): nothing follows it.
  [DomainEventType.CONTEST_ENTRY_SLOT_STATUS_CHANGED]: [],
  // A contest opened by its commissioner (DRAFT to OPEN) has no email handler: its entry reminders
  // start from the `nextReminderAt` the move sets, and its "New contest open" email is told by
  // contest management. A move changes the contest's row, so its boards' key (#3114).
  [DomainEventType.CONTEST_STATUS_CHANGED]: [
    tellLeagueContestStartedHandler,
    tellLeagueContestSettledHandler,
    crownContestCupsHandler,
    timeOpenedContestGoLiveHandler,
  ],
  // A field an offer's bracket checks read was written: the event pages are cleared (#3884).
  [DomainEventType.SPORT_EVENT_FIELD_SYNCED]: [valueSyncedFieldHandler],
  [DomainEventType.PARTICIPANT_PROVIDER_MAPPED]: [resolveMappedParticipantFindingsHandler],
  // A participant's new name gives every event showing them a new schedule version, so their boards
  // are computed again (#3910), by job: the events' locks come before the participant's.
  [DomainEventType.PARTICIPANT_NAMES_CHANGED]: [raiseParticipantEventVersionsHandler],
  // A postponed or moved Game voids the picks on it (#2016); its locks are derived by its writer (#3111).
  [DomainEventType.GAMES_POSTPONED_OR_MOVED]: [voidUnplayedGamePicksHandler, CLEAR_EVENT_PAGES_ON.GAMES_POSTPONED_OR_MOVED],
  // Each contest the void reached reopens its own weeks in a job of its own (#2916).
  [DomainEventType.GAME_PICKS_VOIDED]: [reopenVoidedEntryWeeksHandler],
  // The entries that guessed a replaced tiebreaker game are told; their guess stays (#2016).
  [DomainEventType.SLOT_TIEBREAKER_GAMES_CHANGED]: [tellTiebreakerGameChangedHandler],
  // A completed slot's Games join the rating windows (#2028). A finished slot settles the contests
  // covering it (18.A), after they go live, so each is told it went live before it is told it finished.
  // Its event and its Season competition (#2158) follow in the writer's unit of work (#3111). A
  // finished slot can crown the cups that cover it (#2036). A championship year closes after its
  // settle date, by the hourly year check (#2666), never on an event.
  // An event page shows whether its slot has started (#3884).
  [DomainEventType.SEASON_SLOT_STATUS_CHANGED]: [settleFinishedSlotContestsHandler, rateLeagueOnSlotCompletedHandler, crownSlotCupsHandler, CLEAR_EVENT_PAGES_ON.SEASON_SLOT_STATUS_CHANGED],
  // Locks set or moved: contests go live and are reminded by them (#3078).
  // ...and an event page's offer closes at its lock (#3884).
  [DomainEventType.CONTEST_LOCKS_MOVED]: [timeMovedLocksGoLiveHandler, recheckRemindersOnLocksMovedHandler, tellContestsLockMovedHandler, CLEAR_EVENT_PAGES_ON.CONTEST_LOCKS_MOVED],
  // A Game's new box score rescores its players' composites (#2027).
  // Scores of a completed slot's Games, and a player field built, rate the league's players again
  // (#2028); scores a running contest reads move its event's results version (#2681, #3113).
  [DomainEventType.GAME_PLAYER_SCORES_WRITTEN]: [rateLeagueOnScoresWrittenHandler],
  [DomainEventType.PLAYER_FIELD_ROWS_WRITTEN]: [rateLeagueOnPlayerFieldRowsHandler],
  // A rating run that found Games unscored under the league's composite has them scored (#2028),
  // and the slot after the one rated gets its player tier set (#2030).
  [DomainEventType.PLAYER_RATINGS_WRITTEN]: [scoreUnscoredRatingGamesHandler, backfillRatingBoxScoresHandler, buildPlayerTierSetsOnRatingsHandler],
  // Each contest a root admin's Re-settle settles again (18.B) tells its league's commissioners; a
  // crowned cup that counts it stays as crowned and raises a finding (#2036). A settle's frozen
  // standings tell its live contests (#1973, #2849, #3113); boards read them through their key (#3114).
  [DomainEventType.CONTEST_EVENT_STANDINGS_FROZEN]: [tellLiveStandingsOnStandingsFrozenHandler],
  [DomainEventType.CONTEST_RESULTS_CORRECTED]: [tellCommissionersResultsCorrectedHandler, checkCorrectedContestCupsHandler],
  // A correction to a settled slot re-settles it by itself a quiet window later (#3060).
  [DomainEventType.SETTLED_SLOT_CORRECTED]: [resettleCorrectedSlotHandler],
  // A sport league's new lock profile works out again the locks of its events still ahead (#3080).
  [DomainEventType.SPORT_LEAGUE_LOCK_PROFILE_CHANGED]: [refreshLockProfileLocksHandler],
  // A root admin's new Season has its slate read at once (#1995).
  [DomainEventType.SPORT_LEAGUE_SEASON_CREATED]: [syncCreatedSeasonHandler],
  // A Season stated complete can crown its all-slots cups, whose last slot may have finished first (#2644).
  [DomainEventType.SEASON_SCHEDULE_STATE_CHANGED]: [crownSeasonCupsHandler],
  // New reminder hours have every open and live contest's next reminder worked out again (#1366).
  [DomainEventType.ENTRY_REMINDER_HOURS_CHANGED]: [recheckAllRemindersHandler],
  // A commissioner's manual entry reminder is emailed by a job of its own (#4109).
  [DomainEventType.CONTEST_ENTRY_REMINDER_SENT]: [sendContestEntryReminderHandler],
  // A draw's entries are emailed the picks it dealt them (#867).
  [DomainEventType.SWEEPSTAKES_DRAWN]: [sendSweepstakesDrawReceiptsHandler],
  // A closed year's review goes out by itself (#2666): no commissioner sends it.
  [DomainEventType.LEAGUE_CHAMPIONSHIP_YEAR_CLOSED]: [sendYearInReviewHandler],
  // A join's commissioners hear of it at once, if it is one of the day's first three (#3446).
  // ...and a joiner by a league invitation is sent its welcome (#3646).
  [DomainEventType.LEAGUE_MEMBER_JOINED]: [tellMemberJoinedHandler, welcomeJoinerHandler],
  // New events, an event's name, a slot's dates, a synced field's changed rows: what an event page
  // shows of its offers. Its kept copies at the CDN are cleared once the change commits (#3884).
  [DomainEventType.SPORT_EVENTS_CREATED]: [CLEAR_EVENT_PAGES_ON.SPORT_EVENTS_CREATED],
  [DomainEventType.SPORT_EVENT_DETAILS_CHANGED]: [CLEAR_EVENT_PAGES_ON.SPORT_EVENT_DETAILS_CHANGED],
  [DomainEventType.SEASON_SLOT_DATES_MOVED]: [CLEAR_EVENT_PAGES_ON.SEASON_SLOT_DATES_MOVED],
  [DomainEventType.SPORT_EVENT_FIELD_CHANGED]: [CLEAR_EVENT_PAGES_ON.SPORT_EVENT_FIELD_CHANGED],
  // A slot's seats: what an offer's bracket checks read (#3896).
  [DomainEventType.SEASON_SLOT_SEATS_CHANGED]: [CLEAR_EVENT_PAGES_ON.SEASON_SLOT_SEATS_CHANGED],
  // A deleted draft: an offer may name its slot (#3895).
  [DomainEventType.SPORT_EVENT_DELETED]: [CLEAR_EVENT_PAGES_ON.SPORT_EVENT_DELETED],
  // A player set built: a tiered or budget offer opens on it (#3921).
  [DomainEventType.PLAYER_TIER_SET_BUILT]: [CLEAR_EVENT_PAGES_ON.PLAYER_TIER_SET_BUILT],
  [DomainEventType.MATCH_SIDES_CHANGED]: [CLEAR_EVENT_PAGES_ON.MATCH_SIDES_CHANGED],
  [DomainEventType.GAME_CANCELLATIONS_CHANGED]: [CLEAR_EVENT_PAGES_ON.GAME_CANCELLATIONS_CHANGED],
} as const satisfies DomainEventHandlerMap;
