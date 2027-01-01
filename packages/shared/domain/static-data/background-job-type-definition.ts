/**
 * Static data: the background job type definitions (#4422). What each job type IS, one entry per
 * `BackgroundJobType`, loaded by the static adapter (`staticDefinitionReader`) and read through
 * `BackgroundJobTypeDefinitionReader`. Read `README.md` beside this file before changing it.
 *
 * - Belongs here: a fact that is true of a job type itself and changes only with a deployment
 *   (its Activity kind, whether it records sync runs, what its failure for good means).
 * - Does not belong here: anything that can change while the app runs, or a fact about one job
 *   (`BackgroundJob`, a table row). Nor a retry wait, a lease or a concurrency, which are system
 *   tuning (`SystemConfig`, `rules/architecture-rules.md` §5 *System tuning and credentials*). Nor
 *   behaviour: a type's payload schema, scope, subject and handler are code, in their own registries
 *   (`background-job-payloads.ts` and the handler map in `composition/app.ts`).
 * - To add a job type: add the member to `BackgroundJobType`, and the compiler asks for its entry
 *   here with every fact. To add a fact: add the field to `BackgroundJobTypeDefinition`, and the
 *   compiler asks for it on every entry. No migration for a fact.
 *
 * `as const`, so a type can be derived from a fact at compile time (`BackgroundJobTypeNeedingAdmin`).
 *
 * Do not import this list's value. Only the composition root does, to hand it to the adapter
 * (`packages/core-api/src/composition/definitions.ts`); everything else asks the reader, and may
 * `import type` this file to derive a compile-time type from the list with `typeof`.
 */
import { BackgroundJobFinalFailure, BackgroundJobItemKind, BackgroundJobKind, BackgroundJobRerunBy, BackgroundJobType } from '@poolmaster/contract';
import type { BackgroundJobTypeDefinition } from '../background-job-type-definition';

