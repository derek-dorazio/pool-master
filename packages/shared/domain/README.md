# Domain rules: who owns each fact

Before you compute, copy or re-derive a fact, find its owner here and call it. Every rule in
this folder is pure and computed once, by the API: the web app reads the API's answer and imports
only the contract's vocabulary (`packages/contract`: enums, display strings, word-only formatters,
the generated SDK), so the two cannot disagree (`rules/domain-model-conventions-rules.md` §17 *One computation per fact*).
A stored fact's source is in its schema comment (`packages/core-api/prisma/schema.prisma`:
`Definitive for:` on each model, `Source: ... Write: ...` on each field); a `COMPUTED`
field's comment names its one writer, which the second table below also lists.

If a concept you need is not here, search this folder before writing it; if it truly has no
owner, it belongs in a module here (or a service, if it reads the database), never inline in
a route, mapper, adapter or screen. A new module gets a row in the first table;
`scripts/domain-index.test.mjs` fails when a module here is missing from it.

## Pure rules in this folder

One row per top-level module (the `domain-index` script test checks that). Files under `sports/`
are covered by the `sports/` row, not one row each.

| Concept | Module | Use |
|---|---|---|
| Enums and their order (the contract's vocabulary, which the web app imports too) | `packages/contract/enums.ts`, `packages/contract/enum-order.ts` | `compareByEnumOrder`; a status group or any other rule over an enum lives with its owner in this folder, never in the contract |
| What an event's status says: released, seen by a viewer (a draft is a root admin's alone), started, finished, not over, current (released and not over), standing (released and not called off), and whether a move is its release; whether a Season slot has started, or is due to start; when a slot's or an event's play is over by | `sport-event-status.ts` | `isEventReleased`, `isEventVisibleTo`, `isEventStanding`, `isSportEventRelease`, `CURRENT_SPORT_EVENT_STATUSES`, `isSportEventStatusFinished`, `hasSportEventStarted`, `hasSeasonSlotStarted`, `isSeasonSlotDue`, `seasonSlotDueAt`, `seasonSlotEndsBy`, `hasSeasonSlotEnded`, `sportEventEndsBy`; never a local list of statuses, never a slot's stored `endsAt` or an event's stored `endDate` read as a time |
| A minute, an hour and a day in milliseconds | `durations.ts` | `MINUTE_MS`, `HOUR_MS`, `DAY_MS`; never declared again, and never a product number beside them: how long a thing lasts is on that thing |
| How long a text may be when the limit only keeps it storable | `text-lengths.ts` | `CODE_MAX_LENGTH`, `NAME_MAX_LENGTH`, `NOTE_MAX_LENGTH`, read by request schemas; a length that is a rule of its own is on the thing it limits |
| The day a day-only start or end names, in the sport league's time zone | `lock-time.ts` | `dayOnlyDay`; never the stored 00:00 UTC instant read as a time |
| Which group of Create contest's event list an event is in: Ready (a setup opens now) or Coming soon (none opens yet, starts within 4 weeks), else not listed | `contest-event-group.ts` | `contestEventGroup`; the 4-week window is its own constant (`COMING_SOON_WITHIN_WEEKS`), which the API sends with the list for its empty message, never a second copy in the web; `isLaterContestEvent` for the next event an empty list names |
| A Game kickoff's earliest and latest start (a day-only kickoff's whole day) | `game-overdue.ts` | `gameStartSpan`; scores due by `isScheduledGameDueForScores` (`sync-due-work.ts`) |
| What stops a roster entry's lineup being submitted, which of it is fixed first, and why its picks cannot be submitted now (#4364) | `lineup-issues.ts` | `firstLineupIssue`, `rosterSubmitRefusal`; the issues of a lineup are its selection engine's (`lineupIssues`) |
| Picking from an in-memory list by position: exactly one, at most one, the item at an index, the two ends by a stated order | `list-picks.ts` | `onlyOne`, `atMostOne`, `soleItem`, `itemAt`, `firstAndLastBy`; never a bare `[0]` or `.at(-1)` (a query that can return one row says so in the query) |
| Exhaustive switches | `packages/contract/assert-never.ts` | `assertNever` in every `default` |
| Domain types mirroring the schema | `types.ts`, `sport-catalog-types.ts`, `contest-management-types.ts` | |
| Untrusted JSON read as a shape | `unvalidated.ts` | `Unvalidated<T>` |
| Sports and their league definitions | `sports/` (`sports/registry.ts` and its neighbours) | `getSportDefinition`, `eventSportDefinition` |
| A sport's scoring family, its words and league nouns, a participant status as words | `packages/contract/scoring-family.ts`, `packages/contract/sport-vocabulary.ts`, `packages/contract/league-nouns.ts`, `packages/contract/display-strings/` | `sportVocabulary`, `sportNoun`, `sportLeagueNounOf`, `enumLabel` with its `sport`: they word a code the API sent and decide nothing |
| URL segments | `url-segment.ts` | `URL_SEGMENT_PATTERN`; `isUrlSegment`, whether typed text could be one |
| What an account signs in with and how it gets back in: the limits on its username, password and email address, and how many reset emails an account is sent; how long a reset or undo link works is its email's fact (`EmailTemplateDefinitionReader`) | `account-sign-in.ts` | `USERNAME_MIN_LENGTH`, `USERNAME_MAX_LENGTH`, `PASSWORD_MIN_LENGTH`, `PASSWORD_MAX_LENGTH`, `EMAIL_MAX_LENGTH`, `PASSWORD_RESET_EMAILS_PER_ACCOUNT_PER_HOUR_MAX` |
| An account's status: whether it is active (A9), and who may move it to which status | `user-status.ts` | `isActiveAccount`, `isSuspendedAccount`, `userStatusMoveAllowed`; never a status comparison in core-api |
| What an account that is not active is limited to, and whether its own user can inactivate, reactivate or delete it (#4385, #4392) | `user-status.ts` | `accountLimitOf`, `canInactivateOwnAccount`, `canReactivateOwnAccount`, `isDeletableAccount`; the web app reads `accountLimit`, `canInactivate`, `canReactivate` and `canDelete` off `UserDto` |
| A league's structure (phase and slot definitions) in order | `sport-league-structure.ts` | `orderSportLeagueStructure`, `compareSlotDefinitions` |
| Seasons: the current Season, the previous Season ("last year's"), which to sync, event dates from slots | `sport-league-seasons.ts` | `currentSeasonOf`, `previousSeasonIds`, `seasonsToSync`, `eventDatesFromSlots` |
| A sport league's setup checks: each check's verdict, action and target, judged by its one function before switch-on and by the open findings of its home kinds after | `sport-league-setup-checks.ts` | `sportLeagueSetupChecksOf`; which check a finding kind is, and the action that fixes it, is the kind's own (`ProviderSyncFindingKindDefinition.setupCheck`) |
| A slot's periods (quarters, innings) | `slot-periods.ts` | `slotPeriodsOf` |
| What the games a contest covers are like, for its rules sentence: whether a match can finish level, and the periods they share | `contest-games.ts` | `canMatchEndTied`, `contestGamesOf` |
| Regular-season calendar weeks: Week k's local Monday-to-Monday bounds from the first game | `calendar-weeks.ts` | `calendarWeek`; never a week date stored or computed elsewhere; `FIRST_GAME_READ_WEEKS`, how far from a Season's start its first game is looked for |
| Matching a provider's games to Season slots | `slot-matching.ts` | `matchProviderSlots`, `placeSlotsByName`; `SLOT_GAMES_MAX`, the most games a slot holds; `CONFIRMED_GAMES_MATCH_TYPES`, `WINDOW_PLACED_MATCH_TYPES`, `PLACE_MATCH_TYPES`, how a mapping's match type places a slot |
| Which provider sessions are played as Rounds | `provider-sessions.ts` | `sessionRounds` |
| Slot status from its matches, event status from its slots, whether a slot is over or its play has begun | `slot-status.ts` | `isSlotStatusSettled`, `hasSlotPlayBegun`, `seasonSlotStatusOf`, `sportEventStatusStepsOfSlots` (the statuses an event moves through to follow its slots); `RESETTLE_GIVE_UP_AFTER_MS`, `CORRECTION_QUIET_WINDOW_MS`, how long a Re-settle waits |
| Whether a contest counted any of its events, so its result can place anyone | `slot-status.ts` | `countedForContest` (false when every covered slot was called off) |
| Season competition status from its real slots, Season phase status from its competitions, a competition's champion from its FINAL | `season-competition-status.ts` | `seasonCompetitionStatusOf`, `seasonPhaseStatusOf`, `seasonChampionOf` |
| Lock times: a slot's or Game's lock from its start and the sports league's lock profile, whether it has passed, and which of two locks stands | `lock-time.ts` | `lockTimeOf`, `isLocked`, `nextLock`, `earliestLock`, `lockStartOf`, `slotToLockNext`; written only by `LockTimeService` |
| A slot's tiebreaker game | `slot-tiebreaker.ts` | `chooseSlotTiebreakerGame` |
| A ranked pick'em's slate: the week's games with a team ranked top N in the week's stored poll, and each side's rank | `ranked-slate.ts` | `rankedSlate`, `pollRankOf`, `isPollOverdue` (the poll-missing lead, read by the sync's POLL_MISSING and the tiebreaker's wait); the poll is `SportLeagueSeasonCompetitionSlotPollRank` rows, read through `WeekPollReader`, which the events owner builds (`packages/core-api/src/composition/owners.ts`); the poll size a league's feed gives is `LeaguePollSizes` (`packages/core-api/src/modules/sport-catalog/league-poll-sizes.ts`) |
| Which week Season slots wait on a weekly poll, which are asked for and in what order, when a poll counts as missing, and which fed ranks are stored | `week-poll.ts` | `slotTakesPoll`, `weekPollPlan`, `weeksMissingPoll` (through `isPollOverdue`), `pollRanksToStore`, `ProviderWeekPoll`; asked and written by `WeekPollSync` in the events sync; `POLL_RANK_COUNT_MAX` |
| What a tiebreaker guess of a match's total is measured against, by its slot's series format, and whether a corrected score moves it | `match-sides.ts` | `tiebreakerTotalOf`, `movesTiebreakerTotal`, `isGameInTiebreakerTotal`, `isDecidedTiebreakerSeries` |
| A contest tiebreaker: whether a guess is taken, the actual value, the distance and tie order, the guess as words | `contest-scoring.ts` | `tiebreakerGuessIssue`, `tiebreakerActual`, `winningScoreToPar`, `tiebreakerDistance`, `rankSortedStandings`; the guess as words is `formatTiebreakerGuess` in `packages/contract/score-text.ts`; the kind and range are `ContestScoringTiebreaker` rows |
| A sport event's status moves and the status it is created in | `sport-event-status.ts` | `SPORT_EVENT_STATUS_MOVES`, `SPORT_EVENT_INITIAL_STATUS`, `SportEventStatusMove`; moved only by `EventLifecycleService` through `SportEventRepository.moveStatus` |
| A status's declared moves as a type: the statuses a move may start from, and the one argument a repository's `moveStatus` takes | `status-moves.ts` | `StatusMoves`, `FromsInto`, `StatusMove`, `fromsInto`, `statusMoveTo`; one table per status, never a second list of statuses |
| A Season slot's status moves, and its window status's | `slot-status.ts` | `SEASON_SLOT_STATUS_MOVES`, `SeasonSlotStatusMove`, `adminSlotStatusMoves` (a root admin's part of the table; `AdminSlotStatusTarget`, `ADMIN_SLOT_STATUS_TARGETS`); written only by `moveSeasonSlotStatus`, the one writer in the core-api adapters. `SLOT_WINDOW_STATUS_MOVES` (any to any), written by `writeSlotWindow` and `moveSlotWindowStatus`; `offeredSlotStatusMoves`, what a read offers; `slotWindowRefusalOf`, why a slot's date window cannot be set now, for the write and every read that offers it; `SlotResettleRefusal` |
| What a root admin action will do, answered before the confirm | `admin-consequence.ts` | The shared parts (`ContestReach`, `ConsequenceBase`, `EventFollowsConsequence`, `SlotFinishReach`) and one union per action family: `SlotStatusMoveConsequence` (by `toStatus`), worked out only by `AdminSlotStatusService.statusMoves` and `setSlotStatus`. `SlotResettleConsequence` (one action), worked out only by `SlotResettleService.preview` and `resettle`. `EventReleaseConsequence` (one action), worked out only by `SportEventService.releaseConsequenceOf`, behind the event's root admin read and `releaseEvent`. `FieldRowStatusConsequence` (by `toStatus`), worked out only by `SportEventParticipantService.adminActions` and `setStatus`. `AdminOverrideConsequence` (by the override action), worked out only by `AdminOverrideActions.consequencesOf`, behind `getAdminOverride` and each action; its shared part `AutomaticResettle` (what a change to a settled result re-settles by itself) only by `SlotResettleService.automaticResettleOf`, and the Re-settle a change left waiting (`QueuedResettle`) only by `SlotResettleService.queuedResettleOf`. Whether an event's seeds are locked: `areEventSeedsLocked` (`event-match-format.ts`). Whether a slot's play is complete: `isSlotPlayComplete` (`slot-status.ts`) |
| What a root admin's entry of a fact may do, read before any value is typed | `admin-fact-entry-offer.ts` | `AdminFactEntryOffer` (refusal code, note, clear) and the refusal codes `ADMIN_FACT_ENTRY_REFUSALS`. A field row's ranking, seed and odds (`FieldRowEntryOffers`, no note answer of their own): worked out only by `SportEventParticipantService.adminActions`, from `entryOfferOf` (the first half of `decideAdminEntry`, which the save calls) and `seedRefusalOf`, which the save refuses by. An event's name, venue and location (`EventFactEntryOffers`): only by `eventFactEntryOffersOf`, which `EventFactEntries.enter` refuses by. Not an override's actions (those are `AdminOverrideConsequence`) |
| Where a value a root admin may correct came from (the feed, an admin, or no value), and why it takes no entry now | `admin-fact-entry-offer.ts` (`ADMIN_RESULT_ENTRY_REFUSALS`), `FactValueSource` in the contract | The source: only `enterableValueOf` (`admin-overrides/enterable-value.ts`). A head-to-head result's refusals: `adminResultsRefusalOf`, `sideScoreRefusalOf`, `takesStatusByHand` and `cancelRefusalOf` (`scoring-families/head-to-head/admin-result-refusals.ts`), which the writes refuse by and `EventResultsReader` answers with (#3284) |
| A Season competition's and phase's status moves (any to any: a feed correction can reopen one) | `season-competition-status.ts` | `SEASON_COMPETITION_STATUS_MOVES`, `SeasonCompetitionStatusMove`; `isSeasonPhaseOver`, whether nothing of a phase is left to play; written only by `moveSeasonCompetitionStatus` and `moveSeasonPhaseStatus` in the core-api adapters |
| An admin override's status moves (OPEN and KEPT_OVER_FEED either way, either to CLOSED, CLOSED final) and which statuses stand | `admin-override-status.ts` | `ADMIN_OVERRIDE_STATUS_MOVES`, `AdminOverrideStatusMove`, `STANDING_ADMIN_OVERRIDE_STATUSES`; written only by the override owner adapter in core-api |
| Which of our rows each admin override fact is keyed by, what a standing override is to its fact's writer, and what a sync's write does to it | `admin-overrides.ts` | `ADMIN_OVERRIDE_FACT_SUBJECTS`, `adminOverrideSubjectKeyOf`, `AdminOverrideKey`, `AdminOverrideLocation`, `StandingAdminOverride`, `AdminOverrideSyncEffect`; each fact's policy, codec and equality are core-api's (`admin-overrides/fact-policies.ts`); each row's facts together (`FIELD_ROW_FACTS`, `EVENT_OWN_FACTS`, `VALUATION_FACTS`, `PARTICIPANT_FACTS`); `AdminOverridePolicy`, `AdminEntryRefusal`, `AutoWriteDecision`, `AutoWriteFlag` |
| A Match's and Game's status moves (any to any: the feed's value) | `match-status.ts` | `MATCH_STATUS_MOVES`, `MatchStatusMove`, `matchStatusMoveTo`, `matchStatusMoveFrom`; written only by the `match-status.ts` adapter |
| An account's status moves (any to any) and the status it is created in | `user-status.ts` | `USER_STATUS_MOVES`, `USER_INITIAL_STATUS`, `UserStatusMove`; who may make which move is `userStatusMoveAllowed`; written only by `moveUserStatus` and create in the user repository adapter |
| A squad's (team's) status moves, and whether a team is active | `squad-status.ts` | `SQUAD_STATUS_MOVES`, `SQUAD_INITIAL_STATUS`, `SquadStatusMove`, `isActiveSquad`; written only in `PrismaSquadRepository`, which takes the team's row lock first (#3024); who acts on a team (`SquadActorRole`) and what leaving or losing its last owner does (`IfTeamInactive`, `WhenLastOwnerLeaves`) |
| The codes a league can't take, as role addresses its email would come from | `league-code.ts` | `RESERVED_LEAGUE_CODES`, read by the league's creation and by the email's sender address |
| A league's status moves, and whether a league is active, and which changes its status takes | `league-status.ts` | `LEAGUE_STATUS_MOVES`, `LEAGUE_INITIAL_STATUS`, `LeagueStatusMove`, `isActiveLeague`; written only in `PrismaLeagueRepository`; why a league takes no changes is `leagueChangeRefusal` (`isLeagueReadOnly` for a plain yes or no), which its writes and the league-context read both ask (#4382); whether it takes an activation is `takesActivation`, and why it cannot be permanently deleted now is `leagueDeleteRefusal`, which the League settings read answers (#4404); those writes refuse by them, the delete behind the league's row lock (#3024); how many favorite sport leagues a league may name: `FAVORITE_SPORT_LEAGUES_MAX` |
| A league membership's and a squad membership's status moves, and whether each seat is current | `membership-status.ts` | `LEAGUE_MEMBERSHIP_STATUS_MOVES`, `SQUAD_MEMBERSHIP_STATUS_MOVES`, their initial statuses and move types, `isActiveMembership`, `isActiveSquadMembership`, whether a seat is an active commissioner's (`isActiveCommissioner`) and whether a team has one (`hasActiveCommissioner`, #4390); written only in each membership repository adapter |
| Who manages a league, and what the viewer may do to it or to their place in it (#2894, #4382) | `league-viewer.ts` | `managesLeague`, the one rule behind the `COMMISSIONER` route access; `leagueViewerActions` (`canLeave`, `canActivate`), each by its own write's rule |
| A league invitation's and a team-owner invitation's stored status moves | `invitation-status.ts` | `LEAGUE_INVITATION_STATUS_MOVES`, `LEAGUE_INVITATION_INITIAL_STATUS`, `SQUAD_OWNER_INVITATION_INITIAL_STATUS`, `SQUAD_OWNER_INVITATION_STATUS_MOVES`; written only in each invitation repository adapter |
| A championship year's and a cup's status moves and the status each is created in | `championship-year-status.ts` | `CHAMPIONSHIP_YEAR_STATUS_MOVES`, `CHAMPIONSHIP_YEAR_INITIAL_STATUS`, `CUP_STATUS_MOVES`, `CUP_INITIAL_STATUS`; written only in the championship year and cup repository adapters |
| Whether a championship year takes no change any more (#4017) | `championship-year-status.ts` | `FROZEN_CHAMPIONSHIP_YEAR_STATUSES`: the statuses from `CLOSING` on. Read for an event, a slot or a Season only through `ChampionshipYearRepository.isFrozen` (one place) and `FrozenPlaces` (`packages/core-api/src/modules/championship/frozen-places.ts`, a page of them); a root admin's write asks it through `requireYearOpen` or `AdminOverrideEntries.lockFor`, each feed write step inside its own unit of work |
| The status moves of what the feed or a root admin sets (any to any): a participant's roster status, a field row's place in its event, a FIELD side result's status, a standing's status | `feed-status-moves.ts` | `PARTICIPANT_STATUS_MOVES`, `SPORT_EVENT_PARTICIPANT_STATUS_MOVES`, `GAME_SIDE_STATUS_MOVES`, `PARTICIPANT_STANDING_STATUS_MOVES`; each written only in the adapter file its table names; whether a field row is in its event's field is `isInField`, and why its participant cannot be picked now is `participantPickRefusal` (#4404), which a pick is refused by and the selection room answers on each row |
| Where a contest ended early, and the covered slots it was played over (#4625) | `contest-end.ts` | `markSlotsAfterEnd`, `slotsPlayed` |
| A contest's status moves, the status it is created in, and the statuses it goes live or settles from | `contest-status.ts` | `CONTEST_STATUS_MOVES`, `CONTEST_INITIAL_STATUS`, `ContestStatusMove`, `CONTEST_GOES_LIVE_FROM`, `CONTEST_SETTLES_FROM`; moved only by `ContestLifecycle` through `ContestRepository.moveStatus`; `GO_LIVE_WAIT_MS`, how long settling waits for a contest to go live |
| When an answer that changes with time is asked for again | `check-again.ts` | `contestCheckAgainAt`, `boardCheckTimesOf`, `picksCheckTimesOf`, `squaresCheckTimesOf`, `listCheckTimesOf`, `enteredContestCheckFactsOf`, `eventPagesChangeAt`, `contestEventListChangeAt`, `offeringsCheckTimesOf` (`CheckTimes`) |
| What a contest's status says: takes picks, has begun or not, is in Set up, is shown to members; and whether its board stands level | `contest-status.ts` | `doesContestTakePicks`, `hasContestBegun`, `NOT_BEGUN_CONTEST_STATUSES`, `isContestInSetUp`, `isContestVisibleToMembers`, `doesBoardStandLevel` |
| Whether an entry is submitted for a covered slot | `contest-events.ts` | `isEntrySubmittedOn` |
| An entry's status moves for a slot | `contest-entry-status.ts` | `CONTEST_ENTRY_STATUS_MOVES`, `CONTEST_ENTRY_INITIAL_STATUS`, `ContestEntryStatusMove`, `contestEntryStatusMoveTo`; written only by `moveEntrySlotStatus`, the one writer in the core-api adapters |
| Release ready checks and the auto-release window | `release-checks.ts` | `releaseCheckHoldOf`, `isWithinAutoReleaseWindow` |
| Whether an event has a slot still to start (a contest could still be made on it) | `release-checks.ts` | `hasSlotLeftToStart`, over `isSeasonSlotDue` in the league's time zone (`SportEventRepository.findSlotStartTiming`); read by the synced field valuation (#3278) |
| Whether an event plays matches or a field | `event-match-format.ts` | `eventPlaysMatches`, `eventPlaysField` |
| Whether an event plays only rounds of games (a week of games, a group matchday) | `event-match-format.ts` | `eventPlaysOnlyRoundsOfGames`; read by `eventTakesScores` (a draft that does takes the feed's scores) and the slate's keep-play reload (#3278) |
| A bracket from its seats | `bracket-seats.ts` | `bracketFromSeats`; seeds come only from seats, never derived; `PickHolderKind`, what a pick names |
| Which seats of a Season's competition meet in each round, and which a root admin may choose a team for | `bracket-seats.ts` (`bracketFromSeats`) | `seasonBracketOf` (`events/seeded-bracket.ts`), behind the seats read's `bracketGames`; whether a seat takes a team is `seatRefusalOf`, which the seats write refuses by (#3407) |
| Who enters a reseeded round on a bye | `bracket-seats.ts` | `reseededByes` and `waitsOutReseed` (a seat that waits out the pairing); the event's field rows via `reseedByesOf` (`events/seeded-bracket.ts`), read by the release check, the proposal, the set round, bracket picks and contest opening |
| A team's own seed group in a reseeded round | `events/bracket-reseed.ts` | `teamGroupsOf`: the group it was seated in (its first grouped match, else its bye seat); a groupless reseeded match takes its teams' group, never one worked out from match numbers |
| An event's shown name: its stored name, else a week event's league and week number (#2314) | `event-name.ts` | `eventNameOf` on every read (adapters call it through `eventNamesOf`); `eventNameSourceOf` for who sets an event's own name (the feed, its competition, its slot definition or, for a test event, the admin, #3285), read by the events sync, the event read's `nameSetBy` and the name's correction; its types (`EventName`, `EventNameFields`, `EventWeekName`) are the contract's (`packages/contract/event-name.ts`); screens and emails word it with `eventNameLabel` from the display strings, never their own "Week" string |
| Whether a root admin owns an event's facts because no feed can state them: an event made by hand that no provider feeds by the facts' kinds (#3290, #3870) | `hand-entry.ts` | `ownedByAdmin(state, kinds)`, the one answer, over `HandEntryState` (`testEvent`, `fedKinds`) that `SportEventRepository.findHandEntryState` reads in one statement; read by who names an event (`eventNameSourceOf`, so its name, venue and location are the admin's own) and who starts a test slot (`isSlotDatedByHand`). A root admin's entry of any fed fact is an override on every event and asks nothing here |
| A seed group's name to show (a region's name this Season) | `bracket-seats.ts` | `seedGroupNameOf`; the Season's name, else the group's; read, never copied onto a match |
| A bracket's final and its final rounds, and whether the champion picked is out | `bracket-final.ts` | `bracketFinal`, `finalRoundNumbers`, `finalSlotOf` (its slot, with no game read), `isChampionPickOut` |
| Where a match is (round and number) | `match-place.ts` | `matchPlaceOf`, `compareMatchPlaces` |
| A match's sides, winner, scores, home and away | `match-sides.ts` | `winningSide`, `matchScoreOf`, `seriesScoresOf`, `homeAwayOf`, `sideSpread` (each side's own line from the one stored spread); each takes the depth of match it reads (shape, schedule or results, #3964), so a score helper compiles only for `SportEventRoundMatchResults`; the side numbers (`MATCH_SIDE_NUMBERS`, `BETTER_SEED_SIDE_NUMBER`, `RESEED_SIDE_NUMBERS`) and the spread's limits (`GAME_SPREAD_MAX`, `GAME_SPREAD_STEP`) |
| A match's completion time and venue from its Games | `match-games.ts` | `matchCompletedAt` |
| What a match's status says: unplayed, started, decided, still without a result, whether a weekly slot waits for its lock; and voided picks | `match-status.ts` | `isMatchUnplayed`, `isMatchStarted`, `isMatchDecided`, `isMatchFinal`, `UNDECIDED_MATCH_STATUSES`, `NO_LOCK_WAIT_MATCH_STATUSES`, `gamePickVoidReasonOf`; `ResultRefusalCode`, why a final cannot change its match |
| The order a match's or a Game's sides are named in, and whether it is at a neutral site | `match-games.ts` | `matchScheduleNaming`, `gameScheduleNaming` |
| A called-off round (counts for nobody): a field round's FIELD Match, any round by its Matches | `match-status.ts` | `isRoundCalledOff`, `isRoundOfMatchesCalledOff` (#3679) |
| A Game that is overdue | `game-overdue.ts` | `gameOverdueExpectedEnd` |
| A start that is missing or late (slot with no start, Game with no kickoff, slot started with no games) | `start-watch.ts` | `slotStartDueAt`, `isNextGameToPlay`, `slotGamesNotPlacedHolds` |
| Where a start on Upcoming starts stands, and what a root admin can do about it | `start-watch.ts` | `startWatchStateOf`, `slotStartWatchActionsOf`, `gameStartWatchActionsOf`, `startWatchWindowOf` |
| A participant's current round | `latest-participant-round.ts` | `latestParticipantRound` |
| An event's opening round (lowest round among its games) | `opening-round.ts` | `openingRoundNumber` |
| The round a set of games is on (lowest with a game still to be decided, #4389) | `opening-round.ts` | `currentRoundNumber` |
| Each round's progress | `round-progress.ts` | `roundProgressOf` |
| The order a field is tiered or priced in | `field-ordering.ts` | `orderField` |
| The fewest teams a team playoff's tier holds | `playoff-tiers.ts` | `findThinPlayoffTier`: a layout over a postseason's full field, from its definition seats |
| Tier profiles and placing a field in tiers | `tier-profiles.ts` | `placeByLayout` (the one choice of `placeInTiers` or `placeInRanges`), for team and player sets alike |
| Which contest types read tiers and which slot's tier set | `tier-sets.ts` | `eventSlotSets` (which of an event's slots hold a set, asked by `EventSetSlotReader`, `events/event-set-slot-reader.ts`), `contestTierSetSlot`, `isTierSetEditable`, `setReadingContestTypes` (the types that pick from a set of either kind, by their definitions' `tierSetKind`) |
| Which slots hold a player tier set and when each falls due | `tier-sets.ts` | `choosePlayerSetSlots`, `duePlayerSetSlots` |
| Which set a contest picks from (FIELD or PLAYER) and the slot of it a contest reads | `tier-sets.ts` | `ContestTypeDefinition.tierSetKind`, `contestSetChoice`, `contestPlayerSetSlot`, `setSalaryCap` (whether that set is priced, and its cap) |
| Whether a sport league offers the Clutch Card, and which templates a league offers | `clutch-card.ts` | `offersClutchCard`, `playerPickLeagueIds`, `offeredTemplates` |
| A field's budget prices for a number of picks, in bands (#4428) | `budget-pricing.ts` | `priceFieldInBands`, `priceBandSizes` |
| The numbers of picks a budget contest may ask for, so the ones a field is priced for (#4428) | `contest-rules.ts` | `budgetRosterSizes`; `pricedRosterSizeOf` (the prices a contest reads, null for one that reads none) |
| What a pricing profile is: its budget, its order of the field and the two values of its price bands (#4427, #4428) | `budget-pricing.ts` (the type); the list is `static-data/pricing-profile-definition.ts`, read only through `PricingProfileDefinitionReader` (`packages/shared/db/definition-ports.ts`) | `PricingProfileDefinition`. A sport league carries the code (`SportLeague.pricingProfile`) and the one service that prices a field asks the reader |
| A tiered contest's roster size | `tiered-roster.ts` | `getTieredRosterSize` |
| Whether tiered rules fit their tiers (picks per tier, counted scores), and the picks per tier the tiers allow | `tiered-roster.ts` | `tieredRulesProblem`, `tieredRosterChoices` |
| A contest's tier count and roster size for its rules sentence | `tiered-roster.ts` | `contestTierCounts` |
| Which contest types pick players | `contest-type-definition.ts` | `ContestTypeDefinition.picksPlayers`; as a list for a query, `playerPickContestTypes` (`player-picks.ts`) over the reader's `allDefinitions()` |
| Whether a contest shows its results, can be opened or deleted, and the year whose finished contests list it (#4386) | `contest-status.ts` | `areContestResultsShown`, `CONTEST_RESULTS_SHOWN_IN`, `canOpenContest`, `canDeleteContest`, `contestHistoryYear`; how long a final contest is listed as recent and how many past ones a page shows: `RECENTLY_FINAL_DAYS`, `LATEST_PAST_CONTESTS` |
| Whether a contest's members choose their picks (a random draw deals them) | `contest-type-definition.ts` | `ContestTypeDefinition.membersPick` |
| What makes a team entered in a contest: submitting, holding a box, or joining | `contest-type-definition.ts` | `ContestTypeDefinition.enteredBy` |
| Whether an entry was submitted for at least one of its slots | `member-picks.ts` | `hasSubmittedSlot` |
| Whether an entry has entered its contest, so shows to other teams | `member-picks.ts` | `hasEntered` |
| What a contest's entries pick by: tier, which reads `picksPerTier`, or price, which needs their set priced | `contest-type-definition.ts` | `ContestTypeDefinition.picksBy`; of a contest's rules, `isPicksByTierRules` (`contest-rules.ts`) |
| The tier or price each pick shows on a lineup, which is not what it is picked by: a Clutch Card shows none | `contest-type-definition.ts` | `ContestTypeDefinition.lineupValueShown` |
| Whether a contest setup's picks can be previewed on its event, and why not (#4378) | `pick-preview.ts` | `pickPreviewRefusal`, `previewsFromTeamSet` |
| A player's rating | `player-rating.ts` | `playerRating` |
| The Seasons a rating window reaches (current and previous) | `player-rating.ts` | `ratingWindowSeasonIds` |
| Contest rules per contest type, and their limits | `contest-rules.ts` | `ContestRules`, `contestRulesLimits` (every type's `ContestTypeDefinition.rulesLimits` together, and the league's poll size), `survivorLivesOf`, `storedContestRules` (a survivor's defaults, written once on store) |
| Why a team cannot start another entry in a contest now (closed, no team, the team's entries used, the contest full) | `contest-rules.ts` | `contestEntryRefusal`, `ContestEntryFacts`; the entry create refuses by it, and the contest read answers it. All of it but whether the contest is full: `teamEntryRefusal`, `TeamEntryFacts`, which my entries rows answer |
| Contest rules in words (app and email alike) | `packages/contract/contest-rules-text.ts` | `formatContestRules`; it words resolved values and holds no default or derivation |
| Contest scoring settings, score order and ranking | `contest-scoring.ts` | `knockoutRoundPoints`, `isParticipantScoring`, `contestScoringBounds`, `compareScores`, `rankSortedScores` |
| What a contest type is: its format, its board, how an entry in it is made and entered, what it picks from, what it may cover and its rules' limits (#4419) | `contest-type-definition.ts` (the type); the eight definitions are the list in `static-data/contest-type-definition.ts`, read only through `ContestTypeDefinitionReader` (`packages/shared/db/definition-ports.ts`) | `ContestTypeDefinition`. A contest or a template carries its own as `typeDefinition`, so code holding one reads `contest.typeDefinition.contestFormat`, `.board`, `.entryMethod`; code holding only a contest type asks the reader in its service (`definitionOf`, `allDefinitions`). Never a list or a branch keyed by contest type. See `static-data/README.md` |
| What a scoring family is: whether its feed states places, and whether it stores golf round scores or race results (#4420) | `scoring-family-definition.ts` (the type); the definitions are the list in `static-data/scoring-family-definition.ts`, read only through `ScoringFamilyDefinitionReader` | `ScoringFamilyDefinition`. An event holds its family's code, and a service asks the reader (`definitionOf(event.scoringFamily)`). When a family's slot is complete is behaviour: `isSlotPlayComplete` in `slot-status.ts` |
| What a sync write's disposition is: whether its change row is a row the sync could not use, which a run's end and its error count are worked out from (#4494) | `sync-write-disposition-definition.ts` (the type); the definitions are the list in `static-data/sync-write-disposition-definition.ts`, read only through `SyncWriteDispositionDefinitionReader` | `SyncWriteDispositionDefinition` (`isFailedRow`), which `ProviderSyncRunLedger` reads |
| What a sync finding kind is: the actions it offers, the rows of ours it names, the setup check it is, and the groups of kinds it is one of (#4423) | `provider-sync-finding-kind-definition.ts` (the type); the definitions are the list in `static-data/provider-sync-finding-kind-definition.ts`, read only through `ProviderSyncFindingKindDefinitionReader` | `ProviderSyncFindingKindDefinition`. A finding carries its own as `kindDefinition`; a service holding a raise, or needing the kinds of a group, asks the reader. The kinds a Re-settle corrects are the ones that offer it (`isResettleFindingKind`) |
| What an action on a sync finding is: what it changes, whether a row's overrides take it together, and the status it sets (#4423) | `provider-sync-finding-action-definition.ts` (the type); the definitions are the list in `static-data/provider-sync-finding-action-definition.ts`, read only through `ProviderSyncFindingActionDefinitionReader` | `ProviderSyncFindingActionDefinition`. A kind points at its actions by code; which one a finding offers now is `AdminOverrideOffers` |
| What an error code is: what it means, what kind of answer it is and whether the same request can succeed if sent again (#4434) | `api-error-definition.ts` (the type, and `CodedError`, the one error a service or domain function throws to refuse with a code); the definitions are the list in `static-data/api-error-definition.ts`, read only through `ApiErrorDefinitionReader` (`packages/shared/db/definition-ports.ts`) | `ApiErrorDefinition`, one per `ApiErrorCode`. The API's error handler answers every error from its code's definition, and is the one place a kind becomes an HTTP status (`HTTP_STATUS_BY_KIND`, `packages/core-api/src/core/error-handler.ts`); the syncs read `retryable`. Nothing else keys a list by an error code |
| Which contest formats fit a league and an event, and whether a type is a roster or a prediction type | `contest-validity.ts` | `isContestFormatValidForEvent`; `isRosterContestType`, `isPredictionContestType`, which take the definition and narrow its code |
| A template's coverage and the slots a contest covers | `template-coverage.ts` | `resolveCoveredSeasonSlots`, `seasonSlotsRoundCoverage` (the rounds of those Season slots), `coveredSlotDefinitionsFrom` (from a template and a start, with no Season slots), `templateCoverageProblem` |
| The one play order of a Season's slots (phase, competition, slot, id) | `play-order.ts` | `compareInPlayOrder` |
| Where a contest starts: its first covered slot by `playOrder`, and through it the event it starts on | `contest-events.ts` | `startingSlotOf` |
| Whether a contest ranks its entries in more than one part, each with a result of its own | `contest-events.ts` | `hasSeveralResults` |
| A contest's events and an entry's status per slot | `contest-events.ts` | `contestEntrySlotStatus`, `entryStatusOnCoveredSlot` |
| The entry slot a covered slot is picked on: its own for a week of pick'em or survivor, the contest's one otherwise (18.A0) | `contest-events.ts` | `entrySlotOfCoveredSlot`, `entryOnlySlotOf`, `entrySlotScope` |
| Whether a contest is played on one game its commissioner chooses, so it closes, goes live and settles by that game (#4378) | `contest-type-definition.ts` | `ContestTypeDefinition.playedOnOneGame` |
| Whether a contest ranks its entries, so it writes finishes, can count in a championship and can be a trophy's run | `contest-type-definition.ts` | `ContestTypeDefinition.ranksEntries`; as a list for a query, `rankingContestTypes` (`championship.ts`) over the reader's `allDefinitions()` |
| Whether a pick on a postponed or moved game is voided | `contest-type-definition.ts` | `ContestTypeDefinition.voidsPicksOfUnplayedGames` |
| When a contest type's picks close and are revealed: with the event, or each with its game | `contest-type-definition.ts` | `ContestTypeDefinition.pickWindow` |
| Whether an entry's earlier weeks bear on its picks of this one | `contest-type-definition.ts` | `ContestTypeDefinition.readsEarlierWeeks` |
| Which tiebreaker a contest's ranking reads, and which its scoring family's events supply | `ContestTypeDefinition.tiebreakerKind`, `ScoringFamilyDefinition.tiebreakerKind` | `tiebreakerKindIsRead` (`contest-scoring.ts`), true when both are the kind asked |
| The current covered slot | `current-covered-slot.ts` | `currentCoveredSlot` |
| Contests on one event (root admin) | `sport-event-contests.ts` | |
| What a league already runs on a contest's slots: the same contest type on exactly the same Season slots, a squares contest on the same Game (#3460), split by preset; a second of the same preset is refused, of another preset confirmed first (#3468) | `contest-already-running.ts` | `contestsRunningOnSlots`, `unconfirmedOtherPresets` |
| Squares grid, scoring moments, winners and score lines | `squares.ts` | `squaresScoringMoments`, `squaresWinners`, `squaresScoreLines` |
| Whether a squares entry has room for another box (#4295), which the claim refuses by and the board's `claimRefusal` answers from | `squares.ts` | `hasRoomForSquare` |
| Whether an entry missed a slot, and whether it went out before one (#4381) | `missed-slot.ts` | `isSlotMissed`, `hasMissedCoveredSlot`, `isOutBeforeSlot` |
| When one covered slot closes, a cancelled one never | `missed-slot.ts` | `coveredSlotLock` |
| How a settled pick's team came out of its game: won, lost or tied | `settled-results.ts` | `settledSideOutcome` |
| What settlement saves of a pick and an entry: a game pick's settled result, a survivor week's settled outcome and what decided it (#3969), a roster pick counted or dropped at its scored value (#3970) | `settled-results.ts` | `SettledPick`, `settledPickResultOf`, `SurvivorWeekCause`, `SettledRosterPick`, `RosterPickResult`; the settle step (`ContestSettlementService`) is their one writer |
| Cup and championship points: a finish's points on a points profile, a profile's preview, where a league's points come from, and whether custom points fall place by place | `cup-points.ts` | `pointsOf`, `pointsProfilePreview`, `pointsChoiceOf`, `isSamePointsChoice`, `areCustomPointsInOrder`, `rankCupTallies`; an open year's profiles in force are `OpenChampionshipReader.readScoring`'s (#2035) |
| Whether a year has anything for the All years summary to show: a champion or a shown cup | `championship.ts` | `hasYearToShow` (#4392) |
| Whether a contest counts in a cup: its setup counts in cups, the cup's definition lists its contest type and covers every slot it covers; whether a cup was crowned in the last week; which contest it counts next; how long its contests have to go final before it is flagged; and which cup a sport league's name alone opens | `cup-counting.ts` | `contestCountsInCup`, `isCupRecentlyCrowned`, `CUP_CROWNING_GRACE_MS` (#2036), `nextContestToCount`, `sportLeagueDefaultCupIds` (#4392); the cups a contest counts in are `CupService.cupsCountingContest`; whether a squad is placed in one: `isPlacedInCup` |
| A year or a cup that is over: its places, points, champions and names as its close or crowning saved them | `packages/shared/db/closed-history-ports.ts` | `ClosedYearReader`, `CrownedCupReader` (#3971); never recomputed from finishes, contests or profiles. Made into pages only by the readers built on them alone (#4016): `ClosedChampionshipReader`, `ClosedHistoryReader` and `CrownedCupHistory` |
| A year or a cup still running: its places, points and contests as they stand | `packages/core-api/src/modules/championship/open-championship-reader.ts`, `packages/core-api/src/modules/history/open-history-reader.ts`, `packages/core-api/src/modules/cups/open-cup-reader.ts` | `OpenChampionshipReader`, `OpenHistoryReader`, `OpenCupReader` (#4016); never asked for a closed year or a crowned cup. `ChampionshipService`, `HistoryService` and `CupService` put a page together from the two |
| A league's final contests with what keys and names their trophy: Season, covered slot definitions, event name and finishes | `packages/core-api/src/modules/championship/trophy-contests.ts` | `TrophyContests` (#3998): joins, by id, `FinalContestReader`, `ChampionshipSeasonReader`, `ChampionshipEventReader` and `ContestFinishRepository`. The open years' trophies and record book and the year's close read this one join; a closed year reads what its close saved |
| A league's contests as its cups count them: the slot definitions each covers and when it first starts | `packages/core-api/src/modules/cups/cup-contests.ts` | `CupContests` (#3998): joins `CupContestReader` to the slot definitions and event starts; which of them are cup contests is its `findIdsCountedInCups`, by `contestCountsInCup` |
| What an event's bracket is built from: its rounds, the seats of the Season slots they are played in, seed groups, play-in links and where its field comes from | `packages/core-api/src/modules/events/event-bracket-seats-reader.ts` | `EventBracketSeatsReader` (#3994): joins the events owner's `SlotPlayReader.findRounds` to the sport catalog's `BracketSeatRepository`; whether the seats give the event its field is `BracketSeatRepository.isEventSeatsFed` |
| A Season slot's seats as a root admin sets them, and which two teams hold each known match of a slot | `packages/core-api/src/modules/events/season-slot-seats-reader.ts` | `SeasonSlotSeatsReader` (#3994): joins the seats and Season teams to the event on the slot, the teams' names and feed ids, and what the league's provider sends |
| What an event has played in a Season slot: its Matches' statuses, the feed's final call, its finals' sides | `packages/shared/db/slot-play-ports.ts` | `SlotPlayReader` (#3994), the events owner's; where the slot stands is the sport catalog's `SlotStatusRepository` |
| Which provider a sport league's syncs read, by kind, and what paces them | `packages/core-api/src/modules/sport-catalog/sport-league-sync-reader.ts` | `SportLeagueSyncReader` (#3994): joins the league's mappings (`SportLeagueRepository`) to the provider data owner's leagues (`ProviderSettingsRepository`) |
| A Season's slots as the events sync places games in them | `packages/core-api/src/modules/events/sync-slots-reader.ts` | `SyncSlotsReader` (#3994): joins the slots to the event on each, how the mapping places them, their teams' feed ids and the templates that list them; the slots a timed start or a weekly poll is asked for are named reads of their own |
| The Season slots a new contest can cover, or that start soon, with the event on each | `packages/core-api/src/modules/events/season-slot-events-reader.ts` | `SeasonSlotEventsReader` (#3994): joins the slots to `SlotPlayReader.findEventIdsOnSlots` |
| What an event's Season slot and Game lock times are worked out from | `packages/core-api/src/modules/events/event-locks-reader.ts` | `EventLocksReader` (#3994): joins the event's Games to its slots' starts and locks and to the lock profile its league names; `LockRuleReader` (`packages/core-api/src/modules/sport-catalog/lock-rule-reader.ts`) answers the rule for a Game not stored yet |
| Whether a root admin may enter a Season slot's start, and which feed dates it | `packages/core-api/src/modules/events/slot-start-targets-reader.ts` | `SlotStartTargetsReader` (#3994): joins the slot to the event on it, and for a test slot to whether a sync feeds that event |
| Which sessions of a race weekend a league plays as Rounds | `packages/core-api/src/modules/sport-catalog/played-sessions-reader.ts` | `PlayedSessionsReader` (#3994): joins the mapping's session types to whether its provider names our keys |
| How every sport league is doing: its syncs, held drafts, open findings, event count and next start | `packages/core-api/src/modules/sport-catalog/sport-league-overview-reader.ts` | `SportLeagueOverviewReader` (#3994): joins the sport catalog's, the events', the provider data's and the contests' owners |
| One sport league's admin pages (its syncs, events, structure, Seasons, participants, positions, conferences) and an event's own page | `packages/core-api/src/modules/sport-catalog/sport-league-page-reader.ts` | `SportLeaguePageReader` (#3994): joins the sport catalog's `SportLeagueStructureReader`, the events' `SportLeagueEventReader` and the participants', the provider data's, the profiles', the contests' and the event pages' owners |
| Which slots contests can start on soon but are not ready, with their events, Games and open start findings | `packages/core-api/src/modules/ingestion/upcoming-starts-reader.ts` | `UpcomingStartsReader` (#3994): joins the sport catalog's, the events', the contests' and the provider data's owners |
| What each synced league owes at a time: Games in play, overdue or past kickoff, slots to settle or date, box scores to load | `packages/core-api/src/modules/ingestion/sync-due-work-reader.ts` | `SyncDueWorkReader` (#3994): joins the sport catalog's `SyncDueCatalogReader` and the events' `SyncDueEventReader` to the contests' and the provider data's owners |
| What moves when a league changes provider, and the ids written for the new one | `packages/core-api/src/modules/ingestion/remap/provider-remap-rows.ts` | `ProviderRemapRows` (#3994): joins `RemapCatalogRepository`, `RemapEventRepository` and `RemapParticipantReader`, one per owner of the rows |
| What a sport league's players are rated by: its Games newest first, who played on which side, their scores and the weeks still waited for | `packages/core-api/src/modules/player-ratings/rating-facts-reader.ts` | `RatingFactsReader` (#3994): joins the sport catalog's slots, teams and positions, the events' Games, the player scores and the stored ratings (`PlayerRatingRepository`) |
| The stored ratings a field is ordered by | `packages/core-api/src/modules/events/field-ratings-reader.ts` | `FieldRatingsReader` (#3994): the event's Season, then `PlayerRatingRepository.findRatingsOfParticipants` |
| Whether a league's profiles, syncs and provider let it offer the Clutch Card, and the unfinished contests a change would strand | `packages/core-api/src/modules/sport-catalog/clutch-card-offering-reader.ts` | `ClutchCardOfferingReader` (#3994): joins `ClutchCardLeagueRepository`, `ProviderSettingsRepository` and `PlayerPickContestReader`; the rule is `offersClutchCard` |
| Where a team stands in a knockout event: in, out, champion or withdrawn (#4287) | `scoring-families/head-to-head/score-team.ts` | The knockout record's `standing` (`KnockoutStanding`), worked out when read from the field row's status, its stored standing, its games and its Season seat; the opened entry's `knockout.standing`, and `picksOutsideField[].standing` for a Season team with no row in the event's field (`knockoutStandingWithNoFieldRow`) |
| An entry's game picks (pick'em, survivor, bracket) with the event and week of each pick's game and the team it names, and the one save of them | `GamePicks` (`contest-entry-picks/game-picks.ts`) | Joins `ContestEntryRoundMatchPredictionRepository` with `PickedPlayReader`: `findByEntriesAndEvents`, `findInSeasonSlots`; `save` locks and reads, decides and writes (#3995) |
| An entry's roster picks with who each is, a Season-team pick read as its team's field row in an event | `RosterPicks` (`contest-entry-picks/roster-picks.ts`) | Joins `ContestEntryPickRepository` with `PickedPlayReader`, the Season's teams and the participants' names: `findByEntriesAndEvents`, `findByEntriesInEvent`, `findInRoom`, `findByEntriesWithParticipant`, `findOfEntryInEvent` (#3995) |
| A contest's entries with the name of the team that made each | `EntriesWithSquads` (`contest-entries/entries-with-squads.ts`) | Joins `ContestEntryRepository` with `SquadRepository.findNames`; one named read per board, list, page and email (#3995). Settlement, which names no team, reads the repository |
| Which championship years a league's contests hold open | `packages/shared/db/final-contest-ports.ts` | `ContestYearReader` (#3998): the calendar, the current year, the hourly year check and the year's close all ask it |
| Whether a place is shared (`tied`), on a ranked tally or on any board's rows | `cup-points.ts` | `markSharedPlaces`, over every placed row (`rankTallies` marks through it); screens and emails read `tied`, never a "T" in the display position (#2022) |
| A row's podium place on any board, who leads or won, a sole leader's margin, and the trophy a final place takes | `podium.ts`, `cup-points.ts` | `podiumPlaceFor` on a finishing place; `contestPodiumPlace` for an entry on a contest's final board (#4386); for cups and championship years `tallyPodiumPlace` (none at 0 points), `withPodium` over a whole ranking, `pointsBehindFirst` and `trophyForPlace`; screens read `podiumPlace` and `leadMargin` off the row (#4392) |
| The league championship tally, and which records are the Hall of Lame's | `championship.ts` | `tallyChampionship`, `isHallOfLameRecord`; a squad's saved tally becomes the same row through `championshipTallyOf`; whether a squad is placed at all: `isPlacedInChampionship` (`LAST_PLACE_MIN_SQUADS`) |
| What makes two contests the same recurring contest, and so one perpetual trophy | `perpetual-trophy-key.ts` | `trophyKeyOf`: the setup, and for a one-slot contest its covered slot definitions. Called for an open year and once by the year close, which stores the ids; a closed year reads the stored ids and never calls it (#3971) |
| How a final contest counted in its championship year | `championship.ts` | `contestResultCountOf` (#3971) |
| Medals (1sts, 2nds, 3rds, top tens) over any finishes | `championship.ts` | `medalsOf`; the tally, the squad page and the year review all read it (#2022) |
| A league's championship years | `championship-calendar.ts` | `championshipCalendar`, and `currentChampionshipYear` for the one it is in now; never the clock |
| When a championship year settles | `championship-year-settle.ts` | `championshipYearSettlesAt`; latest real slot end + its provider league's `statCorrectionHours`, never stored; what checking one found: `YearCheckOutcome` |
| Why one league cannot set up an event page's offer: it runs it already, or its plan has no room (#4566) | `league-offer-refusal.ts` | `leagueOfferRefusal`, the two reasons of the league's own that `createContest` refuses by |
| League plan limits | `league-plans.ts` | `findFallingPlanLimit`; `PLAN_CAP_LIMIT_MAX`, `EXPANSION_ENTRIES_MAX`, `EXPANSION_PRICE_CENTS_MAX`, `EXPANSION_BANDS_MAX`, `SUBSCRIPTION_CENTS_MAX` |
| The longest a root admin may extend a gifted plan | `league-plans.ts` | `GIFT_EXTENSION_MONTHS_MAX` |
| What a league plan adds to the plan below it (#4510) | `league-plans.ts` | `whatPlanAdds`, read through `PlanEntitlementsService.comparedPlans` |
| The plan that unlocks a feature a league's plan leaves out, and the one that brings a favorite-sport email (#4510) | `PlanEntitlementsService` (`plans/plan-entitlements-service.ts`) | `lockedFeatures` (one feature: `planUnlocking`), `favoriteSportEmailsUnlockedBy` |
| What a plan feature, a league plan and a kind of payment line is: the feature's group and the league switch that takes it away, whether a plan is offered, what kind of price it has (#4510), the signup gift, who paid a line (#4421) | `plan-feature-definition.ts`, `league-plan-definition.ts`, `league-payment-kind-definition.ts` (lists in `static-data/`) | `PlanFeatureDefinitionReader`, `LeaguePlanDefinitionReader`, `LeaguePaymentKindDefinitionReader`; for a league, `PlanEntitlementsService` |
| What a kind of competition slot is: chained by a bracket, played by losers (#4424), playing knockout rounds or before them, taking a weekly poll, a whole event (#4515) | `slot-kind-definition.ts` (list in `static-data/`) | `SlotKindDefinitionReader`; a slot's seats, a round's or match's slot and an event's slot definitions carry `kindDefinition` |
| What a system email is: its category, plan feature, settings switch, how long it may wait and be kept, whom it is about, and the facts one email has of its own (`comingUpDays`, `linkMinutes`, `leadersShown`) (#4441) | `email-template-definition.ts` (a union on `code`; list in `static-data/`) | `EmailTemplateDefinitionReader`; asked by code, it answers that email's own type. How an email is drawn is `EMAIL_RENDERERS` in the email module |
| Providers, their adapters and synced events | `providers.ts` | `isProviderSyncedEvent`, `eventSyncKindsOf`, `eventTakesScores` (the one rule for whether a feed's scores are written: publisher, `recordResults`, Sync now); `SCORED_STATES`, the provider game states that carry a score; `PARTICIPANT_SYNC_KINDS`, the syncs that write a participant |
| Which provider a sport league's sync of each kind reads (#3288): no row for a kind means that kind is not synced | `sport-catalog-types.ts` | `syncProviderOf(league, kind)`, the only way a reader asks (inside a sync, its job's own kind; outside, the kind that writes the fact); `syncMappingsOf` only for "which providers serve the league at all" (rate limits, webhook secrets, provider counts); which kinds a provider league can serve: `syncKindsOffered`; an event's feed id for a kind: `eventFeedRef(event, kind)` |
| Provider settings ranges | `provider-settings.ts` | `SEASON_LEAD_DAYS_MAX`, `NEXT_SEASON_LEAD_DAYS_MAX` |
| Sync findings and the actions one offers | `provider-sync-findings.ts` | `providerSyncFindingActions`; `PROVIDER_RATE_LIMITED_WARNING_AFTER_MS`, how long a provider limits us before root admins are warned |
| What a provider re-map found of each standing kickoff override, read back from its job's answer (#3288) | `provider-remap.ts` | `RemapKickoffAgreement`; `RemapProviderJobKickoffsSchema`, the typed codec the switch preview reads the REMAP_PROVIDER answer through (`ProviderRemapRows.findLatestRemap`) |
| What the sync tick queues | `sync-due-work.ts` | `isSyncDue`, `scoresDueSince` |
| How a job or a sync run ends when some of its items failed: completed, completed with item errors, or failed (#4476) | `background-job-items.ts`: `endOfItems`, the one rule, called by the job runner and by `ProviderSyncRunLedger`; `keptItemErrors`, the one codec of the failed items (its read is added beside it by the first screen that shows them) | `BackgroundJobItemsAnswer`, `BackgroundJobItemError`, `ItemsEnd`. A handler answers its items and never throws for one; the status owner decides the end. Never an end worked out from a count. |
| Who runs a failed job again (#4476) | `background-jobs.ts`: `whoRerunsFailedJob`, from the type's `rerunBy` and the job's `startedAs` (why it was queued, stated by the job queue door that built its request, #4529) | `BackgroundJobRerunBy`. The runner calls it in the one place it marks a failure. |
| One subject of a job with items: its status moves, the step its job is at, and how the job ends from its items (#4552) | `job-items.ts`: `JOB_ITEM_STATUS_MOVES` and `JOB_ITEM_INITIAL_STATUS`, written only in the job item repository adapter; `initialBackgroundJobStep`, from the type's definition; `jobEndOfItems`, the one rule for a job's end, called by the job runner at the job's close from one grouped count; `RETRY_FAILED_ITEM`, and `jobRetryConsequence`, what a root admin's retry runs, offered and answered by the one function (#4495); `JOB_ITEM_NOT_DONE_STATUSES`, the items with work left | `JobItem`, `JobItemRequest`, `JobItemSubject`, `BackgroundJobStepMove` (the step's moves, held as a type), `JobEndOfItems`. An item never writes a job row, and no reader works out a job's end from its items: it reads the job's status. |
| What a background job type is: its Activity kind, whether its tries are provider sync runs, what its failure for good means (#4422), what its items are, who runs a failed job again, that a second run is safe and whether a try commits more than once (#4476) | `background-job-type-definition.ts` (the type); the definitions are the list in `static-data/background-job-type-definition.ts`, read only through `BackgroundJobTypeDefinitionReader` (`packages/shared/db/definition-ports.ts`) | `BackgroundJobTypeDefinition`; `BackgroundJobTypeNeedingAdmin`, a fact read at compile time. A job holds its type's code, so the service, runner or adapter that holds one asks the reader. Never a list or a branch keyed by job type. The sets read off it: `backgroundJobTypesNeedingAdmin`, `backgroundJobTypesReplacedByNextRun`, `providerSyncJobTypes` (a job names no provider, #3383) and `activityAttention`, in `background-jobs.ts`, which take the definitions |
| What a job schedule is: the job types the sync tick, a timed sweep or the final box score wait queues on its runs (#4529) | `job-schedule-definition.ts` (the type); the definitions are the list in `static-data/job-schedule-definition.ts`, read only through `JobScheduleDefinitionReader` (`packages/shared/db/definition-ports.ts`) | `JobScheduleDefinition`; `JobScheduleQueueing`, the schedules a job type may name in its `schedules`, read at compile time. The job queue asks the reader when it makes a schedule's door. Never a list of job types per sweep anywhere else. |
| The triggers that name a person, and a job's status moves and the status it is created in | `background-jobs.ts` | `PersonJobTrigger`; `BACKGROUND_JOB_STATUS_MOVES`, `BACKGROUND_JOB_INITIAL_STATUS`, `BackgroundJobStatusMove`, `REQUEUE_FAILED_JOB` and `RETRY_FAILED_ITEMS_OF_JOB` (a root admin's retry of the whole job, or of its failed items, #4495; `canRetryBackgroundJob` says whether one is taken); `JOB_ENDS_WITH_WORK_UNDONE`, the two ends a root admin acts on, and `failedJobFindingSeverity`, each one's severity on Findings; written only in the background job repository adapter; `ACTIVITY_DEFAULT_WINDOW_HOURS`, the Activity page's window when none is asked |
| Email delivery outcomes, an email message's status moves, whether an email has a problem its sender should act on, whether a member can turn a category off, and how serious a failed email is on Findings | `email-delivery.ts` | `FAILED_EMAIL_FINDING_SEVERITY` (#4595); `EMAIL_MESSAGE_STATUS_MOVES`, `EmailMessageStatusMove` (written only in the email message repository adapter); `emailHasProblem` (an invitation answers it as `hasEmailProblem`, #4391); `isOptionalEmailCategory`; the email settings' limits: `EMAIL_ALLOWED_RECIPIENTS_MAX`, `ENTRY_REMINDER_HOURS_MAX`, `ENTRY_REMINDERS_MAX`, `MANUAL_ENTRY_REMINDER_WAIT_HOURS_MAX`, `STANDINGS_BUFFER_MINUTES_MAX`, `RESCHEDULE_NOTICE_GAP_HOURS_MAX`; `SENT_WINDOW_DAYS`, the Notifications page's sent-count window; `RESERVED_EMAIL_TOP_LEVEL_DOMAINS`, `RESERVED_EMAIL_DOMAINS`, which get no email from a transport that delivers to the internet |
| Email and event page image paths | `packages/contract/image-paths.ts` | `sportHeaderImagePath` |
| A provider sync run's status moves, and a sync finding's (any to any: a root admin's choice, #3022) | `sync-status-moves.ts` | `PROVIDER_SYNC_RUN_STATUS_MOVES`, `SYNC_RUN_CREATED_IN`, `ProviderSyncRunStatusMove`, `SYNC_RUN_START`, `SYNC_RUN_PROGRESS`, `SYNC_RUN_COMPLETE`, `SYNC_RUN_FAIL`, `SYNC_RUN_DEFER`; `PROVIDER_SYNC_FINDING_STATUS_MOVES`; each written only in its repository adapter |
| What a system email is about, and who it is to, as the outbox keys it (#2418) | `email-subject.ts` | `EmailSubject` passed to `EmailService.send` as `about`; `emailRecipientKey`, never a caller's own recipient string; `NO_EMAIL_SUBJECT` only for an email never refused as a repeat |
| Event pages: the row, its offers and next slot; which offer heads a page; why an offer cannot be set up now and the state its badge shows (#4566) | `event-pages.ts` | `primaryOfferOf`, `eventPageOfferRefusal`, `eventPageOfferStateOf`; how many pages a visitor of every sport is shown as coming up, `NEXT_EVENT_PAGES`; the path is `buildEventPagePath` in `packages/contract/event-page-address.ts`, from the three stored segments |
| Display time zones | `time-zones.ts` | `DEFAULT_DISPLAY_TIME_ZONE`; the most characters a saved time zone and locale have: `TIME_ZONE_MAX_LENGTH`, `LOCALE_MAX_LENGTH` |
| A time zone's wall clock (date, time, offset) at an instant | `calendar-weeks.ts` | `wallClock`, `wallClockDate`, `calendarDayIn`; the API's overnight-email day and digest Monday read them (#2638). The web's date-and-time box keeps its own: the web imports only the contract (`rules/architecture-rules.md` §5 *The contract package*) |
| A contest the league has running (Open or Live), or not yet final | `contest-status.ts` | `ACTIVE_LEAGUE_CONTEST_STATUSES`, `UNFINISHED_CONTEST_STATUSES`; slot and event sets `NOT_OVER_SEASON_SLOT_STATUSES` (`slot-status.ts`); a decided Match `DECIDED_MATCH_STATUSES` (`match-status.ts`) |
| The product's name | `packages/contract/brand.ts` | `PRODUCT_NAME` |
| Root admin page shapes (Customers, Sports, League page) | `customers.ts`, `sport-league-overview.ts`, `sport-league-page.ts` | |
| A person's name (first and last, else username, else email) | `person-name.ts` | `formatPersonName`; the API sends it as `name`, and the web app never formats one |
| Where a league or team-owner invitation stands (pending, accepted, expired, revoked), how long one lasts, and why one cannot be accepted | `invitation-state.ts` | `invitationStateOf`, `INVITE_EXPIRY_DAYS`, `INVITE_LINK_EXPIRY_DAYS_MAX`, `InvitationRefusal`; expiry is never stored, and the web app shows the API's answer; `acceptRefusalOf`, `inviteEmailRefusal` and the address as compared, `normalizeInviteEmail`; addresses in one send: `INVITE_EMAILS_PER_SEND_MAX`; invitation emails one league may send in a US Eastern day: `INVITATION_EMAILS_PER_LEAGUE_DAY_MAX`, `invitationEmailsLeft`, `invitationSendRefusalOf` |

## Stored facts and their one writer (core-api)

A fact the database stores is written by one service; every other caller goes through it
(`rules/architecture-rules.md` §4 *Service Topology*). Paths are under
`packages/core-api/src/modules/`.

| Fact | Writer |
|---|---|
| `SportEvent.status` | `EventLifecycleService` (`events/event-lifecycle-service.ts`) |
| `Contest.status` | `ContestLifecycle` (`contests/contest-lifecycle.ts`) |
| Lock time (`locksAt`, `lockSource`) on a Season slot and a Game | `LockTimeService` (`events/lock-time-service.ts`) |
| Season slot status and dates | `SlotStatusService` (`events/slot-status-service.ts`) |
| Whether a Season's schedule is complete (`SportLeagueSeason.scheduleState`) | `SeasonScheduleStateService` (`sport-catalog/season-schedule-state-service.ts`) |
| A Season slot's start a root admin entered where no feed or Game states it (`SEASON_SLOT_START` fill) | `SeasonSlotStartService` (`events/season-slot-start-service.ts`); both feed writers decide against it by `fedSlotStarts` there; whether it can be entered, `slotStartEntryRefusalOf` (`start-watch.ts`) |
| A participant's name, nationality and status as a root admin corrects them (#3285) | `ParticipantFactEntries` (`participants/participant-fact-entries.ts`), behind `updateParticipant`; the feed's writes of them decide against its standing overrides through `participantFactsToWrite` and `ParticipantOverrides` (`participants/participant-fact-overrides.ts`) |
| Season competition and phase status, a competition's champion | `SeasonCompetitionStatusService` (`events/season-competition-status-service.ts`) |
| A slot's tiebreaker game | `SlotTiebreakerService` (`events/slot-tiebreaker-service.ts`); what it is decided on, joined over its owners, `SlotTiebreakerReader` (`events/slot-tiebreaker-reader.ts`) |
| Season bracket seats | `BracketSeatService` (`events/bracket-seat-service.ts`) |
| Who a contest on some Season slots covers: how many, and their names (#3453) | `OfferingParticipantsReader` (`contest-management/offering-participants-reader.ts`): `counted` for the number, `namesOf` for the names behind it. Never the event's field size, which a contest starting at a later round does not cover |
| An event's games as other code asks about them: the field rows seated in them, the teams out before a slot, how many games, which slots have their matchups known, which left their slot, the Games a squares contest can be played on, when a round's last result went in, matchups and schedules by event or slot, named Games' schedules, the match at one place, the provider's id of each Game, a named Game's lock, alone or with its kickoff, which slots still have a game to lock, who is seated in each slot's games, what a week offers a contest picked week by week, and the slot a moved match is played in (#3964, #4064, #4103, #4110) | `EventGamesReader` (`events/event-games-reader.ts`): `seatedFieldRows`, `knockedOutBefore`, `gameCounts`, `slotsWithMatchupsKnown`, `gamesOutOfSlot`, `squaresGameChoices`, `squaresGameSlot`, `nextSquaresLocks`, `roundCompletedAt`, `eventShapes`, `slotShapes`, `gameSchedules`, `slotSchedules`, `matchSchedules`, `scheduledGames`, `shapeAtPlace`, `gameProviderIds`, `providerIdsHeldElsewhere`, `gameLocks`, `gameTimes`, `slotsStillToLock`, `slotParticipants`, `weekGameCounts`, `movedToSlots`. Each reads no more than its question names (the asked rows, the named slots, the named Games, a count) and never a score; a score is asked of `GameResultsReader` (`events/game-results-reader.ts`) |
| When a contest's entries and picks close, and whether they are open (#2015, #3440) | `contests/entry-window.ts` (`cutoffTiming`, `contestPickWindows`, `slotPickWindow`); the lock of the Game a squares contest closes at is read by `readCutoffLocks` (`contests/cutoff-locks.ts`), by that Game's id, and by nothing else |
| Why a team takes no changes now (#4384) | `squadChangeRefusal` (`squad-status.ts`), which an edit of the team, a co-owner invitation and an owner's replacement refuse by and every read of a team answers as `changeRefusal`. Never worked out from the team's status elsewhere |
| Whether a viewer may still change an entry's picks on a slot, and why not (#4110) | `slotPicksRefusal` (`contests/entry-window.ts`), which the roster and game pick saves refuse by and every read answers from: the slot rows of an entry's page (`editRefusal`, `entrySlotRefusals`, `contests/entry-slot-edits.ts`), the game picks read (`canEdit`), the selection room (`acceptsPicks`), the slot each of the viewer's own entries is asked for on Home (`openPickSlot`, `openPickSlots`, `contests/open-pick-slots.ts`) and the contest read (`isPickingOver`). Whether a slot whose games lock one by one still takes a change, a ranked pick'em's by its slate, is `slotsTakingPicks` (`contests/slots-taking-picks.ts`). Never worked out from a lock or a status elsewhere |
| Which covered slots an entry's page has results for, for one viewer (#4153) | `entryResultSlots` (`contests/entry-slot-edits.ts`), by the reveal rule a lineup's and a bracket's leaderboard refuse by (`areEventPicksRevealed`); the page reads it as `resultSlotIds` and never works it out from a lock or a status |
| Which team a game pick means: its field row, or a play-in-fed seat picked as the seat (#3843) | `holderOf` (`scoring-families/head-to-head/pick-holder.ts`), the one reader of the pick's two columns; the team that came through a seat, `pickedTeamOf` (`scoring-families/head-to-head/bracket-picks.ts`) |
| A seated event's playoff seeds (read from its Season seats; a field row holds none) | `readSeatSeeds` (`packages/core-api/src/adapters/seat-seeds.ts`), which every field read and the League page's event facts call |
| A seats-fed competition's draft field (`SportLeagueCompetition.fieldSource` SEATS: its seated teams) | `SportEventParticipantService.followSeats` (`events/sport-event-participant-service.ts`), called by `BracketSeatService` on a seat write and before the field sync builds the bracket |
| When both of a match's teams were set (the later of its sides' `teamSetAt`), which a seats-fed competition's games must kick off after to link | `sidesSetAt` (`match-sides.ts`), read by the game score writer's link and by the advance that carries the time to the next match |
| Events, matches, Games and fields from the feed | the sync (`ingestion/core/sync-orchestrator.ts`, `ingestion/persistence/ingestion-persistence.ts`) |
| Head-to-head results and standings | `MatchResultService` (`scoring-families/head-to-head/match-result-service.ts`) |
| Golf results and standings | `StrokePlayResultService` (`scoring-families/stroke-play/stroke-play-result-service.ts`) |
| Race results | `RaceResultService` (`scoring-families/finish-position/race-result-service.ts`) |
| Box score lines | `GamePlayerStatWriter` (`ingestion/stats/game-player-stat-writer.ts`) |
| Player game scores | `GamePlayerScoreService` (`player-scores/game-player-score-service.ts`) |
| Player ratings | `PlayerRatingService` (`player-ratings/player-rating-service.ts`) |
| Player tier sets (a slot's PLAYER set: the players of the teams still in, by rating, laid out by the league's `playerPlatformTierProfileId`) | `PlayerTierSetService` (`events/player-tier-set-service.ts`), run by the BUILD_PLAYER_TIER_SETS job; written only through `PrismaPlayerTierSetRepository` |
| Tiers and prices of a field | `SportEventTierService` (`events/sport-event-tier-service.ts`) (called by the field sync through `SyncedFieldValuationService`, `events/synced-field-valuation.ts`) |
| Sync findings | `ProviderSyncFindingService` (`ingestion/findings/provider-sync-finding-service.ts`) |
| A league's provider mapping rows for its slot definitions, positions, conferences, divisions and seed groups (#3282) | `ProviderDefinitionMappingRepository` (`packages/shared/db/provider-definition-mapping-ports.ts`), the one reader and writer outside migrations, a slot's name patterns included (`findSlotNamePatterns`, `addSlotNamePattern`, #3994); its first caller is `ProviderIdentityMappingService` (`ingestion/provider-identity-mapping-service.ts`), which writes them from the definitions' own keys and codes for a provider that names our keys |
| Whether an environment allows made-up test data (#3282) | `allowsTestData` (`packages/core-api/src/core/config.ts`), one answer per named environment |
| A provider league's expected gap between loads, and whether a load is overdue (#3282) | `ProviderLeagueSettings.loadExpectations`, saved by `ProviderSettingsService.updateLeague`; `ProviderFindingsCheck` (`ingestion/findings/provider-findings-check.ts`) raises PROVIDER_LOAD_OVERDUE and a load resolves it |
| Loaded provider documents: storing one and starting its syncs (#3282) | `ProviderDocumentService` (`ingestion/provider-document-service.ts`); a document's shape per kind is its schema, `ProviderDocumentSchema` in the shared DTOs |
| One entry's opened leaderboard row: its place, total and scored picks in a slot (#4096) | `ContestEntryStandingService` (`contests/entry-standing.ts`), a slice of the board `ContestService.keptBoardOf` keeps, or the entry's saved rows |
| Contest standings and settlement | `ContestSettlementService` (`contests/contest-settlement-service.ts`) |
| Cups and the championship | `CupService` (`cups/service.ts`: whether a cup is shown, over or due, `crowningOf`, and what holds a finished cup, `crowningHoldOf`), `contestCountsInCup` (`cup-counting.ts`: whether a contest counts in a cup), `CupCrowningService` (`cups/cup-crowning-service.ts`: crowning), `ChampionshipService` (`championship/service.ts`), `ChampionshipYearCloseService` (`championship/year-close-service.ts`) |
| What a league's plan allows | `PlanEntitlementsService` (`plans/plan-entitlements-service.ts`) |

## Copy this: a limit, a timing or a set

How a number or a set declared in a service or a request schema moves onto the domain object that
owns it (`rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
through a port*, **Prefer a property on what already exists**). No behaviour changes: every value
keeps its number and every set its members. The finished examples:

| Kind | Example | Was in |
|---|---|---|
| Limit | `INVITE_LINK_EXPIRY_DAYS_MAX` in `invitation-state.ts`, read by `GenerateInviteLinkRequestSchema` | a bare `90` in the schema |
| Timing | `INVITE_EXPIRY_DAYS` in `invitation-state.ts`, `CUP_CROWNING_GRACE_MS` in `cup-counting.ts` | the service that used it |
| Set | `InvitationRefusal` in `invitation-state.ts` | the service that used it |

**Per file**

1. Sort each value. The first line that fits decides. A ticket's headings are a first sort only:
   where this step sorts a value differently, this step wins, and the PR lists it.
   - A bare unit of time (`DAY_MS`, `MS_PER_DAY`, `HOUR_MS`): import `durations.ts`. A week is written
     `7 * DAY_MS`. A named time that happens to be one day (`GO_LIVE_WAIT_MS`) is not a unit: it
     keeps its name and goes on down this list.
   - System tuning (§17, **What is outside the domain model**): it only protects capacity or
     security, or sets how the system runs, and the product never states it. Its home is the system
     config, `SystemConfig` (`packages/core-api/src/core/config.ts`, `rules/architecture-rules.md` §5 *System
     tuning and credentials*), not the domain. That covers retries, timeouts, batch sizes, how often
     a job runs, request limits per minute, cache lifetimes, and how long the system's own rows are
     kept (job and sync runs, sent emails, used tokens). A number that decides when an admin or a
     member is told something, or when something happens to their contest, is not tuning
     (`CUP_CROWNING_GRACE_MS`): go on down this list.
   - How long something of a league's or a member's is kept (`ABANDONED_DRAFT_KEPT_DAYS`): a product
     number of the thing that is kept. Go to step 2.
   - A technical list or set, about how the code runs and not about the product: a job payload's
     kinds (`CrownDueCupsOf`), a cache's keys, redacted log keys, HTTP methods. Leave it.
   - A bound on shape (a side is 1 or 2, a list has at least one item, a number fits the column's
     integer): leave it. How many a request may carry (50 emails) is a limit, not shape.
   - A length that only keeps a text storable: a code, a name or a note reads the length of its own
     kind from `text-lengths.ts` when the number is the same, and keeps its number when it is not (a
     name of 500 stays 500; it never reads the note's). A length that is a rule of its own, as a
     password's or a username's is, is a limit.
   - Anything else is a product number or a set: go to step 2.

   List in the PR every value you leave, with the line that decided it.
2. Find the thing it belongs to in the table under *Pure rules in this folder*, and open its file.
3. Add the value there, with a comment that says what it is for and its unit in its name (`_DAYS`,
   `_MS`, `_MAX`). A value that is one of a list is a field on that list's definition. A set goes by
   what it holds:
   - sent by the API: an enum in `packages/contract/enums.ts`;
   - some of another enum's members: that enum's owner or definition, and a group of statuses
     waits for the ticket that moves status groups;
   - its own members: the owner's file, as it is.
4. Point every backend reader at it: services, request schemas and tests import it from
   `@poolmaster/shared/domain`. Check the words that state the number (a route description, a doc)
   still agree with it. The web app cannot import it: a form reads a request's limit off the
   generated schema with `requestMaxLength`. List a number typed in the web app in the PR, with its
   file, and leave it.
5. Update the owner's row in the table under *Pure rules in this folder*.

**Delete**

- The old declaration, in the same PR. No re-export from the old file.
- Every other backend declaration that answers the same question, in any unit (7 days is also
  `7 * 24 * 60 * 60` seconds). Two values that only share a number stay two: an invitation's 7 days and
  a crowned cup's 7 days are different facts.
- A test that only checked the old declaration.

**Test**

- A limit: the request schema takes the value and refuses one past it. The test writes the numbers
  (90 and 91), since a test that reads the named value passes whatever it is.
- A timing: the function that uses it, just inside and just past, with the number written the same way.
- A set: the existing tests, importing it from its new home.
- Existing suites pass with only their imports changed. A changed expectation means behaviour
  changed: stop.
- Run the search your ticket was made from again. It returns only what you listed as left.

**Stop and ask**

Leave the value where it is, list it in the PR under "For Derek" with its places and numbers, and
carry on with the rest, when:

- two copies of one value disagree, or the words that state it do (never pick one);
- no row of the table names its owner, or two could;
- step 1 does not settle it;
- the number differs by sport, league or plan, or an admin should be able to change it.

**Never**

- a constants file;
- a new type for one number;
- a runtime setting for a value that is fixed today;
- a rounded or tidied number.

## Copy this: an error code

How a module moves onto `CodedError` (#4434; `rules/service-rules.md` §7 *A refusal is thrown as
a code*). `packages/core-api/src/modules/squads` is the finished example: read its diff first.

**Per file**

- A throw of one of the module's error classes becomes `throw new CodedError(code, logMessage)`,
  the same code as before, with the code's details as the third argument where the code has
  them (`SQUAD_NAME_TAKEN` in `squads/squad-name.ts`). The message stays as it was: it is now
  only a log line.
- A function typed to return or throw the old class is typed `CodedError`, or
  `CodedError<'THE_CODE'>` where callers read its details.
- Code that tells refusals apart (`instanceof` a class, or a status) reads `error.code` after
  `error instanceof CodedError`.
- A handler `catch` that only translates a thrown refusal (`sendError`, or a log line and
  `sendError`) goes, with the `try` around it: the app's error handler answers and logs it. A
  `catch` that does real work (releases something, adds context and rethrows) stays.
- A route's `response` map and description state the status each code now answers: the status
  of its kind (`HTTP_STATUS_BY_KIND`), which the definitions list gives.

**Delete**

- The module's error classes and the file that declares them, once nothing throws them. Their `statusCode`
  fields go with them.
- Every HTTP status number at a throw site, in a handler or in a status table of the module.
- A helper that maps a code or a class to a status, a message or another code.
- Nothing is added to the definitions list for a code that already has an entry, and no kind
  changes in a module PR.

**Test**

- A service test asserts the code (`rejects.toMatchObject({ code })`) and details, never a
  `statusCode`: a thrown error has none.
- A handler test that asserted a translated answer asserts the handler passes the refusal on
  (`rejects.toBe(refused)`); the status is asserted once per kind in
  `tests/integration/core-api/error-kinds.integration.ts`.
- A test that states the status or message of an answer reads them from the definition:
  `statusOf(code)`, `kindOf(code)`, `messageOf(code)` (`tests/support/api-error-definitions.ts`).
- A hand-built reply or Fastify instance in a test gets its definitions from the same file.

**Stop and ask** (the ticket's architecture thread, before building)

- A class or a call site gives a code a meaning its `description` does not state, or one code
  is thrown for two different things. That is a second code, and a new code is a decision.
- You think a code's `kind` or `retryable` is wrong. Don't change it in a module PR.
- A caller, a job or a test depends on the old status number, or on the thrown message text
  reaching a client.
- A `catch` does something besides translate and you cannot tell whether it is still needed.
- The module's errors are thrown or caught by another module that is not in your ticket.

**Never**

- an HTTP status number outside `HTTP_STATUS_BY_KIND`;
- a second error class, or a subclass of `CodedError`;
- a list, table or `Record` keyed by error code outside the definitions list;
- a value (a name, an id, a count) in an answer's `message`: it goes in the code's details;
- a changed test number to make a suite pass: a changed status is a changed kind, and that is a
  decision.
