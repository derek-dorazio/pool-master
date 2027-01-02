# PoolMaster — Domain Model Concepts

**What the domain is.** The entities, what each one means, what it is called on screen, what
it is easily confused with, and what the phrases people use in prompts mean in the model.

This file is vocabulary, not policy. How to *name and shape* things is
[domain-model-conventions-rules.md](domain-model-conventions-rules.md); who may call each
operation, with its error codes, is [`docs/DOMAIN-OPERATIONS.md`](../docs/DOMAIN-OPERATIONS.md).
Fields, and what each table is definitive for, are the `///` comments in `schema.prisma`
(`domain-model-conventions-rules.md` §9 *Every model and field says where its facts come from*)
and `packages/shared/domain`; nothing here lists them. Where this file and a schema comment
disagree, the schema comment is right and this file is fixed.

This file is also the home of two things no single table can hold: **concepts that span
several tables** (§1 *Seasons, phases and slots*, §1 *The sync owns events*,
*What the chain means*), and **product choices that hold for now but could change** (§4 *Not in
the model*, §5 *Deferred Concepts*). Those are edited here when they change; there is no
separate decision log, and ADRs (`docs/adr/`) are for architecture only.

When an epic changes what a word or a table means, the old meaning gets one line where the new
one lives: "Used to mean …; now … (#<epic>)". The line warns readers of older code, tickets and
drafts while the epic runs, and is deleted when the epic closes (`workflow-rules.md` §1 *When
an epic closes*).

---

## 1. The Entity Chain

### Two sentences everything follows from

- **The event side mirrors the real world as the feeds report it, and stores each real thing
  once.** A real game is one Game row, its box score is one set of stat rows, and its status,
  scores and positions come from the feed
  ([domain-model-conventions-rules.md](domain-model-conventions-rules.md) §17 *One
  computation per fact*).
- **Contests cover Season slots, and hold no team, player or match data.** A contest holds its
  covered slots, its setup, its picks (foreign keys to field rows and match sides) and its
  standings. Everything it shows about the sport is read from the event side.

### The chain

The model has two halves that meet at exactly one point, the pick. The sport half has three
layers: definitions (timeless, one set per sport league, set by migration), the calendar (one
real Season) and events (what the feed reports).

```
Pool side (one League's data)

User
 ├─→ LeagueMembership ─→ League          (role: COMMISSIONER | MEMBER)
 └─→ SquadMembership  ─→ Squad           (an owner; one squad per user per league)

League ─→ Contest ─→ ContestSeasonSlot[] ─→ SportLeagueSeasonCompetitionSlot  (what it covers, in play order)
             └─→ ContestEntry ←── Squad  (entryNumber: a squad may hold several)
                    ├─→ ContestEntrySlot[]                   (DRAFT | SUBMITTED and the tiebreaker guess, per covered slot)
                    ├─→ ContestEntryPick[] ─→ SportEventParticipant                (ROSTER contests: a field row)
                    ├─→ ContestEntryRoundMatchPrediction[] ─→ SportEventRoundMatchSide (PREDICTION contests: a match side)
                    └─→ ContestEntrySquare[] ─→ ContestSquaresGame ─→ SportEventRoundMatchGame (SQUARES: one Game)

Sport side, definitions (timeless, per sport league, set by migration)

Sport ─→ SportLeague                     (who competes, how it is scored, its profiles)
          ├─→ SportLeagueConference ─→ SportLeagueConferenceDivision
          ├─→ SportLeaguePosition        (QB, RB...; field eligibility)
          └─→ SportLeaguePhase           (PRESEASON | REGULAR | POSTSEASON_CONFERENCE | POSTSEASON; synced or not)
                └─→ SportLeagueCompetition (a code: REGULAR, CFP, BOWLS, one conference's tournament)
                      ├─→ SportLeagueCompetitionSeedGroup (a region or conference a postseason seeds in)
                      └─→ SportLeagueCompetitionSlot (a key and a kind: WEEK 14, FINAL, a tournament;
                            │                          its match format, period unit and count)
                            ├─→ SportLeagueCompetitionSlotBracketSeat (where a seed starts)
                            └─→ SportLeagueCompetitionSlotProviderMapping (how one provider's games match it)

Sport side, calendar (one real Season)

SportLeagueSeason ─→ SportLeagueSeasonPhase (status)
 │                    └─ SportLeagueSeasonCompetition (status, champion)
 │                          └─→ SportLeagueSeasonCompetitionSlot (dates, window, status, series format; or a labelled test slot)
 │                                └─→ SportLeagueSeasonCompetitionSlotBracketSeat (the team holding each seed this Season)
 ├─→ SportLeagueSeasonTeam             (the Season's team list: its conference, and division if any)
 └─→ SportLeagueSeasonTeamRosterPlayer  (roster row: one per Season and player; team, position, rating)

Sport side, events (what the feed reports)

SportEvent (in one Season) ─→ SportEventSlot ─→ SportLeagueSeasonCompetitionSlot  (a slot has at most one event)
 │                              └─→ SportEventSlotTier[] ←─ SportEventSlotParticipantValuation (FIELD and PLAYER tier sets)
 ├─→ SportEventParticipant     (the field: its competitors, teams or players; in a league offering
 │                               Clutch Cards, also the field teams' eligible players)
 └─→ SportEventRound           (a scoring unit on one of its event's slots)
       └─→ SportEventRoundMatch          (any meeting of 2 or more sides; a best-of series is one Match)
             ├─→ SportEventRoundMatchSide (a field row, or empty until known; its outcome)
             └─→ SportEventRoundMatchGame (one game played)
                   ├─→ …GameSideResult ─→ …GameSideResultPeriodScore
                   ├─→ …GamePlayerStat   (raw box score)
                   └─→ …GamePlayerScore  (computed composite)
SportEventParticipantStanding  (the event result per field row)

Providers
Provider ─→ ProviderLeague ←─ SportLeagueProviderMapping ─→ SportLeague
every provider id: a …ProviderMapping table;  ProviderSyncRun, ProviderSyncFinding
```

Platform settings a league picks are `Platform…Profile` tables (tiers, rating,
scoring, points, championship) or, for pricing, a definition in code, never per-league copies (*Platform definitions, league picks*
below).

### What the chain means

Two readings of this chain have both been held at once, so it is worth stating plainly:

- **The Squad is a roster of people. The picks are a lineup of participants.** A squad owns
  contest entries; each entry holds its own picks. Nothing about golfers lives on the squad.
- **An entry belongs to the Squad, not to a user.** Every owner of the squad acts on its
  entries as their own (co-owners included).
- **A roster pick points at a `SportEventParticipant`, not a `SportLeagueParticipant`.** It picks a golfer
  *in this event's field* (a golfer, a horse, a team, a player), with that event's rank, tier and
  status. A game pick points at a match side and names the team on it. The one other roster pick
  is a whole-Season contest's (#2971): a team dealt before any knockout field exists is no one
  event's row, so it is a `ContestEntrySeasonTeamPick`, the Season's team itself, and it is read
  in each covered event as that team's field row there (one resolver, in the pick repository),
  or, in a covered event whose field holds no row for the team, as the Season team itself: a pick
  that scores nothing there and that the board lists apart (`picksOutsideField`), out once that
  event's field is known whole (`knockoutStandingWithNoFieldRow`, beside the one rule for who is
  out of a knockout) and still in until then. An entry holds one kind of pick, never both.
