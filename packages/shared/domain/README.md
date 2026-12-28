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
| What an event's status says: started, finished, not over; whether a Season slot has started, or is due to start; when a slot's or an event's play is over by | `sport-event-status.ts` | `isSportEventStatusFinished`, `hasSportEventStarted`, `hasSeasonSlotStarted`, `isSeasonSlotDue`, `seasonSlotDueAt`, `seasonSlotEndsBy`, `hasSeasonSlotEnded`, `sportEventEndsBy`; never a local list of statuses, never a slot's stored `endsAt` or an event's stored `endDate` read as a time |
| The day a day-only start or end names, in the sport league's time zone | `lock-time.ts` | `dayOnlyDay`; never the stored 00:00 UTC instant read as a time |
| Which group of Create contest's event list an event is in: Ready (a setup opens now) or Coming soon (none opens yet, starts within 4 weeks), else not listed | `contest-event-group.ts` | `contestEventGroup`; the 4-week window is its own constant (`COMING_SOON_WITHIN_WEEKS`), which the API sends with the list for its empty message, never a second copy in the web; `isLaterContestEvent` for the next event an empty list names |
| A Game kickoff's earliest and latest start (a day-only kickoff's whole day) | `game-overdue.ts` | `gameStartSpan`; scores due by `isScheduledGameDueForScores` (`sync-due-work.ts`) |
| Picking from an in-memory list by position: exactly one, at most one, the item at an index, the two ends by a stated order | `list-picks.ts` | `onlyOne`, `atMostOne`, `soleItem`, `itemAt`, `firstAndLastBy`; never a bare `[0]` or `.at(-1)` (a query that can return one row says so in the query) |
| Exhaustive switches | `packages/contract/assert-never.ts` | `assertNever` in every `default` |
| Domain types mirroring the schema | `types.ts`, `sport-catalog-types.ts`, `contest-management-types.ts` | |
| Untrusted JSON read as a shape | `unvalidated.ts` | `Unvalidated<T>` |
| Sports and their league definitions | `sports/` (`sports/registry.ts` and its neighbours) | `getSportDefinition`, `eventSportDefinition` |
| A sport's scoring family, its words and league nouns, a participant status as words | `packages/contract/scoring-family.ts`, `packages/contract/sport-vocabulary.ts`, `packages/contract/league-nouns.ts`, `packages/contract/participant-status-label.ts` | `sportVocabulary`, `sportNoun`, `sportLeagueNounOf`, `formatParticipantStatusLabel`: they word a code the API sent and decide nothing |
| URL segments | `url-segment.ts` | `URL_SEGMENT_PATTERN` |
| An account's status: whether it is active (A9), and who may move it to which status | `user-status.ts` | `isActiveAccount`, `isSuspendedAccount`, `userStatusMoveAllowed`; never a status comparison in core-api (the web app reads `status` off the DTO) |
| A league's structure (phase and slot definitions) in order | `sport-league-structure.ts` | `orderSportLeagueStructure`, `compareSlotDefinitions` |
| Seasons: the current Season, the previous Season ("last year's"), which to sync, event dates from slots | `sport-league-seasons.ts` | `currentSeasonOf`, `previousSeasonIds`, `seasonsToSync`, `eventDatesFromSlots` |
| A sport league's setup checks: each check's verdict, action and target, judged by its one function before switch-on and by the open findings of its home kinds after | `sport-league-setup-checks.ts` | `sportLeagueSetupChecksOf`, `setupCheckFindingKinds` |
| A slot's periods (quarters, innings) | `slot-periods.ts` | `slotPeriodsOf` |
| Regular-season calendar weeks: Week k's local Monday-to-Monday bounds from the first game | `calendar-weeks.ts` | `calendarWeek`; never a week date stored or computed elsewhere |
| Matching a provider's games to Season slots | `slot-matching.ts` | `matchProviderSlots`, `placeSlotsByName` |
| Which provider sessions are played as Rounds | `provider-sessions.ts` | `sessionRounds` |
| Slot status from its matches, event status from its slots | `slot-status.ts` | `seasonSlotStatusOf`, `sportEventStatusStepsOfSlots` (the statuses an event moves through to follow its slots) |
| Season competition status from its real slots, Season phase status from its competitions, a competition's champion from its FINAL | `season-competition-status.ts` | `seasonCompetitionStatusOf`, `seasonPhaseStatusOf`, `seasonChampionOf` |
| Lock times: a slot's or Game's lock from its start and the sports league's lock profile, whether it has passed, and which of two locks stands | `lock-time.ts` | `lockTimeOf`, `isLocked`, `nextLock`, `earliestLock`, `lockStartOf`, `slotToLockNext`; written only by `LockTimeService` |
| A slot's tiebreaker game | `slot-tiebreaker.ts` | `chooseSlotTiebreakerGame` |
| A ranked pick'em's slate: the week's games with a team ranked top N in the week's stored poll, and each side's rank | `ranked-slate.ts` | `rankedSlate`, `pollRankOf`, `isPollOverdue` (the poll-missing lead, read by the sync's POLL_MISSING and the tiebreaker's wait); the poll is `SportLeagueSeasonCompetitionSlotPollRank` rows, read through `WeekPollReader`, which the events owner builds (`packages/core-api/src/composition/owners.ts`); the poll size a league's feed gives is `LeaguePollSizes` (`packages/core-api/src/modules/sport-catalog/league-poll-sizes.ts`) |
| Which week Season slots wait on a weekly poll, which are asked for and in what order, when a poll counts as missing, and which fed ranks are stored | `week-poll.ts` | `slotTakesPoll`, `weekPollPlan`, `weeksMissingPoll` (through `isPollOverdue`), `pollRanksToStore`, `ProviderWeekPoll`; asked and written by `WeekPollSync` in the events sync |
| A contest tiebreaker: whether a guess is taken, the actual value, the distance and tie order, the guess as words | `contest-scoring.ts` | `tiebreakerGuessIssue`, `tiebreakerActual`, `winningScoreToPar`, `tiebreakerDistance`, `rankSortedStandings`; the guess as words is `formatTiebreakerGuess` in `packages/contract/score-text.ts`; the kind and range are `ContestScoringTiebreaker` rows |
| A sport event's status moves and the status it is created in | `sport-event-status.ts` | `SPORT_EVENT_STATUS_MOVES`, `SPORT_EVENT_INITIAL_STATUS`, `SportEventStatusMove`; moved only by `EventLifecycleService` through `SportEventRepository.moveStatus` |
| A status's declared moves as a type: the statuses a move may start from, and the one argument a repository's `moveStatus` takes | `status-moves.ts` | `StatusMoves`, `FromsInto`, `StatusMove`, `fromsInto`, `statusMoveTo`; one table per status, never a second list of statuses |
| A Season slot's status moves, and its window status's | `slot-status.ts` | `SEASON_SLOT_STATUS_MOVES`, `SeasonSlotStatusMove`, `adminSlotStatusMoves` (a root admin's part of the table; `AdminSlotStatusTarget`, `ADMIN_SLOT_STATUS_TARGETS`); written only by `moveSeasonSlotStatus`, the one writer in the core-api adapters. `SLOT_WINDOW_STATUS_MOVES` (any to any), written by `writeSlotWindow` and `moveSlotWindowStatus` |
| What a root admin action will do, answered before the confirm | `admin-consequence.ts` | The shared parts (`ContestReach`, `ConsequenceBase`, `EventFollowsConsequence`, `SlotFinishReach`) and one union per action family: `SlotStatusMoveConsequence` (by `toStatus`), worked out only by `AdminSlotStatusService.statusMoves` and `setSlotStatus`. `SlotResettleConsequence` (one action), worked out only by `SlotResettleService.preview` and `resettle`. `EventReleaseConsequence` (one action), worked out only by `SportEventService.releaseConsequenceOf`, behind the event's root admin read and `releaseEvent`. `FieldRowStatusConsequence` (by `toStatus`), worked out only by `SportEventParticipantService.adminActions` and `setStatus`. `AdminOverrideConsequence` (by the override action), worked out only by `AdminOverrideActions.consequencesOf`, behind `getAdminOverride` and each action; its shared part `AutomaticResettle` (what a change to a settled result re-settles by itself) only by `SlotResettleService.automaticResettleOf`, and the Re-settle a change left waiting (`QueuedResettle`) only by `SlotResettleService.queuedResettleOf`. Whether an event's seeds are locked: `areEventSeedsLocked` (`event-match-format.ts`). Whether a slot's play is complete: `isSlotPlayComplete` (`slot-status.ts`) |
| What a root admin's entry of a fact may do, read before any value is typed | `admin-fact-entry-offer.ts` | `AdminFactEntryOffer` (refusal code, note, clear) and the refusal codes `ADMIN_FACT_ENTRY_REFUSALS`. A field row's ranking, seed and odds (`FieldRowEntryOffers`, no note answer of their own): worked out only by `SportEventParticipantService.adminActions`, from `entryOfferOf` (the first half of `decideAdminEntry`, which the save calls) and `seedRefusalOf`, which the save refuses by. An event's name, venue and location (`EventFactEntryOffers`): only by `eventFactEntryOffersOf`, which `EventFactEntries.enter` refuses by. Not an override's actions (those are `AdminOverrideConsequence`) |
| A Season competition's and phase's status moves (any to any: a feed correction can reopen one) | `season-competition-status.ts` | `SEASON_COMPETITION_STATUS_MOVES`, `SeasonCompetitionStatusMove`; written only by `moveSeasonCompetitionStatus` and `moveSeasonPhaseStatus` in the core-api adapters |
| An admin override's status moves (OPEN and KEPT_OVER_FEED either way, either to CLOSED, CLOSED final) and which statuses stand | `admin-override-status.ts` | `ADMIN_OVERRIDE_STATUS_MOVES`, `AdminOverrideStatusMove`, `STANDING_ADMIN_OVERRIDE_STATUSES`; written only by the override owner adapter in core-api |
| Which of our rows each admin override fact is keyed by, what a standing override is to its fact's writer, and what a sync's write does to it | `admin-overrides.ts` | `ADMIN_OVERRIDE_FACT_SUBJECTS`, `adminOverrideSubjectKeyOf`, `AdminOverrideKey`, `AdminOverrideLocation`, `StandingAdminOverride`, `AdminOverrideSyncEffect`; each fact's policy, codec and equality are core-api's (`admin-overrides/fact-policies.ts`) |
| A Match's and Game's status moves (any to any: the feed's value) | `match-status.ts` | `MATCH_STATUS_MOVES`, `MatchStatusMove`, `matchStatusMoveTo`, `matchStatusMoveFrom`; written only by the `match-status.ts` adapter |
| An account's status moves (any to any) and the status it is created in | `user-status.ts` | `USER_STATUS_MOVES`, `USER_INITIAL_STATUS`, `UserStatusMove`; who may make which move is `userStatusMoveAllowed`; written only by `moveUserStatus` and create in the user repository adapter |
| A squad's (team's) status moves, and whether a team is active | `squad-status.ts` | `SQUAD_STATUS_MOVES`, `SQUAD_INITIAL_STATUS`, `SquadStatusMove`, `isActiveSquad`; written only in `PrismaSquadRepository`, which takes the team's row lock first (#3024) |
| A league's status moves, and whether a league is active | `league-status.ts` | `LEAGUE_STATUS_MOVES`, `LEAGUE_INITIAL_STATUS`, `LeagueStatusMove`, `isActiveLeague`; written only in `PrismaLeagueRepository`; the delete reads it behind the league's row lock (#3024) |
| A league membership's and a squad membership's status moves, and whether each seat is current | `membership-status.ts` | `LEAGUE_MEMBERSHIP_STATUS_MOVES`, `SQUAD_MEMBERSHIP_STATUS_MOVES`, their initial statuses and move types, `isActiveMembership`, `isActiveSquadMembership`; written only in each membership repository adapter |
| A league invitation's and a team-owner invitation's stored status moves | `invitation-status.ts` | `LEAGUE_INVITATION_STATUS_MOVES`, `LEAGUE_INVITATION_INITIAL_STATUS`, `SQUAD_OWNER_INVITATION_STATUS_MOVES`; written only in each invitation repository adapter |
| A championship year's and a cup's status moves and the status each is created in | `championship-year-status.ts` | `CHAMPIONSHIP_YEAR_STATUS_MOVES`, `CHAMPIONSHIP_YEAR_INITIAL_STATUS`, `CUP_STATUS_MOVES`, `CUP_INITIAL_STATUS`; written only in the championship year and cup repository adapters |
| Whether a championship year takes no change any more (#4017) | `championship-year-status.ts` | `isChampionshipYearFrozen`, by status: true from `CLOSING` on. Read for an event, a slot or a Season only through `ChampionshipYearRepository.isFrozen` (one place) and `findFrozenPlaces` (a page of them); a root admin's write asks it through `requireYearOpen` or `AdminOverrideEntries.lockFor`, each feed write step inside its own unit of work |
| The status moves of what the feed or a root admin sets (any to any): a participant's roster status, a field row's place in its event, a FIELD side result's status, a standing's status | `feed-status-moves.ts` | `PARTICIPANT_STATUS_MOVES`, `SPORT_EVENT_PARTICIPANT_STATUS_MOVES`, `GAME_SIDE_STATUS_MOVES`, `PARTICIPANT_STANDING_STATUS_MOVES`; each written only in the adapter file its table names |
| A contest's status moves, the status it is created in, and the statuses it goes live or settles from | `contest-status.ts` | `CONTEST_STATUS_MOVES`, `CONTEST_INITIAL_STATUS`, `ContestStatusMove`, `CONTEST_GOES_LIVE_FROM`, `CONTEST_SETTLES_FROM`; moved only by `ContestLifecycle` through `ContestRepository.moveStatus` |
| An entry's status moves for a slot | `contest-entry-status.ts` | `CONTEST_ENTRY_STATUS_MOVES`, `CONTEST_ENTRY_INITIAL_STATUS`, `ContestEntryStatusMove`, `contestEntryStatusMoveTo`; written only by `moveEntrySlotStatus`, the one writer in the core-api adapters |
| Release ready checks and the auto-release window | `release-checks.ts` | `releaseCheckHoldOf`, `isWithinAutoReleaseWindow` |
| Whether an event has a slot still to start (a contest could still be made on it) | `release-checks.ts` | `hasSlotLeftToStart`, over `isSeasonSlotDue` in the league's time zone (`SportEventRepository.findSlotStartTiming`); read by the synced field valuation (#3278) |
| Whether an event plays matches or a field | `event-match-format.ts` | `eventPlaysMatches`, `eventPlaysField` |
| Whether an event plays only rounds of games (a week of games, a group matchday) | `event-match-format.ts` | `eventPlaysOnlyRoundsOfGames`; read by `eventTakesScores` (a draft that does takes the feed's scores) and the slate's keep-play reload (#3278) |
| A bracket from its seats | `bracket-seats.ts` | `bracketFromSeats`; seeds come only from seats, never derived |
| Who enters a reseeded round on a bye | `bracket-seats.ts` | `reseededByes` and `waitsOutReseed` (a seat that waits out the pairing); the event's field rows via `reseedByesOf` (`events/seeded-bracket.ts`), read by the release check, the proposal, the set round, bracket picks and contest opening |
| A team's own seed group in a reseeded round | `events/bracket-reseed.ts` | `teamGroupsOf`: the group it was seated in (its first grouped match, else its bye seat); a groupless reseeded match takes its teams' group, never one worked out from match numbers |
| An event's shown name: its stored name, else a week event's league and week number (#2314) | `event-name.ts` | `eventNameOf` on every read (adapters call it through `eventNamesOf`); `eventNameSourceOf` for who sets an event's own name (the feed, its competition, its slot definition or, for a test event, the admin, #3285), read by the events sync, the event read's `nameSetBy` and the name's correction; its types (`EventName`, `EventNameFields`, `EventWeekName`) are the contract's (`packages/contract/event-name.ts`); screens and emails word it with `eventNameLabel` from the display strings, never their own "Week" string |
| Whether a root admin owns an event's facts because no feed can state them: an event made by hand that no provider feeds by the facts' kinds (#3290, #3870) | `hand-entry.ts` | `ownedByAdmin(state, kinds)`, the one answer, over `HandEntryState` (`testEvent`, `fedKinds`) that `SportEventRepository.findHandEntryState` reads in one statement; read by who names an event (`eventNameSourceOf`, so its name, venue and location are the admin's own) and who starts a test slot (`isSlotDatedByHand`). A root admin's entry of any fed fact is an override on every event and asks nothing here |
| A seed group's name to show (a region's name this Season) | `bracket-seats.ts` | `seedGroupNameOf`; the Season's name, else the group's; read, never copied onto a match |
| A bracket's final rounds | `bracket-final.ts` | `finalRoundNumbers` |
| Where a match is (round and number) | `match-place.ts` | `matchPlaceOf`, `compareMatchPlaces` |
| A match's sides, winner, scores, home and away | `match-sides.ts` | `winningSide`, `matchScoreOf`, `seriesScoresOf`, `homeAwayOf`; each takes the depth of match it reads (shape, schedule or results, #3964), so a score helper compiles only for `SportEventRoundMatchResults` |
| A match's completion time and venue from its Games | `match-games.ts` | `matchCompletedAt` |
| Unplayed match statuses and voided picks | `match-status.ts` | `isMatchUnplayed`, `gamePickVoidReasonOf` |
| A called-off round (counts for nobody): a field round's FIELD Match, any round by its Matches | `match-status.ts` | `isRoundCalledOff`, `isRoundOfMatchesCalledOff` (#3679) |
| A Game that is overdue | `game-overdue.ts` | `gameOverdueExpectedEnd` |
| A start that is missing or late (slot with no start, Game with no kickoff, slot started with no games) | `start-watch.ts` | `slotStartDueAt`, `isNextGameToPlay`, `slotGamesNotPlacedHolds` |
| Where a start on Upcoming starts stands, and what a root admin can do about it | `start-watch.ts` | `startWatchStateOf`, `slotStartWatchActionsOf`, `gameStartWatchActionsOf`, `startWatchWindowOf` |
| A participant's current round | `latest-participant-round.ts` | `latestParticipantRound` |
| An event's opening round (lowest round among its games) | `opening-round.ts` | `openingRoundNumber` |
| Each round's progress | `round-progress.ts` | `roundProgressOf` |
| The order a field is tiered or priced in | `field-ordering.ts` | `orderField` |
| Tier profiles and placing a field in tiers | `tier-profiles.ts` | `placeByLayout` (the one choice of `placeInTiers` or `placeInRanges`), for team and player sets alike |
| Which contest types read tiers and which slot's tier set | `tier-sets.ts` | `contestTierSetSlot`, `isTierSetEditable`, `tierSetContestTypes` (which kind of set, FIELD or PLAYER, a contest type picks from) |
| Which slots hold a player tier set and when each falls due | `tier-sets.ts` | `choosePlayerSetSlots`, `duePlayerSetSlots` |
| Which set a contest picks from (FIELD or PLAYER) and the slot of it a contest reads | `tier-sets.ts` | `tierSetKindOf`, `contestSetChoice`, `contestPlayerSetSlot` |
| Whether a sport league offers the Clutch Card, and which templates a league offers | `clutch-card.ts` | `offersClutchCard`, `playerPickLeagueIds`, `offeredTemplates` |
| Budget prices on the curve | `budget-pricing.ts` | `priceFieldOnBudgetCurve` |
| A tiered contest's roster size | `tiered-roster.ts` | `getTieredRosterSize` |
| A contest's tier count and roster size for its rules sentence | `tiered-roster.ts` | `contestTierCounts` |
| Which contest types pick players | `player-picks.ts` | `PLAYER_PICK_CONTEST_TYPES` |
| Whether a contest's members choose their picks (a random draw deals them) | `member-picks.ts` | `membersPick` |
| Which contest types pick by tier (`picksPerTier`) | `contest-rules.ts` | `picksByTier`, `isPicksByTierRules` |
| A player's rating | `player-rating.ts` | `playerRating` |
| The Seasons a rating window reaches (current and previous) | `player-rating.ts` | `ratingWindowSeasonIds` |
| Contest rules per contest type, and their limits | `contest-rules.ts` | `ContestRules`, `survivorLivesOf`, `storedContestRules` (a survivor's defaults, written once on store) |
| Contest rules in words (app and email alike) | `packages/contract/contest-rules-text.ts` | `formatContestRules`; it words resolved values and holds no default or derivation |
| Contest scoring settings, score order and ranking | `contest-scoring.ts` | `knockoutRoundPoints`, `isParticipantScoring`, `contestScoringBounds`, `compareScores`, `rankSortedScores` |
| Which contest formats fit a league and an event | `contest-validity.ts` | `isContestFormatValidForEvent`, `contestFormatForContestType` |
| A template's coverage and the slots a contest covers | `template-coverage.ts` | `resolveCoveredSeasonSlots`, `templateCoverageProblem`, `playsBeforeKnockoutRounds` |
| The one play order of a Season's slots (phase, competition, slot, id) | `play-order.ts` | `compareInPlayOrder` |
| A contest's events and an entry's status per slot | `contest-events.ts` | `contestEntrySlotStatus`, `hasSubmittedAnySlot` |
| The entry slot a covered slot is picked on: its own for a week of pick'em or survivor, the contest's one otherwise (18.A0) | `contest-events.ts` | `entrySlotOfCoveredSlot`, `entryOnlySlotOf`, `entrySlotScope` |
| The current covered slot | `current-covered-slot.ts` | `currentCoveredSlot` |
| Contests on one event (root admin) | `sport-event-contests.ts` | |
| What a league already runs on a contest's slots: the same contest type on exactly the same Season slots, a squares contest on the same Game (#3460), split by preset; a second of the same preset is refused, of another preset confirmed first (#3468) | `contest-already-running.ts` | `contestsRunningOnSlots`, `unconfirmedOtherPresets` |
| Squares grid, scoring moments, winners and score lines | `squares.ts` | `squaresScoringMoments`, `squaresWinners`, `squaresScoreLines` |
| What settlement saves of a pick and an entry: a game pick's settled result, a survivor week's settled outcome and what decided it (#3969), a roster pick counted or dropped at its scored value (#3970) | `settled-results.ts` | `SettledPick`, `settledPickResultOf`, `SurvivorWeekCause`, `SettledRosterPick`, `RosterPickResult`; the settle step (`ContestSettlementService`) is their one writer |
| Cup and championship points: a finish's points on a points profile, a profile's preview, and whether custom points are a points table | `cup-points.ts` | `pointsOf`, `pointsProfilePreview`, `customPointsProblem`, `rankCupTallies`; an open year's profiles in force are `OpenChampionshipReader.readScoring`'s (#2035) |
| Whether a contest counts in a cup: its setup counts in cups, the cup's definition lists its contest type and covers every slot it covers; and whether a cup was crowned in the last week | `cup-counting.ts` | `contestCountsInCup`, `isCupRecentlyCrowned` (#2036); the cups a contest counts in are `CupService.cupsCountingContest` |
| A year or a cup that is over: its places, points, champions and names as its close or crowning saved them | `packages/shared/db/closed-history-ports.ts` | `ClosedYearReader`, `CrownedCupReader` (#3971); never recomputed from finishes, contests or profiles. Made into pages only by the readers built on them alone (#4016): `ClosedChampionshipReader`, `ClosedHistoryReader` and `CrownedCupHistory` |
| A year or a cup still running: its places, points and contests as they stand | `packages/core-api/src/modules/championship/open-championship-reader.ts`, `packages/core-api/src/modules/history/open-history-reader.ts`, `packages/core-api/src/modules/cups/open-cup-reader.ts` | `OpenChampionshipReader`, `OpenHistoryReader`, `OpenCupReader` (#4016); never asked for a closed year or a crowned cup. `ChampionshipService`, `HistoryService` and `CupService` put a page together from the two |
| Whether a place is shared (`tied`), on a ranked tally or on any board's rows | `cup-points.ts` | `markSharedPlaces`, over every placed row (`rankTallies` marks through it); screens and emails read `tied`, never a "T" in the display position (#2022) |
| The league championship tally, and which records are the Hall of Lame's | `championship.ts` | `tallyChampionship`, `isHallOfLameRecord`; a squad's saved tally becomes the same row through `championshipTallyOf` |
| What makes two contests the same recurring contest, and so one perpetual trophy | `perpetual-trophy-key.ts` | `trophyKeyOf`: the setup, and for a one-slot contest its covered slot definitions. Called for an open year and once by the year close, which stores the ids; a closed year reads the stored ids and never calls it (#3971) |
| How a final contest counted in its championship year | `championship.ts` | `contestResultCountOf` (#3971) |
| Medals (1sts, 2nds, 3rds, top tens) over any finishes | `championship.ts` | `medalsOf`; the tally, the squad page and the year review all read it (#2022) |
| A league's championship years | `championship-calendar.ts` | `championshipCalendar`, and `currentChampionshipYear` for the one it is in now; never the clock |
| When a championship year settles | `championship-year-settle.ts` | `championshipYearSettlesAt`; latest real slot end + its provider league's `statCorrectionHours`, never stored |
| League plan limits, each plan feature's group, and the features a league switch takes away | `league-plans.ts` | `findFallingPlanLimit`, `PLAN_FEATURE_GROUP`, `CHAMPIONSHIP_SWITCH_FEATURES`, `CUPS_SWITCH_FEATURES` |
| Providers, their adapters and synced events | `providers.ts` | `isProviderSyncedEvent`, `eventSyncKindsOf`, `eventTakesScores` (the one rule for whether a feed's scores are written: publisher, `recordResults`, Sync now) |
| Which provider a sport league's sync of each kind reads (#3288): no row for a kind means that kind is not synced | `sport-catalog-types.ts` | `syncProviderOf(league, kind)`, the only way a reader asks (inside a sync, its job's own kind; outside, the kind that writes the fact); `syncMappingsOf` only for "which providers serve the league at all" (rate limits, webhook secrets, provider counts); which kinds a provider league can serve: `syncKindsOffered`; an event's feed id for a kind: `eventFeedRef(event, kind)` |
| Provider settings ranges | `provider-settings.ts` | |
| Sync findings and their actions | `provider-sync-findings.ts` | `providerSyncFindingActions` |
| What a provider re-map found of each standing kickoff override, read back from its job's answer (#3288) | `provider-remap.ts` | `RemapKickoffAgreement`; `RemapProviderJobKickoffsSchema`, the typed codec the switch preview reads the REMAP_PROVIDER answer through (`ProviderRemapRepository.findLatestRemap`) |
| What the sync tick queues | `sync-due-work.ts` | `isSyncDue`, `scoresDueSince` |
| Background job kinds, which are provider syncs, the triggers that name a person, and a job's status moves and the status it is created in | `background-jobs.ts` | `PersonJobTrigger`; `BACKGROUND_JOB_STATUS_MOVES`, `BACKGROUND_JOB_INITIAL_STATUS`, `BackgroundJobStatusMove`, `REQUEUE_FAILED_JOB` (a root admin's retry; `canRetryBackgroundJob` reads its `from`); which job kinds are provider syncs, `providerSyncJobTypes` (a job names no provider, #3383); written only in the background job repository adapter |
| Email delivery outcomes, an email message's status moves, and whether a member can turn a category off | `email-delivery.ts` | `EMAIL_MESSAGE_STATUS_MOVES`, `EmailMessageStatusMove` (written only in the email message repository adapter); `isOptionalEmailCategory` |
| Email and event page image paths | `packages/contract/image-paths.ts` | `sportHeaderImagePath` |
| A provider sync run's status moves, and a sync finding's (any to any: a root admin's choice, #3022) | `sync-status-moves.ts` | `PROVIDER_SYNC_RUN_STATUS_MOVES`, `SYNC_RUN_CREATED_IN`, `ProviderSyncRunStatusMove`, `SYNC_RUN_START`, `SYNC_RUN_PROGRESS`, `SYNC_RUN_COMPLETE`, `SYNC_RUN_FAIL`, `SYNC_RUN_DEFER`; `PROVIDER_SYNC_FINDING_STATUS_MOVES`; each written only in its repository adapter |
| What a system email is about, and who it is to, as the outbox keys it (#2418) | `email-subject.ts` | `EmailSubject` passed to `EmailService.send` as `about`; `emailRecipientKey`, never a caller's own recipient string; `NO_EMAIL_SUBJECT` only for an email never refused as a repeat |
| Event pages: the row, its offers and next slot | `event-pages.ts` | the path is `buildEventPagePath` in `packages/contract/event-page-address.ts`, from the three stored segments |
| Display time zones | `time-zones.ts` | `DEFAULT_DISPLAY_TIME_ZONE` |
| A time zone's wall clock (date, time, offset) at an instant | `calendar-weeks.ts` | `wallClock`, `wallClockDate`, `calendarDayIn`; the API's overnight-email day and digest Monday read them (#2638). The web's date-and-time box keeps its own: the web imports only the contract (`rules/architecture-rules.md` §5 *The contract package*) |
| A contest the league has running (Open or Live), or not yet final | `contest-status.ts` | `ACTIVE_LEAGUE_CONTEST_STATUSES`, `UNFINISHED_CONTEST_STATUSES`; slot and event sets `NOT_OVER_SEASON_SLOT_STATUSES` (`slot-status.ts`); a decided Match `DECIDED_MATCH_STATUSES` (`match-status.ts`) |
| The product's name | `packages/contract/brand.ts` | `PRODUCT_NAME` |
| Root admin page shapes (Customers, Sports, League page) | `customers.ts`, `sport-league-overview.ts`, `sport-league-page.ts` | |
| A person's name (first and last, else username, else email) | `person-name.ts` | `formatPersonName`; the API sends it as `name`, and the web app never formats one |
| Where a league or team-owner invitation stands (pending, accepted, expired, revoked) | `invitation-state.ts` | `invitationStateOf`; expiry is never stored, and the web app shows the API's answer |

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
| A slot's tiebreaker game | `SlotTiebreakerService` (`events/slot-tiebreaker-service.ts`) |
| Season bracket seats | `BracketSeatService` (`events/bracket-seat-service.ts`) |
| An event's games as other code asks about them: the field rows seated in them, the teams out before a slot, how many games, how many of a slot's are played, which left their slot, the Games a squares contest can be played on, when a round's last result went in, matchups and schedules by event or slot, named Games' schedules, the match at one place, the provider's id of each Game, and a named Game's lock (#3964, #4064) | `EventGamesReader` (`events/event-games-reader.ts`): `seatedFieldRows`, `knockedOutBefore`, `gameCounts`, `slotGamesPlayed`, `gamesOutOfSlot`, `squaresGameChoices`, `squaresGameSlot`, `nextSquaresLocks`, `roundCompletedAt`, `eventShapes`, `slotShapes`, `gameSchedules`, `slotSchedules`, `matchSchedules`, `scheduledGames`, `shapeAtPlace`, `gameProviderIds`, `providerIdsHeldElsewhere`, `gameLocks`. Each reads no more than its question names (the asked rows, the named slots, the named Games, a count) and never a score; a score is asked of `GameResultsReader` (`events/game-results-reader.ts`) |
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
| A league's provider mapping rows for its slot definitions, positions, conferences, divisions and seed groups (#3282) | `ProviderDefinitionMappingRepository` (`packages/shared/db/provider-definition-mapping-ports.ts`), the one writer outside migrations (a slot's name patterns stay `SlotNamePatternRepository`'s); its first caller is `ProviderIdentityMappingService` (`ingestion/provider-identity-mapping-service.ts`), which writes them from the definitions' own keys and codes for a provider that names our keys |
| Whether an environment allows made-up test data (#3282) | `allowsTestData` (`packages/core-api/src/core/config.ts`), one answer per named environment |
| A provider league's expected gap between loads, and whether a load is overdue (#3282) | `ProviderLeagueSettings.loadExpectations`, saved by `ProviderSettingsService.updateLeague`; `ProviderFindingsCheck` (`ingestion/findings/provider-findings-check.ts`) raises PROVIDER_LOAD_OVERDUE and a load resolves it |
| Loaded provider documents: storing one and starting its syncs (#3282) | `ProviderDocumentService` (`ingestion/provider-document-service.ts`); a document's shape per kind is its schema, `ProviderDocumentSchema` in the shared DTOs |
| Contest standings and settlement | `ContestSettlementService` (`contests/contest-settlement-service.ts`) |
| Cups and the championship | `CupService` (`cups/service.ts`: whether a cup is shown, over or due, `crowningOf`, and what holds a finished cup, `crowningHoldOf`), `contestCountsInCup` (`cup-counting.ts`: whether a contest counts in a cup), `CupCrowningService` (`cups/cup-crowning-service.ts`: crowning), `ChampionshipService` (`championship/service.ts`), `ChampionshipYearCloseService` (`championship/year-close-service.ts`) |
| What a league's plan allows | `PlanEntitlementsService` (`plans/plan-entitlements-service.ts`) |
