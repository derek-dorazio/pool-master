# Full-season suite

A whole season played through the real API, with no person in the loop: a sport league synced
from a fake provider vendor, a league whose members are invited by email, contests made from the
league's setups, picks, results fed through the sync, settlement, a correction and its re-settle,
and the championship year's close with its year-in-review email.

It proves the wiring across modules, background jobs and sweeps. What each step decides in every
case is the unit suites' job (`rules/testing-rules.md` §2 *Test Layers*).

## Running it

```sh
npm run test:season
```

It needs a local Postgres. `SEASON_DATABASE_URL` names the database it makes and resets
(default `postgresql://postgres:postgres@localhost:5432/poolmaster_season_test`); it refuses any
host but the local one and any name not ending `_test`. A run takes several minutes of real
time. Set `SEASON_LOG_LEVEL=info` to see the app's logs.

The season suite gate (`.github/workflows/season-gate.yml`) runs it on a pull request when it is
opened and again when it is marked ready before merge, and on each push to main (for now: on no pull request, and on main once for every three backend merges; `rules/workflow-rules.md` §6 *The season suite before merge*), when the change touches
the API, the shared package or the suite (its `season-suite` check is required). It does not run
on the pushes in between: run the rows your change reaches locally then
(`rules/workflow-rules.md` §3). It also runs on that schedule and by hand: the **Full-season suite**
workflow (`.github/workflows/season.yml`).
The pre-merge run starts when the PR is converted to a draft and marked ready again (the
`land-a-pr` skill, Step 2b). Like any pull_request run, it plays the PR merged with main as of the head's last push. CI splits the row files into shards of about 12 minutes each by
their measured time (`scripts/season-shards.mjs` and the duration sequencer), and each shard runs its
files one after another, each against its freshly made database. A row file must therefore pass
after any other in the same run, as it does alone. A row file that runs much past 12 minutes
gets a shard to itself, so keep a new row well under it; see docs/CI-AND-QUALITY-GATES.md.

## How a run is built

- **A fresh environment** (`harness.ts`, `run.ts`): the database is dropped and migrated, the root
  admin bootstrapped, and the app (`server.ts`, the real `buildApp()`) started in a child process.
  The first boot has no provider key, so the adapter never reaches a real host; the root admin
  points the provider at the fake vendor, turns its webhooks off and sets each league's stat
  correction window to its shortest. The second boot has the key.
- **The fake vendor** (`fake-vendor.ts`, `world/`): an HTTPS server on 127.0.0.1 with a
  self-signed certificate the app trusts through `NODE_EXTRA_CA_CERTS`. It checks every request
  and reply against the vendored documents in `tests/fixtures/balldontlie/openapi`, answers any
  path the world does not script with 404 and records it; the run fails on either. A world (such
  as `world/nfl-world.ts`) holds the vendor's teams and games, which the test schedules and plays.
- **A year of its own**: the run plays the championship year after every Season the reference data
  holds, so nothing else is in it and it can close.
- **The Season's dates** are the first of two writes past the API (`moveSeasonToNow`): the API takes only a
  Season later than the latest, and the sync places only games inside its Season's dates. The
  league's earlier Seasons end just before it, and the nightly current-Season recompute runs (while
  the server is stopped), so the run's Season is the league's current one: the events sync reads
  the league's team list only for that Season, and a team on a playoff bye is seated from it.
