# Background Jobs

A request that starts work it does not wait for hands it to a **background job** (#1439): a row
in `background_jobs`, written in the same transaction as the change that caused it. Any core-api
task claims it, runs it, and retries it on failure; a deploy or a crashed task never loses it.
The code is `packages/core-api/src/modules/background-jobs`.

Which jobs follow which change is declared once, in the domain event handler map
(`DOMAIN_EVENT_HANDLERS`, `modules/domain-events`, #1946): a writer describes its change as a
typed domain event, collects the jobs its handlers ask for, and writes them in its own
transaction (`rules/architecture-rules.md` §4 *Follow-up work is a domain event handler*). The
table under *Domain event handlers* below is generated from the map. Writers not yet moved onto
it (epic #1946) still build their jobs where the table of job types says.

Recurring work (the lifecycle sweep, the automatic event release sweep, each kind of clock-driven email's sweep, the provider loops,
the nightly cleanup, the email sender) stays on its own timer behind a job lock (`rules/architecture-rules.md` §4 *Background jobs run
on one server task*). The job table is for one-off work.

## The job types

| Type | Queued by | Handler | Why a retry is safe |
|---|---|---|---|
| `SYNC_EVENT_FIELD`, `SYNC_EVENT_SCORES` | One event's field or scores (#2009): the sync tick on its schedule, a root admin's Sync now (`submitEventSync`, #1441, one job per kind with its `SUBMITTED` run in one transaction), and, for scores, a verified provider webhook (#1498, due about 60 seconds out so a burst coalesces, and a reconciling one ten minutes after play ends) and a feed's load that places Games past the scores window (GAMES_PLACED_PAST_SCORES_WINDOW, #3278, for a provider the clock starts). Payload: our event's id and its case (#3014): `SUBMITTED_RUN` with the run a Sync now submitted, or `OWN_RUN`. Dedupe key `<type>:SYNC:<sportEventId>` (or `:RECONCILE:`), and `<type>:SUBMITTED_RUN:<syncRunId>` for a Sync now's job | `EventSyncJobs.fetchField` and `fetchScores`, each a fetch, then one write: a Sync now's job runs its run; any other records a run of its own, by its trigger, and skips while the event's provider is not running here or, for scores, while live scores are off | A Sync now's job runs its run only while it is still `SUBMITTED`; on a retry a run an earlier try left `IN_PROGRESS` is marked `FAILED` as interrupted (#1445; `ProviderSyncRunLedger.failInterruptedRuns`, #1828), and a failure that could not be written fails the job so that retry happens. A read the provider fails is recorded on its run, and the job still succeeds. A write that fails rolls back whole, marks the run `FAILED` and fails the job: for good on a Sync now, to be tried again otherwise. An event gone, or with no id at its provider, fails the job for good |
| `SYNC_LEAGUE_EVENTS` | A root admin's **Sync now** on a synced sport league (`POST /api/v1/ingestion/sport-leagues/:id/events-sync`, the one asked year or this year and next), the sync tick on the EVENTS policy's interval (`SyncTick.eventsJobs`, one job per synced league, #1819), and a root admin's new Season (`sync-created-season`, one job of that Season), but only where the league's provider's syncs start on schedule: a provider whose syncs start on load is synced by its loaded documents (#3393). Payload: the league and its case (#3014): `SEASON` with the one Season asked for, or `ALL_SEASONS` (the current Season and every later one, as the job runs); what started it, and the admin, are the job's own (#1861); dedupe key `SYNC_LEAGUE_EVENTS:<sportLeagueId>:SEASON:<sportLeagueSeasonId>` or `SYNC_LEAGUE_EVENTS:<sportLeagueId>:ALL_SEASONS`, so a press for another Season gets its own job | `LeagueEventsSync.run`: one `EVENTS` sync run per job, created `IN_PROGRESS` with the job's id; for each year it lists the provider's events, creates the new ones and keeps the rest current, writing progress to the run; the run ends `COMPLETED` with what changed, and the job's result carries the counts. A league gone or no longer synced, or a provider refusal that would repeat, is a `PermanentBackgroundJobError` | Creating an event is keyed by the provider and its external id, so a retry updates what an earlier try created; on a retry the run an earlier try left `IN_PROGRESS` is marked `FAILED` as interrupted |
| `SYNC_LEAGUE_ROSTER` | The sync tick on the roster policy (#2025), one job per synced league whose provider mapping names position codes, due once its interval has passed since the league's latest one. Payload: the sport league; dedupe key `SYNC_LEAGUE_ROSTER:<sportLeagueId>` | `LeagueRosterSync.run`: one `ROSTER` sync run per job; it reads the provider's roster for the league's current Season and writes that Season's roster rows, new players and their mappings, renames and last-seen times in one transaction, with the `PARTICIPANT_PROVIDER_MAPPED` jobs of the new players. A league with no current Season, or none the provider has an id for, completes its run saying so. A provider refusal that would repeat is a `PermanentBackgroundJobError` | Players are keyed by the provider's id and rows by Season and player, so a retry updates what an earlier try wrote; on a retry the run an earlier try left `IN_PROGRESS` is marked `FAILED` as interrupted (#1828) |
| `SYNC_EVENT_BOX_SCORES` | The sync tick on the box scores policy (#2026), one job per event with a Game a player-pick contest covers, in play, or final until that contest settles and through its provider league's stat correction window, in a league whose provider's plan has player stats; due once its interval has passed since the event's latest one. Payload: the sport league, the event and its Games; dedupe key `SYNC_EVENT_BOX_SCORES:<sportEventId>` | `EventBoxScoreSync.run`: one `BOX_SCORES` sync run per job; it reads the Games' box scores through `GameBoxScoreSync` and writes each changed Game's stat rows and scores those Games' players in one transaction (#3118). A league gone or no longer synced is a `PermanentBackgroundJobError` | Rows are keyed by Game, player and stat, and only Games whose rows differ are rewritten, so a retry writes nothing new; on a retry the run an earlier try left `IN_PROGRESS` is marked `FAILED` as interrupted (#1828) |
| `CHECK_PROVIDER_FINDINGS` | The sync tick (#2921), each tick, one job per provider with a synced league, in the tick's one insert. Payload: the provider's code; dedupe key `CHECK_PROVIDER_FINDINGS:<providerCode>`, so a tick before the job runs queues nothing | `ProviderFindingsCheck.parts` (#3005): reads every league synced from the provider when it runs (the same set its resolves cover), and raises and resolves the provider's clock-driven findings (`PROVIDER_PLAN_HAS_NO_STATS` while box scores are on, `NO_PROVIDER_LIVE_SCORES` while live scores are on, `GAME_OVERDUE`, `GAME_POSTPONED_NO_DATE`, `SLOT_HAS_NO_GAMES`, and the start findings `SLOT_GAMES_NOT_PLACED_AT_START`, `START_TIME_MISSING`, `GAME_KICKOFF_MISSING`, `GAME_NOT_STARTED_AT_KICKOFF`, the settle finding `SLOT_NOT_SETTLED` (not for a slot whose settle job failed for good and is still open on Findings, #3546), `EVENT_ROUND_NOT_SCORED` for completed events within their correction window, and the league-level `NEXT_SEASON_MISSING`) under each league's feed. Each check is a part: its reads and its raises and resolves commit in a unit of work of their own, one check after another, so a check that throws is undone alone and the others' findings still commit. A check that throws fails the job for good, with no runner retry: the next tick is the retry, so a check that keeps failing leaves one `FAILED` row per provider each minute, and such a run of rows on Activity is one problem, not many. The run's counts are those of the checks that committed. A run that opened and resolved nothing leaves no row (#1865) | Each finding is deduplicated per kind and subject, and a resolve leaves alone what is still held, so a second run opens and resolves nothing |
| `CONTEST_STARTED_EMAILS` | Each contest that goes live (the `tell-league-contest-started` handler of `CONTEST_STATUS_CHANGED`, as `EventLifecycleService` moves it through `ContestLifecycle`, #1387, #1949), with its move to `ACTIVE`. Payload: the contest and the event that started it; dedupe key `CONTEST_STARTED_EMAILS:<contestId>` | `ContestEmailJobs.contestStarted`: reads the contest and event again and queues "Contest is live" (E1) to the league; a contest no longer `ACTIVE` (already finished) is skipped (#3112) | Each email's outbox idempotency key is the contest, the event and the person, so a retry queues only what an earlier try did not |
| `CONTEST_SETTLED_EMAILS` | Each contest that completes (the `tell-league-contest-settled` handler of `CONTEST_STATUS_CHANGED`, as `ContestSettlementService` moves it through `ContestLifecycle`, #1387, #1949), with its move to `COMPLETED`. Payload: the contest; dedupe key `CONTEST_SETTLED_EMAILS:<contestId>` | `ContestEmailJobs.contestSettled`: reads the final places frozen at settlement and queues "Final results" (F1 to F3); a contest no longer completed is skipped | As above, keyed by the contest and the person |
| `CONTEST_EVENT_CHANGED_EMAILS` | Each open or live contest on an event that is moved or cancelled (`ContestNotices.sportEventChangedJobs`, #1458), and each pick window of one whose lock moved (`ContestNotices.lockMovedJobs`, #3440, through `tell-contests-lock-moved` on `CONTEST_LOCKS_MOVED`, written with the locks; dedupe key `...:<sportEventId>:lock` or `...:lock-slot-<contestSeasonSlotId>`). A cancellation or a moved start writes them, through the `tell-leagues-event-cancelled` and `tell-leagues-event-rescheduled` handlers, in the same transaction as the event's change (#1464, #1951), so a change that fails or loses a race queues none and one that lands always has them; a cancellation's are written while its contests are still open, before its settle job finishes them. Payload: ids only (#3039): the contest, the event and the kind of change (a replaced tiebreaker game also its slot and game); dedupe key `CONTEST_EVENT_CHANGED_EMAILS:<contestId>:<sportEventId>:<kind>` (a tiebreaker game, its slot and game), so moves before it runs are one job | `ContestEmailJobs.contestEventChanged`: reads the contest and event again and queues C6 or C7 to its commissioners and entrants, whatever the contest's status now (a cancellation's job may run after settlement); the event's start and a tiebreaker game's start are read as the job runs. A contest or event gone is skipped, and so is a change that no longer stands (#3112): a move whose event is at the start these members were last told by another job, a cancellation whose event is no longer cancelled, a tiebreaker game no longer its slot's. A move is not told to a contest still taking picks on the event. A moved lock reads its window's lock as it runs: skipped when the window is gone, has no lock or one passed, or is the lock last told; a lock later than the one last told is held with `RunAgainLater` until the reschedule notice gap ends after the last lock-moved email, and an earlier one is told at once (#3471) | Keyed by the contest, the change and the person; a move's by the job that told it |
| `LEAGUE_PLAN_PREVIEW_ENDING_EMAILS` | Each league due a Premium preview ending reminder that has not had it, as the five-minute `PLAN_PREVIEW_NOTICES` sweep finds them (#2852), all in one insert. Payload: the league; dedupe key `LEAGUE_PLAN_PREVIEW_ENDING_EMAILS:<leagueId>` | `planPreviewEndingJobHandler` over `PlanPreviewNotices.remindLeague`: reads the league again and queues the most urgent reminder due today to its active commissioners; a league no longer due one (its date moved, on Free, inactive, or already told) is discarded. A reminder that throws fails the job for good, with no runner retry: the sweep is the retry, every five minutes while the league is due and untold | Each email's subject is the league, the renewal date and the reminder, so a second run finds it told and sends nothing |
| `MOVE_ENDED_PLANS_TO_FREE` | The five-minute `PLAN_PREVIEW_NOTICES` sweep, while any league not on Free has a renewal date that has passed (`LeagueRepository.hasEndedPlans`, #3415), in the same insert as the sweep's reminder jobs; the sweep queues it even when its reminder reads fail. Payload: none; dedupe key `MOVE_ENDED_PLANS_TO_FREE`, so one waits at most | `moveEndedPlansToFreeJobHandler` over `LeaguePlanService.moveEndedToFree`: moves every league whose date has passed by the time it runs to `FREE` in one transaction, each with a `league_plan_changes` row made by no one (`PREVIEW_ENDED`), its rows locked first so an extension committing meanwhile keeps its league on its plan. A run that finds none leaves no row (#1865) | A league moved is on Free, so a second run finds none, moves nothing and leaves no row |
| `LEAGUE_MEMBER_JOINED_EMAIL` | The `tell-member-joined` handler of `LEAGUE_MEMBER_JOINED`, in the join's own transaction, for each league join: accepting a league invitation, or joining as a squad's co-owner (#3446). Payload: the league and the user; dedupe key `LEAGUE_MEMBER_JOINED_EMAIL:<leagueId>:<userId>` | `memberJoinedAtOnceJobHandler` over `MemberJoinedNotices.tellJoined`: emails the league's commissioners at once when the join is one of its day's first three (US Eastern); a league closed, a membership gone, a later join of a busy day, or a join already told (at once, or in the day's next day email) is discarded. An email that throws fails this job alone, and the runner tries it again; the join stays committed | The email's subject is the membership and its join time, so a second run finds it told and sends nothing |
| `LEAGUE_JOIN_SUCCESS_EMAIL` | The `welcome-joiner` handler of `LEAGUE_MEMBER_JOINED`, in the join's own transaction, for each join by accepting a league invitation (a squad's co-owner seated by its invitation has none) (#3646). Payload: the invitation and the user; dedupe key `LEAGUE_JOIN_SUCCESS_EMAIL:<leagueInvitationId>:<userId>` | `joinWelcomeJobHandler` over `InvitationService.sendJoinWelcome`: reads the invitation, league, joiner, their squad and the league's open contests and queues the joiner's welcome; an invitation, league or account gone, a league closed, or a joiner no longer an active member is discarded. An email that throws fails this job alone, and the runner tries it again; the join stays committed | The email's subject is the invitation and its recipient, so a second run finds it recorded and queues nothing more |
| `LEAGUE_MEMBER_JOINED_EMAILS` | Each league with joins yesterday (US Eastern) not told at once and no next day email yet, as the five-minute `MEMBER_JOINED_NOTICES` sweep finds them once the overnight hour has come (#2851), all in one insert. Payload: the league and the day; dedupe key `LEAGUE_MEMBER_JOINED_EMAILS:<leagueId>:<day>` | `memberJoinedNextDayJobHandler` over `MemberJoinedNotices.tellNextDay`: reads the league's joins that day again and emails its commissioners those not told at once; a league closed, already told that day, or with every join told at once is discarded. An email that throws fails the job for good, with no runner retry: the sweep is the retry, every five minutes while the day is untold | The email's subject is the league and the day, so a second run finds it told and sends nothing |
| `LEAGUE_COMMISSIONER_NOTICES` | Each league due "Coming up soon" (C1), "Ready for contests" (C2), the weekly digest or "Your contest isn't open yet" (C4), as the five-minute `COMMISSIONER_NOTICES` sweep works them out (#2850), a page of 200 leagues at a time (#2825), each page in one insert. Payload: the league; dedupe key `LEAGUE_COMMISSIONER_NOTICES:<leagueId>` | `commissionerNoticesJobHandler` over `CommissionerNotices.noticeLeague`: works out that league's notices again, reading only its own league's contests, drafts, told checks and commissioners, and answers one `LEAGUE_COMMISSIONER_NOTICE` job per notice, which the runner writes in one insert (#3069). It sends nothing itself; a league no longer due any (told since, closed, or with no active commissioner) is discarded | It writes nothing but its notice jobs, each deduped per league and notice, so a second run queues none more while they wait, and none once each is told |
| `LEAGUE_COMMISSIONER_NOTICE` | `LEAGUE_COMMISSIONER_NOTICES`, one per notice due to its league (#3069), due at once. Payload: ids only, a discriminated union on `of`: `SLOT_SET` (the league and the set's Season slot ids), `WEEKLY_DIGEST` (the league) or `CONTEST_NOT_OPEN` (the league and the contest); dedupe key `LEAGUE_COMMISSIONER_NOTICE:<leagueId>:<of>:<set, contest or league>` | `commissionerNoticeJobHandler` over `CommissionerNotices.sendNotice`: works the one notice out again and sends it; one no longer due is discarded. A send that throws fails this job alone, for good, with no runner retry: the league's other notices are their own jobs, and the sweep queues the failed one again while it is due | Each email's subject (slot set, Monday or contest, with the league and person) keeps a second run from sending it twice |
| `COMMISSIONER_NOTICES_PAGE` | The `COMMISSIONER_NOTICES` sweep, or the page before, when a page of 200 leagues (read in id order on the primary key, active or not) was full (#2825). Payload: the sweep's moment (`at`) and the last league id of the page before (`afterLeagueId`); dedupe key `COMMISSIONER_NOTICES_PAGE:<at>:<afterLeagueId>` | `commissionerNoticesPageJobHandler`: reads the next page, decides C1, C2 and the digest at `at` for its active leagues, and queues one `LEAGUE_COMMISSIONER_NOTICES` job per league due one, and the next page when this one is full. A page that throws fails for good: the next sweep starts again from the first page | The league jobs' dedupe keys and the page's own keep a page run twice from queueing anything twice |
| `SETTLE_SLOT_CONTESTS` | A Season slot's move to `COMPLETED` or `CANCELLED` (the `settle-finished-slot-contests` handler of `SEASON_SLOT_STATUS_CHANGED`, 18.A), in the same write as the slot's status, whether its Matches moved it or a root admin set it. An event's own move settles nothing: it finishes because its slots did. Payload: the slot, its event and the moment it finished (whether it completed is read from the slot as the job runs, #3014); dedupe key `SETTLE_SLOT_CONTESTS:<seasonSlotId>` | One job with an item per contest (#4552). List, `EventLifecycleService.listSlotContestsToSettle`: one read of the contests covering the slot still to settle, each an item named for its contest. Item, `EventLifecycleService.settleSlotContest`, each in a unit of work of its own: each covered slot `COMPLETED` with no frozen standings yet has them frozen (a `CANCELLED` one counts for nothing, #743); once every covered slot is finished the contest's totals are ranked and it is `COMPLETED`. The standings are as of the slot's finish but stamped `settledAt` when the item ran, so a late settle still sends its results email (#2690). Settling never takes a contest live (#2927): an item whose contest has still to go live waits (`JobItemWait`) at once while the event's go-live job runs or is due, and otherwise raises `CONTEST_NOT_LIVE_AT_SETTLE`, queues a go-live job and looks again in a minute; a contest still expected to go live a day after the slot's finish (`GO_LIVE_WAIT_MS`) fails, "The contest never went live". A contest picking players waits on its Games' final box scores (#2670) and fails 24 hours after its item was listed (`FINAL_BOX_SCORE_WAIT_MS`), "Final box scores never arrived". A slot no event plays, finished by a root admin (#2644), has no go-live to wait for and nothing played to count: every covering contest settles at once, `OPEN` ones too (#3625). No close of its own: the runner ends the job from its items. Squares are left to `SETTLE_GAME_CONTESTS`. Until a failed item can be retried (#4495), a root admin settles a contest whose item failed by a Re-settle of the slot | A slot's standings are frozen once and a `COMPLETED` contest is skipped, so an item tried again settles only what an earlier try did not; the items are listed once, and a second list writes none |
| `RESETTLE_SLOT_CONTESTS` | A root admin's Re-settle of a `COMPLETED` Season slot (`resettleEventSlot`, 18.B, domain-model-concepts §4 *Not in the model*), recorded as that admin, due at once; or a correction to a settled slot (`SETTLED_SLOT_CORRECTED`, #3060), written with its finding and due half an hour out. Payload: who started it (`of`: `ROOT_ADMIN` or `CORRECTION`), the slot, its event, when it was asked for (a correction's: its due time, or its next look while it waits) and `askedAt` (when it was first asked for or due); dedupe key `RESETTLE_SLOT_CONTESTS:<seasonSlotId>`, so a second Re-settle of the slot before the job runs (a further correction, or a root admin's press) queues nothing and answers the same plan (#3015) | `SlotResettleService.resettleSlotContests`: one read of the contests covering the slot, one `RESETTLE_CONTEST` each and one `CLOSE_RESETTLED_SLOT_FINDINGS`, written in one statement however many there are. A correction's Re-settle of a slot whose games no longer complete it queues its own next look 5 minutes out under the slot's key (asked for as of then, carrying `askedAt`, when it was first due), so a further correction while it waits joins it; a day after `askedAt` it emails the root admins (`SLOT_RESETTLED_AUTOMATICALLY`) and stops, the findings left open | A retry queues them again; each contest job skips a contest already re-settled since the request; the root admins' email is keyed to the slot and when the Re-settle was first due |
| `RESETTLE_CONTEST` | `RESETTLE_SLOT_CONTESTS`, one per contest it reaches (18.B). Payload: the contest, the slot and when the Re-settle was asked for | `SlotResettleService.resettleContest`: settles the contest again through `ContestSettlementService.resettleContest`, then sets `Contest.resettledAt` with `CONTEST_RESULTS_CORRECTED`'s jobs (the "Results corrected" email keyed by this job's id) | A contest whose `resettledAt` is at or after the request is skipped, so a retry or a second job for it settles nothing more and sends no second email |
| `CLOSE_RESETTLED_SLOT_FINDINGS` | `RESETTLE_SLOT_CONTESTS`, one per Re-settle, first due 5 minutes out (18.B). Payload: who started the Re-settle (`of`), the slot, its event, when the Re-settle was asked for and first asked for (`askedAt`, which the root admins' email is about), and when to give up (24 hours after) | `SlotResettleService.closeResettledSlotFindings`: once every contest it reaches has `resettledAt` at or after the request, resolves the slot's findings last seen before it; until then `RunAgainLater` in 5 minutes; past its give-up time it logs `events.slotResettle.gaveUp` and leaves them open. For a correction's Re-settle (#3060) it then emails the root admins how it ended (`SLOT_RESETTLED_AUTOMATICALLY`) | Resolving resolves only open findings, so a retry resolves nothing twice; the root admins' email is keyed to the slot and when the Re-settle was first due |
| `CROWN_DUE_CUPS` | A contest gone final (`crown-contest-cups`), a contest's results corrected (`check-corrected-contest-cups`), a real Season slot finished (`crown-slot-cups`) and a Season's schedule stated complete (`crown-season-cups`), each in the same write (#2036, #2644). Each of those runs queues one run per cup it reaches, in one insert, and touches no cup itself (#2915, #4542). Payload: what the run looks at (`of`: `CONTEST`, `SEASON_SLOT`, `SEASON` or `CUP`) and its id, never what queued it; dedupe key `CROWN_DUE_CUPS:<of>:<id>` | `CupCrowningService.crownDueCups`. A cup's run does the one thing its cup's state calls for: open and due, it crowns it; open with every slot finished and a contest not final, it queues one later look, two days after the last slot ends, under its own key `CROWN_DUE_CUPS:CUP_HOLD:<cupId>`, so a held cup has one waiting job however many contests go final; that look raises `CUP_WAITING_ON_CONTEST`; crowned, it compares the results its crowning saved with what crowning it now would save, and raises `CUP_CHANGED_AFTER_CROWNING` while they differ or resolves it once they match again | The crowning is guarded on `OPEN`, so a cup crowns once; a finding is held to one open row per cup; a run that changes nothing leaves no row |
| `SETTLE_GAME_CONTESTS` | One Game decided (#1460, #2019), an admin's or a provider's result alike (#1954): its result saved, a side's periods or final entered after its result, or the Game cancelled. The `MATCH_GAME_DECIDED` domain event's handler, written in the same transaction as the write. Payload: the event, the Game and the moment it was decided; dedupe key `SETTLE_GAME_CONTESTS:<sportEventRoundMatchGameId>` | `EventLifecycleService.settleFinishedGameContests`: reads the squares contests played on that Game (`ContestSettlementService.squaresContestsToSettleOnGame`) and queues one `SETTLE_GAME_CONTEST` job per contest already live (#2691), so no one run loops every contest on the Game. One still `OPEN` waits for its go-live job as `SETTLE_SLOT_CONTESTS` does (#2927), unless the Game was cancelled: its contests never go live and settle as they stand (#743) | Queuing is deduped per contest and Game, so a retry queues nothing twice |
| `SETTLE_GAME_CONTEST` | `SETTLE_GAME_CONTESTS`, one per squares contest played on the decided Game (#2691). Payload: the event, the Game, the moment it was decided and the contest; dedupe key `SETTLE_GAME_CONTEST:<contestId>:<sportEventRoundMatchGameId>` | `EventLifecycleService.settleGameContest`: settles that one contest through `ContestSettlementService.settleGameContest`, from the Game as it stands when the job runs | A contest already `COMPLETED` is skipped (a later correction raises `RESULT_CHANGED_AFTER_SETTLEMENT` instead), and its winners and standings are replaced in place, so a retry settles it once |
| `RELEASE_SPORT_EVENT` | The hourly automatic release sweep (`SportEventAutoReleaseScheduler`, #1823): one job per synced DRAFT event inside its sport league's `autoReleaseDaysBeforeStart` window before its next slot to start (#2049), in one insert. Payload: the event and the trigger (`SCHEDULE`); dedupe key `RELEASE_SPORT_EVENT:<sportEventId>`, so a sweep that finds the event again before its job runs queues nothing | `SportEventService.autoReleaseEvent`: reads the event again; one no longer a synced draft in its window is skipped. Judges every ready check; all passing releases it through the manual button's path, any failing holds it as a draft for the next sweep. Either way the event keeps that check as its latest (when, `RELEASED` or `HELD`, and the failed checks, #1847), which the Sports page counts. A hold for exactly the failed checks the stored one already names discards the job (#1865), so a draft held all week shows in Activity once, then again only when what holds it changes or it is released. Its result, kept on the job and shown in Activity under the Release kind, is the outcome with every check and its value, or why it was skipped | A released event is skipped as `NOT_DRAFT`, so a retry never releases twice; a held attempt changes nothing but its stored check, which the retry overwrites |
| `VALUE_SYNCED_FIELD` | A provider field sync of an event not finished (the `value-synced-field` handler of `SPORT_EVENT_FIELD_SYNCED`, #1952), in the same transaction as the field rows and games it writes (`EventDetailWrite`, #3061), or on its own when no row changed. Payload: the event's id and the Provider row the field was synced from; dedupe key `VALUE_SYNCED_FIELD:<sportEventId>`, so a second sync before it runs queues nothing and the waiting job values the field as it stands when it runs | `SyncedFieldValuationService.run`: the draft's tiers and prices from the stored field. A failure throws, and the runner tries again (#3061). A field no listed source orders raises a `FIELD_HAS_NO_ORDER` finding on the event, resolved once a run orders it (#2160). Its result is the tier and price stats and warnings; a run that changed nothing and warned of nothing is discarded (#1865) | It reads the field as it stands and writes only what differs from the stored tiers and prices, so a retry changes nothing an earlier try already wrote; a hand-placed tier or typed price is kept |
| `ACTIVATE_EVENT_CONTESTS` | An event's move to `IN_PROGRESS` (the `activate-event-contests` handler of `SPORT_EVENT_STATUS_CHANGED`, #1952), in the same transaction as the status. Payload: the event; dedupe key `ACTIVATE_EVENT_CONTESTS:<sportEventId>`, so a second start before it runs queues nothing | `EventLifecycleService.activateEventContests`: reads the event again and, while it is `IN_PROGRESS` or `COMPLETED`, takes each `OPEN` contest past its cutoff live through `ContestLifecycle` (whose handlers queue "Contest is live"); an event no longer started is skipped. The lifecycle sweep asks the same of every event in progress, and of every completed event an `OPEN` contest still covers (#2927), as the backstop | Each move is a guarded status change, so a retry finds nothing left to start |
| `RESOLVE_MAPPED_PARTICIPANT_FINDINGS` | A write that maps feed ids to participants (the `resolve-mapped-participant-findings` handler of `PARTICIPANT_PROVIDER_MAPPED`, #2069): the participant page's bind, or a roster or field sync creating participants, in the same transaction as the mappings. Payload: the sport league, the Provider row and the feed ids mapped; no dedupe key, as each job carries its own mapped ids and resolving a finding twice changes nothing | `ProviderSyncFindingService.resolveMappedParticipants`: the league's OPEN `UNMAPPED_PARTICIPANT` findings of those feed ids resolve, in one statement. A run that resolved none is discarded (#1865) | Resolving an already resolved finding changes nothing, so a retry is safe |
| `BACKFILL_RATING_BOX_SCORES` | A rating run that found a window Game with no stat rows in a league a provider syncs (#2029): the `backfill-rating-box-scores` handler of `PLAYER_RATINGS_WRITTEN`, with the ratings; and the backfill's own next run, one `BOX_SCORES` interval later. Keyed to the league's Provider row. Payload: the sport league and the Games earlier runs asked for; dedupe key `BACKFILL_RATING_BOX_SCORES:<sportLeagueId>` | `RatingBoxScoreBackfill.run`: skips a league offering no player-pick contest; while a sync job keyed to the same Provider row is due, defers itself one interval (the try does not count); otherwise reads the newest event's missing window Games through `GameBoxScoreSync`, renews its lease, and queues its next run while other events' Games remain. It queues no rating: the stat rows it writes score their Games' players in the same unit of work, and those scores rate the league through the handler map (`GAME_PLAYER_SCORES_WRITTEN`, #2918, #3118). A league gone or no longer synced is a `PermanentBackgroundJobError` | Box score rows are keyed by Game, player and stat, so a retry writes nothing new; a Game already asked for is skipped |
| `BUILD_PLAYER_TIER_SETS` | A sport league's player tier sets falling due (#2030): an event's release (the `build-player-tier-sets-on-release` handler of `SPORT_EVENT_STATUS_CHANGED`, on DRAFT to SCHEDULED) and its players rated again after a slot completed (the `build-player-tier-sets-on-ratings` handler of `PLAYER_RATINGS_WRITTEN`), each in the same transaction as its write. Payload: the sport league and its case (#3014): `FIRST_SLOTS` (a release, or ratings as of no completed slot), or `RATINGS` with the Season slot the ratings are as of and the time they were written (`ratedAt`); dedupe key `BUILD_PLAYER_TIER_SETS:<sportLeagueId>:release` or `BUILD_PLAYER_TIER_SETS:<sportLeagueId>:<ratedAsOfSeasonSlotId>:<ratedAt>` | `PlayerTierSetService.buildDue`: after a completed slot, first waits for every Game of that slot to have its final box score read (`FinalBoxScoreWait`, #2688: runs again later, raising `FINAL_BOX_SCORE_MISSING` past the provider league's wait), and drops a run whose ratings were written before the latest final box score read (the re-rating that read queues builds instead); then, for each released event of the league still to finish, builds the player set of every slot due one (`duePlayerSetSlots`: a slot a player-pick template starts at, with no set yet, still scheduled, that is the event's first, or whose slot before has completed and is the slot the ratings are as of), from the ACTIVE players of the teams still in, ordered by their stored ratings and laid out by the league's player tier profile. A league with no player tier profile builds none | A set once built is kept: a slot with one is never due again, and a second writer's insert fails on the tiers' unique keys and leaves the first set |
| `RATE_LEAGUE_PLAYERS` | A league's player ratings brought up to date (#2028): a Season slot that is not test data completing (the `rate-league-on-slot-completed` handler of `SEASON_SLOT_STATUS_CHANGED`, with the slot's move), a player field built or changed (`rate-league-on-player-field-rows`, with the field rows), scores written for Games in a completed slot (`rate-league-on-scores-written`, with the scores), and a root admin's Re-run on a `PLAYER_RATING_HISTORY_MISSING` finding. Payload: the sport league; dedupe key `RATE_LEAGUE_PLAYERS:<sportLeagueId>`, so a burst of writes waits as one job | `PlayerRatingService.rateLeague`: skips a league with no rating profile, current Season or scoring profile; otherwise rates every roster row of the current Season from its team's latest completed Games (current and previous Season, test slots left out) and writes the changed ratings, as of the league's latest completed slot, in one transaction with a `SCORE_GAME_PLAYERS` job for any window Game with stat rows but no scores under the league's composite. A team with a window Game that has no stat rows raises a `PLAYER_RATING_HISTORY_MISSING` warning; the run resolves the league's others | A rating is computed from the rows as they stand and stored to two decimal places, so a retry writes only what an earlier try did not |
| `REMAP_PROVIDER` | A root admin's Run re-mapping before a provider switch (#2032): the league's settings, or `POST /api/v1/ingestion/sport-leagues/{id}/provider-remap`. Payload: the sport league and the provider league mapping it will switch to; dedupe key `REMAP_PROVIDER:<sportLeagueId>:<sportLeagueProviderMappingId>` | `ProviderRemapService.parts` (#3005): its plan reads, with no unit of work open, what there is to re-map in each Season of the league and of its roster, and runs in parts, each part's write in a unit of work of its own, so no unit holds more than one Season's events or the roster's players. `mappings` checks the data rows the new provider league must have and raises what it lacks (no lock). Each `season:<id>` part reads, in its fetch, the new provider league's games of that Season; its write locks that Season's events the plan saw, in id order, reads them again, matches its Games by teams and day and its admin-confirmed slot games, compares its standing kickoff overrides, and writes each match for the new mapping. `roster`, onto another provider, reads its roster for the current Season in its fetch; its write locks the players the plan saw, in id order, and matches them by the new provider's cross-reference id. Each part raises what it cannot match (ERROR, or a WARNING on a new-provider player). The close adds up the parts that committed and, only when none failed, resolves what an earlier run raised and this one did not. A part that fails leaves the others to run, and the job fails after the close, so its status is not `SUCCEEDED`, which is what the provider switch waits on (`findLatestRemap`): the switch is refused and the league's syncs stay on the current provider league until a run finishes every part. Onto a provider naming our keys there is one part, the identity action's write. A league with no current sync, or onto the mapping it syncs from, does nothing. An event or player a part meets that the plan did not see, or a Season whose games its fetch did not read, means the league changed under it: the part writes nothing and fails with `ServerBusyError`, and the job's retry, within its usual attempts, plans again | Every part maps only what the new mapping still lacks and every write keeps a row already there, so a retry after a failed part finishes the re-map and writes nothing twice; each run raises its findings afresh |
| `REFRESH_EVENT_DERIVATIONS` | A bracket write (#3376): the `refresh-bracket-written-derivations` handler of `SPORT_EVENT_BRACKET_WRITTEN`, in the same transaction as the write. Its new Games already carry their lock from the insert (`gameLockOf`, #3376); its slots' dates, locks and tiebreaker games are one value per round, each a write of its own, so they follow by this job (#2833). A root admin's new lock profile for a sport league (#3080): the `refresh-lock-profile-derivations` handler of `SPORT_LEAGUE_LOCK_PROFILE_CHANGED`, one job for each unfinished event of the league whose locks the new profile moves (`LockTimeService.lockProfileChange`, one read), all in the save's one insert. Every other writer works out its event's derived facts in its own unit of work (`EventDerivations`, #3117). Payload: the event; dedupe key `REFRESH_EVENT_DERIVATIONS:<sportEventId>`, so a burst of bracket writes, or a bracket write and a new lock profile, waits as one job | `EventDerivations.afterWrite` with `GAMES_CHANGED`, what every other writer of an event's games asks (#4550): takes the event's row lock, then `SeasonSlotDatesService.refreshFromGames` dates each synced, non-test slot with a placed Game from its earliest and latest kickoff (a `COMPLETED` slot keeps its dates); `LockTimeService.refreshHeldEventLocks` works out each slot's and Game's lock (`lockTimeOf`: a Game's kickoff less the lock profile's lead; a slot's earliest Game lock, else its start less the lead, else the profile's fallback day and minute before its window, in the sports league's time zone) and writes only the locks that change (`nextLock`: a lock that has passed never moves, a stronger source is never replaced by a weaker one, and an admin lock is replaced only by an earlier one); `SlotTiebreakerService.refreshHeld` chooses the game of each slot whose tiebreaker game is unset, lost (moved or cancelled) or no longer the rule's choice, leaving a slot that has locked, whose game has started, or whose game a root admin chose, and raises a finding for a lost game it replaced; then the slot, event and competition statuses that follow, and a new results version when a tiebreaker game changed (#3113) | It works the facts out from the event as it stands and writes only what differs, so a retry or a second run writes nothing and queues nothing |
| `VOID_UNPLAYED_GAME_PICKS` | A Game that will not be played in its slot (#2016): a live status write that marks it `POSTPONED`, or a provider games sync that moves it out of its event (the `void-unplayed-game-picks` handler of `GAMES_POSTPONED_OR_MOVED`), in the same transaction as the write. Payload: the event; dedupe key `VOID_UNPLAYED_GAME_PICKS:<sportEventId>`, so a burst of postponements waits as one job | `PredictionService.voidUnplayedGamePicks`: reads the contests with a standing pick'em or survivor pick on the event's postponed or moved Games (bracket picks are never voided), then voids those picks, each with its reason, in one write with the event's new results version (#3113) and one `REOPEN_VOIDED_ENTRY_WEEKS` job per contest a pick was voided in (`GAME_PICKS_VOIDED`, #2916). A fixed number of statements however many contests the Games' picks are in; it reopens no week itself. A run that voided nothing is discarded (#1865) | An already voided pick is left alone, so a retry voids nothing again and queues no second reopen job |
| `REOPEN_VOIDED_ENTRY_WEEKS` | `VOID_UNPLAYED_GAME_PICKS`, one per contest it voided a pick in, in the void's write (the `reopen-voided-entry-weeks` handler of `GAME_PICKS_VOIDED`, #2916). Payload: the event and the contest; dedupe key `REOPEN_VOIDED_ENTRY_WEEKS:<sportEventId>:<contestId>` | `PredictionService.reopenVoidedEntryWeeks`: sends each of the contest's submitted weeks a void left short back to draft while its first kickoff is still ahead, one entry's week at a time under its lock. It reads every voided pick of the contest on the event's postponed or moved Games, not only the latest void's. A run that reopened no week is discarded | A week already back in draft, or past its first kickoff, is left as it is, so a retry reopens nothing again; a retry after a lost run reopens the weeks it did not reach |
| `TELL_SETTLED_EVENT_START` | `SYNC_LEAGUE_EVENTS`, one per event whose start the feed left where it was after a move members were not told of (#1735), answered by the run with its outcome, which the runner writes (#3150, #3152). Payload: the event; dedupe key `TELL_SETTLED_EVENT_START:<sportEventId>` | `SportEventService.tellSettledStart`: reads the event and the start its members were last told, and when they differ answers the event's `SPORT_EVENT_RESCHEDULED` follow-ups, as a moved start's are; an event gone, never told of a move, or told its current start since is discarded | The told start is read when the job runs, and each email is keyed by its contest and change, so a retry or a second job tells nothing twice |
| `DRAW_CONTEST` | The automatic draw sweep (`ContestAutoDrawScheduler`, every minute, #4560): one job per contest due its draw, in one insert. One read says which are due (`ContestRepository.findDueForDraw`): an open or live contest of a type with an automatic draw (`ContestTypeDefinition.hasAutomaticDraw`: squares, #1760, and Sweepstakes, #2700), undrawn, with an entry, whose stored lock has passed (#3078), its chosen Game's where it is played on one, else a covered slot's (a cancelled slot never), however long ago (#3107), so a draw the worker missed or a short field held up runs once it can; never by a start, a kickoff or the feed's status. A lock that has passed is frozen, so a game postponed after its lock still draws. A contest on one Game is due only while its draw is open (the game not over or cancelled, its first period not scored), and a contest of a type that draws when full (`drawsWhenFull`: squares, once every box is claimed) is due before its lock. A live contest is drawn too: the go-live job may take it live at the same lock before its draw runs. Payload: the contest; dedupe key `DRAW_CONTEST:<contestId>`, so a tick before the job runs queues nothing | Asks the same rule of the one contest (`ContestRepository.findDueForDrawById`); one drawn already, closed or no longer due leaves no row (#1865). Then the contest type's own draw (`AutomaticDraws`). Squares: `SquaresService.drawWhenDue`, with the board's receipts; a board whose draw closes as the job runs keeps its row, held back as `CHECK_FAILED`. Sweepstakes: `SelectionService.drawWhenDue`, by the draw a commissioner's `runDraw` makes, with no one as its drawer. A field too small to deal every entry raises a `SWEEPSTAKES_CANNOT_DRAW` error for its event and keeps the row, held back as `CHECK_FAILED` with the contest and counts in its result; the sweep queues a fresh job each minute the contest stays due, until the field fills in and it deals, so Activity shows one such row a minute meanwhile, and the finding stays open. A draw resolves the event's `SWEEPSTAKES_CANNOT_DRAW`. A draw that throws fails the job for good, with no runner retry: the sweep is the retry, queueing a fresh job a minute later while the contest is still due, so one that keeps failing leaves one `FAILED` row a minute and holds up no other contest | A contest's draw is unique and the first one recorded wins, so a second job, a commissioner's draw or the claim that filled the board draws nothing more and sends no second receipt |
| `CONTEST_ENTRY_REMINDERS` | The entry reminder sweep (`DueNotificationsScheduler`, every five minutes, #2848): one job per contest whose `next_reminder_at` has come, in one insert. Payload: the contest; dedupe key `CONTEST_ENTRY_REMINDERS:<contestId>`, so a sweep before the job runs queues nothing | `contestEntryRemindersJobHandler` over `EntryReminders.remindContest`: reads the contest again, only if its check is still due, queues its reminders due now (`docs/EMAIL-DELIVERY.md`) and sets its next check, or clears it. A contest whose check is not due (another try checked it, or a recheck moved it later) leaves no row (#1865). A check that throws fails the job for good, with no runner retry, and keeps the contest's check time: the sweep is the retry, every five minutes while the contest's check is due | Each reminder's outbox subject (contest, event or week, hours before, person) keeps a second run from sending it twice, and the next-check write keeps a recheck made while the job ran |
| `RECHECK_REMINDERS` | A write that may open a slot's pick window (the three `recheck-event-reminders` handlers), and a root admin's change of the entry reminder hours (`recheck-all-reminders`). Payload: which contests, one event's (`EVENT`) or every one (`ALL_CONTESTS`); dedupe key `RECHECK_REMINDERS:<sportEventId>`, or `RECHECK_REMINDERS` for all, so one of each waits at most | `recheckRemindersJobHandler` over `ContestRepository.recheckRemindersOnEvent` or `recheckRemindersOfOpenContests`: marks those open and live contests due for the entry reminder sweep now, in one statement | A second run finds them already due and writes nothing |
| `SEND_CONTEST_ENTRY_REMINDER` | A commissioner's "Send reminder" (`sendContestEntryReminder`, #4109), in its transaction, by the `CONTEST_ENTRY_REMINDER_SENT` handler. Payload: the send's row; dedupe key `SEND_CONTEST_ENTRY_REMINDER:<sendId>` | `sendContestEntryReminderJobHandler` over `EntryReminders.remindBySend`: works out again who has not entered, by the automatic reminders' own rule, and queues each their email. A contest that has closed or gone since leaves no row | Each email's outbox subject (the send and the person) keeps a second run from sending it twice |
| `SWEEPSTAKES_DRAW_RECEIPTS` | A Sweepstakes draw, a commissioner's or the automatic one, in its transaction, by the `SWEEPSTAKES_DRAWN` handler (#867). Payload: the contest and the event the draw dealt; dedupe key `SWEEPSTAKES_DRAW_RECEIPTS:<contestId>` | `sweepstakesDrawReceiptsJobHandler` over `SelectionService.sendDrawReceipts`: queues every dealt entry's receipt for that event in one batch (`docs/EMAIL-DELIVERY.md`), even once the event has started. A contest gone since, or one that no longer covers the event, leaves no row (#1865). A failed try runs again on the queue's own waits; the last one's failure is a root admin's (`NEEDS_ADMIN`) | Each receipt's outbox subject (the entry's submission for the event, keyed on the draw's time) keeps a second run from sending it twice |
| `CHECK_CHAMPIONSHIP_YEAR` | The hourly championship year check (`ChampionshipYearSettleScheduler`, #2922): one job per championship year not `SETTLED` past its settle date (`championshipYearSettlesAt`), in one insert. Payload: the year; dedupe key `CHECK_CHAMPIONSHIP_YEAR:<year>`, so a check before the job runs queues nothing | `ChampionshipYearCheck.checkJobYear`: reads the year again. Not yet due (a slot's end moved later) leaves no row (#1865). A counted contest not final raises `CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST` per sport league holding the year and resolves the rest in one statement, leaving no row (the finding is the record; the next hourly check queues the year again). Otherwise it moves the year to `CLOSING`, from when nothing changes its events or results (#4017), and queues one `CLOSE_LEAGUE_CHAMPIONSHIP_YEAR` per league still to close, in the same unit of work, or, every league closed, moves it to `SETTLED` | A raised finding is only seen again, a year end still waiting is held by its dedupe key, and a settled year never moves: a second run writes nothing more and leaves no row |
| `SPORT_EVENT_LIVE_STANDINGS` | A write of the event's results or a decided game (`tell-live-standings-for-changed-results`, `tell-live-standings-for-decided-game`, #2849), carried in the write. Payload: the event; dedupe key `SPORT_EVENT_LIVE_STANDINGS:<sportEventId>`, so a burst of score writes queues one | `sportEventLiveStandingsJobHandler` over `LiveStandings.queueEventContests`: reads the event's `ACTIVE` roster, pick'em, survivor and bracket contests once and queues one `CONTEST_LIVE_STANDINGS` per contest in one insert, due `standingsBufferMinutes` later. An event with none leaves no row | Each contest's job is deduped per contest and minute, so a second run queues nothing more |
| `CONTEST_LIVE_STANDINGS` | `SPORT_EVENT_LIVE_STANDINGS` (#2849), due `standingsBufferMinutes` after the write. Payload: the contest; dedupe key `CONTEST_LIVE_STANDINGS:<contestId>:<runAt minute>`, so a later write (another week settled in the same sitting) queues its own, due when that moment is | `contestLiveStandingsJobHandler` over `LiveStandings.tellContest`: reads the contest again and, while it is live, answers one `CONTEST_STANDINGS_MOMENT` job per standings email due then and not yet told (`docs/EMAIL-DELIVERY.md`, #3069). It sends nothing itself. A contest no longer live, or with none due, leaves no row. A failure is retried by the runner: no sweep looks again, and a moment stays due for its hour | It writes nothing but its moment jobs, each deduped per contest and moment, and none once a moment is told |
| `CONTEST_STANDINGS_MOMENT` | `CONTEST_LIVE_STANDINGS`, one per moment due (#3069), due at once. Payload: ids only, a discriminated union on `kind`: `CONTEST_ROUND` (contest, round), `CONTEST_EVENT` (contest, event) or `CONTEST_SLOT` (contest, contest Season slot); dedupe key `CONTEST_STANDINGS_MOMENT:<contestId>:<kind>:<id>` | `contestStandingsMomentJobHandler` over `LiveStandings.tellMoment`: works the contest's due moments out again and, if this one is still due, queues its emails and records the board's places. One no longer due (past its hour, or the contest no longer live) leaves no row. A failure fails this job alone and the runner retries it; the contest's other moments are their own jobs | Each email's outbox subject (contest, moment, person) keeps a second run from sending it twice |
| `SPORT_EVENT_STILL_DRAFT_EMAILS` | The draft event notices sweep (`DueNotificationsScheduler`, every five minutes, #2917): one job per draft event whose next slot to start is within 7 days, in one insert. Payload: the event; dedupe key `SPORT_EVENT_STILL_DRAFT_EMAILS:<sportEventId>:<UTC day>`, so a sweep before the job runs queues nothing | `sportEventStillDraftEmailsJobHandler` over `DraftEventNotices.noticeEvent`: reads the event again and, while it is still a draft due its warning, tells every active root admin what it still needs (`docs/EMAIL-DELIVERY.md`). An event released, past its window, already told today, or with no active root admin leaves no row (#1865). A read or send that throws fails the job for good, with no runner retry: the sweep is the retry, every five minutes while the draft is due | The email's outbox subject (event, start, whole days left; per person) keeps a second run from sending it twice, and the job checks it before sending |

## Domain event handlers

What follows each change, as the map declares it: each handler, in the order its jobs are
collected, and the job types it may queue. A handler only collects jobs (it may read, never
write); its `when` filters on the event's own model fields. An event type with no handler says
so on purpose.

Result changes (`GAME_DECIDED`, `SPORT_EVENT_RESULTS_CHANGED`, `GAME_PLAYER_SCORES_WRITTEN`) are raised only by the event derivations' results step (`EventResults`, #3113): a writer hands its changes to `EventDerivations.afterWrite` or `afterResults` in its unit of work, after taking the event's lock, and the step adds one to each event's `resultsVersion` and queues the handlers' jobs in one write. A write that changes nothing raises nothing, and a feed batch raises an event's changes once.

<!-- domain-event-handlers:start (generated from DOMAIN_EVENT_HANDLERS by `npm run docs:domain-events`; edit the map, not this table) -->
| Domain event | Handler | Queues |
|---|---|---|
| `SPORT_EVENT_STATUS_CHANGED` | `tell-leagues-event-cancelled` | `CONTEST_EVENT_CHANGED_EMAILS` |
| `SPORT_EVENT_STATUS_CHANGED` | `build-player-tier-sets-on-release` | `BUILD_PLAYER_TIER_SETS` |
| `SPORT_EVENT_STATUS_CHANGED` | `clear-event-pages-on-event-status` | `CLEAR_EVENT_PAGES` |
| `SPORT_EVENT_RESCHEDULED` | `tell-leagues-event-rescheduled` | `CONTEST_EVENT_CHANGED_EMAILS` |
| `SPORT_EVENT_RESCHEDULED` | `clear-event-pages-on-rescheduled` | `CLEAR_EVENT_PAGES` |
| `SPORT_EVENT_RESULTS_CHANGED` | `tell-live-standings-for-changed-results` | `SPORT_EVENT_LIVE_STANDINGS` |
| `SPORT_EVENT_GAMES_CHANGED` | `recheck-event-reminders` | `RECHECK_REMINDERS` |
| `SPORT_EVENT_GAMES_CHANGED` | `clear-event-pages-on-games-changed` | `CLEAR_EVENT_PAGES` |
| `SPORT_EVENT_BRACKET_WRITTEN` | `refresh-bracket-written-derivations` | `REFRESH_EVENT_DERIVATIONS` |
| `GAMES_PLACED_PAST_SCORES_WINDOW` | `sync-scores-of-late-placed-games` | `SYNC_EVENT_SCORES` |
| `MATCHES_PLACEABLE` | `sync-field-of-placeable-matches` | `SYNC_EVENT_FIELD` |
| `GAME_DECIDED` | `recheck-event-reminders-for-decided-game` | `RECHECK_REMINDERS` |
| `GAME_DECIDED` | `tell-live-standings-for-decided-game` | `SPORT_EVENT_LIVE_STANDINGS` |
| `MATCH_GAME_DECIDED` | `settle-decided-game-contests` | `SETTLE_GAME_CONTESTS` |
| `CONTEST_ENTRY_SLOT_STATUS_CHANGED` | none | none |
| `CONTEST_STATUS_CHANGED` | `tell-league-contest-started` | `CONTEST_STARTED_EMAILS` |
| `CONTEST_STATUS_CHANGED` | `tell-league-contest-settled` | `CONTEST_SETTLED_EMAILS` |
| `CONTEST_STATUS_CHANGED` | `crown-contest-cups` | `CROWN_DUE_CUPS` |
| `CONTEST_STATUS_CHANGED` | `time-opened-contest-go-live` | `ACTIVATE_EVENT_CONTESTS` |
| `SPORT_EVENT_FIELD_SYNCED` | `value-synced-field` | `VALUE_SYNCED_FIELD` |
| `PARTICIPANT_PROVIDER_MAPPED` | `resolve-mapped-participant-findings` | `RESOLVE_MAPPED_PARTICIPANT_FINDINGS` |
| `PARTICIPANT_NAMES_CHANGED` | `raise-participant-event-versions` | `RAISE_PARTICIPANT_EVENT_VERSIONS` |
| `GAMES_POSTPONED_OR_MOVED` | `void-unplayed-game-picks` | `VOID_UNPLAYED_GAME_PICKS` |
| `GAMES_POSTPONED_OR_MOVED` | `clear-event-pages-on-games-postponed` | `CLEAR_EVENT_PAGES` |
| `GAME_PICKS_VOIDED` | `reopen-voided-entry-weeks` | `REOPEN_VOIDED_ENTRY_WEEKS` |
| `SLOT_TIEBREAKER_GAMES_CHANGED` | `tell-tiebreaker-game-changed` | `CONTEST_EVENT_CHANGED_EMAILS` |
| `SEASON_SLOT_STATUS_CHANGED` | `settle-finished-slot-contests` | `SETTLE_SLOT_CONTESTS` |
| `SEASON_SLOT_STATUS_CHANGED` | `rate-league-on-slot-completed` | `RATE_LEAGUE_PLAYERS` |
| `SEASON_SLOT_STATUS_CHANGED` | `crown-slot-cups` | `CROWN_DUE_CUPS` |
| `SEASON_SLOT_STATUS_CHANGED` | `clear-event-pages-on-slot-status` | `CLEAR_EVENT_PAGES` |
| `CONTEST_LOCKS_MOVED` | `time-moved-locks-go-live` | `ACTIVATE_EVENT_CONTESTS` |
| `CONTEST_LOCKS_MOVED` | `recheck-event-reminders-for-moved-locks` | `RECHECK_REMINDERS` |
| `CONTEST_LOCKS_MOVED` | `tell-contests-lock-moved` | `CONTEST_EVENT_CHANGED_EMAILS` |
| `CONTEST_LOCKS_MOVED` | `clear-event-pages-on-locks-moved` | `CLEAR_EVENT_PAGES` |
| `GAME_PLAYER_SCORES_WRITTEN` | `rate-league-on-scores-written` | `RATE_LEAGUE_PLAYERS` |
| `PLAYER_FIELD_ROWS_WRITTEN` | `rate-league-on-player-field-rows` | `RATE_LEAGUE_PLAYERS` |
| `PLAYER_RATINGS_WRITTEN` | `score-unscored-rating-games` | `SCORE_GAME_PLAYERS` |
| `PLAYER_RATINGS_WRITTEN` | `backfill-rating-box-scores` | `BACKFILL_RATING_BOX_SCORES` |
| `PLAYER_RATINGS_WRITTEN` | `build-player-tier-sets-on-ratings` | `BUILD_PLAYER_TIER_SETS` |
| `CONTEST_EVENT_STANDINGS_FROZEN` | `tell-live-standings-for-frozen-standings` | `SPORT_EVENT_LIVE_STANDINGS` |
| `CONTEST_RESULTS_CORRECTED` | `tell-commissioners-results-corrected` | `CONTEST_RESULTS_CORRECTED_EMAILS` |
| `CONTEST_RESULTS_CORRECTED` | `check-corrected-contest-cups` | `CROWN_DUE_CUPS` |
| `SETTLED_SLOT_CORRECTED` | `resettle-corrected-slot` | `RESETTLE_SLOT_CONTESTS` |
| `SPORT_LEAGUE_LOCK_PROFILE_CHANGED` | `refresh-lock-profile-derivations` | `REFRESH_EVENT_DERIVATIONS` |
| `SPORT_LEAGUE_SEASON_CREATED` | `sync-created-season` | `SYNC_LEAGUE_EVENTS` |
| `SEASON_SCHEDULE_STATE_CHANGED` | `crown-season-cups` | `CROWN_DUE_CUPS` |
| `ENTRY_REMINDER_HOURS_CHANGED` | `recheck-all-reminders` | `RECHECK_REMINDERS` |
| `CONTEST_ENTRY_REMINDER_SENT` | `send-contest-entry-reminder` | `SEND_CONTEST_ENTRY_REMINDER` |
| `SWEEPSTAKES_DRAWN` | `send-sweepstakes-draw-receipts` | `SWEEPSTAKES_DRAW_RECEIPTS` |
| `LEAGUE_CHAMPIONSHIP_YEAR_CLOSED` | `send-year-in-review` | `YEAR_IN_REVIEW_EMAILS` |
| `LEAGUE_MEMBER_JOINED` | `tell-member-joined` | `LEAGUE_MEMBER_JOINED_EMAIL` |
| `LEAGUE_MEMBER_JOINED` | `welcome-joiner` | `LEAGUE_JOIN_SUCCESS_EMAIL` |
| `SPORT_EVENTS_CREATED` | `clear-event-pages-on-events-created` | `CLEAR_EVENT_PAGES` |
| `SPORT_EVENT_DETAILS_CHANGED` | `clear-event-pages-on-details-changed` | `CLEAR_EVENT_PAGES` |
| `SEASON_SLOT_DATES_MOVED` | `clear-event-pages-on-slot-dates-moved` | `CLEAR_EVENT_PAGES` |
| `SPORT_EVENT_FIELD_CHANGED` | `clear-event-pages-on-field-changed` | `CLEAR_EVENT_PAGES` |
| `SEASON_SLOT_SEATS_CHANGED` | `clear-event-pages-on-seats-changed` | `CLEAR_EVENT_PAGES` |
| `SPORT_EVENT_DELETED` | `clear-event-pages-on-event-deleted` | `CLEAR_EVENT_PAGES` |
| `PLAYER_TIER_SET_BUILT` | `clear-event-pages-on-player-set-built` | `CLEAR_EVENT_PAGES` |
| `MATCH_SIDES_CHANGED` | `clear-event-pages-on-sides-changed` | `CLEAR_EVENT_PAGES` |
| `GAME_CANCELLATIONS_CHANGED` | `clear-event-pages-on-cancellations-changed` | `CLEAR_EVENT_PAGES` |
<!-- domain-event-handlers:end -->

Adding a follow-up to a change: a handler beside its job's builder in the module that owns the
job, listed under its event type in `DOMAIN_EVENT_HANDLERS`, its unit test (event in, job
requests out, none when `when` says no), the pinned map in `domain-event-handlers.test.ts`, and
`npm run docs:domain-events`. A service is given `JobRequests` at most, which builds a job and
queues nothing (#3152): an entry point that starts work rather than reacting to a change (a
webhook, an admin's route, a sweep on a timer) is the only caller the composition root hands
`JobStarter`, and a service answers the job its route then queues. Every request names a `dedupeKey`, which its options type requires; `dedupeKey: null`, with the reason on the line before, is for a job each request of which must run (#3015). A job whose run queues jobs (its next run, or one per contest of its subject) answers them in `QueuesJobs` and the runner writes them with its outcome; no handler calls the queue (#3152). A payload holds only ids, the moment of the change and who asked, with a typed `of` for its cases (`PayloadShapesHeld` fails typecheck on any other shape, #3014, #3416; `rules/architecture-rules.md` §4). A new kind of change is a member of `DomainEvent` and a value of
`DomainEventType`; the map is exhaustive over it, so a type without an entry fails typecheck.

Adding a type: a value in `BackgroundJobType` (domain enum and Prisma enum, by migration), its
definition in `packages/shared/domain/static-data/background-job-type-definition.ts` (what the type
is: a description, its kind, whether it records sync runs and what its failure for good means,
#4422), its payload schema in `BACKGROUND_JOB_PAYLOADS`, its scope in `BACKGROUND_JOB_SCOPES`, its
subject in `BACKGROUND_JOB_SUBJECTS`, and its handler in the handler map `composeApp` builds (`packages/core-api/src/composition/app.ts`). Every registry is
exhaustive over the enum, so a type missing one fails typecheck. Say in the table above how the
handler is idempotent.

## Kind, scope and result (#1819)

- **Kind** (`SYNC`, `EMAIL`, `SETTLEMENT`, `RELEASE`, `LEADERBOARD`, `STATUS`, `CHAMPIONSHIP`,
  `PLAYERS`, `DRAW`, `PICKS`) groups the types for Activity, each a name a root admin can read
  (no catch-all "Other", #3297). It
  is the type's (`BackgroundJobTypeDefinition.kind`) and never stored, so moving a type to
  another kind needs no migration.
- **Scope**: the queue fills `sport_league_id` and `sport_event_id` from the payload
  (`BACKGROUND_JOB_SCOPES`) when the job is built. An event's job names only its event; a
  league's Activity reads its events' ids first and takes their jobs too, so no insert pays a
  lookup. The columns carry no foreign keys: a job outlives a deleted event as a record.
- **Result**: a handler may return a small JSON object, stored on the job when it succeeds
  (the league events sync returns its run's id and counts).
- A handler throws `PermanentBackgroundJobError` for a failure every try would repeat; the job
  is `FAILED` at once, with no retry.
- **Items, rerun and safe to run again** (#4476) are the type's too, each required on its
  definition: `items` (what one job of the type does several of, `NONE` for a job that does one
  thing; only a type with items may answer item errors), `rerunBy` (who runs a failed job again:
  `QUEUE`, `SCHEDULE` or `STARTER`), `schedules` (every `JobSchedule` that runs it again, at least one
  exactly when `rerunBy` is `SCHEDULE`; each schedule's own definition lists the types it queues), `safeToRerun` (the literal `true`: every type is, by its
  `[run-twice]` test) and `commitsMoreThanOnce` (an `InParts` type, which needs a
  `[stopped-halfway]` test).

## Trigger and outcome (#1861)

- **Trigger**: every job records what started it, `SCHEDULE`, `WEBHOOK`, `ADMIN`,
  `COMMISSIONER` or `SYSTEM`, and for `ADMIN` and `COMMISSIONER` the person
  (`started_by_user_id`). The queue reads it from the entry point's scope, one `JobStarts`
  (`core/job-start.ts`) the composition root hands only to the entry points, and no caller names
  it (#3152): a timed sweep and the sync scheduler open `SCHEDULE`, a `WEBHOOK_SIGNED` route
  `WEBHOOK`, the runner opens `SYSTEM` around each handler, and a request records the role its
  route requires (the root admin guard `ADMIN`, a commissioner gate `COMMISSIONER`, even for a
  root admin) or `SYSTEM` for upkeep a member's request asks for. A job queued outside any of
  them, or from a timer started outside one, throws `JobStartMissingError`. A member's own action never queues a job of its own
  (`rules/architecture-rules.md` §4 *Service Topology*). A sync run records its job's trigger.
- **Changed count**: each handler returns `{ changedCount }`, the rows it created or changed
  (emails queued, events created or updated, contests settled, boards written); null on a job
  that has not succeeded.
- **Error type** (`JobErrorType`): set with the error on a retry or failure (`RATE_LIMITED` for a
  provider's 429, `TIMEOUT` for an aborted request or lapsed leases, `PROVIDER_ERROR` for another
  provider error status or refusal, `BAD_DATA` for a payload or response that broke its schema,
  `OTHER` otherwise), and `CHECK_FAILED` on a succeeded job a check held back (a release hold, a
  contest whose rules refused an added event).
- **Duration**: `started_at` is set when a try is claimed; Activity answers `durationSeconds`
  from it to `completed_at`.
## Activity

`GET /api/v1/activity` (root admin) lists jobs newest first, narrowed to a league or an event
(the grid filters by kind and status itself). Its `view` (`ActivityView`, #3297) says which jobs:
`ATTENTION`, the default, is every failed job, every sync and every job a person started
(`activityAttention` in `domain/background-jobs.ts`, read by `findAttentionActivity`); `ALL` is
every job. The answer names the view it read. Each job comes with the ids of the sync runs it recorded, its trigger and starter (`startedBy`, with
a display name, read in one batched query), changed count, error type and duration, and the names
of the sport league and event it is about (`sportLeague`, `sportEvent`; a job on an event takes
its event's league), read in one batched query each (#1887). A running job whose items are all
waiting on something (a contest waiting for final box scores, #4552) answers `waitingUntil`, when
the earliest of them looks again: nothing is working on the job until then. It is null for every
other job and for one with an item running, and is one grouped read over the running jobs
(`BackgroundJobRepository.findItemWaits`). Whatever waits for jobs to go quiet reads it, as the
test data sender does: a running job that waits until later is idle, as a job queued for later is.
Sync now's 202 answers its job the same way. There is no paging: the read is bounded
by its window instead, `from` to `to`, which defaults to the last 24 hours, or the whole 30 days
kept when a league or event narrows it; a `from` after `to` answers 422 `ACTIVITY_WINDOW_INVALID`. It has the request limit every root admin route has (`docs/DOMAIN-OPERATIONS.md` A10), and Retry declares a tighter one, 20 a minute; more answer 429 `RATE_LIMITED`. It costs the same statements for any number of jobs
(pinned in `root-admin-route-query-scaling.integration.ts`).

`GET /api/v1/activity/jobs/:jobId` (`getActivityJob`, root admin, #4495) answers one job a root admin
opened: its Activity row, how many of its items are queued, running, done and failed (the one grouped
count its close takes too), and what a retry would do (`retryConsequence`, null when it would be refused; the row's `canRetry` is not repeated here).
`GET /api/v1/activity/jobs/:jobId/items/not-done` (`listActivityJobItemsNotDone`) answers its items with
work left, failed first, and `.../items/done` (`listActivityJobItemsDone`) those that are done, asked
for apart. A job's items are read only when it is opened; no list carries them, only `itemCount` and
`itemErrorCount`.

`POST /api/v1/activity/jobs/:jobId/retry` (`retryActivityJob`, root admin, #2432, #4495) runs again
what a job did not do, and nothing it did:

- **A job with failed items**, which ended `COMPLETED_WITH_ITEM_ERRORS` or `FAILED` with not one item
  done, runs those items on the same job. In the route's one unit of work the job is `RUNNING` again at step
  `ITEMS`, and each failed item `QUEUED`, due now, with its tries reset. Items that are done do not
  run again, and none is added or dropped. When the last has ended the job closes again, by the
  same rule. An item whose wait has a stated end counted from its listing (the final box scores)
  keeps that end, so one retried after it fails at once, in the same words, unless what it waited
  on has come.
- **Any other `FAILED` job** is `QUEUED` again whole: one fenced update, due now, with its tries
  reset, so it gets the runner's automatic retries once more.

Its payload, trigger and starter are kept either way, so a `RESETTLE_CONTEST` stays part of its
Re-settle and the close job then resolves its findings. Every type may be run again: each row of
the table above says why a repeat is safe, as the runner already assumes. The last error stays
until the next try, and a success clears it. The queue wakes the runner after the requeue. Two
retries at once write once: any other job, one still running included, answers 409
`ACTIVITY_JOB_NOT_FAILED`, and one that does not exist 404 `ACTIVITY_JOB_NOT_FOUND`. The answer is
the job's row and the retry's `consequence` (`JobRetryRuns`: the whole job, or its failed items with
how many run and how many are done and do not), worked out by the function the offer uses
(`jobRetryConsequence`). `POST /api/v1/activity/jobs/:jobId/items/:itemId/retry`
(`retryActivityJobItem`) does the same for one failed item and leaves the job's other failed items
failed; an item not failed, or whose job is running or closed, answers 409
`ACTIVITY_JOB_ITEM_NOT_FAILED`. A retry is logged (`activity.job.retried`, `activity.jobItem.retried`,
with the root admin), not stored. One address may ask 20 times a minute. Each row's `canRetry` says
whether the route takes it, and the job dialog's **Retry** button reads that flag, then asks for
a yes, as does Retry in a failed job's "⋯" on Findings, beside **Close job**.

**A job that failed for good, on Findings (#3309).** Each type declares what its final failure
means (`finalFailure` on its `BackgroundJobTypeDefinition`, exhaustive over the type, so
a new type cannot compile without one): `NEXT_RUN_REPLACES` when its next scheduled run does the
same work (the syncs, the clock-driven sweeps and checks), or `NEEDS_ADMIN` when nothing will run
it again (an email, a settle, a re-settle, a follow-up a write queued). A `NEEDS_ADMIN` job that is
still open is a Findings row needing action: an ERROR when it `FAILED`, a WARNING when it ended
`COMPLETED_WITH_ITEM_ERRORS` (#4495), one row per job and never one per item, read beside the sync
findings by `listFindings` and counted by `countProviderSyncFindings` (in its league's share, or
in `withoutSportLeague` for a job about no league), so the Sports page's Issues number counts it
too. There is no finding row for it: the job row is the record. It leaves Findings when it is run
again (`retryActivityJob`; a retry that leaves items failed brings it back when the job ends), when a root admin closes it, or, for a type whose failure a newer
success of the same subject replaces, when a newer job of that type and subject succeeds. Which
of the two a `NEEDS_ADMIN` type is, and its subject, is `BACKGROUND_JOB_SUBJECTS` in
`background-job-payloads.ts`, typed over every type so a `NEEDS_ADMIN` type cannot compile
without one: either `NOTHING` (a per-correction email, a joins day, one participant's findings:
no later job does that work) or `NEWER_SUCCESS_OF_SUBJECT` with the subject its typed payload
names (a contest, a Season slot, an event, a sport league, a game or a cup). The queue writes it
on the row as `subject_kind` and `subject_id` when the job is requested; never from the dedupe
key, which a request time or run time can make differ between two jobs of the same subject.
`POST /api/v1/activity/jobs/:jobId/close` (`closeActivityJob`, root admin) is the job status
owner's `CLOSE_FAILED_JOB` move: one fenced update makes a job that is `FAILED` or
`COMPLETED_WITH_ITEM_ERRORS` `CLOSED`, which is final,
with `closed_at` and the root admin who closed it (a CHECK constraint keeps `closed_at` set exactly
when the job is `CLOSED`); nothing runs, and its items stay as they ended. Any other job answers 409 `ACTIVITY_JOB_NOT_FAILED`,
and one that does not exist 404 `ACTIVITY_JOB_NOT_FOUND`. Each row's `canClose` says whether the
route takes it. The close is logged (`activity.job.closed`).

The web shows it in one shared grid, `ActivityGrid` (`clients/poolmaster/src/features/root-admin`,
#1887): the root admin Activity page (`/manage/activity`) unscoped, and a sport league's and an
event's Activity tabs scoped to theirs. It opens on the API's default view, with a "Jobs shown"
picker for every job, and on Started over the past day and asks the server
for the window its Started filter covers, so widening the filter reads further back; with the
filter cleared it reads all 30 days. It reads when the grid opens, after the admin's own action and
when they come back to the browser tab; nothing repeats on a timer. Each code (kind, type, status, trigger, error type) reads as
words mapped in `activity-labels.ts`, never derived from the enum's name. The old sync run history
page at `/manage/sync` is gone, and Activity shows its runs. Run event sync is gone too (#3282):
an event's own Syncs rows run its syncs. The old Unmapped
participants page is now the Findings list (#1999).

## Queueing

`BackgroundJobQueue` checks the payload against its type's schema before anything is written,
so a bad payload fails in the request that made it.

- A job with a cause written elsewhere: `request(type, payload)` builds it, the adapter writing
  the cause hands it to the job queue's `enqueueAll` in the same transaction, and the caller calls
  `queued()` after the commit. `ProviderSyncRunRepository.createWithJob` is the model. A
  contest's status move takes its jobs as `ContestStatusTransition.jobs`, given the contests
  that moved.
- A job on its own: `enqueue(type, payload)`; many with no other write, such as one per contest
  on an event, in one insert: `enqueueAll(requests)`, each built with `request`.

Either way the queue wakes this task's runner when it runs one (see *Running*), so on an idle
system the job starts at once; on an `api` task the job waits for a worker's poll, within
`checkEvery.queueMs` of the system config (10 seconds).

A `dedupeKey` keeps one job waiting for its first try per subject: an enqueue with a key such a
job holds writes nothing. Claiming a job clears its key for good, so a request made while it runs,
or while it waits to be retried, queues a fresh one.

## Running

Which core-api tasks run the runner is their role, `CORE_API_ROLE` (#1186):

| Role | Serves requests | Runs the background work | A queued email or job |
|---|---|---|---|
| `all` (unset; QA and local dev) | yes | yes | wakes this task's sender or runner |
| `api` | yes | no | waits for a worker's poll |
| `worker` | yes, but behind no load balancer: only health checks reach it | yes | from its own work, wakes it; from an API task, found by its poll |

The background work is the job runner, the email sender, the event lifecycle sweep, the
clock-driven email sweeps (one per kind, `DueNotificationsScheduler`), nightly cleanup and provider
ingestion (still also gated by `AUTO_START_SCHEDULER`). The job runner and
the email sender look for work on the same check, `checkEvery.queueMs`, in every role; an email or
job an API task queued wakes neither, so it waits for a worker's next check, at most 10 seconds. An
unknown role stops the task at startup. The advisory job locks (#1159) hold in every role, so
old and new workers overlapping in a deploy run each scheduled job once. No environment runs
`api` or `worker` yet: the worker's ECS service is not in Terraform.

The runner's own numbers are in the system config (`packages/core-api/src/core/config.ts`), and an
environment may override any of them (`architecture-rules.md` §5 *System tuning and credentials*).

The runner polls every 10 seconds (`checkEvery.queueMs`, #1446) and on each wake. It runs at
most 2 jobs at a time (`jobs.concurrency`) and 2 job items (`jobs.itemConcurrency`), and each slot claims its next due job with `FOR UPDATE SKIP LOCKED` as
soon as its last one finishes, so one slow job never holds up the jobs behind it (#1447). A poll
that finds nothing due, an idle task's usual one, is one read with no transaction: the claim's
transaction and locking read run only when a job is due (#1446). Each job runs outside any
request: its own reads, no request query budget.

| What happens | The job becomes |
|---|---|
| Claimed | `RUNNING`, one more attempt, leased for 5 minutes |
| The handler finishes | `SUCCEEDED`, with its changed count and its result if it returned one |
| The handler of a type with items finishes and answers item errors (#4476) | By the one rule, `endOfItems`: `COMPLETED_WITH_ITEM_ERRORS` when at least one item was done, with `item_error_count` and the failed items on its result (`itemErrors`, at most 50 kept); nothing runs it again by itself, and a root admin retries the failed items of a job that holds them (#4495). `FAILED` when not one item was done, with error type `NO_ITEM_DONE` (or the items' own kind when every one says the source did not answer), and what runs it again is as for a handler that throws |
| The handler of a feed sync finishes and answers the rows its feed sent (`feedRows`, #4494) | By the same rule, as its sync run ended: `COMPLETED_WITH_ITEM_ERRORS` when some rows were used and some could not be, `FAILED` (`NO_ITEM_DONE`) when none was. The rows and their count are the run's; `item_error_count` stays 0 |
| The handler returns `DISCARD_BACKGROUND_JOB` | deleted, fenced to this attempt like every mark: the try did nothing worth a row in Activity (#1865) |
| The handler throws | What its type's definition says of a failed job (`rerunBy`, read through `whoRerunsFailedJob`). `QUEUE` (follow-up work queued once): `QUEUED` again, due 1, 5 then 30 minutes later; on the fourth failure, `FAILED`. `STARTER` (only a person starts it): `FAILED` at once. `SCHEDULE` (the sync tick or a sweep queues it again: the five feed syncs, the draws, the sweeps' jobs) goes by why this job was queued, its `startedAs` (#4529): a run of the schedule is `FAILED` at once and the next run is the rerun; a person's own request (a root admin's Sync now) is `FAILED` at once and theirs to run again; a follow-up to a change (a field sync a bracket write or a result entry queued) is tried again like a `QUEUE` type, since no schedule is sure to read its subject |
| Its stored payload fails its schema | `FAILED` at once: every try would fail alike |
| The handler returns `RunAgainLater(at, reason)`: it looked, and what it waits on is not done yet | `QUEUED` again, due at `at`, with the attempt handed back and no error: this is no failure, so it never counts toward its four. The runner never gives up on a waiting job: a handler that answers it owns its own give-up, carrying its deadline in its payload and stopping past it (18.B's `CLOSE_RESETTLED_SLOT_FINDINGS`) |
| The handler throws `PermanentBackgroundJobError` | `FAILED` at once |
| The handler throws an error that asks to run later (`deferUntil`, such as a provider's `ProviderRateLimitedError`) | `QUEUED` again, due then, with the attempt handed back: the try never counts toward its four, and its error and type stay for Activity |
| Its task stops mid-run | still `RUNNING` until the lease ends, then due again on any task |
| Its leases lapsed on every try | `FAILED`; a type whose definition says `recordsSyncRuns` also fails, as interrupted, the sync runs it left unfinished, `SUBMITTED` or `IN_PROGRESS`, including the never-started run a Sync now job names in its payload (#1828) |
| A try outlives its lease and another task claims it | the newer attempt's outcome: each mark is fenced to the attempt that claimed it, so the late one writes nothing |

A handler whose work can outlast one lease calls `context.renewLease()` between steps: the
claim is held for another lease from now, fenced to this attempt, and `false` means another task
has claimed the job, so the try stops (the league events sync renews before each year, since a
provider's rate limit can hold one year's reads for minutes).

A handler and its outcome are one unit of work (#3005): what it wrote and the jobs it answered
commit with `SUCCEEDED`, or none of it stays. A handler that is a function runs whole inside that
unit, so it calls no provider. A job that reads a provider registers `{ fetch }` instead
(`FetchThenWrite`): the runner runs `fetch` with no unit of work open, where a write throws, and
then runs the write `fetch` answered inside the unit, where a call out throws. `fetch` returns the
write as a function holding the provider's answer and ids, so nothing fetched is stored between the
two steps; the write reads again every row of ours it decides on. A job of several independent
parts registers `{ parts }` (`InParts`): the runner runs each part's fetch and write in turn, each
write in a unit of its own, then a closing write in the job's unit, told which parts failed. For a
type with items the close answers the failed parts as item errors and the job ends by the one rule
above (#4476). A type with no items is all or nothing: the runner fails it of its first failed
part's error, keeping what the close wrote and queueing none of its jobs. The re-map and the
findings check are such types until they answer their parts as items (#4493). The
box score sync, the rating box score backfill, the roster sync, the event field sync, the event
scores sync and the provider re-map fetch, then write; the provider findings check and the league
events sync run as parts. Every job type's handler commits with its outcome in one unit of work, or
one per part; none commits each write alone. The rule is `rules/architecture-rules.md` §5
*What shares a transaction*.

A task told to stop (ECS sends `SIGTERM` on every deploy and every task it replaces, #4685) stops
claiming, gives its jobs in flight 10 seconds (`jobs.shutdownGraceMs`) and exits by itself;
anything still running is re-run once its lease ends. The email sender finishes the batch it is
sending in the same time. The whole stop ends within 25 seconds (`timeout.stopMs`), before ECS
kills the task at 30. The log says `shutdown.start`, `backgroundJobs.runner.stop` (with
`jobsLeftRunning`) and `shutdown.finished`, or `shutdown.timedOut` where the limit cut it short.

### A job with items (#4552)

A type whose definition says its items run together (`itemsRun: TOGETHER`) registers
`{ list, item, close? }` (`WithItems`), and the runner takes it through three steps. The job's
`step` column says which; `LIST` is set when the job is queued, from its type's definition.

| Step | What runs | The job then |
|---|---|---|
| `LIST` | The claimed job runs `list` and, in one unit of work, inserts its `job_items` rows, sets `item_count`, and clears its lease and its attempts | `RUNNING` at step `ITEMS` with no lease: it waits on its items and no job slot holds it. A `list` that throws is a failed try of the job, by the rules above, and inserts nothing. A job that lists nothing goes straight to its close in the same try |
| `ITEMS` | Each item is claimed by an item slot (`jobs.itemConcurrency`, apart from the job slots), leased, and runs `item` in a unit of work of its own | Unchanged while any item is queued or running. An item ends `SUCCEEDED` or `FAILED` by the same try rules as a job (`JobTries`: a throw is retried after 1, 5 then 30 minutes by the type's `rerunBy`, `PermanentBackgroundJobError` fails it at once, `JobItemWait` hands the try back until the wait's stated end, where the runner fails the item with the wait's words; a lapsed lease makes it due again). The jobs an item answers (`JobItemQueues`) are written with its end |
| `CLOSE` | Once no item is queued or running the job is due again: the runner that ended the last item claims it at once, and the poll is the net. It runs the handler's `close`, if it has one, and writes the job's end, in one unit of work | `SUCCEEDED` when every item succeeded; `COMPLETED_WITH_ITEM_ERRORS` when some failed, with `item_error_count`; `FAILED` when every item failed. Nothing requeues the job for a failed item but a root admin's Retry (#4495). A close that throws is a failed try at step `CLOSE`, so a `close` is safe to run twice |

The end comes from one grouped count of the job's own items (`jobEndOfItems`); no reader works
it out. The set of items is fixed at the list: the unique key on a job's item subject makes a
second list write nothing. Deleting a job deletes its items.

The job slots, the item slots and requests share one connection pool. Each slot holds a
connection while its work runs, so where `DATABASE_URL` states the pool's size
(`connection_limit`), the task refuses to start unless `jobs.concurrency` and
`jobs.itemConcurrency` together leave `database.requestConnections` (default 4) for requests.
Measured on a developer container (4 cores, local Postgres): one slot's settle of 200 pick'em
contests took 10 s with 1 item slot, 6 s with 2 and 4 s with 4, about 50 ms an item.

**Retry failed items** puts a finished job back at step `ITEMS` for the items that failed (*Activity*
above, #4495), so a job's close may run more than once, each time over how all its items stand.

A claim of a job is its id, its attempt, its step and when its try started. A job's list and its
close count their tries apart, and a retry counts them from the start again, so every write fenced
to a claim checks all four: a list try that outlived its lease cannot end the job's close, and a try
from before a retry cannot end one made after it. An item's claim carries its start for the same
reason.

**Copy this** for the next type that moves to items:

1. In the type's definition set `items` to its `JobItemKind`, `itemsRun: JobItemsRun.TOGETHER` and
   `commitsMoreThanOnce: true`. The handler map then accepts only `{ list, item, close? }` for it.
2. `list` is one read by the subject's owner that answers each subject with its name
   (`JobItemRequest`). It writes nothing and takes no lock.
3. `item` does one subject's work and answers `{ changedCount }`, `JobItemWait` or `JobItemQueues`
   (jobs to queue, with either). It throws for a failure, and `PermanentBackgroundJobError` for one
   no retry can fix. A wait names when it ends and the words the item fails with then
   (`JobItemWait(at, reason, { endsAt, failsWith })`); the runner fails the item at that end, so the
   handler never checks a bound. The end is a product value beside the rule it belongs to.
4. `close` only for work that belongs to the whole job after its items; it must be safe to run twice.
5. Retire the per-subject job type: its enum value (a migration), definition, payload, handler,
   docs row and display string, and register the names in `scripts/retired-names.json`. The migration
   rebuilds the enum from the values the database holds, less the retired one, and sets `step` to
   `LIST` on the moved type's jobs already queued or running, which otherwise never list.
6. Tests: the handler's list and item as unit tests; on Postgres a `[run-twice]` test and a
   `[stopped-halfway]` test at each stop point (after the list, during an item, before the close,
   during the close), as `jobs-settlement.integration.ts` has for the slot settle.

## Logs

Every line carries `action` and the job's id, type and attempt (`docs/LOGGING-OPERATIONS.md`).

| `action` | Level | Meaning |
|---|---|---|
| `backgroundJobs.succeeded` | info | Done, with its `durationMs` |
| `backgroundJobs.waiting` | info | Not done yet: what it waits on is unfinished, so it runs again at `runAt` (its `reason` says why); no error |
| `backgroundJobs.completedWithItemErrors` | warn | Done, with `itemErrorCount` of its items not done; nothing runs it again by itself. Its items say which and why (`getActivityJob`); those of a job in parts are on its result |
| `backgroundJobs.partFailed` | error | One part of an in-parts job failed (`part` names it); its other parts still run |
| `backgroundJobs.retry` | warn | Failed; tried again in `retryInMs`. Every failed-try line (this, `deferred` and `failed`) carries `error`, `errorType`, `rerunBy` and `itemErrorCount` |
| `backgroundJobs.failed` | error | Failed, and the runner will not run it again: its last try for a `QUEUE` type, its first for any other. This is the alert: look at the job's `last_error` |
| `backgroundJobs.invalidPayload` | error | Its payload failed its schema; it never ran |
| `backgroundJobs.abandoned` | error | Its leases kept lapsing; `interruptedRunsFailed` counts the sync runs failed with it (#1828) |
| `backgroundJobs.abandonedRunsFailed` | error | Failing a given-up job's sync runs threw; they stay `IN_PROGRESS` |
| `backgroundJobs.claimLost` | warn | A try outran its lease and the job was claimed again; this try's outcome was not written, the newer attempt's stands |
| `backgroundJobs.runner.failure` | error | A claim or a write failed; the next poll tries again |

## Retention

The nightly cleanup (`BackgroundJobRetention`) deletes every `SUCCEEDED` or `CLOSED` job, and every `FAILED` or
`COMPLETED_WITH_ITEM_ERRORS` job of a type its next run replaces, 30 days after it finishes, so
Activity reaches back the same 30 days for them. One that needs a root admin (#3309, #4495) is kept
while it is open, however old, so Findings never loses one; once a newer success of its subject has
done it, it goes 30 days after it ended, a page at a time.

## Testing

Tests drive the real runner, never a "run inline" branch (`rules/testing-rules.md` §1B
*Forbidden Application-Code Patterns*). Unit tests use the in-memory job table in
`tests/support/in-memory-background-jobs.ts` with an injected clock and call `drain()`. The
integration app's runner has no timer: a queued job wakes it, as in the app
(`integrationBackgroundJobs` in `tests/integration/helpers.ts`). `deliverQueuedIntegrationEmail`
drains the app's jobs first, and `holdingBackgroundJobs` holds them back while a test counts a
request's own statements. Functional tests wait on the outcome, such as a sync run's status.

Every job type has a `[run-twice]` integration test that runs it a second time and finds nothing
more written or sent, a job whose try commits more than once has a `[stopped-halfway]` test that
stops it after each part's commit and runs it again, and a job that reads another job's or a
feed's data has a `[late-data]` test
(`rules/testing-rules.md` §8A *Background Jobs Run Twice, And Wait For Late Data*;
`npm run rules:check:job-repeat-tests` holds the first two). `expectSecondRunWritesNothing`
(`tests/integration/run-twice.ts`) compares every table before and after the second run; a test
names, with its reason, the rows a retry rightly writes, such as the sync run each try records or a
finding seen once more.

## Scaling out (deferred)

Not built, and none of it changes the handler map: `background_jobs` is already a transactional
outbox and a queue (rows written with the change, claimed with `FOR UPDATE SKIP LOCKED`, leases,
retries, dedupe keys), and `core/task-role.ts` already has the `api`, `worker` and all-in-one
roles. Each step waits for its trigger (design: epic #1946).

1. A separate worker service, the `worker` role as its own ECS service scaled on queue depth:
   when job work slows API requests, or one worker can't keep up.
2. A cross-task wake (Postgres `LISTEN/NOTIFY` on commit): when the 10-second poll delay is
   noticeable to members.
3. Lanes, one per job kind with its own concurrency in the same table: when one kind starves
   another.
4. An outbox relay to SQS, one queue per lane, workers still recording the outcome: when claim
   polling becomes real database load.
5. EventBridge, each domain event published for a second deployable service to subscribe to:
   only when such a service exists.

A different queue would replace the delivery port only (#4552). Jobs and items are reached through
two ports: the record port (`BackgroundJobRepository`: queue, read, retry, close), which the app's
services hold, and the delivery ports (`BackgroundJobDelivery`, `JobItemDelivery`: claim, lease,
renew, end of a try), which the composition root hands to the job runner alone. The job and item
rows stay in Postgres as the record whatever delivers them, because that lets a job be queued in
the same transaction as its cause and lets Findings, Activity and Retry read one place.

What keeps each step cheap: never publish to a queue from a request (the outbox row is what
makes a relay safe), keep every handler idempotent and every job deduped (SQS and EventBridge
deliver at least once), keep domain events additive, and keep payloads to ids and from/to
values.