export const BACKGROUND_JOB_TYPE_DEFINITIONS = {
  [BackgroundJobType.SYNC_EVENT_FIELD]: {
    code: BackgroundJobType.SYNC_EVENT_FIELD,
    description: 'Syncs one event\'s field from its league\'s provider: queued by the sync tick and by a root admin\'s Sync now.',
    kind: BackgroundJobKind.SYNC,
    recordsSyncRuns: true,
    // The sync tick queues the sync again, and a failed sync is its own SYNC_FAILED finding.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    // Not only the sync tick starts it: a results write that leaves a match placeable queues one for an
    // event outside the tick's field window, and nothing finds that again, so the queue tries it again.
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.SYNC_EVENT_SCORES]: {
    code: BackgroundJobType.SYNC_EVENT_SCORES,
    description: 'Syncs one event\'s scores from its league\'s provider: queued by the sync tick while its Games are due or in play, by a provider\'s webhook and by a root admin\'s Sync now.',
    kind: BackgroundJobKind.SYNC,
    recordsSyncRuns: true,
    // The sync tick queues the sync again, and a failed sync is its own SYNC_FAILED finding.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    // Not only the sync tick starts it: Games placed past their scores window queue one, and the tick
    // reads only Games within the window, so nothing finds that again and the queue tries it again.
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.SYNC_LEAGUE_EVENTS]: {
    code: BackgroundJobType.SYNC_LEAGUE_EVENTS,
    description: 'Syncs one sport league\'s events from the provider that creates them, for one or more years.',
    kind: BackgroundJobKind.SYNC,
    recordsSyncRuns: true,
    // The sync tick queues the sync again, and a failed sync is its own SYNC_FAILED finding.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.PART,
    // Not only the sync tick starts it: a new Season queues a sync of that Season alone, and the tick's
    // sync reads the current Season and later ones only, so the queue tries it again.
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: true,
  },
  [BackgroundJobType.SYNC_LEAGUE_ROSTER]: {
    code: BackgroundJobType.SYNC_LEAGUE_ROSTER,
    description: 'Syncs one sport league\'s roster for its current Season from its provider: queued by the sync tick.',
    kind: BackgroundJobKind.SYNC,
    recordsSyncRuns: true,
    // The sync tick queues the sync again, and a failed sync is its own SYNC_FAILED finding.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.SCHEDULE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.SYNC_EVENT_BOX_SCORES]: {
    code: BackgroundJobType.SYNC_EVENT_BOX_SCORES,
    description: 'Reads one event\'s box scores from its provider for the Games a contest that picks players covers: queued by the sync tick.',
    kind: BackgroundJobKind.SYNC,
    recordsSyncRuns: true,
    // The sync tick queues the sync again, and a failed sync is its own SYNC_FAILED finding.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.SCHEDULE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.CONTEST_STARTED_EMAILS]: {
    code: BackgroundJobType.CONTEST_STARTED_EMAILS,
    description: 'Queues the "Contest is live" email to the league of one contest that just went live for an event.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // Queued once, by the change it tells of.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.CONTEST_SETTLED_EMAILS]: {
    code: BackgroundJobType.CONTEST_SETTLED_EMAILS,
    description: 'Queues "Final results" to the league of one contest that just completed.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // Queued once, by the change it tells of.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS]: {
    code: BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS,
    description: 'Queues "New date" or "Event cancelled" to the league of one contest on the event.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // Queued once, by the change it tells of.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.SETTLE_SLOT_CONTESTS]: {
    code: BackgroundJobType.SETTLE_SLOT_CONTESTS,
    description: 'Queues a settle job for each contest covering one Season slot that just completed or was cancelled.',
    kind: BackgroundJobKind.SETTLEMENT,
    recordsSyncRuns: false,
    // A settle is queued once, by the slot or game it settles.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.SETTLE_CONTEST]: {
    code: BackgroundJobType.SETTLE_CONTEST,
    description: 'Settles one contest\'s finished covered slots, and the contest itself once every one is finished.',
    kind: BackgroundJobKind.SETTLEMENT,
    recordsSyncRuns: false,
    // A settle is queued once, by the slot or game it settles.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.RESETTLE_SLOT_CONTESTS]: {
    code: BackgroundJobType.RESETTLE_SLOT_CONTESTS,
    description: 'Queues a re-settle job for each contest covering one Season slot a root admin re-settled, and the job that closes the slot\'s findings.',
    kind: BackgroundJobKind.SETTLEMENT,
    recordsSyncRuns: false,
    // Queued once, by the Re-settle it belongs to.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.RESETTLE_CONTEST]: {
    code: BackgroundJobType.RESETTLE_CONTEST,
    description: 'Settles one contest again on the Season slot a root admin re-settled, and tells its commissioners.',
    kind: BackgroundJobKind.SETTLEMENT,
    recordsSyncRuns: false,
    // Queued once, by the Re-settle it belongs to.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS]: {
    code: BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS,
    description: 'Resolves a re-settled slot\'s findings once every contest covering it has been settled again, checking again until then.',
    kind: BackgroundJobKind.SETTLEMENT,
    recordsSyncRuns: false,
    // Queued once, by the Re-settle it belongs to.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS]: {
    code: BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS,
    description: 'Queues "Results corrected" to the commissioners of one contest a Re-settle changed.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // Queued once, by the Re-settle it tells of.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.SETTLE_GAME_CONTESTS]: {
    code: BackgroundJobType.SETTLE_GAME_CONTESTS,
    description: 'Queues one SETTLE_GAME_CONTEST per squares contest played on one game once the game is decided.',
    kind: BackgroundJobKind.SETTLEMENT,
    recordsSyncRuns: false,
    // A settle is queued once, by the slot or game it settles.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.SETTLE_GAME_CONTEST]: {
    code: BackgroundJobType.SETTLE_GAME_CONTEST,
    description: 'Settles one squares contest played on a decided Game: one per contest, queued by SETTLE_GAME_CONTESTS.',
    kind: BackgroundJobKind.SETTLEMENT,
    recordsSyncRuns: false,
    // A settle is queued once, by the slot or game it settles.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.RELEASE_SPORT_EVENT]: {
    code: BackgroundJobType.RELEASE_SPORT_EVENT,
    description: 'Tries one synced DRAFT event\'s automatic release: every ready check passing releases it, any failing holds it.',
    kind: BackgroundJobKind.RELEASE,
    recordsSyncRuns: false,
    // Follow-up work queued once by the write that needs it.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.VALUE_SYNCED_FIELD]: {
    code: BackgroundJobType.VALUE_SYNCED_FIELD,
    description: 'Tiers and prices one event\'s field after a field sync wrote it and its games.',
    kind: BackgroundJobKind.SYNC,
    recordsSyncRuns: false,
    // Follow-up work queued once by the write that needs it.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.ACTIVATE_EVENT_CONTESTS]: {
    code: BackgroundJobType.ACTIVATE_EVENT_CONTESTS,
    description: 'Takes one event\'s contests live at their cutoffs once the event has started.',
    kind: BackgroundJobKind.STATUS,
    recordsSyncRuns: false,
    // Follow-up work queued once by the write that needs it.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS]: {
    code: BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS,
    description: 'Resolves the OPEN unmapped participant findings of feed ids a mapping now names, however it was made.',
    kind: BackgroundJobKind.SYNC,
    recordsSyncRuns: false,
    // No other run resolves an unmapped-participant finding once its participant is mapped: only this
    // job does.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.REFRESH_SLOT_TIEBREAKERS]: {
    code: BackgroundJobType.REFRESH_SLOT_TIEBREAKERS,
    description: 'Runs the tiebreaker game rule for each slot of one event after a write to its games.',
    kind: BackgroundJobKind.STATUS,
    recordsSyncRuns: false,
    // Follow-up work queued once by the write that needs it.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.REFRESH_SEASON_SLOT_DATES]: {
    code: BackgroundJobType.REFRESH_SEASON_SLOT_DATES,
    description: 'Dates each Season slot of one event from its placed Games\' kickoffs, after a write to its games.',
    kind: BackgroundJobKind.STATUS,
    recordsSyncRuns: false,
    // Follow-up work queued once by the write that needs it.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.REFRESH_EVENT_LOCKS]: {
    code: BackgroundJobType.REFRESH_EVENT_LOCKS,
    description: 'Works out the lock time of each Season slot and Game of one event that has not locked, after a write to its starts.',
    kind: BackgroundJobKind.STATUS,
    recordsSyncRuns: false,
    // Follow-up work queued once by the write that needs it.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.RECHECK_EVENT_REMINDERS]: {
    code: BackgroundJobType.RECHECK_EVENT_REMINDERS,
    description: 'Looks again at the entry reminders of one event\'s open and live contests, after a write that may have opened a slot\'s pick window.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // Follow-up work queued once by the write that needs it.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.RECHECK_ALL_REMINDERS]: {
    code: BackgroundJobType.RECHECK_ALL_REMINDERS,
    description: 'Looks again at the entry reminders of every open and live contest, after a root admin changed the entry reminder hours.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // Queued once, by the change to the reminder hours.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR]: {
    code: BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR,
    description: 'Closes one league\'s championship year: queued by the year\'s CHECK_CHAMPIONSHIP_YEAR job once the year is past its settle date and every counted contest is final.',
    kind: BackgroundJobKind.CHAMPIONSHIP,
    recordsSyncRuns: false,
    // Queued once, by the year's check.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.YEAR_IN_REVIEW_EMAILS]: {
    code: BackgroundJobType.YEAR_IN_REVIEW_EMAILS,
    description: 'Sends one league\'s year in review once its championship year closes: queued by the close.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // Queued once, by the change it tells of.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.VOID_UNPLAYED_GAME_PICKS]: {
    code: BackgroundJobType.VOID_UNPLAYED_GAME_PICKS,
    description: 'Voids the picks on one event\'s games the feed postponed or moved to another slot, after a write to its games or their status.',
    kind: BackgroundJobKind.PICKS,
    recordsSyncRuns: false,
    // Follow-up work queued once by the write that needs it.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.SCORE_GAME_PLAYERS]: {
    code: BackgroundJobType.SCORE_GAME_PLAYERS,
    description: 'Scores a rating run\'s Games again under the league\'s composite. A box score write scores its own Games and queues none.',
    kind: BackgroundJobKind.PLAYERS,
    recordsSyncRuns: false,
    // Follow-up work queued once by the write that needs it.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.RATE_LEAGUE_PLAYERS]: {
    code: BackgroundJobType.RATE_LEAGUE_PLAYERS,
    description: 'Rates every roster player of one sport league\'s current Season: queued when a slot completes, a player field is built, or from Re-run.',
    kind: BackgroundJobKind.PLAYERS,
    recordsSyncRuns: false,
    // Follow-up work queued once by the write that needs it.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.BACKFILL_RATING_BOX_SCORES]: {
    code: BackgroundJobType.BACKFILL_RATING_BOX_SCORES,
    description: 'Reads the box scores a sport league\'s rating windows are missing, one event at a time, giving way to its provider\'s due syncs.',
    kind: BackgroundJobKind.SYNC,
    recordsSyncRuns: false,
    // Follow-up work queued once by the write that needs it.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.BUILD_PLAYER_TIER_SETS]: {
    code: BackgroundJobType.BUILD_PLAYER_TIER_SETS,
    description: 'Builds the player tier sets of one sport league\'s released events whose slot before has completed, once each.',
    kind: BackgroundJobKind.PLAYERS,
    recordsSyncRuns: false,
    // Follow-up work queued once by the write that needs it.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.CROWN_DUE_CUPS]: {
    code: BackgroundJobType.CROWN_DUE_CUPS,
    description: 'Crowns the open cups a finished slot or a final contest touches, once every slot each covers is finished and every contest it counts is final.',
    kind: BackgroundJobKind.CHAMPIONSHIP,
    recordsSyncRuns: false,
    // Follow-up work queued once by the write that needs it.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.FLAG_CROWNED_CUP_CORRECTION]: {
    code: BackgroundJobType.FLAG_CROWNED_CUP_CORRECTION,
    description: 'Raises a finding when a root admin\'s Re-settle corrected a contest that counts in a crowned cup.',
    kind: BackgroundJobKind.CHAMPIONSHIP,
    recordsSyncRuns: false,
    // Follow-up work queued once by the write that needs it.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.REMAP_PROVIDER]: {
    code: BackgroundJobType.REMAP_PROVIDER,
    description: 'Re-maps one sport league\'s provider-keyed rows onto a provider league it is mapped to but does not yet sync, before a switch.',
    kind: BackgroundJobKind.SYNC,
    recordsSyncRuns: false,
    // Queued once, by a root admin.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.STARTER,
    safeToRerun: true,
    commitsMoreThanOnce: true,
  },
  [BackgroundJobType.DRAW_SQUARES_BOARD]: {
    code: BackgroundJobType.DRAW_SQUARES_BOARD,
    description: 'Draws one squares board\'s numbers once its game is about to kick off, unless they are drawn already: queued by the automatic draw sweep.',
    kind: BackgroundJobKind.DRAW,
    recordsSyncRuns: false,
    // A sweep queues it again while its work is still owed.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.SCHEDULE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.DRAW_SWEEPSTAKES]: {
    code: BackgroundJobType.DRAW_SWEEPSTAKES,
    description: 'Draws one Sweepstakes still undrawn as its cutoff comes, unless it is drawn already: queued by the Sweepstakes automatic draw sweep.',
    kind: BackgroundJobKind.DRAW,
    recordsSyncRuns: false,
    // A sweep queues it again while its work is still owed.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.SCHEDULE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.CONTEST_ENTRY_REMINDERS]: {
    code: BackgroundJobType.CONTEST_ENTRY_REMINDERS,
    description: 'Checks one contest\'s entry reminders and queues those due: queued by the entry reminder sweep, one job per contest whose check has come.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // A sweep queues it again while its work is still owed.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.SCHEDULE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.SEND_CONTEST_ENTRY_REMINDER]: {
    code: BackgroundJobType.SEND_CONTEST_ENTRY_REMINDER,
    description: 'Sends one commissioner\'s manual entry reminder: queued by the press, in its transaction, one job per send.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // Queued once, by the commissioner's press.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.CHECK_PROVIDER_FINDINGS]: {
    code: BackgroundJobType.CHECK_PROVIDER_FINDINGS,
    description: 'Raises and resolves one provider\'s clock-driven sync findings: queued by the sync tick, one job per provider with a synced league.',
    kind: BackgroundJobKind.SYNC,
    recordsSyncRuns: false,
    // The sync tick queues it again.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.SCHEDULE,
    safeToRerun: true,
    commitsMoreThanOnce: true,
  },
  [BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS]: {
    code: BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS,
    description: 'Sends one Sweepstakes draw\'s receipts: queued once, by the draw.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // Queued once, by the draw.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.REOPEN_VOIDED_ENTRY_WEEKS]: {
    code: BackgroundJobType.REOPEN_VOIDED_ENTRY_WEEKS,
    description: 'Sends back to draft one contest\'s weeks a void of its picks on an event\'s games left short: queued by the void, one job per contest it voided in.',
    kind: BackgroundJobKind.PICKS,
    recordsSyncRuns: false,
    // Queued once, by the void or the sync that needs it.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.TELL_SETTLED_EVENT_START]: {
    code: BackgroundJobType.TELL_SETTLED_EVENT_START,
    description: 'Tells members the start one synced event settled on after a move they were not told of: queued by the league events sync, one job per such event.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // Queued once, by the void or the sync that needs it.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.CHECK_CHAMPIONSHIP_YEAR]: {
    code: BackgroundJobType.CHECK_CHAMPIONSHIP_YEAR,
    description: 'Checks one OPEN championship year past its settle date: waits on its unfinished contests, queues its leagues\' year ends, or settles it. Queued by the hourly year check, one job per due year.',
    kind: BackgroundJobKind.CHAMPIONSHIP,
    recordsSyncRuns: false,
    // A sweep queues it again while its work is still owed.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.SCHEDULE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.LEAGUE_PLAN_PREVIEW_ENDING_EMAILS]: {
    code: BackgroundJobType.LEAGUE_PLAN_PREVIEW_ENDING_EMAILS,
    description: 'Reminds one league\'s commissioners that its Premium preview period is ending: queued by the preview notices sweep, one job per league due a reminder.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // The PLAN_PREVIEW_NOTICES sweep reads every league due a reminder and not yet told, so
    // it queues the league again while the reminder is still due.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.SCHEDULE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS]: {
    code: BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS,
    description: 'Tells one league\'s commissioners of a busy day\'s joins not told at once: queued by the member joined sweep, one job per league and day.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // The MEMBER_JOINED_NOTICES sweep queues only yesterday's joins, so once the day has passed no
    // later run covers a day whose email failed for good.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAIL]: {
    code: BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAIL,
    description: 'Tells one league\'s commissioners of one join at once, when it is one of the league\'s day\'s first three: queued by the join, in its transaction.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // The MEMBER_JOINED_NOTICES sweep's next-day email lists every join of the day not told at once, so
    // a join whose at-once email failed for good is told the next morning.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.LEAGUE_JOIN_SUCCESS_EMAIL]: {
    code: BackgroundJobType.LEAGUE_JOIN_SUCCESS_EMAIL,
    description: 'Sends one joiner the welcome email of the league invitation they accepted: queued by the join, in its transaction.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // Queued once, by the join: no later run looks for a joiner who was never welcomed.
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES]: {
    code: BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES,
    description: 'Queues one league\'s commissioner notices due now: queued by the commissioner notices sweep, one job per league due one.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // The COMMISSIONER_NOTICES sweep works every league's due notices out again, untold
    // ones included, so it queues the league and its notice again while the notice is due.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.SCHEDULE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICE]: {
    code: BackgroundJobType.LEAGUE_COMMISSIONER_NOTICE,
    description: 'Sends one commissioner notice due to one league (a slot set coming up or ready for contests, the weekly digest, or a contest not open yet): queued by LEAGUE_COMMISSIONER_NOTICES, one job per notice.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // The COMMISSIONER_NOTICES sweep works every league's due notices out again, untold
    // ones included, so it queues the league and its notice again while the notice is due.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.SCHEDULE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.COMMISSIONER_NOTICES_PAGE]: {
    code: BackgroundJobType.COMMISSIONER_NOTICES_PAGE,
    description: 'Looks at the next page of active leagues for commissioner notices due at the sweep\'s moment, and queues one LEAGUE_COMMISSIONER_NOTICES job per league due one: queued by the commissioner notices sweep, and by the page before, when that page was full.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // The next sweep starts its pages again from the first.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.SCHEDULE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS]: {
    code: BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS,
    description: 'Queues one CONTEST_LIVE_STANDINGS job per live contest on an event whose results were written: queued by the results write.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // Live standings: the next results write tells the newer standings.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.CONTEST_LIVE_STANDINGS]: {
    code: BackgroundJobType.CONTEST_LIVE_STANDINGS,
    description: 'Queues one CONTEST_STANDINGS_MOMENT job per standings email of one live contest due and untold when it runs: queued by SPORT_EVENT_LIVE_STANDINGS, a buffer after the write.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // Live standings: the next results write tells the newer standings.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.CONTEST_STANDINGS_MOMENT]: {
    code: BackgroundJobType.CONTEST_STANDINGS_MOMENT,
    description: 'Tells one live contest one standings email, a round, event or week: queued by CONTEST_LIVE_STANDINGS, one job per moment.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // Live standings: the next results write tells the newer standings.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.SPORT_EVENT_STILL_DRAFT_EMAILS]: {
    code: BackgroundJobType.SPORT_EVENT_STILL_DRAFT_EMAILS,
    description: 'Tells every active root admin what one draft event still needs before release: queued by the draft event notices sweep, one job per draft and day.',
    kind: BackgroundJobKind.EMAIL,
    recordsSyncRuns: false,
    // The draft event notices sweep queues every draft due its warning and not told today,
    // so it queues the event again that day, and the next day's warning tells the same draft.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.SCHEDULE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.MOVE_ENDED_PLANS_TO_FREE]: {
    code: BackgroundJobType.MOVE_ENDED_PLANS_TO_FREE,
    description: 'Moves every league whose Premium preview period has ended to Free: queued by the preview notices sweep while any league\'s has ended, one job waiting at most.',
    kind: BackgroundJobKind.STATUS,
    recordsSyncRuns: false,
    // The preview notices sweep queues it again while any league's preview has ended.
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.SCHEDULE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.CLEAR_EVENT_PAGES]: {
    code: BackgroundJobType.CLEAR_EVENT_PAGES,
    description: 'Clears the public event pages at the CDN once a change they show has committed: queued by the event pages\' domain event handler, one job waiting at most.',
    kind: BackgroundJobKind.STATUS,
    recordsSyncRuns: false,
    // A clear that fails for good leaves the pages' copies until they age out, within the hour
    // `cache.public.sharedMs` gives them, or the next change's clear goes first (#3884).
    finalFailure: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
  [BackgroundJobType.RAISE_PARTICIPANT_EVENT_VERSIONS]: {
    code: BackgroundJobType.RAISE_PARTICIPANT_EVENT_VERSIONS,
    description: 'Gives every event whose field holds a participant a new schedule version once their name, or another fact a board shows of them, changed: queued by the participant writers\' domain event, so the boards showing them are computed again.',
    kind: BackgroundJobKind.STATUS,
    recordsSyncRuns: false,
    // No later run raises the same events: a job failed for good leaves the boards showing the old name
    // until another of their inputs moves, so a root admin runs it again (#3910).
    finalFailure: BackgroundJobFinalFailure.NEEDS_ADMIN,
    items: BackgroundJobItemKind.NONE,
    rerunBy: BackgroundJobRerunBy.QUEUE,
    safeToRerun: true,
    commitsMoreThanOnce: false,
  },
} as const satisfies Record<BackgroundJobType, BackgroundJobTypeDefinition>;