- **A Contest belongs to one League and covers Season slots** (`ContestSeasonSlot`, in play
  order, #2014), each played by at most one event. Its template lists slot definitions
  (`ContestConfigTemplateSlot`, never a whole phase), and its coverage mode says how a contest
  takes them (`TemplateCoverageMode`: ONE_SLOT, the commissioner picks one; ALL_LISTED, every
  listed slot of one event; FROM_SLOT, a starting slot and every later listed slot of the
  Season; SEASON, every listed slot of the Season, across its competitions, made on the event
  holding the first of them, for the contest types that take it: `allowsSeasonCoverage`, today
  random draw, survivor and pick'em, which take each covered slot as a week whichever competition
  holds it). The covered slots are resolved when the contest is created, and again if its event
  or starting slot changes while it is in Set up; once it opens they never change. A tournament
  pool covers one tournament slot, a bracket the rounds it lists of one event, and an NFL pick'em
  one week slot per week. A field pool never spans events (§4 *Not in the model*) and no contest crosses
  competitions, but for a whole-Season contest (SEASON coverage, #2971), which does both: a
  full-tournament sweepstake covers a tournament's group matchdays and its knockout. Many contests, in many leagues, can run on the same slot; they share its field,
  scores and tiers.
- **Draft and submitted are per entry per covered slot** (`ContestEntrySlot`, #2016). Pick'em
  and survivor have a row per covered slot; every other contest type one, for its first covered
  slot (a bracket is submitted once). Only a slot the entry submitted counts.
- **A contest's format says what an entry picks** (#716). A `ROSTER` contest's entries pick a
  lineup of field members (`ContestEntryPick`); a `PREDICTION` contest's entries pick the side
  of each game they say wins (`ContestEntryRoundMatchPrediction`), naming the team, never "home"
  or "away". A `SQUARES` contest's entries claim boxes of a grid on one Game (#711). The contest
  type decides the format, which is never stored: `PICK_EM`, `BRACKET` and `SURVIVOR` are
  `PREDICTION`, `SQUARES` is `SQUARES`, every other type `ROSTER`.
- **A bracket is one knockout picked to its final** (`BRACKET`, #721). Its contest covers the
  rounds its template lists of one event, picked from its first round to the final, and every
  pick is made before the event starts. A later game's pick is a team the entry picked to get
  there (in a reseeded round, its picked winners paired by seed), so changing a pick clears the
  later picks that followed from it. A seat a play-in feeds is picked as the seat (the NCAA's
  "16 South"), never as a play-in team. A correct pick scores its round's value under the
  knockout round points, as a knockout roster pool does.
- **A knockout roster pick scores per match it wins** (`KNOCKOUT_ROUND_POINTS`, #699): that
  round's value from the contest's table, counted only in the rounds the contest covers and
  indexed by the round's place among them, so a play-in the template leaves out scores nothing,
  plus an upset bonus when the contest has one on. A team placed straight into a later round (a
  bye) counts the bye as a win: it scores the value of each round it skipped once that round is
  decided, with no upset bonus (#2170).
- **A match's result is its sides' outcomes**, rolled up from its Games by the result writer
  (#2046), and every scorer reads the outcome, never the score. A shoot-out (soccer's penalties)
  is a `SHOOTOUT` period score row, never part of the Game's score (IFAB Law 10): screens show
  "1-1 (4-3 pens)", and the tiebreaker and squares read the 1-1.
- **A match can end early, in any sport that plays matches** (`ending`, a `MatchEnding`, #704):
  `PLAYED` unless the loser retired part way (`RETIREMENT`), never started (`WALKOVER`) or was
  disqualified (`DEFAULT`). The winner wins in full, since scorers read only the outcome: it
  advances, earns the round's value and any upset bonus, and keeps a survivor pick alive; the
  other side is out. After a retirement or default the winner's score may be the lower (where it
  stopped); a walkover has no score. Screens mark the result "ret.", "w/o" or "def.".
- **A random draw deals the picks** (`RANDOM_DRAW`, #601). The commissioner's **Run draw** deals
  every entry the same number of field members, round-robin from a seeded shuffle recorded for
  replay; leftovers go undealt. On a seated event the field it deals from is the teams its
  seats hold, not every field row (`randomDrawField`, the field port's `findSeatedTeams`, #2971):
  a soccer tournament's knockout sweepstake deals only the 32 teams in its Round of 32. The draw submits every entry, closes entries and reveals every
  pick at once. It is final: no undo, no redraw, and a dealt golfer who withdraws scores by the
  sport's normal rules.
- **A contest's tiebreaker is a model row** (#368, #2018): `ContestScoringTiebreaker` on the
  contest's `ContestScoringConfiguration`, its kind (the tiebreaker game's total points, or the
  winning score against par) and the range of guesses taken, seeded per league on its templates
  and copied to each contest. No row, no tiebreaker. Code reads kind, min and max the same way
  for every sport. Entries tied on score are ordered by the guess closest to the actual value.
- **The tiebreaker guess is per covered slot** (#717, #2016), on the entry's `ContestEntrySlot`:
  in a prediction contest, one guess of the slot's tiebreaker game's total points. The
  tiebreaker game is the slot's own (`SportEventSlot`, #2048): set by one rule (the latest
  scheduled start) unless a root admin chose it, and shared by every contest covering the slot.
  Two Games are in play, and they can differ (#4622):
  - **what closes the guess** is the slot's stored tiebreaker Game, the latest scheduled, through
    the match it belongs to: the guess closes with the pick on that match, so a series' guess
    closes when its first Game locks, and a bracket's when the bracket starts;
  - **what the guess is measured against** is what was played, by the slot's `seriesFormat`
    (`tiebreakerTotalOf`): a single game's combined score, the last Game played of a best-of
    series (a Game 7 that was never needed has no score), every leg of a tie over legs.
  An entry of any type needs one to submit where the contest has a tiebreaker (#4323); a random
  draw, which submits every entry itself, asks for none. A roster contest's guess stays on its
  one slot row too.
- **A pick'em pick scores by the pool's mode** (#717), not by a scoring definition: 1 point
  straight up, its confidence value in a confidence pool, nothing for a loss or a tie.
- **There are no tie picks** (#2016). Every game pick names a side and the team on it, in every
  pool and every sport, soccer's draws included. A pick on a game that ends level earns nothing
  in pick'em, and a survivor pick on one is out. Only a game of a week can end level (its slot
  definition says whether a game can end tied); a bracket match always has a winner.
- **A pool against the spread scores the team that covers** (its scoring's `pickBasis`
  `AGAINST_THE_SPREAD`, #720, #2018), in either mode. The spread is the match side 1's ("Bills
  +3.5"), the other side's its opposite; a team covers when its score plus its spread beats the
  other team's. A game landing exactly on the spread is a **push**, worth nothing to either side.
  A game ended early has no real final score, so its winner covers. No feed sends spreads yet,
  so these templates stay off until one does (#2360).
- **A survivor entry plays until it loses** (`SURVIVOR`, #719): one pick a week, each team once
  a cycle (by participant, not field row): by default (`reuseTeamsOnceAllUsed`, #787) an entry
  that has picked every team may pick each once more, so a season longer than the league's team
  count runs in cycles; with it off, each team once a season. Out after a loss, a tie or a week not submitted by
  its first kickoff, and out for good. A contest may give each entry two **lives** (`lives`,
  #1754; 1 by default, 2 at most): then the first such week costs a life (`LIFE_LOST`, shown red
  while the entry stays "In · 1 life left") and the second puts it out; entries still in rank by
  lives left before weeks survived. A pick on a cancelled game survives, and since it locks only
  at its game's kickoff, it can still be swapped to a later game that week. On a playoff bracket
  (#785) each round is a week: each round takes one pick before its first game or the entry is
  out, and running out of
  unused teams means out. Its score is the weeks (rounds) it survived; it has no tiebreaker.
  **The contest ends with the week that leaves one entry in, or none** (#4625), and otherwise
  with its last week. With one left, it wins; with none, the entries that went out that week
  share first. An entry that never submitted a week still counts as in while it has a life left.
  Settlement saves the week it ended on (`Contest.endedEarlyOnContestSeasonSlotId`) as it
  completes the contest, and no week after it is settled or shown (`slotsPlayed`).
  **Once ended, a contest does not start again**: a corrected result that would have changed who
  was left does not change that the contest ended, or when. A Re-settle writes the places again
  over the weeks that were played.
- **A week of games is not a knockout** (#768). A slot whose matches form no bracket (an NFL
  regular-season week) ranks no team and crowns no champion: each team's standing is neutral,
  complete once every game it plays in the slot is played or cancelled. A team may play several
  games in it and a pair may meet more than once (#3265): each game is its own match, known by the
  provider game id its Game holds, never by its pair. Only a knockout round refuses a team named
  twice.
- **A squares contest is a 10x10 grid on one Game** (`SQUARES`, #711), the Game the commissioner
  chose (#2050), read by its id, never by its place in its match (#2019), and only on a
  single-game slot that is not a regular-season week (a database check on `squaresEligible`).
  Entries claim boxes up to the contest's limit, then the digits 0 to 9 are drawn along each
  side (side 1's rows, side 2's columns, so a neutral-site Game needs no home team). Each
  period's end but the last (summed from the Game's period score rows) and the Game's final
  score, overtime included, wins the box matching both sides' last digits; an unclaimed box
  means no winner. It closes at its Game's kickoff, not its event's start, and settles when that
  Game is decided, not with its slot or event. Settlement freezes each moment's box and entry,
  never its score; a later correction raises `RESULT_CHANGED_AFTER_SETTLEMENT` and the automatic
  Re-settle moves the box. Its score is the moments won, ties shared; it has no picks and no tiebreaker.
- **A Clutch Card is a tiered contest of players on a playoff** (`CLUTCH_CARD`, #2030,
  `docs/CONTEST-TEMPLATE-GUIDELINES.md` *Clutch Card*). It runs on the team league itself, not
  a league of its own, playoffs only. Its picks are player field rows from the PLAYER tier set
  of its first covered slot, built from the league's player tier profile once the slot before it
  completes, in rating order, and then kept as built. An entry picks once for the whole card; a
  player stops scoring when their team is out. It is scored by the sum of each picked player's
  Game scores (`COMPOSITE_TOTAL`, the league's scoring profile) in every covered Game.

### A closed year is read from its own record

A year that is over is read from the rows its close wrote, and from nothing else (#3971).

- **Two moments write history.** A league's year close writes the closed year whole, in one
  unit of work: its standings with each squad's place counts
  (`LeagueChampionshipYearStanding`), every final contest of the year as it stood
  (`LeagueChampionshipYearContest`, with the trophy it belongs to in
  `LeagueChampionshipYearContestTrophySlot`) and every squad's finish in each
  (`LeagueChampionshipYearContestFinish`). A cup's crowning writes the cup whole: its
  standings (`CupStanding`), the contests it counted (`CupContest`) and each squad's points in
  each (`CupStandingContest`). Neither is written again.
- **History reads only those rows.** Past years' standings, results, trophies, records, cups and
  a team's history are answered from the closed year's and the crowned cup's rows. They never
  read a contest, an entry, a pick, a `ContestSquadFinish`, a setup, a Season, a slot, an event,
  a game or a score, and a settled contest of a past year is no exception. The read costs the
  same statements for two closed years as for twenty.
- **The open year reads the in-season rows.** The year still being played is worked out on read
  from `ContestSquadFinish` and its contests, and an open cup from its contests. The closed
  tables hold no row for it. A page that shows both asks each reader its own question; no
  function answers for an open and a closed year through a flag or a fallback.
- **Names are copied when the year or the cup ends.** At the close: the championship's own
  name (`League.cupName`, which a commissioner can change), and each contest's name, its
  setup's name, its sports league's and Season's names, its event's name and its slot's name.
  At the crowning: the parts of the cup's name (its championship year, its sports league's name,
  its name kind and proper name). A later rename changes no past year and no crowned cup. The
  squad is the one exception, on purpose: its name, icon and status are read from the `Squad`
  at the time of asking, so a team renamed today is shown under its new name and icon in every
  year. Nothing else about a past year is read live.
- **One click goes back.** Opening one old contest from history opens that contest's own page,
  by its id, and its picks load only then. So a contest of a closed year is never deleted. The
  closed row keeps the contest's id for that link only; nothing is joined through it to build a
  history page.
- **A year that has begun to close takes no change.** The hourly year check moves a year from
  `OPEN` to `CLOSING` as it queues its leagues' closes, and to `SETTLED` once every league has
  closed it; nothing moves it back. From `CLOSING` on, for every league alike, nothing changes
  the year's Seasons, slots, events or results: a root admin's write is refused 409
  `CHAMPIONSHIP_YEAR_CLOSED`, a feed's write leaves the rows and says so on its run, and no
  contest is settled again. A first settle is not refused, so a league can still finish and
  close. The one answer is `ChampionshipYearRepository.isFrozen`, read inside each unit of work
  that would write (`FROZEN_CHAMPIONSHIP_YEAR_STATUSES` is its rule). What belongs to no year still
  changes: a participant's own name, nationality and status, and its rankings.
- **A squad a closed year or a crowned cup names is never deleted alone.** It stays, inactive,
  even when it only entered a contest there; being inactive says nothing about its history. A
  league's delete takes its closed years and cups first, then its squads.
- **A table says what it is not for.** Each of these tables' model comment names its purpose
  and carries a `Don't use for:` line (a closed table: an open year; `ContestSquadFinish`: a
  closed year). A new table, port method, service function or route that could be mistaken for
  a neighbour says the same in its own comment (`architecture-rules.md` §5 *Every data call says
  what it is for*).

### Seasons, phases and slots

A league's calendar is model rows, never code or names. **Definitions** are timeless, one set
per sport league, set by migration: its phases (preseason, regular season, postseason), the
competitions in each (the regular season, one conference's tournament, the CFP), and the
slots in each competition (a week, a playoff round, a recurring tournament), each slot with a
key, a kind, an optional proper name and its default match format. **Each real Season copies
them** into Season phases, competitions and slots with their own dates and status, in one
write when a root admin enters the Season (its name, championship year, dates and the
provider's id for it). A Season keeps the series format it was created with; a change of
format is a change to the definitions and reaches only later Seasons. The current Season
follows one global rule from the Seasons' dates.

A recurring tournament is the same slot definition every Season, so its identity across
Seasons is the slot's key, never the event's name. A new league, Season or format is
therefore data (definition rows and provider mapping rows), with no constants and no code
per league.

**Whether a Season's schedule is complete is stated, never worked out** (#2644). A Season's
slots can be made as its feed names them, so no count of slots or dates says the list is whole:
`SportLeagueSeason.scheduleState` (COMPLETE, INCOMPLETE, or none yet) is written by a feed that
states it, or by a root admin as a fill. A cup over every slot of the Season crowns only once it
is COMPLETE. For now an admin may enter COMPLETE only; undo is removing the entry.

**Events sit in a Season and cover its slots.** An event covers one or more slots of its
Season; a slot is played by at most one event. Under the event, Round → Match → Game hold
what was played, for every sport the same way: a Match is any meeting of two or more sides
(two teams, two players, a whole field), a best-of series is one Match, and a Game is one game
played. Results are Game side rows; a scoring family differs only in how it scores them.
**Status bubbles up** from the feed: Game → Match → Season slot → event (§4 *The Verbs*,
*status bubbles up*). A COMPLETED slot is final.

**Contests cover Season slots** (*What the chain means*, above): a contest copies the slots its
template and coverage mode give into `ContestSeasonSlot`, the only record of what it covers,
and readiness, cutoff, pick windows, settlement and history are all keyed by covered slots. A
contest covers one slot, several slots of one event, or (pick'em and survivor) a starting slot
and every later listed slot of the Season. Partial coverage (one round, the last two rounds,
one Game of a Finals) is that one mechanism for every contest type, so a contest on any round
needs no league of its own. A **Clutch Card is a contest type on the team league itself**,
covering that league's playoff slots; there are no per-round stat pool leagues.

### The sync owns events

For a league whose provider sync is on, the sync is the source of its events. It reads the
league's Season through its provider mapping and creates the events for the slots its
templates cover, matched through slot provider mappings (never by names, invented scope ids
or keyword matching), each born `DRAFT` and linked to the provider by a
`SportEventProviderMapping` that only the sync writes. It loads and refreshes each event's
field, rounds, matches and Games and keeps them current: the provider's name, venue and dates
are written on every sync unless a root admin's override holds one (`domain-model-conventions-rules.md` §17 *A fed value and an admin's override*), and a rescheduled game moves with the feed. The root admin reviews,
releases and browses what the sync made; a synced draft is also released on its own once its
ready checks pass, within its league's window before the start.

- **Every active league gets its data through a provider; a league with none stays off.** A
  provider is a licensed feed, or the push provider, whose documents a root admin loads from a
  league's published sources and which the same sync jobs read (`architecture-rules.md` §2
  *Provider and Adapter Registry Discipline*). There is no admin-authored path for a live
  league. A switched-off league returns only through its own return ticket (`workflow-rules.md`
  §1 *One global solution, never one sport's*). A test event is on a labelled test slot, on QA
  and test environments only: production holds no test data (`architecture-rules.md` §2
  *Provider and Adapter Registry Discipline*). It is made by hand, with no provider mapping, or
  loaded as documents (#3290; Derek, 2026-12-17, #3260: test events load through the normal load).
  Two rules hold it. A sync of a kind writes it only when the league's sync of that kind reads a
  provider that names our own keys, whose documents name the test slot by its id, and that provider
  can name the event: the event or one of its Games holds an id there. Only the event's load writes
  a test event's ids (the identity action and a Game's insert write none for it), so a test event
  made by hand is fed by nothing and its hand entries are plain writes, while a loaded one waits
  for its documents and a hand entry on it is an override. This is not a branch for slice D to
  remove: it says which of the two a test event is. A vendor's feed never reaches one. And it never
  counts as real play: ratings, cups, a championship year,
  Upcoming starts and the findings about real play leave it out.
- **Every provider key lives in a `…ProviderMapping` table**, by inclusion only, and the
  provider itself is a table, so its settings are rows rather than environment config.
- **The retired sync paths stay retired.** Scheduled event lists, scheduled results, the
  rankings feed and the provider-owned full-sync scope ran against a mock feed and overwrote
  what admins set; event creation is built on the per-league readers and the shared writers,
  not by reviving them.
- A synced league with a quiet or wrong feed shows the problem as missing or wrong events, not
  only missing scores, so sync health (findings, the quiet alert, sync history) is what a root
  admin watches.

### Playoff brackets: seats, sides and links

A playoff bracket is held in three layers, and one word belongs to each.

- **The league's format (definition, set by migration).** A postseason competition's slots are
  its rounds, in order, each with its pairing (`FIXED` or `RESEEDED`). Its **seed groups** are
  the sub-brackets seeds are counted in (the AFC, MLB's American League, a March Madness
  quarter, or the whole league), never divisions: a team's division is a fact about the team,
  and the bracket only knows how the playoffs are run. Its **seats** say where each seed starts:
  "AL 4 starts in Wild Card match 1 on side 1". A bye is a seed's seat on a later round opposite
  a fed side, not a separate concept. A competition is seated only when its published format
  fixes every starting place, and then every first-round side is a seat. A place the format
  fixes but gives no seed (a committee-placed team, such as NCAA soccer's 32 unseeded first-round
  teams) is an **unseeded seat**: a match and a side with no seed and no group. Its team is
  entered like any seat's, and has no seed: every seed reader answers "unseeded" for it through
  the one seed owner. A `RESEEDED` round, and the round one leads into, takes no unseeded seat,
  because reseeding pairs by seed. An unseeded seat may also be filled by a play-in link, where a
  first round of committee-paired teams feeds seeded places (NCAA women's hockey: three first-round
  games, whose winners meet seeds 1, 3 and 2); a team from that play-in then has no seed either.
  The seats describe the format the league plays now. A past edition played otherwise (the 2023
  Women's World Cup paired its groups differently from 2027) can't fill them, so a competition
  whose only test data is such an edition stays unseated until data for the current format
  exists (#3772).
- **The Season (copied from the format).** Each Season slot copies its seats, and each Season
  seat records the Season team holding that seed this year. A Season's yearly facts (which
  team holds a seed, a third-placed World Cup or Euro team's group, a March Madness quarter's name, which
  First Four game feeds which seat) are set on the Season rows, never on the definition.
- **The event (the bracket being played).** Its matches and sides are built from the Season
  seats: each seated team's field row goes on the side its seat names, and every other side is
  filled by an earlier match's winner. **A seat says where a seed starts; a side is where a team
  actually plays in a match.**

How the rounds connect is one global rule over the ordered slots, not data per league: if the
next `FIXED` round has half as many matches, matches 2n-1 and 2n feed match n; if it has the same
number, match n feeds match n's side with no seat. A `PLAY_IN` slot is never linked by that rule
(its winners and losers go where the Season's **play-in links** say, to a main-round seat or
another play-in match's side), a `THIRD_PLACE` match takes the semifinal losers (semifinal n's to
side n), and a `RESEEDED` round's matches are paired from seeds as the round before ends.

- **Seeds and matchups are never derived.** A seed comes from the feed where the provider league
  sends seeds (a root admin loads them), else a root admin or the `set-bracket-seeds` skill enters
  it from the published bracket; nothing computes one from standings, results, ranks or the order
  of games. Every path is started by a root admin and ends in the same Season seat rows, which
  stay correctable until the event is released. A team holds one real seat per Season
  competition, and in a seated event its seed is read from that seat everywhere (field order,
  tiers, the upset bonus, bracket picks), never copied onto its field row. An event with no
  bracket seats holds the seed on its field row instead, from the feed or a root admin's fill.
- **A feed game belongs to a bracket match only when its two teams are exactly the match's two
  sides and it kicks off after both sides were set** (`teamSetAt`), so an earlier regular-season
  meeting never links. Two games that both fit are not told apart by order: the slot raises
  `GAMES_UNPLACED` for a root admin to confirm. Where the feed places a game in a round, the
  stated round and its two teams are its identity, and it belongs to that round's match of those
  teams whatever its kickoff: the "kicks off after both sides were set" test applies only where the
  feed states no round (#3734).
  A released event's provider game that no match
  can hold is the event's own `GAMES_UNPLACED` WARNING, by one answer of which games are unplaced
  and why (#3737): a game naming no round of a slot that plays several, a ready reseeded round the
  provider pairs differently from the reseed, or a game no match of a fully set round pairs. The
  field sync raises it while that answer lists any game and resolves it once it lists none; a
  round still waiting on the round before is not unplaced.
- **Where a competition's field comes from** is the competition's `fieldSource`: the feed's teams
  (`FEED`), or the teams a root admin seats (`SEATS`, the CFP), in which case seating a team puts
  it on the field.
- **A member picks a play-in-fed seat, not a play-in team** ("16 South"), so a pick means the same
  before and after the play-in is played.
- **Whether a postseason is over is the model's, never an adapter's.** A Game's status is fed; a
  Match completes from its Games and the slot's series format, a slot from its Matches, and the
  event from its slots.
- **How a match of more Games is won is its slot's series format** (#3839), decided in one place
  (`seriesStandingOf`, over the one count `seriesScoresOf`) for the feed's writer and a root
  admin's correction alike. A best-of series is won by the side that wins more than half its
  Games; its score is its Games won. A tie over legs (`AGGREGATE`) is decided only once every leg
  is final: by goals over the legs (each leg's score is after extra time), and a level aggregate by
  the last leg's shoot-out, which is never added to the score. It is the only tie-break: a
  competition that breaks a tie some other way (away goals) needs a column on the slot definition
  first. A tie with a leg cancelled, or more legs than it has, does not fit its slot and is raised
  (SERIES_GAMES_DO_NOT_FIT), never left in progress.
- **Before a seated bracket can be released:** the format's rows exist, the Season's seats are copied and
  every one holds a team (or is fed by a play-in link), every per-Season group name is set, the
  draft event has a field row for every seated team, and the bracket is built with every match
  linked to where its winner goes.
- **A fed draw is not a seated bracket** (#3693, #3722). A competition whose pairings a draw makes
  each year (a Slam singles draw) has no seats: its games arrive in the round the feed states, no
  link joins them, and its seeds are the feed's, on the field row. Knockout round points need only
  stated rounds (a win scores the value of its Game's round, the final is the event's last round,
  out in round N is the lost Game's round), so a roster or tiered contest takes a fed draw; a
  bracket contest, whose entry picks every game ahead, needs every match linked. A team may be in
  a fed draw's field with no game yet (it enters a later round), and it is in until it loses
  (#3837).

### What a league offers

An **offering** is a contest setup (template) together with the Season slots it would cover
now, resolved by its coverage mode: one per listed slot not yet finished (`ONE_SLOT`), one per
event holding listed slots (`ALL_LISTED`), one per starting slot not yet started
(`FROM_SLOT`), or one for the whole Season while its first listed slot has not started (`SEASON`). It is computed by the API, never stored, through the same coverage resolution a
contest's creation runs, so an offering and the contest made from it cannot differ. Create
contest, How to Play and the Contest types page all read which formats a league or sport offers
from it (a sport's offer is the union of its leagues' active setups); nothing in the web app or
a sport registry lists them.

**A league runs one contest per format and preset on the same slots** (#3460, #3468). A second
contest of the same contest type made from the same preset (its configuration's template) covering
exactly the same Season slots (for squares, on the same Game) is refused, 409
`CONTEST_ALREADY_RUNNING`, at create and at Change event; a commissioner who wants that runs it in
another league. One of the same contest type from another preset (confidence pick'em beside
straight up, a doubling bracket beside a 1-point one) is allowed once the commissioner confirms it,
having been warned: each contest is more for the league (Derek, 12-16). Unconfirmed, 409
`CONTEST_SAME_FORMAT_RUNNING`. The one rule is `contestsRunningOnSlots`, over the league's current
contests: an offering names the contest of its preset (`existingContestId`, "Already running",
linked) and those of other presets (`sameFormatRunning`, the warning), and create and Change event
take those ids back as `confirmedSameFormatContestIds`. A different week, a later starting slot or
a whole playoff against one round are different slots, so none is a duplicate.

- **Notices go per set of covered slots**, not per event: one "ready for contests" email per
  league per slot set, listing every format whose offering covers exactly that set and can
  open, and none for a set the league already has a contest on. A weekly competition is
  announced once, for its first week.
- **A slot's pick window has no opening time.** It opens when its matchups are known. The
  write that makes them known queues `RECHECK_REMINDERS`, and the reminder sweep sends
  members the window-opened notice on its next pass; no clock opens the window.

### A league is a tenant

Everything on the pool side belongs to one league, and nothing built for members or
commissioners combines two (#845). No page, email, standings table, history or
cup mixes data from more than one league, and a person in three leagues gets each league's
emails separately, each with that league's own links. A list that only names leagues (the
league list, pending invitations) is fine, since it leads into one league at a time. Account
settings (profile, password, email preferences by category) belong to the `User`, not a
league, and carry no league data. Root admin is outside this rule.

The access rules already enforce it in `docs/DOMAIN-OPERATIONS.md`: A4 (a member works one
league at a time), A1 (only a root admin reads across leagues) and A11 (which objects are
tenant-scoped, and which are global and shared by every league).

---

## 2. Vocabulary

"On screen" is the webapp's word where it differs from the model. The model word is the one
for code, contracts and prompts about code — `rules/poolmaster-webapp-rules.md` §1 *A Squad Is
a Team On Screen*. "Not shown" means the word never appears on screen; "squad" and "slot" never do (§1 there).

### People and leagues

| Model | On screen | What it is | Not to be confused with |
|---|---|---|---|
| `User` | account, owner | A person who can sign in. Global; belongs to no league | A league member — that is the `LeagueMembership` edge |
| `League` | league | A private office pool: a group of people who run contests together. Has a short `leagueCode` used in URLs | `SportLeague`, a real-world league or tour |
| `LeagueMembership` | member, commissioner | A user's place in one league, with `role` `COMMISSIONER` or `MEMBER`. **Commissioner is a role on this edge**, not a separate kind of user | Root admin, which is `User.isRootAdmin` and spans every league |
| `Squad` | team, "My team", or its name | A user's entrant vehicle in one league: a name, an icon and its owners. It enters contests | A sports team (a `SportLeagueParticipant`), which shares the word on screen |
| `SquadMembership` | owner, co-owner | A user owning one squad. Every member of a squad is an owner; there is no primary owner | `LeagueMembership`, which carries the role |
| `LeagueInvitation` | invite, invite link | An email invite or a reusable link into a league. A league sends at most 500 invitation emails a US Eastern day, co-owner invites and resends included | `SquadOwnerInvitation` |
| `SquadOwnerInvitation` | co-owner invite | An invite to become a co-owner of one squad, optionally replacing an owner | A league invite: it does not create a squad |

### The sport side: definitions

Timeless, one set per sport league, set by migration (the `add-sport` skill).

| Model | On screen | What it is | Not to be confused with |
|---|---|---|---|
| `Sport` | sport | Golf, horse racing, auto racing, cycling, running, basketball, American football, hockey, baseball, soccer and tennis, and future sports. Who competes and how it is scored are its sport leagues', not the sport's (#2001). Each sport's on-screen words (golfer or horse, tournament or race, "Cut", "Scratched") are its display strings (`sport.<SPORT>.<role>`, `rules/ux-rules.md` §16) | `SportLeague` |
| `SportLeague` | tour, league (the sport's word) | A real-world league or tour: PGA Tour, NBA, NCAA Men's Football. It says who competes in its events and how they are scored (`participantType`, `scoringFamily`, #2001), and names its platform profiles (tiers, pricing, rating, scoring, #1844). Screens call it by its sport's word (a tennis tour) unless it has its own `noun` (#834; read through `sportLeagueNounOf`) | `League`, the office pool |
| `SportLeaguePhase` | regular season, postseason | One part of a league's year: `PRESEASON`, `REGULAR`, `POSTSEASON_CONFERENCE` (the conference tournaments and title games) or `POSTSEASON`, in that declared order. A phase that is not synced (the NFL's preseason) gets no slots or events | A Round, which is a scoring unit inside an event |
| `SportLeagueCompetition` | the competition's name (the CFP, the bowls) | One competition inside a phase, found by its code, ordered within the phase (#2153). Most phases hold one, coded as the phase; NCAA Men's Football's postseason holds the CFP and the bowls, and a conference postseason one tournament per conference. It says how its slots group into events (`EventGrouping`) and where its field comes from (`CompetitionFieldSource`: the feed's teams, or the teams seated on its seats). No contest crosses competitions | A Cup, which counts contests across a Season |
| `SportLeagueCompetitionSlot` | not shown: a week, a round, a tournament | A slot definition: one position in a competition, found by its key, of a `SlotKind` (`WEEK`, `PLAY_IN`, `ROUND_OF_64` to `SEMIFINAL`, `THIRD_PLACE`, `FINAL`, `TOURNAMENT`), with an optional proper name, its match format (`HEAD_TO_HEAD` or `FIELD`), whether a game can end tied (`canEndTied`), whether it is played at a neutral site and can hold a squares contest, its pairing (`FIXED` or `RESEEDED`), its series length and its period unit and count. The strong key Seasons, events, contest templates and event pages link on | `ContestEntryPick.lineupSlot`, a pick's place in a lineup |
| `SportLeagueCompetitionSeedGroup` | region, conference | A group a postseason seeds its teams in (#2182): the AFC, a March Madness quarter. A seed is a team's place in its group. Its name may be set per Season (`SportLeagueSeasonCompetitionSeedGroup`, read through `seedGroupNameOf`) | A conference, which groups a league's teams all year |
| `SportLeagueCompetitionSlotBracketSeat` | seed | Where a seed starts in a postseason slot's bracket, by the league's published format. Seed only: a side no seat seeds is fed by the previous round's winners by the generic advancement rule; a bye is a seed seat on a later slot | The Season seat, which holds this Season's team |
| `SportLeagueCompetitionPlayInLink` | play-in | Where a play-in match's winner or loser goes, for a league whose play-in has the same shape every year (the NBA's). A league whose play-in changes yearly (the NCAA's First Four) is linked per Season by a root admin | A bracket advancement link, which the generic rule derives |
| `SportLeagueConference`, `SportLeagueConferenceDivision` | conference, division | A league's grouping of its teams, defined once per league; each Season places every team in a conference and, where the league has them, a division (`SportLeagueSeasonTeam`) | A Phase, or a seed group |
| `SportLeaguePosition` | position | One of a sport league's playing positions (#2001): the NFL's QB. Only a field-eligible position's players are kept on a Season's roster. `displayOrder` is display only | A field member's finishing place, which the standing tables call `position` |

### The sport side: the calendar

| Model | On screen | What it is | Not to be confused with |
|---|---|---|---|
| `SportLeagueSeason` | season ("2026–27") | One real Season of a league, named and dated by the migration that added it or by the root admin who adds the next one (`createSportLeagueSeason`, which copies the league's definitions into it), never computed from a clock. Its `championshipYear` is the year its title is won, the later year of a season spanning two. The current Season follows one global rule from the dates | A calendar year, and the league championship year |
| `SportLeagueSeasonPhase`, `SportLeagueSeasonCompetition` | (status) | A phase or competition in one Season, with how far it has got (`SeasonCompetitionStatus`); a completed competition names its champion, the FINAL slot's winner (#2153) | Their timeless definitions |
| `SportLeagueSeasonCompetitionSlot` | not shown: week 14, the semifinals | A Season slot: a slot definition played in one Season, with its dates, window and status (`SCHEDULED`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED`), or a labelled test slot (test data, §4 *load test data*). A COMPLETED or CANCELLED slot is final, and takes no event the feed lists for it later (#3505) | The definition, which every Season shares |
| `locksAt`, `lockSource` on `SportLeagueSeasonCompetitionSlot` and `SportEventRoundMatchGame`; `PlatformLockProfile` | the lock time, "picks lock" (#3074) | When entries and picks for a slot or Game close: Poolmaster's own time, kept apart from the feed's start. Seeded from the start by the sports league's lock profile (`leadMinutes` before a known start time; with no start, `fallbackDaysBefore` days before the window's first day at `fallbackMinuteOfDay` in the sports league's `timeZone`), written only by `LockTimeService`. Once passed it never moves, even if the game is postponed or moved; before that it follows the start both ways, and a stronger source (`LockSource` order: WINDOW, START_DATE, START_TIME, ADMIN) is never replaced by a weaker one, except that an earlier fed start wins over a root admin's lock, and a timed lock outside where a start on the day now fed as a day only would lock (that day in the sports league's `timeZone`, less the profile's lead; earlier or later) gives way to that day's lock, since the start it was worked out from no longer holds; inside that day the feed only dropped the time, and the timed lock stays (#3694). A root admin may set a slot's or Game's lock by hand (ADMIN, #3080) while it has not passed, to a time still ahead and no later than the lock its fed start gives, and may clear it back to the computed lock; a slot dated only by its window may be set later than its window's fallback, and a refresh keeps it, since the window is the weakest source (a golf week whose fallback falls before its first tee time). Every reader of whether entries and picks are closed reads it (#3078) | The game's start (`startsAt`, a Game's kickoff) and status, which stay the feed's facts |
| `SportLeagueSeasonCompetitionSlotBracketSeat` | seed, "16 South" | The team holding each seed this Season: from the feed's seed where it sends one, else entered by a root admin or the `set-bracket-seeds` skill from the published bracket; never derived | The definition seat |
| `SportLeagueSeasonTeam` | a team's conference and division | One of a Season's teams, with its conference and division (#2052). The first write stands; a later sync never changes it | The `SportLeagueParticipant`, the team itself |
| `SportLeagueSeasonTeamRosterPlayer` | roster, a player's team and position | A player's roster row (#2025): one per Season and player, naming their team and position in that Season, their rating, and when the roster sync last saw them. No trade history: a move overwrites the row | A `Squad`'s list of owners, and an event's field |
| `SportLeagueParticipant` | golfer, horse, team, player (the sport's word) | A real competitor in one sport league (#1853): a golfer on the PGA Tour, a team, or a team's player (`participantType` `INDIVIDUAL` or `TEAM`). Its `ranking` is its rank there. A provider's feed id names one participant per sport league. Its name, nationality and status are fed; a root admin corrects them as overrides of the feed (#3285), its short name and ranking are plain edits | A league member (a person in the pool), and a `SportEventParticipant` |

### The sport side: events

| Model | On screen | What it is | Not to be confused with |
|---|---|---|---|
| `SportEvent` | tournament, event, the event page's name | A real-world event in one Season, covering one or more of its slots: a week of games, a tournament, a whole postseason. Made by the events sync, or by a root admin on test slots. Its status follows its slots (§4 *status bubbles up*) | `Contest`, the pool's game played on it; and a Slot, since an event can span several |
| `SportEventSlot` | not shown | One Season slot an event covers; a slot belongs to at most one event. It holds the slot's tiebreaker game (#2048) and how its sets were last tiered and priced (#2044) | The Season slot itself |
| `SportEventParticipant` | the field, a field member | A participant entered in one event, with that event's rank, odds and active, withdrawn or cut state. A **player row** (#2025) points at its team's row in the same event; the field sync writes one per rostered, field-eligible player of each field team, in a league offering Clutch Cards. The field, its size, checks, tiers and prices are the rows with no team row. A seated event reads each seed from the team's Season seat and leaves the field row's seed empty, which covers most leagues' playoffs (#2182); an event with no bracket seats (a Grand Slam singles draw) holds the seed on the field row (`seedNumber`), as the feed or a root admin's fill states it | The global `SportLeagueParticipant` |
| `SportEventSlotTier`, `SportEventSlotParticipantValuation` | tier, price | An event slot's tier sets (#2044, #2030): a **FIELD** set of its field rows (teams, or golfers and drivers), for every contest starting at that slot, and a **PLAYER** set of its teams' player rows, for a Clutch Card (`TierSetKind`; a slot holds at most one of each). The valuation puts one row in one tier of its set, and has one price (`SportEventSlotParticipantPrice`, #4428) for each number of picks a budget contest may ask for. A set is shared by every contest starting there | A contest-level setting: there is no per-contest tier override |
| `SportEventRound` | round | A scoring unit of an event, on one of its slots, with its own dates: a golf tournament's four rounds are all on one slot; a bracket event has a round per slot. Its round count is the count of its rows, never stored (#2008) | A slot; and a golfer's round, which is their side result in that round's FIELD Game |
| `SportEventRoundMatch` | match, game, series, race | Any meeting of two or more sides in a round (#698, #2046): two teams, two players or a whole field (a golf round, a race: one FIELD match, every competitor a side). A best-of series is one Match. In a bracket it names the match and side its winner (and a semifinal's or play-in's loser) goes to, and its seed group | A Game |
| `SportEventRoundMatchSide` | a team in a game, both sides | One side of a Match: its fixed `sideNumber` (not home or away: the sync writes away as 1 and home as 2 on Matches it creates), its field row (empty until known), the spread (side 1 only) and its `outcome`, rolled up from the Games. Home and away are not here, since they alternate in a series. Pick'em and bracket picks point here | A Game side result |
| `SportEventRoundMatchGame` | game, Game 3 | One game played in a Match (#2007), with its date, status, neutral-site flag and each side's result. Every Match has a Game 1 | A Match, which may hold several Games |
| `…GameSideResult`, `…GameSideResultPeriodScore` | score, quarter scores, finish | A side's result in one Game (#2046): score, `homeAway` (`HOME`, `AWAY`, or `NONE` at a neutral site or in a FIELD match); in a FIELD Game, its finishing `position`, start position, to-par as the feed sends it, periods completed (holes thru) and `GameSideStatus` (finished, did not finish, disqualified, did not start). A period score row is one side's own points in one period (not the running total), overtime included; a shoot-out is one `SHOOTOUT` row. From the feed only, at FINAL only when they fit the Game (#2476). Scores are read only to show, settle or correct a result: whether a contest or a game still takes picks is its lock, never its result (#3964) | The event result, which is the Standing; and a head-to-head match's result, which is its sides' outcomes |
| `…GamePlayerStat`, `…GamePlayerScore` | a pick's stat line, points | A player's raw box score in one Game, as the feed sends it (#2026); and their score in that Game under a scoring profile, its weighted stat rows summed in whole numbers and rounded down once, written only by the `SCORE_GAME_PLAYERS` job (#2027) | A rating, which is over many Games |
| `SportEventParticipantStanding` | position, leaderboard row | A field row's running standing in the event: `position`, 1 is best in every sport. A FIELD event's results write the leaderboard; a head-to-head result rewrites every team's standing from the bracket | An entry's standing in a contest |
| Race result (a FIELD Game's side result) | finish, result | How one runner's race ended (#2008): the race is one FIELD Match in its event's first round, every runner a side, with one Game; the side result holds its place, start position and status. No jockey is stored. The race is official once that Game is `COMPLETED` | `SportEventParticipantStanding`, its place in the event |

### The sport side: providers

| Model | On screen | What it is | Not to be confused with |
|---|---|---|---|
| `Provider`, `ProviderLeague` | Providers page | A data provider with each environment's settings (on or off, base URL, requests a minute), and the provider's own leagues. The API key and webhook secret are secrets, not rows | `SportLeague` |
| `…ProviderMapping` tables | (not shown) | Every provider key: a league's link to a provider league (the one each sync kind reads is its `SportLeagueSyncProvider` row), a Season's, a slot's, an event's, a Game's, a participant's, a position's, a conference's. Inclusion only: a feed value with no mapping is left out and raised once as a finding (`domain-model-conventions-rules.md` §17 *Provider keys live only in ProviderMapping tables*) | The model row it maps |
| `ProviderSyncRun`, `ProviderSyncFinding` | Sync findings | One sync run, and a problem a sync found, one row per kind and subject, raised again by updating its last-seen time. Some findings can be waived by a root admin | An error log |
| `JobItem` | Activity | One unit of work of a job that works through a set of subjects: one contest of a slot's settle (#4552). It is named by its subject (kind and id) with a copy of the subject's name from the list read, and has its own status (`JobItemStatus`: queued, running, succeeded, failed), tries, wait and error. The runner lists a job's items once, runs each in its own transaction, and writes the job's end from them at its close; an item never writes its job. A root admin may run a job's failed items again, all or one, on the same job, which then ends again; done items never run twice (#4495). It is not a **sync run's row**: that is a line of a report of what one feed write changed, a record that nothing runs. A job item is work that is claimed, run and retried. |
| `BackgroundJob`, `BackgroundJobTypeDefinition` | Activity | One piece of background work, and what its type is (no table: a list in `packages/shared/domain/static-data/`, read through a port). A job and a sync run each end one of three ways, saved as a status by their owner and shown apart (#4476): **done** (every item was done), **done with item errors** (`COMPLETED_WITH_ITEM_ERRORS`: it finished; some items were not done, each recorded with why; nothing runs it again by itself; where no later run does its work it is on Findings until its failed items are retried or it is closed, #4495) and **failed** (the run itself could not do its work, such as a provider that did not answer; a run that took items and did not one of them is failed too). One failed item never fails the run. The type's definition says what its items are, who runs a failed job again (`rerunBy`: the queue, its schedule, or the person who started it; a type its schedule runs again names that schedule) and that a second run is safe (`safeToRerun`, true for every type). The job itself says why it was queued (`startedAs`: a run of its schedule, a person's own request, or a follow-up to a change), a second fact beside its trigger; it and the type's `rerunBy` together say who runs a failed one again (#4529). |
| `ProviderSyncFindingKindDefinition`, `ProviderSyncFindingActionDefinition` | none; for developers | What a sync finding kind is (the actions it offers in order, the rows of ours it names, the setup check it is, the groups of kinds it is one of), and what an action on a finding is (what it changes, the finding status it sets). No tables: two lists in `packages/shared/domain/static-data/`, each read through its reader. A finding carries its kind's as `kindDefinition`, and a kind points at its actions by code | A finding, which is one problem with its own severity, status and subject; which actions one finding offers now, which `AdminOverrideOffers` works out |

**Platform definitions, league picks; nothing at sport level** (Derek, 2026-11-18, #1844). A
setting that varies between real-world leagues is a named definition the root admin keeps once
for the platform (a tier profile), or one fixed in code between deployments (a pricing profile,
#4427), and each `SportLeague` names one, by foreign key or by its enum code. It is never a per-sport value in the sport registry, nor a per-league copy of the
numbers: two leagues that play alike name the same definition, and changing a definition changes
every league naming it from then on. What a sport is (its scoring, its words) stays in the
registry; what a league chooses does not. A definition any league names can't be deleted, and a
record made with it (a slot's tiers, its prices and its salary cap) keeps what it was made with. Rules that are
not choices (the small-field even split) are a domain function, not a definition.

| Model | On screen | What it is | Not to be confused with |
|---|---|---|---|
| `PlatformTierProfile` | tier profile | A named tier layout (#1844, #2160): how many tiers a set starts with and how many rows each holds, as equal groups or ranges. Each sport league names one for its FIELD sets, and a league offering Clutch Cards one for its PLAYER sets. An event slot records the profile it was last auto-tiered with by key. It describes itself (#2194): a stable `code`, an agent `description`, the root admin's `name`; screens use `tierProfile.<CODE>.name` | The slot's own `SportEventSlotTier` rows |
| `PricingProfileDefinition` | pricing profile | How a field is priced for budget contests (#4427): the budget, the order the field is taken in, and the two values of its price bands (#4428): the field is cut into one band for each pick, each wider than the one above by the first, its middle price stepping down by the second, the middles adding up to the budget. It is no table: the profiles are a list in `packages/shared/domain/static-data/`, one per `PricingProfile`, read through `PricingProfileDefinitionReader`, and a sport league names one as `SportLeague.pricingProfile`. A slot keeps the budget it was priced with as its `salaryCap`; a draft event is priced again by every field sync, and release locks its prices for good, so a later change to a profile never moves a released event's prices | The slot's own prices and `salaryCap`; a `PlatformTierProfile`, which is a table a root admin edits |
| `PlatformScoringProfile` | (not shown) | A composite (#2027): weights of points for every `perUnits` of a stat. Seeded and never edited, since a weight change would change every past score. A sport league names one or none, and a contest records the one it counts | The raw box score |
| `PlatformRatingProfile` | (not shown) | The numbers of a player rating (#2028): a player's average Game score over their team's latest completed Games, a missed Game counting 0, the lowest dropped, a short history filled with the position's baseline. Stored on the roster row by the `RATE_LEAGUE_PLAYERS` job only; PLAYER tiers and prices order by it | A ranking, which the feed sends; a score, which is one Game's |
| `PlatformPointsProfile`, `PlatformChampionshipProfile` | points, championship counting | What each finishing place earns in cups and the league championship, and which finishes the championship counts (All contests or Cup contests) (#2035). A league picks one of each, or keeps custom points of its own | A contest's scoring |

### Contests and entries

| Model | On screen | What it is | Not to be confused with |
|---|---|---|---|
| `Contest` | contest | One league's game on the Season slots it covers: contest type, configuration and scoring | The `SportEvent`s that play those slots |
| `ContestTypeDefinition` | contest type | What a contest type is, the same for every league: its code, a description for agents and root admins, and the type's fixed facts (its format, its board, how an entry is made and entered, what it picks from, what it may cover, its rules' limits). The first of three levels: the definition says what the type is, a `ContestConfigTemplate` is a setup of it we ship for a sport league, and a `ContestConfiguration` is one contest's own settings copied from a template. It is no table: the eight definitions are a list in `packages/shared/domain/static-data/`, read through `ContestTypeDefinitionReader`, and a `Contest` or a template carries its own as `typeDefinition` (`rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read through a port*). It holds nothing a template or a commissioner can set | A `ContestConfigTemplate`, which is one setup of the type; the `ContestType` enum, which is only the definition's code |
| `ScoringFamilyDefinition` | scoring family | What a scoring family is, the same for every sport it scores: its code, a description for agents and root admins, and the facts code asks of it (whether its feed states places, whether it stores golf round scores, whether it stores race results, which tiebreaker its events supply). No table: a list in `packages/shared/domain/static-data/`, read through `ScoringFamilyDefinitionReader`. An event holds only its family's code, and a service that needs a fact asks the reader (`rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read through a port*) | What a family does: the module that scores it, and when its slot is complete (`isSlotPlayComplete`), which are code |
| `ContestConfigTemplate`, `ContestConfigTemplateSlot` | contest setup, contest type card | A seeded starting point a contest is made from, sport-wide or one sport league's own: its contest type, rules, scoring, the slot definitions it lists and its coverage mode, and whether it counts in cups | The contest made from it, which copies what it needs |
| `ContestSeasonSlot` | what a contest covers (a week, a round, a tournament) | One Season slot a contest covers, the only record of what it covers; play order comes from the slot | The Season slot itself, which every contest on it shares |
| `ContestEntryReminderSend` | reminder sent by a commissioner | One press of "Send reminder" on a contest (#4109): the covered slot it was for, when and who. The slot's newest row is what the wait before the next is counted from | Who was emailed, which is the outbox's; the automatic reminders, which write no row here |
| `ContestConfiguration` | contest settings | The contest's rules: roster size, picks per tier, entries per member, counting picks, prizes, and its scoring | `ContestConfigTemplate` |
| `ContestScoringConfiguration` | (not shown) | A template's or contest configuration's scoring, one per owner and never shared, its `kind` saying which (#2018, #4044): its scoring definition, with that definition's typed settings row when it takes settings, and its `ContestScoringTiebreaker` child; all copied from template to contest at creation | `ContestRulesConfiguration`, how an entry picks |
| `ContestRulesConfiguration` and its settings rows (`ContestRulesTierPicks`, `ContestRulesBudgetPick`, `ContestRulesRandomDraw`, `ContestRulesPickEm`, `ContestRulesSurvivor`, `ContestRulesSquares`) | contest rules | A template's or contest configuration's rules, one per owner and never shared, its `kind` saying which (#2120, #4044): its contest type and the one settings row of that type (a bracket has none), held to the type by a scoped key and checks; copied from template to contest at creation. A survivor's lives and team reuse are stored resolved, never inferred on read | `ContestScoringConfiguration`, how picks score |
| `ContestEntry` | entry | One lineup a squad submits to one contest. A squad may hold several (`entryNumber`) | The squad itself |
| `ContestEntrySlot` | entry status (submitted, not submitted), tiebreaker | An entry's draft or submitted status, and its tiebreaker guess, for one covered slot (#2016) | The entry itself |
| `ContestEntryPick` | pick, lineup | One field row chosen on one entry (a roster pick). An entry picks a participant at most once (#2042) | A `SportEventParticipant`, which it points at |
| `ContestEntrySeasonTeamPick` | pick | A Season's team held by one entry of a whole-Season contest (#2971): no one event's field row, and read in each covered event as that team's row there. Written by the draw, or by a member's tiered or budget pick (#3075), which names the team's field row in the first covered slot's set. |
| `ContestEntryPickResult`, `ContestEntrySeasonTeamPickResult` | counted, dropped | How a roster pick settled in its event (#3970): whether it counted under the contest's best-N rule, and the value it was scored at. Written by settlement with the event's slot standing, replaced on a Re-settle; a pick whose event is not settled has no row. A Season-team pick has one per covered event | The participant's score in the event, which is the event's and moves with a correction |
| `ContestEntryRoundMatchPrediction` | game pick, pick | A prediction entry's pick of one game: the side and team it says wins, or the play-in-fed seat it picks, with a confidence value in a confidence pool. A pick on a game the feed postpones or moves to another slot is voided (`voidedAt`, `voidReason`, #2016): it stays, shown as voided, and counts for nothing | A `ContestEntryPick`, a roster contest's lineup pick |
| `ContestSquaresGame`, `ContestEntrySquare`, `ContestSquaresDraw`, `ContestSquaresWinner` | squares game, box, numbers, winner | A squares contest's one Game (#711); one claimed box of its grid, held by an entry; its drawn digits (`rowDigits` side 1's, `columnDigits` side 2's, with the seed); and, frozen at settlement, each scoring moment's winning box and entry, or none | A pick: a box picks no team |
| `ContestEntrySlotStanding` | week's result, event result | An entry's result in one covered slot, frozen when that slot settles (#2016): a pick'em week's winner. It saves the week's correct pick count and, in survivor, its `ContestEntrySlotSurvivorStanding` (outcome, cause, lives lost) (#3969) | `ContestEntryStanding`, the contest total |
| `ContestEntryStanding` | standings, final result | An entry's contest total, frozen when the contest settles, with its correct pick count and, in survivor, its `ContestEntrySurvivorStanding` (weeks survived, week out); read instead of recomputing, so a later correction never silently rewrites it | `SportEventParticipantStanding`, a field row's place in the event |
| `SportLeagueCupDefinition`, `Cup`, `CupStanding` | cup, "2026 PGA TOUR Season Cup", Clutch Cup | A cup a sport league's Seasons can have, what it covers and counts (#2036); one league's cup for one definition in one Season, made with the first contest that counts in it, its standings worked out on read from the frozen places of the contests it counts, crowning on its own once the slots it covers are over and those contests are final; and each squad's frozen place once crowned | The league championship, which counts a championship year |
| `ContestSquadFinish`, `LeagueChampionshipYear` | league championship, "2026 Derek's Pool Cup" | One squad's finish in one settled contest, with the points it earned then (#863, #2022), written at settlement and replaced on a Re-settle; and a league's closed championship year, written once every Season of that year has finished and every contest in it is final, never reopened (#2021). A squares contest has no finish | A cup, which counts one Season of one sport league |

### Words that mean more than one thing

- **Team**: on screen, a `Squad` ("My team") and also a `SportLeagueParticipant` whose `participantType`
  is `TEAM` (the sport vocabulary's word). Copy keeps the two apart by context, and rewords a
  sentence that could mean either. In code and contracts, the user's group is always a
  `Squad`, never a team.
- **League**: the office pool is `League`; a real-world league or tour is `SportLeague`.
- **Slot**: a model word, never shown on screen. Screens say what the slot is (week 14, the
  Divisional round, the Masters), read from its kind's display string or its proper name. A
  pick's `lineupSlot` is its place in the lineup, not a slot.
- **Season, year**: a Season is one real season of a sport league (`SportLeagueSeason`); its
  `championshipYear` is the year its title is won. A league's **championship year** groups the
  contests of a year across sport leagues. A cup's year is its Season's championship year
  (#2516). None of them is "the current year" from a clock. Used to mean a bare number (a league's
  "current year", `currentEventYear`, and an event's year); now a Season is a row (#1917).
- **Event**: a `SportEvent`, which can cover several slots (a whole postseason). An "event
  page" (`EventPage`, `/play/...`) is a curated public page for one event a fan would name.
- **Round**: an event's scoring unit (`SportEventRound`), a knockout round (a slot of kind
  `QUARTERFINAL` and so on, one round each), and one golfer's round (their side result in that
  round's FIELD Game, #2008).
- **Match, game**: a Match is a meeting of sides; a Game is one game played in it. A best-of
  series is one Match of up to seven Games, and a tie over two legs one Match of two. On screen both are often "game".
- **Selection, pick, draft** (#544): **selection** is the picking process (`SelectionStatus`,
  the `selections` module and `/api/v1/selections` routes); the **selection room** is the screen
  where an entry's picks are made. A **pick** is one participant chosen, the `ContestEntryPick`
  record, or one game's pick. **Draft** is not a process name: it survives only as `DRAFT`, the
  first status of a `SportEvent`, a `Contest` and a `ContestEntrySlot` (not yet released,
  opened, or submitted). There is no snake draft contest type.
- **Contest type** (#2192): `ContestType`, one value per contest we offer (`TIERED`,
  `BUDGET_PICK`, `RANDOM_DRAW`, `CLUTCH_CARD`, `PICK_EM`, `BRACKET`, `SURVIVOR`, `SQUARES`), on
  a contest and its template as `contestType`. It was `SelectionType` until #2192; "selection"
  now names only the picking process. The contest format (`ROSTER`, `PREDICTION`, `SQUARES`) is
  a grouping the type decides, never stored.
- **Clutch Card**: the contest type `CLUTCH_CARD`, played on the team league itself.
  Used to mean a stat pool sport league per playoff round, synced from its parent league; now
  there are no such leagues, and a card covers the parent league's slots (#1917).
- **Member**: a league member (`LeagueMembership`) or a squad member, which is the same as a
  squad owner (`SquadMembership`).
- **Player / golfer**: a `SportLeagueParticipant`, never a league member.
- **Horse, runner**: a horse racing `SportLeagueParticipant`, and on a race's field a
  `SportEventParticipant`. The jockey is not stored: neither a participant nor part of the result
  (#2008).
- **Driver**: an auto racing `SportLeagueParticipant`, one per person in each series they race in. An
  auto racing result names only the driver.
- **Series**: what auto racing calls a `SportLeague` (NASCAR Cup Series, IndyCar, Formula 1),
  and running too (World Marathon Majors (men), World Marathon Majors (women)); and in team
  sports a best-of Match.
- **Rider (cycling)**: a cycling `SportLeagueParticipant`, not horse racing's jockey: a cycling result
  names only the rider. A rider who abandons mid-race is a `DID_NOT_FINISH` result, not a
  withdrawal.
- **Tour (cycling)**: what cycling calls a `SportLeague` (UCI WorldTour, UCI Women's WorldTour).
  A Grand Tour (the Tour de France) is one `SportEvent` with one round; its result is the final
  overall classification, and its stages are not rounds.
- **Runner (running)**: a running `SportLeagueParticipant`, one of a marathon's elite field. Horse racing
  also says "runner" for a horse in a race; the word is the sport's vocabulary, not a model. A
  running result names only the runner, and a runner who drops out is a `DID_NOT_FINISH`
  result, not a withdrawal. A marathon is one `SportEvent` with one round.
- **Scratched, withdrawn**: a runner taken out of a race before the start is a field row whose
  `status` is `WITHDRAWN`; horse racing shows it as "Scratched". A runner that did not start is
  a result (`DID_NOT_START`), which also leaves it `WITHDRAWN` in the standing.
- **Withdrawn after the draw, replacement** (#704): in any bracket sport, a field member who
  withdraws before their first-round match gets the status `WITHDRAWN` and a replacement (a
  tennis lucky loser) gets a field row of its own in that bracket place; a bye's place is not
  replaced. "Withdrawn" in scoring means `WITHDRAWN` and named by no match. Picks stay on the
  withdrawn row and score as a first-round loss; they never move to the replacement. After the
  match starts a withdrawal is a walkover result.
- **Official**: a race's result counts for contest scoring only once its Game is `COMPLETED`.
  Until then its places are provisional.
- **Dead heat**: runners who share a finishing place. Both take that place's full points, and
  the next place is skipped (1, 2, 2, 4).
- **Bracket, seed, play-in, bye**: the bracket is the event's matches, laid from the Season
  seats. A **seed** is a team's place in its seed group, held by the Season seat. A **play-in**
  is a `PLAY_IN` slot: its winner goes into a main-round seat (the NCAA's First Four) or onto
  another play-in match (the NBA's), by its links; no field row stands for a pairing (#2184). A
  side with no team is filled by an earlier match's winner; a team with a **bye** is seated
  straight on a later slot, with no match feeding its side. A slot whose `pairing` is
  `RESEEDED` **reseeds**: the round before's winners go to no fixed match, and the feed or a
  test's admin places them by seed within their group (the NFL's Divisional round). The pairing
  is the slot definition's, never the league's.
- **Active**: a squad's and a league's `status` `ACTIVE` (present in normal views), a field row's status
  `ACTIVE` (still in the event: not withdrawn, eliminated or disqualified), and the contest
  status `ACTIVE` (its first covered slot has started and it has not settled). Different things.

---

## 3. League Membership Is Squad Ownership

On screen a squad is a "team", never a "squad"
(`rules/poolmaster-webapp-rules.md` §1 *A Squad Is a Team On Screen*); this section says
"squad" because it describes the model.

A user is in a league **because** they own a squad in it. The edges are one unit: every active
league membership has exactly one active squad membership in that league, and every way of
ending one ends both. The invariant and its enforcement are
[domain-model-conventions-rules.md](domain-model-conventions-rules.md) §12 *Membership and
squad membership are one unit*. What follows is what it means for the product.

- **There is no "remove from league" separate from the squad.** Removing an owner from their
  squad, removing a member from the league, and inactivating a squad all end the same unit.
- **A squad left with no owner is inactive, and its pending co-owner invitations are revoked.**
  However it happens (inactivating the squad, or removing its last owner from the league), the
  invitations close with it, so none can revive the squad and none keeps its address from
  being invited to another squad. Replacing a sole owner is a hand-over, not an ending: the
  squad stays active and its invitations stay pending.
- **Remove Owner needs another owner.** A squad with one active owner refuses it
  (`SQUAD_OWNER_REMOVE_REQUIRES_MULTIPLE_OWNERS`); the answer is to inactivate the squad.
- **Inactivating a squad is soft.** Commissioner or root admin only. It ends every owner's league
  membership, revokes the squad's pending co-owner invitations, and keeps the squad, its
  entries and its history. It is undone by inviting an owner back: accepting restores the
  original squad with its history.
- **Deleting a squad is hard, and rare.** Root admin only, and only once the squad is inactive. It
  removes the squad with its entries, picks, memberships and invitations. It exists to clear
  QA residue, not to remove real members' squads; copy should not suggest otherwise.
- **Nothing here touches the user's account.** Ending a membership never inactivates,
  deletes or signs out the user; they can still sign in and accept another invitation.
  Account actions are the user's own or a root admin's —
  `rules/poolmaster-webapp-rules.md` §2 *Role Scopes*.

---

## 4. The Verbs

What the phrases people use mean in the model. Status names are the enum values; the
operations and their codes are in `docs/DOMAIN-OPERATIONS.md`.

| Phrase | What happens in the model |
|---|---|
| **create a league** | Writes the `League`, a `COMMISSIONER` `LeagueMembership` for the creator, and the creator's first `Squad`, in one request. The commissioner membership is the only record of who runs the league |
| **join a league** | Accept a `LeagueInvitation` (email or link). Creates the `LeagueMembership` and the user's `Squad` with them as owner, or restores the squad they had before |
| **invite a co-owner** | A `SquadOwnerInvitation` to one active squad, sent to one email address. It is accepted through the link in the invitation email, by signing in with that address or signing up from the link; they become an owner (and league member) then, never before. Refused to someone already in the league |
| **sync** | Every active league gets its data through a provider, a licensed feed or the push provider; a league with none stays off (`workflow-rules.md` §1 *One global solution, never one sport's*). The sync reads a league's Season through its provider mapping, creates its events for the slots its templates cover with their fields, rounds, matches and Games, and keeps them current. An event links to its provider by a `SportEventProviderMapping`, which only the sync writes (#2004); an event an admin makes has none and is a test event. What the sync cannot place it raises as a `ProviderSyncFinding` (`docs/LIVE-SPORTS-DATA-SYNC.md`) |
| **status bubbles up** | A Game's status comes from the feed; a Match's from its Games; a Season slot's from its Matches (one rule per scoring family); an event's from its slots; a Season competition's and phase's from their slots (`architecture-rules.md` §4 *Status bubbles up in the writer's unit of work*). A COMPLETED slot is final |
| **release an event** | A root admin, or for a synced league the automatic release within its `autoReleaseDaysBeforeStart` window before its next slot to start (#1823, #2049), moves a `SportEvent` from `DRAFT` to `SCHEDULED`. Until then commissioners cannot see it. It is judged on the event's next slot that has not started: a late release serves only the slots still to start. Needs a loaded field with every active field row tiered and priced (#93), no empty tier, a complete bracket (match sports) and, inside the window, seeds on every seat when a slot pairs by seed; the automatic release also needs its rounds scheduled, every active field row linked to the provider and an active contest setup on the league; locks the slot's tiers and prices for good. A draft takes no results while its bracket can still change, but a draft that plays only rounds of games (every slot a week of games or a group matchday) takes the feed's results: its slots follow its Games and the event stays a draft (#3278) |
| **create a contest** | A commissioner creates a `Contest` from a template (a contest setup) on its sport league's slots that have not started: one slot of the commissioner's choice, every listed slot of one event, or a starting slot and every later listed slot, by the template's coverage mode. It is born `DRAFT`, seen only by commissioners, and its covered slots are resolved then; its settings, event and starting slot stay editable until it opens |
| **open a contest** | Commissioner moves it `DRAFT` → `OPEN`. Members can now see and enter it; its name, settings and covered slots are locked with no undo |
| **enter a contest**, **create an entry** | A squad owner creates a `ContestEntry`, with a `DRAFT` `ContestEntrySlot` for each slot it submits, numbered after the squad's highest entry in that contest. Only while the contest is `OPEN` and its first covered slot has not started: nobody joins a contest already being played |
| **make picks**, **pick a golfer** (or horse, driver, team, player) | Add, swap or remove `ContestEntryPick`s on an entry in the selection room. Tiered and Clutch Card: the configuration says how many picks come from each tier of the slot's set; budget pick: the roster size and salary cap bound the picks; random draw: none, the draw deals them |
| **pick a game**, **make game picks** | In a pick'em contest, save the side an entry says wins each game of a week (`ContestEntryRoundMatchPrediction`), and in a confidence pool a value from 1 to the week's number of games. Each pick saves on its own while the week is a draft; a game's first pick takes the highest value still free, and choosing a value another pick holds swaps the two; a value may repeat until submit. Each game's pick locks at that game's lock (its Game 1's `locksAt`, #3078; never its kickoff or feed status) and is revealed to the league then (`areMatchPicksOpen`, `areMatchPicksRevealed`); a game with no lock yet takes no pick. After the week's first lock a submitted week stays submitted: a pick on a game still to start can be swapped to the other team, but not cleared |
| **submit an entry** | Submits one covered slot's picks: that slot's `ContestEntrySlot` goes `DRAFT` → `SUBMITTED`, refused unless the lineup is complete. Only submitted slots count on the leaderboard and in settlement. A later change that leaves the lineup short sends it back to `DRAFT`; a slot left unsubmitted at its lock scores nothing. In a pick'em contest the week is submitted once every game is picked (with confidence values 1 to the week's confidence count, each once: its covered games, a postponed or moved one included, whose voided pick keeps its value, and a game cancelled after the entry gave it a value, #2674), and a week still in draft at its first lock can no longer be picked or submitted |
| **lock a contest**, **entries close** | There is no lock action: a contest locks at its first covered slot's lock (`locksAt`, Poolmaster's own time, #3074), which the lock-time writer sets from the feed's start by the sports league's lock profile and freezes once it passes (#3078). Entries are created, renamed or left only while the contest is `OPEN`, undrawn, its league is active (#2692) and that lock has not passed (`areContestEntriesOpen`; the reads answer it as `entriesOpen`, #2881). Picks change while the contest is `OPEN` or `ACTIVE` and their slot's lock has not passed; in a contest picked game by game a submitted slot's stay open until its last game locks. One rule answers it for a viewer and an entry, and every save and read asks it (`slotPicksRefusal`, #4110). A slot with no lock yet takes no entries or picks. The feed's status never locks a contest, and a start that moves after the lock reopens nothing. A test slot has no feed, so a root admin who starts it by hand, or completes it before it started, is its start: its posted start and its Games' kickoffs still ahead move to that moment, and its locks pass in the same request (#3078). Draws (Sweepstakes, squares) run at the lock. Every screen and reminder shows this one lock as the API answers it, never a time of its own (#3079): the contest read's `locksAt`, each covered slot's `closesAt`, each game pick's `locksAt` ("Locks …"), an event page offer's `closesAt`; the contest's `startsAt` is the real first start, shown apart as the game's time. Settings locked earlier, when the contest opened |
| **start**, **go live** | The contest's first covered slot reaches its lock (`locksAt`, #3078; whatever the feed's status says) and the `OPEN` contest becomes `ACTIVE`. **Picks are revealed** slot by slot: a slot's picks are visible to the league once it locks; before it each entry's owners see only their own |
| **scores come in**, **score a round** | The feed's scores, positions, period scores and box scores are written to Game side results and stat rows by the sync, and standings and player scores are worked out from them. Scoring stops at the event's scheduled round count; playoff holes are not a round |
| **unplayed round** | In contest scoring only, a round a golfer did not play (cut, withdrawn, disqualified, or the event ended) adds the contest's `unplayedRoundToPar` to their to-par (+8, an 80 on a par 72, as every golf template presets it), never read off the course's par. A round the feed called off (its FIELD Game CANCELLED, #3359) is no golfer's unplayed round and counts for nobody, strokes played in it included. The rounds are the event's own Round rows (#3523); a completed event's round nobody scored or called off counts for nobody either, and raises EVENT_ROUND_NOT_SCORED for an admin. The event's own standing keeps the golfer's real score, with no penalty, over the same rounds: a called-off round's strokes count there for nobody either (`isRoundCalledOff`, Derek 2026-12-22, #3529), as tours cancel an abandoned round and stand on the rounds completed. A root admin calls a round off the same way (#3700, `POST /events/{eventId}/rounds/{roundNumber}/call-off`): its Games are CANCELLED by the family's own call-off write, as one GAME_STATUS correction per Game on a synced event, so it counts for nobody exactly as the feed's call-off does, until the feed agrees or the admin removes it; a family with no called-off round (races) refuses with ROUND_CALL_OFF_NOT_SUPPORTED |
| **correct a score**, **enter a result** | Results and box scores come from the feed. A root admin who replaces one on a real event makes a correction, an `AdminOverride` with a required note, which the next sync holds and flags if the feed disagrees (`domain-model-conventions-rules.md` §17 *A fed value and an admin's override*). Corrections are exceptions. A Game's score is entered one side at a time, as that side's line: its periods and its final, each its own override with one note (#3284). A test event's results come as loaded documents of the `TEST_DATA` provider, never a whole-result write (#3290). Facts no feed states, such as playoff seeds and the games of a slot the feed names no place for, are entered by a root admin on real events (the `set-bracket-seeds` skill) |
| **load test data** | The "Load test data" workflow sends committed document sets of last season, re-dated by whole weeks, to QA or a local site through the `TEST_DATA` provider's load route, as a root admin would load them; a league takes its feed or test data, never both. Real events and fields of a fed league come only from its feed (`docs/PROVIDER-DOCUMENT-LOADING.md` *Loading the committed sets*) |
| **cancel a game**, **cancel a slot** | The feed cancels a Game (a postponed NFL game called off); a cancelled game is dropped from its week. A single game's status is a fed fact followed both ways (#3748): the feed's cancel cancels its match with it, and a game the feed called off and then lists scheduled, postponed or under way is put back where it lists it, both through the single game's status owner; a root admin's cancel held as a correction is kept until the feed agrees or it is removed, and a final always reverses a cancel. A Season slot is `CANCELLED` from the feed or by a root admin; a cancelled slot counts for nothing (*Not in the model* below) |
| **postpone or move a game** | The sync marks a Game `POSTPONED` before it begins, or moves it to another slot's Game (`movedToGameId`, the provider's id going with it). A game pick on a postponed or moved game is voided: it stays on the entry, shown as voided, and counts for nothing. A postponement or move never reopens a locked contest or game: a lock that has passed stays, and one still ahead follows the new start, or keeps its old time when the game has no new date (#3078, #2701 reversed) |
| **seed / load / refresh the field** | The field sync adds field rows from the feed and replaces each one's ranking, odds and withdrawal the provider reports; seeds are the Season seats', from the feed where it sends them, else entered (`set-bracket-seeds`). All act on `SportEventParticipant` rows |
| **settle** | When a covered slot completes, each contest on it freezes a `ContestEntrySlotStanding` for every entry that submitted it. Once every covered slot is `COMPLETED` or `CANCELLED`, or a survivor contest has one entry left or none (#4625), each entry's total is frozen as its `ContestEntryStanding`, the league championship finishes are written, and the contest becomes `COMPLETED`. A later score correction does not change a settled result until a Re-settle applies it: it raises `RESULT_CHANGED_AFTER_SETTLEMENT` and the slot's results revision, which makes the slot's contests due again, so the slot's one settle job settles them again by itself half an hour later and tells the root admins (#3060, #4553). Entries can tie. In a pick'em contest each week's settled place 1 is that **week's winner** (#717). Settling saves every fact the entry and its picks own as decided at that moment (#3969): each pick's result (`CORRECT`, `BUSTED` or `PUSH`), the points it earned and the team it stood for (a play-in seat's filler), each standing's correct pick count, a survivor entry's week outcome, what decided it and lives lost, and its weeks survived and week out, a bracket entry's champion pick, and each covered slot's tiebreaker actual and the games it counted. A roster pick's result (#3970) is `COUNTED`, `DROPPED` or `NOT_SCORED` in the event, with the value it was scored at under the contest's scoring definition, so an entry's counted values add up to its settled total; for a to-par golf contest that value equals the golfer's total to par. It is a row of its own beside the pick (`ContestEntryPickResult`; `ContestEntrySeasonTeamPickResult`, one per event, for a whole-Season contest's picks), while a game pick's result is on the pick: a game pick settles to a handful of values, saved by a fixed few updates, and a roster pick's value differs per participant, which only a multi-row insert saves in a fixed number of statements. The settle step is their one writer; a Re-settle of the slot writes them all again together, and nothing works them out on read. The entry owns no score, odds or spread, so settling never copies them. A settled board, email or recap shows these saved facts and no game score (#4052): a settled survivor week says survived or out, and a settled pick'em week who won each game. A survivor week depends on the weeks before it, so a week cancelled after a later one settled settles that later week again where it brings an entry back in or gives back a life |
| **crown a cup**, **close a year** | Neither is a button. A cup crowns on its own once the slots it covers are over and every contest it counts is final, freezing each squad's `CupStanding`; a league's championship year closes on its own once every Season of that year has finished and every contest in it is final |
| **inactivate / delete a squad** | §3 above |

### Not in the model

- **Money changes hands outside PoolMaster.** Prize definitions describe the payout; nothing
  pays it.
- **A contest cannot be cancelled, and an entry cannot be made inactive.** A contest is
  `DRAFT`, `OPEN`, `ACTIVE` or `COMPLETED`; an entry slot is `DRAFT` or `SUBMITTED`.
- **A cancelled slot, or a slot no event plays, counts for nothing.** It is settled with no
  result for anyone, adds nothing to any total, and never holds its contest open: a slot no event
  plays that a root admin finished (#2644) settles its contests still `OPEN` too, since no event
  can take them live (#3625). A contest whose covered slots are all cancelled or played by no
  event ends `COMPLETED` with no scores.
- **A league has no join policy.** Every join is through an invitation.
- **No multi-event field pools.** A tiered, budget or sweepstakes contest covers one event; only
  pick'em and survivor span events, through a starting slot over a Season's weekly events. The one
  exception is a whole-Season contest (SEASON coverage, #2971): its teams are the Season's own,
  known before the first slot, dealt (a sweepstake) or picked once (tiered or budget, #3075, from
  the first covered slot's set, which must value every Season team) and scored in every covered
  event, best N in each event and summed. The
  sync loads a season's schedule ahead but a tournament's field only days before it starts, so a
  pool over four majors would take every pick from the first major's field. A season across the
  majors is the Majors Cup or the Grand Slam Cup, which sum the per-major contests. If a
  multi-event field contest is ever wanted, it takes one set of picks made once from fields
  known at pick time, and is built only if it needs nothing special to set up.
- **A team playoff's tiers hold at least four teams, and an entry picks 2 to 4.** In a tiered contest
  on a team playoff an entry picks one team from each tier, 2 to 4 in all, and no tier holds fewer
  than four teams when every place in the field is filled (Derek, 2026-12-31, #4367): with a tier of
  two, half the entries share a pick. It is one rule for every league; the league names a tier
  profile that meets it, and naming one that does not is refused
  (`PLATFORM_TIER_PROFILE_TIER_TOO_SMALL`, `findThinPlayoffTier`). Individual sports are not under it.
- **A contest's coverage is fixed when it is made.** A template lists slot definitions, never a
  whole phase (a contest on an open phase could not say which slots it was played on), and no
  handler adds a newly created slot to an existing contest. A later change to a league's
  structure or a template reaches only future contests. A template phase coverage row is the
  fallback if a trophy's identity ever needs to survive a structure change.
- **Results come from the feed, and a root admin can correct one.** The feed writes a real
  event's results, box scores and status; there are no result panels or uploads as a way of
  running a league, and a league with no provider is not offered. A feed failure raises a
  `ProviderSyncFinding`. Where the feed is wrong, late or silent, a root admin fills or corrects
  the value as an admin override, with a note, and the feed and the override co-exist by one
  rule for every fact (`domain-model-conventions-rules.md` §17 *A fed value and an admin's override*;
  Derek, 2026-12-14, replacing "no manual result entry" (formerly ADR 0013), the two
  waived-finding exceptions, and the 2026-12-10 decision of #3059 that limited the participant
  edit to admin-owned columns).
  Overrides are exceptions, not a second way of entering results. Test events get their results
  from test data. Facts no feed states (playoff seeds, a slot's games the feed names no place
  for) are entered, and are not results.
- **History reads only what settlement saved, never the in-season model (#3969).** A settled
  result, leaderboard, history page, trophy or cup reads the saved standings, pick results,
  points and tiebreaker actuals; it never reads a game, match, score, odds or spread to work one
  out again, and no read fills in a saved value that is missing. A settled board may still name
  the games its picks were on (who played, when, who won), never their scores (#4052), and a settled
  week's pick sheet shows each pick's saved outcome and points, not one worked out again (#4064). The in-season model (games,
  scores, open picks) serves live boards and the pick sheets of weeks still being played only. A changed score reaches a settled
  result only by a rescore and the slot's Re-settle, which writes the saved facts again.
- **A correction after settlement re-settles the slot by itself, and the root admins are told
  (#3060).** The feed's new value is always stored and settled results stay frozen until the
  Re-settle: a changed result or player's stats in a settled slot (`RESULT_CHANGED_AFTER_SETTLEMENT`,
  `STATS_CHANGED_AFTER_SETTLEMENT`) raises the slot's results revision in the write that stores it
  and queues the slot's one settle job half an hour out, so a burst of corrections settles once
  (#4553). A re-settle is a run of that job, the same whatever queued it: each contest keeps the
  revision it last took the slot in at, and is due on the slot while that is lower than the
  slot's own. It settles every contest due on the slot again (finishes, medals, cups, the
  Championship), tells the league's commissioners when what a contest had saved changed (once a
  day per contest and slot), and emails the root admins how it ended, once per slot and revision.
  A slot whose games no longer complete it (`SLOT_CHANGED_AFTER_COMPLETED`), and whose status no
  root admin set by hand, keeps its saved results and stays due: the root admins are emailed that
  it needs them, its findings stay open, and the result that completes its games again is itself
  a correction, which queues the job again. When some contests were not settled again, the root
  admins are told which and the findings stay open. A root admin's own Re-settle from the
  findings page raises the revision and runs the same job at once; pressed while one waits, it
  joins that one. A correction that lands while the job runs raises the revision again, so its
  contests stay due and its finding stays open for the next run. Contests in a championship year that has closed are never settled again, so history
  is final from then on.

---

## 5. Deferred Concepts

Shapes agreed so that later work uses them, but not built now:

- **Team-cup lineups** (`…GameSideLineupPlayer`): which players played for a side in one Game,
  such as a team match-play pairing. Built when match play is synced.
- **Injuries** (#1934): a player's availability. Until then injured and reserve players stay
  pickable. If wanted, they come as a fed roster-row status that is shown only and never
  blocks a pick.
- **More college conference tournaments** (#2155): only the men's tournaments of the Big East,
  Big Ten, ACC, SEC and Big 12 are set up, each a competition in the league's
  `POSTSEASON_CONFERENCE` phase offering brackets only. Women's tournaments and other
  conferences are added as rows when wanted; conference membership is always the Season's
  conference rows, never a typed team list.