- **A correction's Re-settle** is the second (`automaticResettleDueNow`): a correction re-settles
  its slot by itself half an hour later (#3060), which a run on real time cannot wait, so the
  harness makes that waiting job due now; the Re-settle itself is the app's.
- **Kickoffs are brought forward, not waited for**: entries and picks close at a game's lock, a few
  minutes before its start (the league's lock profile, #3074), so a row schedules the games it sets
  contests up on well ahead (`SCHEDULE_AHEAD_MS` in `journey.ts`), sets up and picks, and then the
  vendor brings them forward to start now (`kickOffNow`, each world's `bringForward`), as a real
  game moved earlier would be. The events sync and each event's field sync read the new starts,
  the locks follow them back past now, and the contests go live through the app's own lock and
  go-live jobs. A slot dated only by its date window locks at noon on the window's day, so a row
  that sets windows (the CFP, a round a play-in feeds) sets them late tomorrow UTC
  (`lateTomorrowUtc`), and the CFP's root admin moves each round's window to now just before its
  games are brought forward into it. Where a play-in decides some of the next round's teams, the
  vendor lists the first game of each series already seated with the play-in, as a league publishes
  it, so that round has a lock and a bracket filled during the play-in takes entries.
- **The hourly sweeps** (automatic release, the championship year check) run in the test process
  while the server is stopped (`SeasonRun.whileStopped`), through the same classes and job locks the
  app uses: the app keeps those locks for as long as it runs. The year check is given a later
  `now`, past the correction window, instead of waiting for it.
- **The journey steps** (`journey.ts`) name no sport, league or contest type; what differs between
  rows lives in the world and the test's table.
- **One cast for every row** (`seasonCast` in `journey.ts`): four members (dana, eli, fran, gus)
  and two leagues, North (dana its commissioner) and South (gus), with eli and fran in both. Each
  commissioner makes their league and invites the others by email; they open the invitation the
  email carries, join and make a team. Every row sets up each of its contests in both leagues, so
  one event holds many contests of one league and contests of two leagues, and one member's teams
  play in many contests at once. Each member picks the better side (`BEST`) or the worse
  (`WORST`): in North two members pick alike, so every contest the results decide ends in a tie
  they share; in South one member wins alone. A row checks winners as the league's `BEST` members
  (`keysLeaning`).

## The rows

| File | League | What it plays |
|---|---|---|
| `season.season.ts` | NFL (`world/nfl-world.ts`) | Pick'em and survivor over a regular season, a root admin's fill and correction of a quarter's score over the feed (acknowledged, kept and removed), a stat correction and its re-settle, the championship year's close and its year-in-review email |
| `playoffs.season.ts` | NFL playoffs (`world/nfl-world.ts`) | Seeds sent by the standings and loaded onto the Season's seats (the 1 seeds on Divisional byes), the playoff event released; a bracket filled before the Wild Card round, a playoff survivor picked a round at a time, team tiered and budget rosters, a random draw, squares on the first Wild Card game (boxes claimed, digits drawn, each quarter won by the box at its last digits), and Clutch Cards on the whole playoffs, the conference finals and the Super Bowl (players from the roster sync, rated and tiered, scored from the vendor's box scores) whose two single-round cards count in the Clutch Cup (open, since the unplayed regular season keeps it from crowning); each round's games scheduled by the vendor from the last round's winners and placed by the field sync, to the Super Bowl |
| `cross-sport.season.ts` | NFL and PGA TOUR together (`world/nfl-world.ts`, `world/golf-world.ts`) | One championship year across two sports: a game in every NFL slot and one golf tournament, both of the cast's leagues playing a pick'em on an NFL week and a tiered golf roster. Once the NFL is final, the year's check, run days late, leaves the year open while the golf rosters wait (code-scan B1); the golf season cup crowns on its own once its tournament is final; then the check closes the year, and each league's championship counts both sports' contests, the members who won both first, with a year-in-review email to every member |
| `race.season.ts` | Formula 1 (`world/f1-world.ts`) | One race weekend's tiered and budget rosters (a `BEST` member picks the best of the field, a `WORST` member the worst) and a random draw run by the commissioner, settled from the race result |
| `golf.season.ts` | PGA TOUR (`world/golf-world.ts`) | The same three roster contests on one stroke-play tournament in both leagues, with each roster's winning-score tiebreak guess (North's commissioner's exact guess breaks a tie), played with two missed cuts, a withdrawal, a disqualification and two golfers level on a shared place, settled from its results; each league's season cup crowned (the run's Season has the one tournament); then a scorecard correction read in the stat correction window, re-settled, every roster holding the golfer a stroke worse and each crowned cup flagged |
| `loaded-documents.season.ts` | LPGA Tour (no world: every fact is a loaded document) | A league with no licensed feed (#3282): the root admin makes a provider league of the provider that takes documents, switches the league on synced from it, writes the identity mappings and adds the Season, whose first events read fails for want of a document and says so on Findings; the Season's `EVENTS` document resolves it and makes the tournament, its `FIELD` document fills the field, the release sweep releases it; a tiered roster in both leagues; documents bring the tournament forward and state it played and final; the contests settle; the same `SCORES` document loaded again changes nothing; the fake vendor is never asked for anything |
| `shortened-event.season.ts` | LPGA Tour (no world: loaded documents) | A tournament shortened to three of its four rounds (#3679): two four-round tournaments with a tiered roster in every cast league; the first's feed states three rounds (`EVENT_ROUNDS_MISMATCH` opens) and calls it final after three, the second's feed sends three and stops and the root admin completes its slot; every contest settles on the three rounds, no golfer is charged for the fourth, and each event keeps its four rounds. The league's set-up is shared with `loaded-documents.season.ts` (`loaded-golf.ts`) |
| `document-sets.season.ts` | PGA TOUR and LPGA Tour (no world: the committed test data sets) | Each league's last-season set in `packages/test-data-documents/sets/golf-2026`, sent as it is by the test data sender (#3291): the sender syncs the league from the set's test data provider league, loads its Season's events and every field moved by one whole number of weeks to start ahead, and a second run with nothing due sends nothing; each event lands on a test slot of its own (#3290), so the root admin releases the first tournament (a test event never releases itself). Each cast league enters a contest on it while it is ahead, then the set is played ahead through its own documents (`playedThrough` restates the tournament's start as just past), so each contest goes live by its own lock; a run once its last round is due loads its final scores, which give every golfer a standing and settle each contest, its winners the entries its board places first (#3664). No finding is raised and the fake vendor is never asked for anything |
| `split-documents.season.ts` | PGA TOUR (golf world), scores from loaded documents | A vendor-fed league whose scores move to loaded documents (#3288): a tiered roster in both leagues; the root admin re-maps the league's scores onto a provider league of the provider that takes documents (the re-map maps the league to it and writes our own ids there, raising nothing), the preview is ready and the scores sync moves; the vendor starts the tournament; a `SCORES` document naming our event and golfer ids, with no `FIELD` document, settles the contests |
| `split-documents-slate.season.ts` | NFL (NFL world), scores from loaded documents | The same move for a slate league (#3288): a pick'em on one week in both leagues; the week's game kicks off from the vendor; after the re-map and the move, a `SCORES` document under our Season's id naming our Game and team ids, with no `FIELD` document, settles the pick'ems; no game is left out (`gamesNotHeld` empty) |
| `nfl-playoffs-set.season.ts` | NFL (no world: the committed NFL playoffs test data set) | The NFL's own reference rows against a played postseason (#3290 slice H): the committed set sent by the test data sender onto the real NFL and released by the root admin; the NFL's seed-range tiers refuse a per-event tier size; the league's contest setups and its default tiered one; a tiered roster picked from the three seed tiers; the set played one due moment at a time through its own documents (`playedThrough`), the reseeded rounds placed as each round before is final; the Super Bowl's quarter scores and box score lines as the documents state them; a hand line on a fed game is an override (a note, and never the feed's own value); the contest scored for the games each team won, a bye counting as a win, and settled |
| `playoff-survivor-set.season.ts` | NFL (no world: the committed NFL playoffs test data set) | A playoff survivor pool on the NFL playoffs as played (#785, #3290 slice H): the set sent by the test data sender and released, the NFL's playoff survivor setup run by a cast league with a fourth member, and the set played a round at a time, each round's picks going in before its games. One entry picks a winner every round and is still in; one loses on Wild Card weekend; one leaves the Divisional round unpicked; one meets a Super Bowl of two teams it has used, has both picks refused and goes out. The Divisional round and the conference championships are placed by the feed's reseeded pairs. The fake vendor is never asked for anything |
| `basketball-playoff-sets.season.ts` | NBA and WNBA (no world: the committed playoff test data sets) | Each league's own postseason rows against its played set (#3290 slice H): the NBA's four rounds, its play-in winners seeded 7 and 8, and a roster from its default tiered setup scored by series won and settled; the WNBA's three rounds and its Finals by Games won; each Game's box score lines as the set's documents state them A set played to its end leaves no finding open. |
| `knockout-offerings.season.ts` | PWHL and NBA (no world: the committed playoff test data sets) | A setup is offered on a postseason only where Create contest takes it (#3836): both sets sent and released, unplayed. The PWHL states its final only after its semifinals, so its Bracket setups are offered NOT_YET and Create contest refuses one (422), while its survivor and sweepstakes setups are open and each creates; the NBA's seats and play-in links reach its final before play, so its Bracket setups are open and one creates. The fake vendor is never asked for anything |
| `ncaa-tournament-sets.season.ts` | NCAA men's and women's basketball (no world: the committed tournament test data sets) | March Madness's own rows against each played set (#3290 slice H): 68 teams, the First Four on its play-in seats, each winner linked into an empty round-of-64 seat and carried there, the final played in the league's own periods (two halves, four quarters), the league's squares setup its default, and the champion A played set leaves one finding open, on its final, whose document states no half or quarter scores (#3758). |
| `cfp-playoff-set.season.ts` | NCAA football (no world: the committed College Football Playoff test data set) | The playoff's own reference rows against a played playoff (#3290 slice H): the set sent by the test data sender, its four rounds, the top four seeds on byes, three seed-range tiers of four teams, and a second send that loads nothing. A league runs the default tiered pick 3 setup, a member picks a team from each tier, and the set is played to its last document: the event completes, the final reads Indiana 27, Miami 21, the entry scores by games won and the contest settles. The fake vendor is never asked for anything |
| `bowl-games-set.season.ts` | NCAA football (no world: the committed bowl games test data set) | The 35 bowls as one event on the league's BOWLS slot (#2154, #3290 slice H), released though its unseeded field fills no seed tier; the bowls' own setups: a pick'em straight up settled a point for each right pick, squares on one bowl game, and a sweepstakes whose dealt team's bowl win scores 1 The played set leaves no finding open. |
| `world-cup-set.season.ts` | FIFA World Cup (no world: the committed 2026 World Cup test data set) | The group stage as three matchday events of the REGULAR competition and the knockout as one POSTSEASON event, its round of 32 seated before a ball is kicked, third-placed teams included (#2971 slice B); the matchday pick'em straight up on matchday 1, a point for each game side 1 won and nothing for a draw. The knockout stays unreleased, refused as not ready: nothing orders its tiers (no odds or ranking fed), so its one open finding is FIELD_HAS_NO_ORDER. |
| `fed-draw-pools.season.ts` | UEFA Champions League (no world: the committed 2025-26 test data set) | A fed draw whose later round has entrants of its own (#3837): the knockout's top eight enter at the Round of 16, in the field and on no match before play, and the event releases before its first round all the same. A knockout survivor pool made before play and picked a round at a time, a Round of 16 entrant among the picks, over with the quarterfinals once one entry is left (#4625) and unchanged by the rounds after; and a random draw dealt from the whole field, in which an entrant scores from its first Game. Each two-legged tie is decided on goals over both legs, a level tie by the last leg's penalties (#3839); the set leaves no open finding. |
| `box-score-sets.season.ts` | MLB and NHL (no world: the committed postseason test data sets) | A set's box scores (#2031, #3290 slice H): played to its last document, every Game holds exactly the lines its BOX_SCORES documents state, each on the participant of the id the set's roster gives them. A row that plays another set to its end makes the same check A set played to its end leaves no finding open. |
| `sets-played.season.ts` | Each switched-on league whose set no sport's own row plays to its end (no world: the committed sets) | Each set it declares in `rows.ts` sent on a fresh site of its own, every event it makes released by the root admin, and played through its last due moment: every event of the league final and no finding of it open (#3864). What the documents mean for contests is each sport's own row's |
| `soccer.season.ts` | Premier League, MLS (`world/soccer-world.ts`) | A match in each of the first three matchweeks and the last three (the weeks between play alike, and each event costs run time); a matchweek pick'em and a survivor over the last three matchweeks, settled from the full-time scores and ended before the last of them, by a draw that leaves nobody in one league and by one entry left in the other. MLS's feed also lists a match in no round, raised as unplaced |
| `world-cup-knockout.season.ts` | FIFA World Cup (`world/fifa-world.ts`, the reference data's 2026 Season: the vendor's document names only the editions it serves) | The knockout on the fed path (#3878): the vendor lists the round of 32's fixtures, the roster sync reads the edition's squads, the root admin seats the round of 32 (a third-placed team's seat with its group) and enters FIFA's ranking before the tournament, which tiers the field, and the knockout releases. Each round's matches are placed by their stage; the stronger nation wins each, and its players' box scores rate them. The third-place match is played the day before the final, whose player tier set is built once it has completed; in both leagues the final's Clutch Card goes to every member who picked the best-rated players |
| `college-football.season.ts` | NCAA football (`world/ncaaf-world.ts`) | The conference title games and two bowls, which the feed sends with no place of their own: a root admin confirms each slot's games from the feed's list, the events sync places exactly those, and a pick'em on each slot (some games at neutral sites, picked by the feed's home and away sides) is picked, played and settled from the finals |
| `college-football-weeks.season.ts` | NCAA football (`world/ncaaf-world.ts`) | Regular-season weeks of two games each, sent one play per game at its week, with each week's poll (`/ncaaf/v1/rankings`): the events sync stores a week's poll, a week whose poll comes late raises `POLL_MISSING` until it is stored, week 1's poll, which the vendor never sends, is entered by the root admin through the poll route (#3898) and resolves its `POLL_MISSING`, a ranked pick'em on week 1 takes picks only on that poll's game, and a survivor over the last three weeks is picked, played and settled from the finals |
| `college-football-week-set.season.ts` | NCAA football (no world: the committed 2025 week 6 test data set) | A regular-season week loaded from documents (#2165): the set's EVENTS document states the week's AP Top 25, which the sender names by the week's test slot as it does the week's games, so the events sync stores the poll on load; a ranked pick'em straight up on the week offers only the 15 games a ranked team plays in, and settles a point for each right pick. The field states each ranked team's ranking as the scoreboard shows it, so the played week leaves no finding open (`every-set.season.ts` loads it beside every other set). |
| `cfp-playoff.season.ts` | NCAA football playoff (`world/ncaaf-world.ts`) | A fixed twelve-team bracket whose four best seeds skip the first round, which the feed sends with no round: a root admin sets each round's date window and keys in the seeds; the events sync makes the event on the first window that holds a game, the field sync seats its field, and the next events sync places each game by its window and teams; then a bracket, a playoff survivor, tiered and budget team rosters, a random draw, squares on a first-round game and Clutch Cards on the semifinals and the championship (each team's skill players rostered, their stat lines bigger the better the seed), in both leagues, played round by round as the vendor schedules each round from the bracket as it stands, the better seed hosting and winning |
| `wnba-playoffs.season.ts`, `nhl-playoffs.season.ts`, `mlb-playoffs.season.ts`, `nba-playoffs.season.ts` | WNBA, NHL, MLB, NBA (`world/series-world.ts`, all played by `series-postseason.ts`) | A best-of-series postseason the feed names no round for, one file a league: the playoff field seated on the Season's seats (the WNBA's seeds loaded from its standings; the NHL's, MLB's and the NBA's keyed in by the root admin, MLB's top seeds on byes, the NBA's 7 and 8 seats filled by its play-in, whose games the vendor sends under their own season type), each series placed by the pair its seats hold, the event released, and a bracket, a playoff survivor, a random draw and (the NBA, NHL and MLB) tiered and budget team rosters, in both leagues, played wave by wave as the vendor schedules each round's series from the last round's winners, read from the event's bracket. Once the first round past any play-in is final, the vendor corrects a game's score with the winner standing: a series' result is its wins, so the score is stored and nothing is raised. Each league also plays its last two rounds' Clutch Cards in both leagues (the WNBA's semifinals and finals, the NHL's conference finals and Stanley Cup final, MLB's LCS and World Series, the NBA's conference finals and finals), from the players the vendor's roster lists and their box scores, and checks the Clutch Cup counting both cards, still open since its regular season is not played. The survivor, random draw and rosters are set up when the first round past a play-in is scheduled, since until then its teams are not decided |
| `conference-tournaments.season.ts` | NCAA men's basketball (`world/ncaa-tournament-world.ts`, its teams in the vendor conferences the reference rows map) | Two conference tournaments, each a competition scoped to one conference and placed by the date windows a root admin sets: the ACC's opens with a play-in whose winners the reference rows' play-in links feed into the next round, its top seeds waiting two rounds; the Big 12's opens with seeded games and byes into two later rounds. The root admin seats each from its conference's teams by seed, the events sync makes and places each tournament's games by window and teams, a bracket on each is filled before its first round in both leagues, and the tournaments are played side by side, round by round, to their finals and settled. The other conference tournaments and the national tournament are not played, so their slots keep their date and conference findings. |
| `ncaa-men-tournament.season.ts`, `ncaa-women-tournament.season.ts` | NCAA men's and women's basketball (`world/ncaa-tournament-world.ts`, both played by `ncaa-tournament.ts`) | The NCAA tournament the vendor's bracket places by its own round: the root admin names the four regions and keys in the 68-team field on the Season's seats (the First Four winners fed into their round of 64 seats by play-in links), the event released, and a bracket with a championship total tiebreak guess (North's commissioner's exact guess breaks the tie), a playoff survivor from the round of 64 and another from the round of 32, team tiered and budget rosters, a random draw, squares on the final and Clutch Cards on the semifinals and the final (each team's starting five rostered, their stat lines bigger the better the seed), with the Clutch Cup counting both cards (open, since the unplayed regular season keeps it from crowning), in both leagues, played round by round to the final; then the final's score is corrected and re-settled. The conference tournaments and regular-season weeks are not played, so their slots keep their date and conference findings. The two leagues' vendor documents differ, and each world serves its own: the men's numbers the First Four round 1 and names regions and scores by the half; the women's numbers it round 0, names no region and scores by the quarter. |

The golf feed dates a tournament by day only, so its start is a day with no time (#3097): it locks at
its lock profile's fallback (local midnight going into the day) and cannot be scheduled a few
minutes ahead the way a game or a race session can. The golf row schedules it for tomorrow, picks,
then has the vendor move it to yesterday and play it, as a real tournament brought forward would be:
the move reaches the app through the sync, like every other result. Yesterday, not today, so its
lock has passed at any hour the row runs.

## A real league's own reference rows

A test that needs a real league's own rows (the NFL's reseeded rounds and seed groups, its
seed-range tiers, its periods, its contest setups) against played data is a row here, never a
functional test: a functional run shares one database, and a real league loaded and played there
is a league every other suite reads (`rules/testing-rules.md` §9A). Such a row sends the league's
committed test data set with the sender and plays it with `playedThrough`, as
`nfl-playoffs-set.season.ts` does (`committed-set.ts` loads a set, plays it one due moment at a time,
and reads its box score lines). Each file is its own job on its own fresh site, so no two files
share a league: a file loads and plays the leagues it reads and nothing resets them under it. A
test that needs only a league's shape, not its own rows, stays a functional test on a test league
of its own (`tests/support/test-data-league.ts`).

## Time budget

`.github/workflows/season.yml` runs each row file as its own job, in parallel, with 45 minutes
each, so the run takes about as long as its longest row (about 7.5 minutes for all 14 in CI). Kickoffs are brought forward rather than
waited for, so a row now takes about as long as its syncs, picks and settlement reads: the series
leagues' files about 4 to 5.5 minutes each (their Clutch Cards wait on rating, tier set and final box
score reads), `playoffs.season.ts` about 5, each NCAA basketball tournament's file about 3, and
`season.season.ts`, `soccer.season.ts`, `cross-sport.season.ts`, `race.season.ts`, `nfl-playoffs-set.season.ts` and the
college football and golf files 1 to 2 each. The rows that play a committed set take 1 to 2 minutes
for a football set and 3 to 5 for the basketball, baseball and hockey ones. A new league or row
aims for 5 to 10 minutes. A row file that nears 15 minutes of its own
work splits into two files.

## Unit durations

The harness reads the server's own log lines (at `info`, whatever `SEASON_LOG_LEVEL` shows) and,
when a run stops, prints two tables (`unit-durations.ts`, #3071): the longest unit of work per job
type, and how many units ended in a lock timeout, as a lock read (`BUSY_TRY_AGAIN`) or as a model
call (a 500). It is a report, not a gate: a job type over 60 seconds gets a ticket to split it by
fan-out, and a model call in the second table gets a `RowLocks` read at the start of its unit.

## Coverage

Coverage is by situation, not by league (#3864; the rule is `rules/testing-rules.md`'s
*Season coverage is by situation, not by league*). `rows.ts` declares, for each row file, the
setups it creates (league and template key) and the committed sets it plays to their end, and
three checks hold the declaration to what runs:

- **Each row file.** The harness sees every contest a row creates and refuses one its file does
  not declare; after the file, every declared setup must have been created and every declared set
  played to its last due moment (`declared-setups.ts`, run by `declared-setups-check.ts`).
  `playCommittedSet` refuses a set the file does not declare, and at a set's end checks every
  event of its league is final and no finding of it is open, apart from a kind the row declares
  with its reason (`leavesOpen`).
- **Situations and variants.** `coverage.season.ts` reads every switched-on league's structure
  and active setups through the API, keys each setup by its situation (the sport, scoring family
  and participant type; the contest type, coverage and slot count; each slot's phase, kind,
  grouping, field source, series, pairing, match format and tie rule) and its variant (the
  scoring rules a setup can choose), as `situations.ts` builds them, and fails on a key no
  declared setup holds unless `PENDING` holds a setup of it against its open ticket.
- **Sets.** Every switched-on league's committed set must be declared by some row, unless
  `PENDING_SETS` holds it against its open ticket.

A pending entry whose issue is closed, that a row now plays, or that nothing offers fails the run,
so the lists only shrink. The issues are read with the workflow's `GITHUB_TOKEN` (`issues:
read`); a local run without a token skips that check and says so, and a CI run without one fails.
A row that adds or drops a setup or a set changes its `rows.ts` entry in the same PR.
