# Loading test data

How test data gets onto a QA or local site: test sport leagues, players, "Test-" events and
fields, brackets and results, for trying contests by hand. Real events, fields and results never
come from one of these files: every enabled sport league is synced from its provider
([`LIVE-SPORTS-DATA-SYNC.md`](LIVE-SPORTS-DATA-SYNC.md)), a league with no licensed feed from the
provider documents a root admin loads
([`PROVIDER-DOCUMENT-LOADING.md`](PROVIDER-DOCUMENT-LOADING.md), #3282), and a league with no sync
stays off (#1850). Setting an event up and running it by hand, from release to results, is
[`EVENT-SETUP-PROCEDURES.md`](EVENT-SETUP-PROCEDURES.md) (and, for races,
[`RACE-SETUP-PROCEDURES.md`](RACE-SETUP-PROCEDURES.md)). Where a test data file's last-season
facts come from is [`SPORT-DATA-SOURCES.md`](SPORT-DATA-SOURCES.md).

## Loading test data

> **Retiring.** This loader is replaced by committed document sets loaded through the `TEST_DATA`
> provider ([`PROVIDER-DOCUMENT-LOADING.md`](PROVIDER-DOCUMENT-LOADING.md) *Loading the committed
> sets*), and is deleted once every file is a set. On QA, *Load test data* sends the sets, and *Load test data (old files, until #3290 D)* runs this loader.

Every file in `packages/core-api/scripts/seed-golf/` is test data: last season as played, with
made-up odds, loaded a few re-dated "Test-" events at a time. It goes in through the same admin
API as the Manage screens, and no migration, deploy or reset loads it. Every run reads the
site's environment from `/version` first and refuses anything but QA or a local or test site.

A league switched off for want of a feed keeps its file, and the file still loads: the loader
signs in as a root admin, who sees inactive leagues, so its events can be tried by hand while
members never see them. The league comes back on by migration once a provider feeds it (#2072).

- **QA:** a league with a committed document set loads through *Load test data*
  ([`PROVIDER-DOCUMENT-LOADING.md`](PROVIDER-DOCUMENT-LOADING.md) *Loading the committed sets*).
  A file not converted yet, and test players with contests (`with_participants`), load through
  *Actions → Load test data (old files, until #3290 D) → Run workflow*, with the `file` (a path
  inside `packages/core-api/scripts/seed-golf/`) or `all_test_data`, and the `mode`. It signs in
  as the E2E root admin.
- **Locally, until this loader is removed (#3290):** with the API running, `POOLMASTER_SEED_BASE_URL=http://localhost:3000
  POOLMASTER_SEED_ADMIN_IDENTIFIER=<root admin> POOLMASTER_SEED_ADMIN_PASSWORD=<password>
  npm run seed:golf -- --file golf-2026.json --mode apply`.

**Rebuilding QA** is now [`PROVIDER-DOCUMENT-LOADING.md`](PROVIDER-DOCUMENT-LOADING.md) *Rebuilding
QA after a reset*. With this loader, locally: reset the database, turn on each synced league's
sync and let it run, then run the loader. The sync puts the real events and fields on first, creating each feed
participant it does not know; the load then finds those participants by their feed ids rather
than creating a second (*Feed ids* below). Reset QA only on the owner's word.

**Dry run first.** `dry-run` (the default) reads the site and lists, per sport league,
player, event, field and bracket, what applying would add, update, skip, or leave as a conflict. It
writes nothing. The workflow's summary shows the list with the file's scope and sources.
`apply` writes it.

**What a run changes.** It compares the file with the site and fills in the difference:

- A missing sport league, player, event or field entry is added. A player new to the
  league joins at the file's ranking; one already on it keeps the ranking it has.
- A draft test event's field, odds, tiers, prices and stored scores are filled in; a run that
  stopped part-way is finished by the next.
- A stored event is found by its name alone. A released event is never loaded again, beyond
  the results of games played since (*Results go in as the games are played* below); a draft's
  dates are its test slots', so a run never moves them (#1863).
- A file only changes what its envelope's `contents` names.

Running the same file again lists everything as a skip.

**Feed ids.** A test player may carry `feedIds`, the provider's id for that team or player keyed
by provider code (`"feedIds": { "BALLDONTLIE": "18" }`), the provider's raw id, never prefixed,
as the provider's sync stores them ([`LIVE-SPORTS-DATA-SYNC.md`](LIVE-SPORTS-DATA-SYNC.md) *Participants*). The run
reads the `Provider` rows once (`GET /api/v1/providers`; a code with no row stops the load), then
reads each named provider's feed ids for the player's sport league once
(`GET /api/v1/participants/provider-mappings?sportLeagueId=…`) and takes the participant a player's feed id is
mapped to before any match by key or name, so the sync's participant is the test player too,
whatever the file calls them. A feed id no participant holds yet is bound to the player's
participant (`PUT /api/v1/participants/{id}/provider-mappings`), so a later sync fields that row
instead of creating a duplicate; the report lists each as "feed id … bound". A file that gives
one feed id to two players of one league is refused. A feed id names one participant per sport
league (#1853). Feed ids go on participants only, never on a "Test-"
event: a real game id would let the live score poll write real results onto it. They are added
as each provider serves them, league by league; a player with none is matched by key, then
name, as before.

**Brackets.** A file of a sport played as a bracket, with `BRACKET` in its `contents`, may
give each event its `matches`: each match's number, round, its two `sides` (#2184), side 1 and
side 2, each with a player key from the event's field (`null` where an earlier match's winner
fills the side) and its `homeAway` for game 1 (`NONE` for both at a neutral site, else one
`HOME` and one `AWAY`; a synced game has its away team on side 1), whether it is on a neutral
site, its `scheduledAt`, and `advancesTo` (the round, match and `sideNumber` its winner moves on
to; `null` for the final), and its `seedGroup` (the code of its region, conference or draw
quarter in the event's competition, such as `REGION_1` or `AFC`) where it has one; a code the
competition has no group for is refused. An event whose groups take a name each Season (March
Madness's regions) gives them in `seedGroupNames`, code to name (`{ "REGION_1": "South" }`), which
the run sets on the event's Season. A bracket played over several slots names each round's slot
definition key in `roundSlotKeys`, round 1 first and FINAL last, in place of `slotKey`; the run
makes a test slot of each and plays round n in the nth (#2006). Each round's slot runs from
its first game to a day after its last, rolled with the event and never past its end, so a
pick room locks when its round starts as it does on a real slot (#2696); a round with no game
times takes the whole event's dates. Whether it reseeds is its slots'
`pairing` (the NFL's are `RESEEDED`), so a reseeded file gives its first-round games
`advancesTo: null` and sets no rule on the sport league. A field entry may give its bracket `seed` (1-16 in each
March Madness region) where the seed is not its place in the field. A team on a play-in seat
with no seed line of its own (the NCAA's First Four) gives `playIn`, the play-in slot's game
(`matchNumber`) and side it starts on, in place of `seed` and `seedGroup`, and the event's
`playInLinks` give where each play-in game's winner goes: `{ matchNumber, toSeedGroup, toSeed }`,
the main-round seat of that seed in that group, which no field entry holds. The run seats the
play-in teams and sets the links through the Season play-in links route, as a root admin does
(#2423); a play-in game with other than two teams, or other than one link, is refused. A seated
event's bracket is laid out as its seats are (the NCAA's region n plays games 8n-7 to 8n of the
round of 64, the better seed on side 1), so the games a play-in feeds line up with the seats its
links name. The run refuses a bracket the bracket endpoint would refuse, before any
write.

**Box scores.** A team sport's test seed may add `BOX_SCORES` to its `contents` (test data only,
so with `RESULTS`; #2031). Its league then lists `rosterPlayers`, the individual players its box
scores name: each with a `key`, `name`, `countryCode`, `feedIds` as above, and `team`, the key of the
league's team (one of its `players`) they played for in the file's games. An event's `boxScores`
give each decided Game's lines by `roundNumber`, `matchNumber` and `gameNumber`: one line per
player with a stat, naming the roster player's key and each stat by its `SportStat` code
(`{ "PASSING_YARDS": 295 }`; below zero where a stat can be, such as rushing yards). Only a
player with a stat the league's composite counts carries a line, so a missing line does not mean
the player did not play: a test of ratings or appearances reads no Game for them. The run makes
each roster player an individual participant of the league, found or bound by feed id as above, so
the roster sync puts the player on the current Season's roster. Once a Game's result is in, its
box score goes in through the test box score route (`PUT /api/v1/events/{eventId}/games/{gameId}/box-score`),
after the results, and on each later run for the Games decided since. The site makes a series'
Games as they are played, so a box score for a Game of a match still to be decided waits for a
later run too (#2696). A file is refused before any
write for a line naming no roster player or an unknown stat, a box score for a match the event
lacks or one with no result, and a line whose player's team plays neither side of a match whose
sides the file names; a side an earlier round fills is checked against the site's Game, and one
bad line there writes no box score at all. The route replaces the stats of each player a line
names and keeps every other player's rows, so a line loaded by mistake cannot be taken out through
it: reset the test data and load again. The report then lists each roster player who cannot be
picked in the event, since pick lists follow the current roster as in production: one with no
roster row in the event's Season, or one the roster has on another team. An event with no player
rows at all (the league has no active Clutch Card template, or the roster sync has not filled its
Season) is one line in the report.

**A test data roster.** A site with no feed for the league, such as a local stack or the CI
browser job, has no roster sync to put the roster players on the Season, so no Clutch Card is
offered there and no event has player rows. A league whose file has a `testDataRoster` gets them
through the test data provider instead (#3225), with the same admin calls a root admin makes for a
league with no feed (*Setting a league up, once* in
[PROVIDER-DOCUMENT-LOADING.md](PROVIDER-DOCUMENT-LOADING.md)). The run turns on the test data
provider's player stats, makes its provider league with the `providerLeagueCode` and timing the
file gives, turns the league's syncs on with it and writes the identity mappings, sets the Season's
teams from the file's teams, and loads a `ROSTER` document of the roster players. Each roster player
then needs a `position`: a code of one of the league's positions, since the roster keeps only
players of a position a field keeps. All of this happens before any event's field, so each field
write adds the event's player rows, the players are rated (at their position's baseline when they
have played no Game yet), and the release builds the Clutch Card's player tiers through the usual
jobs. A league whose roster syncs from a feed (QA's) keeps that sync, and the report says so.

**Released as it loads.** Each league's first new test event is released; the ones after it
are set up whole and left drafts (*A few "Test-" events at a time* below). When no active
player has a tier yet, the event's tiers are assigned by the field's ranking; when none has a
price, it gets the default prices. An event the site still refuses to release stays a draft,
and the report lists it as a conflict with the site's reason; the next run tries again. Any
other failure (a lost sign-in) stops the run. Every test event is created with automatic
lifecycle off: the run moves it to In Progress and Completed itself.

**Any sport.** A file may be any sport in the registry: rounds are the sport's count
(1 for a race), and par is golf's alone (`null` for every other sport). An event may give
`startsAt`, its exact start with a UTC offset (a race's post time); without it an event starts
at noon UTC on its start date. Every loaded event ends at noon UTC the day after its end date.
A test seed carries the results its sport is scored on: golf's made-up stroke rounds, a
bracket's match results (entered as each game is played; *Results go in as the games are
played* below), a race's real finishing order (each runner's `raceResult`, entered just before
release as the official result; *Seeded 2026 races* below). Any sport may also have a test slate.

**The file says what it is.** Each file starts with an envelope: `schemaVersion`, a `scope`
(sport from the sport registry, season, sport leagues, and `contents` from `SCHEDULE`,
`PLAYERS`, `FIELDS`, `BRACKET`, `RESULTS`, `BOX_SCORES`), `testData: true` and its `provenance`. A
test seed's `contents` hold at least `SCHEDULE`, `PLAYERS`, `FIELDS` and `RESULTS`; a test slate's
just `PLAYERS` and `FIELDS`. A run refuses the whole file before writing if anything strays
outside the scope: an event outside the season, a league the scope does not name, or a file
that does not say `testData: true`. The filename is for people and is never read. The shape is
in `packages/core-api/scripts/seed-golf/sport-data-file.ts`.

**Each event names its slot definition.** A test event is made on a test slot of its league's
current Season (#2004), so each file event carries `slotKey`, the key of the league's slot
definition it plays (`MASTERS`, `FINAL`, `WEEK_3`; the League page's Structure tab lists them).
The run adds a test slot of that definition labelled with the event's key, on the event's
rolled dates, and makes the event on it; a second event of the same key gets its own slot,
labelled with the next number. An event whose `slotKey` the league has no definition of, or
that has none, is reported as a conflict and not loaded: most NASCAR and IndyCar races,
Milano-Sanremo and the Women's World Cup matchdays wait for their definitions. A slotted event
keeps its slot's dates, so a later run does not re-date it. `build-golf-2026.ts` does not write
`slotKey` yet; the committed `golf-2026.json` has it.

### Writing a test data file

Every sport league has a test data file of its last season as played (`rules/architecture-rules.md`
§6 *Manual-testing seed data goes through the admin API*); a new sport league gets its file in
the PR that adds it, and the seeded-template integration test fails until it has one. Its events,
fields and results are real, gathered as [`SPORT-DATA-SOURCES.md`](SPORT-DATA-SOURCES.md) says
(the "Fetch sport sources" workflow saves the pages a cloud session cannot reach, in
`sport-sources/` on the branch, which never reaches main); its odds are made up. What each kind
of sport carries:

- **A tournament** (golf): each field entry's made-up `oddsToWin` and `rounds` of strokes.
- **A bracket** (`american-football-2026-nfl-playoffs-test.json`): `contents` add `BRACKET`, each
  field entry made-up `oddsToWin` and each match its real `result`: the `winnerSideNumber` and
  each side's `score` on `sides`. A reseeded round's results name the side the server's reseed
  puts each team on (the 1 seed at home, on side 2). A bye is a
  team named straight into a later round's match. A match of a sport with periods may carry
  `periodScores`, each side's score at the end of each period but the last, on `sides`. A match
  level after extra time in a sport that settles it by shoot-out carries each side's
  `shootoutScore` in its result. A match that stopped early says how in its result's `ending`
  (`RETIREMENT`, `WALKOVER`, `DEFAULT`), and a walkover's scores are null. A match of a series
  (a best-of slot, or a two-legged tie) carries its `games`, Game 1 on: each Game's number, real
  `scheduledAt` and each side's `score` and `homeAway` on `sides`, numbered 1, 2, 3 in order,
  Game 1 at the match's own `scheduledAt`. The series `result` stays games won (legs: the
  aggregate); the loader writes each Game, through the per-Game test write, before it. A team
  and a roster player may carry the same feed id: the provider numbers teams and players apart.
- **Weeks** (`american-football-2025-nfl-weeks-test.json`): each week its own event, every game
  a match that links nowhere. A drawn game's `result` has a null `winnerSideNumber`; a game postponed out
  of its week stays in it with `cancelled: true` and no result. A season spanning two years
  splits into one file per year its weeks start in.
- **A race**: each field entry's made-up `oddsToWin` and real `raceResult`, in grid or post
  order; a dead heat repeats a place and skips the next.

Outside golf, a field may leave `oddsToWin` out for every entry, never for only some: a file
gathered from a feed that sends no odds, as the bowls file is, states none (#3290). Tiers and
prices follow the field's order either way.

Give each player the provider's feed id wherever the provider serves it today (*Feed ids*
above); never guess one. Validate the file with the unit tests in `tests/unit/core-api/` before
pushing.

### Loading every test file, with test players

Two options of the old-files workflow (locally, of `npm run seed:golf`) load more than one file's events.

- **`all_test_data`** loads every test data file in the folder in one run, in place of `file`
  (the test slates are left out, since each fills one named event). A file that fails is
  listed in the summary and the rest still load. Locally it is `--all-test-data`.
- **`with_participants`** also loads the pool side of each test file: six test players
  (`qa-avery-adams` to `qa-finley-fox`, `@example.com` addresses that take no mail, all with
  the password in `test-participants.ts`), and for each sport league a league named
  "*sport league* *sport* test pool" (the sport in the name, since two sports can share a league name). The E2E root admin creates it and is its commissioner; each
  player joins with an invite link, which gives them their squad. Each of the league's next
  three events open for entries gets a contest from the sport league's default tiered or
  budget template offered on that kind of event (never a random draw, which deals the picks
  itself), opened, and every player's squad enters, picks a lineup and submits it. A week of
  games (the NFL weeks seed) offers no such template, since it is picked game by game, so its
  events get no test contest and the report lists them as skipped. Locally it is
  `--with-participants`. A bracket whose play-in games have not yet decided every team in its
  first round (the NCAA tournaments before the First Four) refuses to open, so its contest is
  left in Set up with no entries and a later run opens it (#2696).

### A few "Test-" events at a time

A test seed holds a whole season or playoff as played, but a run of the loader
(one file, or `--all-test-data`) loads only a few of its events, so test events stay a handful
beside the real ones and always lie just ahead (#1524). The rule is
`selectTestSeedEvents` in `seed-golf-data.ts`:

- **Named "Test- ..."**: every event a test seed creates is named `Test- <event name>`
  ("Test- Super Bowl LX"), so it reads as test data in every picker. The loader never matches a
  test event with a synced one, and the sync never touches a `Test-` event, which carries no
  provider link (#1850) and sits on a test slot (#2004).
- **Two per sport league**: each league gets its next 2 events not yet on the site, in file
  order (`events_per_league` on the workflow, `--events-per-league` locally). Once every event
  of the file is on the site, the league starts over with numbered copies ("Test- Super Bowl LX
  (2)"), so a one-event seed can be loaded again and again.
- **Dates roll with the run**: the events keep their weekdays (an NFL week still starts on a
  Thursday, a tournament still runs Thursday to Sunday) and are laid about a week apart in the
  order they were played. The first week's land within the week after the run, the next on
  their weekdays nearest a week later (4 to 10 days). A league with several events (a season
  tour such as F1 or NASCAR) is laid out on its own, so every tour starts in the coming week.
  The one-event leagues of a file are the stages of one competition and share one sequence:
  the conference championships fall this coming Sunday and the Super Bowl the Sunday after. An event's
  start is when contests on it can no longer be created or opened, so a first event landing
  the next day leaves about a day to set one up.
- **Only the first is released**: each league's first event is released for contests; the
  ones after it are set up whole (field, odds, tiers, prices, stored scores) but left drafts.
  An admin can release one early on the Manage screens. A bracket event's cancellations and
  results go in only once a run releases it.
- **Results go in as the games are played** (#1720): a run enters a match's result only once its
  rolled kickoff (or, with none, the event's start) has passed, so a game still to come stays
  open for picks and a squares board. A series' result (and its Games) goes in once its last
  Game's rolled start has passed, not at Game 1 (#1722). Each run first catches up the test events earlier runs
  loaded: it enters the results of the games played since, moves an event that has started to
  In Progress, and moves it to Completed, which settles its contests, once every result is in
  (any other sport's event: once its end has passed). The report lists each as an event update,
  such as "6 results entered; moved to In Progress". So a run after an event's last game leaves
  it played and settled, with nothing to do by hand.
- **Topped up, never piled up**: a league that still has a released test event yet to start is
  left alone, its drafts too, and the report says so; with test players, its test pool is still
  built or finished on that event, so a run that stopped part-way is filled in (#2696). Run it again once that event has started
  and the league's draft moves into the coming week and is released, and a new event fills the
  league back to 2 as the next draft; a daily run adds nothing in between. Released test
  events are never changed, so their contests and entries stay. A draft counts toward the 2,
  whether a run held it back or stopped part-way through it.

Each section below says what a whole seed holds; a run loads it a few events at a time as
above. Loading a test seed's file straight through `loadSportData` (the functional tests) still
loads all of it, unprefixed, moved by whole weeks so its first event starts at least a week
after the run.

Both are re-entrant like every load: each step looks first and only adds what is missing, so a
second run lists everything as a skip, and a run after a failure part-way fills in the rest. A
draft entry gets the picks it lacks and is submitted; a submitted one is left alone.

### Test slates: a test field on an event that is already there

A test slate fills the field of one event on the site with a fixed list of players, for
trying contests before the real field is announced. There is one per sport league in
`packages/core-api/scripts/seed-golf/test-slates/`: `pga-tour.json` and `lpga-tour.json`
(the test seed's ranked golfers), and one per sport league of every other roster sport, named
for the league (`formula-1.json`, `us-thoroughbred.json`); a knockout has none, since a slate
fills a field but no bracket, and its test data is its last real bracket, whose players come from memory: they are
for trying contests only.
Its envelope says `testData` with `contents` `PLAYERS` and `FIELDS` and no events; any sport
in the registry can have one.

Run the loader with the slate as `--file` (`test-slates/pga-tour.json`) and the event's
name in `--event`. The sport league and the event must already exist; a slate never creates
either, and only touches an event that has not started. Its players join the league if they
are new and fill the field in the file's order, at their rankings. Without `replace_field` it
fills in like any field load: a player the slate leaves out is withdrawn. With
`replace_field` ticked, every field row the slate does not list is removed instead, except
one a contest entry has picked, which is withdrawn so the entry keeps its pick. Such a row
stays in the field, so every later replace run lists it as removed and withdraws it again;
that is expected, not a failure. Dry run first, as always.

## Seeded 2026 tournaments

`golf-2026.json` is the test seed: the whole 2026 PGA TOUR (45 tournaments) and LPGA Tour
(31), each ready for contests. Load it as above with `mode` `apply`. It takes about two
minutes. Because its envelope says `testData`, each tournament also gets made-up parts:

- **Released** (Scheduled) with automatic lifecycle off, on tours named `PGA TOUR` and
  `LPGA Tour`, created if missing.
- **Dates rolled from the run** (*A few "Test-" events at a time* above), each tournament
  keeping its weekdays. Each goes in its league's current Season (#2003).
- **A field** of 72 to 144 of the tour's ranked golfers, with rankings, made-up odds, seeds,
  six tiers filled by odds (10 per tier, the last takes the rest) and prices from 1,000 to
  10,000.
- **Final scores already stored:** four rounds (three for the two 54-hole events), a cut
  to the top 65 and ties after round 2 in full fields, two withdrawals, and par set for
  every round. Winners are the real 2026 winners where public results named one; everything
  else is made up.

To test a contest end to end: create and open it, submit entries, then from the tournament's
⚙ *Move to In Progress* (the contest goes live and its leaderboard shows the
stored scores straight away) and *Move to Completed* (the contest settles). The scores are
visible on the event's Field tab before that.

Running it again is safe, including straight after *Reset QA database*: a released
tournament keeps its dates and is skipped, and once a tour's released test tournament has
started, its draft moves into the coming week and is released, with a new draft a week after.
A tournament a run left a draft part-way is finished the same way. Only `Test-` tournaments count as the
seed's, so a tournament created by hand or imported from the provider is never touched.

The data file is `packages/core-api/scripts/seed-golf/golf-2026.json`, rebuilt by
`npm run seed:golf:build` from the mock provider's tour files (same answer every time).

## Seeded NFL playoffs

`american-football-2026-nfl-playoffs-test.json` is a test seed of a bracket: the NFL playoffs of
the 2025 season (played January and February 2026) as they went, for trying knockout contests
and the reseed. Seeds, pairings, kickoffs and scores are real; the odds are made up. Load it
with `mode` `apply` like any file. It loads into the `NFL` sport league, which the migrations
create with its reseed rule. Because its envelope says `testData`:

- **Dates rolled from the run** (*A few "Test-" events at a time* above), the kickoffs with them.
- **Released** with automatic lifecycle off, its 14 teams tiered by odds (seven tiers of two)
  and priced.
- **Every result entered as its game is played** (*Results go in as the games are played*
  above), round by round through the bracket's own calls: the Wild
  Card games, the Divisional round placed by the server's reseed (each 1 seed hosts the lowest
  seed left in its conference), the conference championships placed by a second reseed (the
  better seed left hosts), and Super Bowl LX, which the Seattle Seahawks win 29-13 over the New
  England Patriots. The Super Bowl also carries its score at the end of each of the first three
  quarters (Seahawks 3-0, 9-0, 12-0), entered before its result, for squares pools (#711).
- **Box scores** (#2031) for both conference championships and Super Bowl LX: every passer,
  rusher and receiver's passing, rushing and receiving yards and touchdowns and receptions, from
  ESPN's box scores cross-checked against nflverse, entered as each Game's result goes in, so a
  Clutch Card on the event has something to score. Its 14 teams and 36 box score players carry
  their BALLDONTLIE ids, so they load as the participants the feed syncs and the roster sync
  places the players on the current Season's roster.

To test a contest end to end, create and open it and submit entries before the first kickoff;
a run after the Super Bowl enters the rest and completes the event, which settles the contest.
To finish sooner, enter results and use the event's ⚙ *Move to In Progress* and
*Move to Completed* by hand. Running it again tops it up as above.

## Seeded NFL regular-season weeks

`american-football-2025-nfl-weeks-test.json` is a test seed of the 2025 NFL season's weeks 1 to
3 as played, for trying pick'em contests. Each week is its own event, `NFL Week 1` to `NFL Week
3`, of one round whose 16 games link nowhere. Kickoffs, home sides, neutral sites and scores are
real; the odds are made up. It loads into the `NFL` sport league beside the playoffs seed, and
keeps that seed's team rankings. Like the playoffs, each week is moved forward, released with its
32 teams tiered by odds and priced, and has each result entered once its game is played. To try a postponed game, cancel
it as [`EVENT-SETUP-PROCEDURES.md`](EVENT-SETUP-PROCEDURES.md) *Cancelling an event or a game*
says.

The seed carries no spreads, and the against-the-spread setups are switched off until a feed
sends them (#2360). To try a pool scored against the spread (#720) on a test event, switch a setup
back on in the contest setups screen and set each game's
spread first with *Set spread* on its row of the Rounds and matches tab: the home team's spread in half
points, such as -3.5 for a favourite. Create contest refuses such a pool on a week with any game
still unspread. A game's spread can change until an entry picks it.

## Seeded College Football Playoff

`american-football-2025-cfp-test.json` is a test seed of the 2025-26 College Football Playoff
(played December 2025 and January 2026) as it went. Seeds, pairings, kickoffs and scores are
real; rankings are the final CFP rankings; the odds are made up. It loads into the `College
Football Playoff` sport league, which the migrations create with its round names (First Round,
Quarterfinals, Semifinals, National Championship) and six tiers. Load it with `mode` `apply`
like any file. Because its envelope says `testData`:

- **Dates rolled from the run** (*A few "Test-" events at a time* above), the kickoffs with them.
- **Released** with automatic lifecycle off, its 12 teams tiered by odds (six tiers of two) and
  priced.
- **Every result entered as its game is played**, round by round. Indiana, the 1 seed, comes in on a bye and
  beats Miami, the 10 seed, 27-21 in the National Championship.
- **Box scores** (#2031) for both semifinals and the National Championship: every passer,
  rusher and receiver's passing, rushing and receiving yards and touchdowns and receptions, from
  ESPN's box scores cross-checked against CBS Sports. Its 12 teams and 38 box score players carry
  their BALLDONTLIE ids. Five players have since moved to other schools, so the loader reports
  them as not pickable in the test event; their lines still load on the team they played for.

Test a contest on it as for the NFL seed above. Running it again tops it up as above.

## Bowl games test data

`american-football-2025-ncaa-bowls-test.json` holds the 2025-26 FBS bowl games as they were
played: the 35 bowls outside the College Football Playoff, from the LA Bowl on December 13, 2025
to the Duke's Mayo and Holiday Bowls on January 2, 2026, as one event on NCAA Men's Football's
BOWLS slot. Pairings, kickoffs, home and away sides, neutral sites, each quarter's score and the
finals are from ESPN's scoreboard, cross-checked against Wikipedia (every score agrees). It states
no odds, rosters or box scores (#3290). It is loaded only as its document set,
`packages/test-data-documents/sets/american-football-2025-ncaa-bowls/ncaamf`, which shares the
`test-ncaamf` provider league with the College Football Playoff's set.

## Seeded NBA and WNBA playoffs

`basketball-2026-nba-playoffs-test.json` and `basketball-2026-wnba-playoffs-test.json` are test
seeds of the 2026 NBA and WNBA playoffs as they went, one file each. A series is one match of the
bracket: its winner moves on, its scores are the games each side won (4-2), and it carries every
Game played as its `games` (tip-off, home side, score), from BALLDONTLIE's postseason games
(27.2c, #2031). Seeds, pairings, tip-offs and scores are real; the odds are made up. They load
into the `NBA` and `WNBA` sport leagues, which the migrations create with their round names
(First Round, Conference Semifinals, Conference Finals, NBA Finals; First Round, Semifinals,
WNBA Finals). Load each with `mode` `apply` like any file. Because their envelopes say `testData`:

- **Dates rolled from the run** (*A few "Test-" events at a time* above), the tip-offs with them.
- **Released** with automatic lifecycle off, the field tiered by odds (four tiers) and priced.
- **The NBA's play-in winners seeded 7 and 8**: Philadelphia and Portland the 7 seeds, Orlando
  and Phoenix the 8 seeds, in the field from the start. This file does not load the play-in
  tournament: it has no `PLAY_IN` slot and no games for it.
- **Every Game, then the series result, entered as it is played**, round by round. The New York
  Knicks beat the San Antonio Spurs 4-1 in the NBA Finals; the Golden State Valkyries beat the
  Atlanta Dream 4-3 in the WNBA Finals.
- **Box scores** (#2031) for every Game of the NBA's conference finals and Finals and the WNBA's
  semifinals and Finals: each player's points, rebounds and assists, from ESPN's box scores
  cross-checked against Basketball-Reference. Each team's points add up to its score. The teams
  and the box score players (57 NBA, 44 WNBA) carry their BALLDONTLIE ids.

Test a contest on either as for the NFL seed above. Running a file again tops it up as above.

## Seeded March Madness

`basketball-2026-ncaa-tournaments-test.json` is a test seed of the 2026 NCAA Division I men's and
women's tournaments as they went, one event each in the `NCAA Men's Basketball` and `NCAA Women's
Basketball` sport leagues that the migrations create. Each is the First Four's four games, then six
rounds of 63 games over 64 places, seeded 1 to 16 in four regions (East, South, West and Midwest for the men; Fort Worth 1 and 3 and
Sacramento 2 and 4 for the women). Seeds, pairings, tip-offs and scores are real; the odds are made
up by seed, and the four First Four losers, who have no seed line, are ranked 65 to 68 with made-up
odds of 2001 to 2004 on purpose. Load it with `mode` `apply` like any file. Because its envelope says `testData`:

- **Dates rolled from the run** (*A few "Test-" events at a time* above), the tip-offs with them.
- **Released** with automatic lifecycle off, the field tiered by odds and priced.
- **The First Four on its play-in seats**: its eight teams seated by game and side, and each
  game's winner linked into its round-of-64 seat, which holds no team of its own, so a bracket
  pool picks that seat until the game is played.
- **Every game's result entered as it is played**, round by round. Michigan beat UConn 69-63 for the
  men's title; UCLA beat South Carolina 79-51 for the women's.
- **Box scores** (#2031) for the men's national semifinals and National Championship: each player's
  points, rebounds and assists, from ESPN's box scores cross-checked against CBS Sports. The men's
  68 teams and 37 box score players carry their BALLDONTLIE ids; three players have since
  transferred, so the loader reports them as not pickable in the test event. The women's
  tournament has none.

Test a contest on either as for the NFL seed above. Running the file again tops it up as above.

## Seeded hockey playoffs

Three test seeds hold the 2026 hockey playoffs as they went, one event each, in the four hockey
sport leagues the migrations create:

- `hockey-2026-nhl-playoffs-test.json`: the Stanley Cup playoffs, 16 teams in four rounds of
  series, seeded 1 to 3 in each division with both wild cards 4. The Carolina Hurricanes beat
  the Vegas Golden Knights 4-2 in the Stanley Cup Final. Every series carries every Game as its
  `games` (puck drop, home side, score), from the NHL's own schedule feed (#3290), and the
  conference finals' and the Final's Games each carry a box score:
  every skater's goals, assists and shots on goal, from the NHL's box scores (27.2b, #2031). Its
  16 teams and the 81 box score skaters carry their BALLDONTLIE ids.
- `hockey-2026-pwhl-playoffs-test.json`: the Walter Cup playoffs, four teams in best-of-five
  semifinals and a final. The Montreal Victoire beat the Ottawa Charge 3-1. Every series carries
  every Game, from the PWHL's own schedule feed (HockeyTech, #3290).
- `hockey-2026-ncaa-tournaments-test.json`: the NCAA Division I men's tournament, 16 teams in
  four regions (Albany, Loveland, Sioux Falls, Worcester), and the women's, five seeded teams
  and three quarterfinal places filled from a first round. Denver beat Wisconsin 2-1 for the
  men's title, and Wisconsin beat Ohio State 3-2 for the women's; both title games carry their
  first two periods' scores, for squares pools.

A series is one game of the bracket, scored in games won, as the NBA's. Seeds, pairings, scores
and first-round puck drops are real; later rounds' Game 1 times are an assumed 7 p.m. Eastern,
and the odds are made up. Each loads as the March Madness seed does: dates moved forward, the
event released and tiered by odds, each first-round place given the team that won it, and each
result entered round by round as its game is played.

## Seeded baseball postseason

`baseball-2026-mlb-postseason-test.json` holds the 2026 MLB postseason as it went, the last one
finished, in the MLB sport league the migrations create: 12 teams seeded 1 to 6 in each league,
the top two on byes into the Division Series, every round a series scored in games won and
carrying every Game played (first pitch, home side, score) from MLB's Stats API. The Milwaukee
Brewers beat the Tampa Bay Rays 4-1 in the World Series. Seeds, pairings, first pitches and
scores are real, and the odds are made up. The League Championship Series and the World Series
carry each Game's box score: each player's total bases, runs, RBI, walks and stolen bases, from
the MLB Stats API cross-checked against ESPN (27.2c, #2031); each side's runs add up to its score.
Its 12 clubs and 47 box score players carry their BALLDONTLIE ids. It loads as the hockey seeds
do.

## Seeded soccer knockouts

Eight test seeds hold soccer knockout stages as they went, one event per sport league, in the
nine soccer bracket leagues the migrations create:

- `soccer-2022-fifa-world-cup-test.json`: the 2022 World Cup as one event of seven rounds (#2562):
  its three group matchdays (`WEEK_1` to `WEEK_3`, 16 matches each, every one of the 32 teams once
  a matchday, a draw left level), then the 16-team knockout stage. Argentina beat France 4-2 on
  penalties after a 3-3 final.
- `soccer-2023-fifa-womens-world-cup-test.json`: the 2023 Women's World Cup in the same shape: its
  three group matchdays, then the 16-team knockout stage. Spain beat England 1-0.

The World Cups' group matchdays are rounds of the tournament's one event, as #2241 made them: a
group round's slot plays no knockout round, so its games may end level and a team may play in it
more than once (#3265), though in the World Cups each team plays once in each matchday and once
in each knockout round. Whether a round is one is its slot definition's kind,
which the file names only by `roundSlotKeys`, so the load reads each league's definitions and
checks the bracket's shape and its level games against them before it writes anything
(`roundKindProblems`). A key the site lacks is read as a knockout round. The 16 teams out in the
group stage are unseeded.
- `soccer-2024-uefa-euro-test.json`: Euro 2024's 16-team knockout stage. Spain beat England 2-1.
- `soccer-2024-copa-america-test.json`: Copa América 2024's eight-team knockout stage, from the
  quarter-finals. Argentina beat Colombia 1-0 after extra time.
- `soccer-2026-uefa-champions-league-test.json`: the 2025-26 Champions League knockout phase,
  from the knockout play-offs: 24 teams seeded by league phase place, the top eight waiting in
  the Round of 16. Each two-legged tie is one match scored on aggregate, kicking off at the
  first leg, and carries both legs as its `games`, from Wikipedia's game boxes (#3290). Paris Saint-Germain beat Arsenal 4-3 on penalties after a 1-1 final.
  The final carries a box score (#2031): each player's goals and shots on target, from UEFA's
  match statistics, which credit no assist in the final (ESPN gives Leandro Trossard one for Kai
  Havertz's goal; UEFA's record is kept), so no line carries `ASSISTS`. Each semifinal carries
  both legs as its `games`, and a box score for each leg (27.2b). Its 24 teams and the box score
  players carry their
  BALLDONTLIE ids.
- `soccer-2025-mls-cup-playoffs-test.json`: the 2025 MLS Cup playoffs, nine seeds a conference,
  from the wild card round. Each round one best-of-three series is one match scored in games
  won, with no half-time score. Inter Miami beat Vancouver 3-1 in MLS Cup, at home.
- `soccer-2025-nwsl-playoffs-test.json`: the 2025 NWSL playoffs, eight seeds. Gotham beat
  Washington 1-0 in the championship at a neutral site.
- `soccer-2025-ncaa-tournaments-test.json`: the 2025 NCAA Division I men's (48 teams, 16 national
  seeds waiting in the second round) and women's (64 teams, four brackets of eight seeds)
  tournaments, unseeded teams sharing the seed after the last. Washington beat NC State 3-2 after
  overtime, and Florida State beat Stanford 1-0. No half-time scores.

A match's score is the score after extra time; a match level after it carries its shoot-out,
kept apart. Every match carries its half-time score for squares pools, except a two-legged
tie, an MLS series and the NCAA games. The international tournaments are seeded by FIFA
ranking and every match is at a neutral site; the third-place match is left out. Kickoffs,
scores and shoot-outs are real, and the odds are made up. Each loads as the hockey seeds do.

## Seeded soccer weeks

Two test seeds hold soccer weeks as played (#787), for trying pick'em (where a drawn game earns no pick a point) and
Last Man Standing. Each week is its own event of one round whose games link nowhere, as an NFL
week is, and every week's field holds all the league's teams:

- `soccer-2025-premier-league-weeks-test.json` and `soccer-2026-premier-league-weeks-test.json`:
  the 2025-26 Premier League's matchweeks 1 to 19 and 20 to 38, `Premier League Matchweek 1` to
  `Premier League Matchweek 38`, split by the year each matchweek starts in, as a file holds one
  season year. Both rank the 20 clubs by the final table. Two matchweek 31 matches were
  rescheduled weeks later (Wolves v Arsenal and Manchester City v Crystal Palace), so they stay
  in their week marked `cancelled`, with no result, and the load cancels them once the week is
  released, as an admin cancels a postponed game. Release refuses a week with a team in none of
  its games, so a postponed game is never simply left out of the file.
A drawn match's result has no winner (`winnerSideNumber` null), which only a week's game or a group
matchday's may have. Every match
carries its half-time score. Kickoffs and scores are real, and the odds are made up.

## Seeded tennis draws

`tennis-2026-us-open-test.json` holds the 2026 US Open men's and women's singles as played, one
event each in the ATP and the WTA. Each is a 128-player draw in seven rounds, every quarter of
the draw a region through the quarterfinals. The 32 seeds carry their seed (the men's 31: Ruud,
the 19th, withdrew and a lucky loser took his place) and everyone else is unseeded. Each draw's
16 qualifiers are in the field from the start. A match's score
is sets won, and the men's two retirements count only the sets finished. Alexander Zverev beat
Ben Shelton 3-1 and Elena Rybakina beat Aryna Sabalenka 2-1. Pairings, winners, sets and match
times are real. The seeds' rankings are real; the unseeded players' are an ordering after the
seeds, and the odds are made up. It loads as the hockey seeds do.

`tennis-2025-ncaa-singles-test.json` holds the 2025 NCAA Division I men's and women's singles
championships as played (the 2025-26 championships' singles, played in the fall), one event each
in the two NCAA sport leagues. Each is a 64-player draw in six rounds, named as the NCAA names
them, every quarter a region through the quarterfinals. Seeds 1 to 8 carry their seed and the
eight seeded 9-16 as a group all carry 9. The women's Round of 16 walkover has no score. Michael
Zheng beat Trevor Svajda 2-1 and Reese Brantmeier beat Berta Passola Folch 2-0. Each match
starts at the time the NCAA's printed bracket gives (Eastern); the two finals print none, so each
states only its day (`scheduledOn`, #3290). Pairings, winners and sets are real; neither source gives rankings or nationalities, so the rankings are an
ordering, every player is from the US, and the odds are made up. It loads as the hockey seeds do.

## Seeded 2026 races

To try racing contests without setting up a race, load a test seed of the 2026 season as run.
Four files in `packages/core-api/scripts/seed-golf/` hold every league's 2026 races with their
real finishing orders. The motor races, horse races and Tour de France carry the whole field;
Milano-Sanremo, both Giros and the marathons carry only their leading ten finishers:

| File | Sport leagues and races |
|---|---|
| `auto-racing-2026-test.json` | Formula 1 (17 Grands Prix, Australia to Singapore), NASCAR Cup Series (32 points races, the Daytona 500 to Charlotte in October), IndyCar (all 18 races, the Indianapolis 500 among them) |
| `horse-racing-2026-test.json` | US Thoroughbred: the Kentucky Derby, Preakness Stakes and Belmont Stakes, with post positions; the Derby's scratched horses did not start |
| `cycling-2026-test.json` | UCI WorldTour: Milano-Sanremo, the Giro d'Italia and the Tour de France; UCI Women's WorldTour: the Giro d'Italia Women |
| `running-2026-test.json` | World Marathon Majors men and women: Tokyo, Boston, London, Sydney, Berlin and Chicago |

Load one with `mode` `apply` like any file. Because its envelope says `testData`:

- **Dates rolled from the run** (*A few "Test-" events at a time* above), post times with them.
- **Each race released**, with automatic lifecycle off, its field tiered by made-up odds and
  priced. The finishing order goes in just before release, so a run that stops between the two
  leaves a draft that the next run finishes.
- **The official finishing order already entered**: every runner's place (or did not finish,
  did not start), and grid or post position, as *The finishing order* in
  [`RACE-SETUP-PROCEDURES.md`](RACE-SETUP-PROCEDURES.md) step 4 would.

Then create a contest on a race, enter it, and move the race through *In Progress* and
*Completed* from its Manage page: it settles on the finishing order already there. Running the
file again tops it up as above.
