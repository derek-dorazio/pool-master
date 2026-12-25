# BALLDONTLIE fixtures

What the BALLDONTLIE adapter's tests read, and the vendor document they are held to. The
adapter was built before any account existed, so most files here are hand-written to the
vendor's published OpenAPI document. The `recorded-*.json` files are what the live feed really
sent, and the document is not always right about it.

## Recorded responses

Each `<league>/recorded-*.json` is one live response, kept verbatim as `response` under the
request that fetched it (`recording`: endpoint, query, the day it was recorded, what its rows
cover). `npm run balldontlie:record` fetches them all with `BALLDONTLIE_API_KEY`, paced to the
free plan's 5 a minute; the list, with the schema a sync parses each one with, is
`packages/core-api/scripts/balldontlie-recordings.ts`. Each asks for a finished past season, so a
re-recording changes nothing but a few timestamps. Each league's mapping tests read its recorded
files beside the hand-written ones, and `feed-drift.test.ts` checks every one still parses.
A recorded teams response is also the check on the reference data's conference and division
provider codes: `conference-provider-codes-reference-data.integration.ts` reads every league's
recorded teams through the adapter and holds each code the feed sends, and each code seeded, to
the other, so a recording that changes a code fails it until a migration follows.

Recorded on 2026-12-09 with the free key:

| File | Endpoint | Rows |
|---|---|---|
| `nfl/recorded-games-2025-postseason.json` | `/nfl/v1/games?seasons[]=2025&season_types[]=3` | the 13 playoff games, two in overtime, scoreless quarters as null |
| `nfl/recorded-teams.json` | `/nfl/v1/teams` | 32 teams |
| `nba/recorded-games-2024-playoffs.json` | `/nba/v1/games?seasons[]=2024&season_type=playoffs` | 84 games, 15 series |
| `nba/recorded-games-2024-play-in.json` | `/nba/v1/games?seasons[]=2024&season_type=playin` | 6 play-in games |
| `nba/recorded-teams.json` | `/nba/v1/teams` | 30 franchises and 59 defunct teams |
| `mlb/recorded-games-2025-postseason.json` | `/mlb/v1/games?seasons[]=2025&postseason=true` | 47 games, 11 series, an 18-inning World Series game |
| `mlb/recorded-teams.json` | `/mlb/v1/teams` | 30 clubs |
| `wnba/recorded-games-2025-playoffs.json` | `/wnba/v1/games?seasons[]=2025&start_date=2025-09-14&end_date=2025-10-11` | 24 games, 7 series |
| `wnba/recorded-teams.json` | `/wnba/v1/teams` | 13 teams, two folded franchises, all-star, national and placeholder sides |
| `pga/recorded-tournaments-2025.json` | `/pga/v2/tournaments?season=2025&include_format=true` | 50 tournaments, all completed |
| `pga/recorded-players.json` | `/pga/v1/players?active=true&per_page=25` | the first 25 active players |
| `ncaaf/recorded-teams.json` | `/ncaaf/v1/teams` | 537 teams |
| `ncaab/recorded-players.json` | `/ncaab/v1/players?per_page=100` (recorded 2026-12-22) | the first 100 players; positions mostly spelled out ("Guard", "Guard/Forward"), one "Not Available" |
| `ncaaw/recorded-players.json` | `/ncaaw/v1/players?per_page=100` (recorded 2026-12-22) | the first 100 players; positions G, F and C |
| `ncaaf/recorded-players.json` | `/ncaaf/v1/players?per_page=100` (recorded 2026-12-22) | the first 100 players; `position_abbreviation` names a place kicker PK, an unknown "-" |
| `nfl/recorded-players.json` | `/nfl/v1/players?per_page=100` (recorded 2026-12-22) | the first 100 players; `position_abbreviation` names a linebacker LB |
| `nba/recorded-players.json` | `/nba/v1/players?per_page=100` (recorded 2026-12-22) | the first 100 players; positions G, F, C and two-position codes (G-F, C-F, F-G) |
| `wnba/recorded-players.json` | `/wnba/v1/players?per_page=100` (recorded 2026-12-22) | the first 100 players; `position_abbreviation` "NA" for 46 of them, the feed's spelling of none |
| `mlb/recorded-players.json` | `/mlb/v1/players?per_page=100` (recorded 2026-12-22) | the first 100 players; positions both abbreviated (RP, SS) and spelled out ("Relief Pitcher", "Shortstop") |
| `nhl/recorded-players.json` | `/nhl/v1/players?per_page=100` (recorded 2026-12-22) | the first 100 players; `position_code` C, L, R, D and G |
| `epl/recorded-teams-2025.json` | `/epl/v2/teams?season=2025` | 20 teams |
| `mls/recorded-teams-2025.json` | `/mls/v1/teams?season=2025` (recorded 2026-12-24) | 30 clubs; MLS matches answer 401 on the free plan, so none are recorded yet (#3857) |
| `mls/recorded-rosters-2025.json` | `/mls/v1/rosters?team_id=497077&season=2025` (recorded 2026-12-24) | San Diego FC's 30 players, position codes D, M, F, G (#3878) |
| `epl/recorded-rosters-2025.json` | `/epl/v2/rosters?team_id=2&season=2025` (recorded 2026-12-24) | Arsenal's 39 players, one no longer active (#3878) |

Each players recording is one page of 100 players, not the whole league, so
`roster-position-codes-reference-data.integration.ts` holds the mappings to the spellings that page
sends, not to every spelling the feed can send. A spelling outside the page shows only on a live sync.

What the recordings showed that the document does not say:

- NFL: a side's scoreless quarter or overtime is null, not 0 (as `nfl/games-2025-recorded-null-periods.json` first showed, #2612).
- NBA: play-in games come with `postseason: false`, as the reader already assumes.
- WNBA: the games endpoint takes no playoffs filter (`postseason=true` and `season_type=playoffs`
  are ignored or return nothing), so the playoffs are read by `postseason` on every game.
  `/wnba/v1/teams` sends a side in no conference (all-star teams, national teams, `TBD`) with a
  null `conference`, where the document says a string; the adapter reads null as no franchise.
  A conference is named `Eastern Conference` and `Western Conference`.
- NCAAF: `/ncaaf/v1/teams` sends a team's `conference` as the conference's numeric id (`1`),
  or null for a team in none, where the document says a string. The adapter reads both and
  keeps the id as the conference's provider code, as sent. `/ncaaf/v1/conferences` (free key)
  names each id.
- EPL: `/epl/v2/matches` answers 401 on the free plan (`/epl/v1/games` answers, but the adapter
  reads v2); `/epl/v2/teams` answers.

Waiting on a paid key (401 on the free plan): NFL standings and players, NBA players, NHL games
and teams, NCAAF games, NCAAB and NCAAW games and bracket, EPL matches, PGA results and field,
World Cup matches, and Formula 1 (path to confirm). Add each to the recordings list once a paid
key reads it.

**Drift.** The weekly `BALLDONTLIE feed drift` workflow (`.github/workflows/balldontlie-feed-drift.yml`)
runs `npm run balldontlie:contract-check` for the documents and `npm run balldontlie:drift-check`
for the responses: it fetches every recording again and compares its shape (field names, JSON
types, nullability, the codes seen in the fields the list names; never values) with the committed
file's, parses it with the sync's schema, and flags a path the adapter calls that a document lists
a newer version of. Any difference opens, or comments on, one issue labelled `feed-drift`. It
never edits a fixture: once the change is understood, re-record by hand and let the mapping tests
say what moved. A defect a feed response causes saves that response here first
(`rules/testing-rules.md` §1B).

## Hand-written fixtures and the vendor documents

- `openapi/pga.yml`, `openapi/nfl.yml`, `openapi/ncaaf.yml`, `openapi/ncaab.yml`, `openapi/ncaaw.yml`,
  `openapi/nba.yml`, `openapi/nhl.yml`, `openapi/mlb.yml`, `openapi/wnba.yml`, `openapi/epl.yml`, `openapi/fifa.yml` and `openapi/f1.yml` are the vendor's PGA TOUR, NFL, college football,
  NCAA men's and women's basketball, NBA, NHL, MLB, WNBA, Premier League, FIFA World Cup and Formula 1 documents, each vendored unchanged below a three-line header that
  names its source, date and hash. `npm run balldontlie:contract-check` says when the live
  document differs; `-- --update-spec` refreshes the copy, and the contract tests then
  show whether anything the adapter reads moved.
- `pga/doc-example-*.json` are the document's own response examples, verbatim. A contract test
  fails if the document's example changes and the fixture does not.
- The other `pga/*.json` files are written to the document's schemas to cover what the examples
  do not: a stroke-play tournament in progress (41), a final one (40), a scheduled one (42), one
  whose state the vendor calls `unknown` (43), a team-format one (44), their fields, the players'
  world rankings, and results with a cut, a withdrawal, a back-nine start and a finished round.
  Every one must fit the document's response schema (`pga-contract.test.ts`).
- `nfl/*.json` are written to the NFL document's schemas, which give no response examples for
  games or teams: a 2026 regular season week with a final, a live, a scheduled and an `unknown`
  game; the complete 2025 postseason; the 2026 postseason part way through; and the teams in
  them; and `players-active.json`, a page of active players with a quarterback, a kicker, a
  linebacker and a free agent with no team. Every one must fit the document (`nfl-contract.test.ts`).
  The exception is `nfl/games-2025-recorded-null-periods.json`: two rows recorded verbatim from
  the live `/nfl/v1/games` on 2026-12-06 (Super Bowl LX, feed id 1341307, and an overtime game,
  424152). The live feed sends a side's scoreless quarter or overtime as `null` and a summary as
  `null`, where the document says integer and string, so these rows do not fit the document and
  are not in the contract test; the mapping tests read them to hold the adapter to what the feed
  really sends (#2612).
- `ncaab/*.json` are written to the NCAAB document's schemas, which give no response examples:
  the 2025 season's tournament as a few final games (a First Four game, two round of 64 games
  and the championship); the 2026 season's part way through, with a final, a live, a scheduled
  and an `unknown` game, a second round game with one side to be decided, and an undated
  championship with neither; and three teams. Every one must fit the document
  (`ncaa-tournament-contract.test.ts`). The document marks a bracket side nullable as
  `allOf: [{ $ref }, { nullable: true }]`, which the test support reads as that `$ref` or null.
  `ncaab/games-tournament-day-2027.json` and `ncaab/games-conference-tournament-2026.json` (and
  `ncaaw/games-conference-tournament-2026.json`) are hand-written to the document's `/games`
  schema, with made-up teams' half scores, for the per-period reads (#2476). The adapter joins a
  bracket game to its `/games` row by taking `/bracket`'s `game_id` as `/games`' `id`; the
  document names them that way but gives no example, so the fixtures share the ids by hand. A real
  QA response must confirm the key before the first deploy that reads periods; if it is wrong, a
  final on a slot that takes squares raises PERIOD_SCORES_DISAGREE rather than settling.
- `ncaaw/*.json` are written to the NCAAW document's schemas the same way: the 2025 season's
  women's tournament as a round 0 First Four game, two round 1 games and the round 6
  championship, all final, and two teams. Duke's men's and women's teams share the vendor id 150
  and the name, as a school's teams do, which the adapter keeps apart by league.
- `nba/*.json` are written to the NBA document's schemas, which give no response examples:
  the 2024 season's playoffs as only their last series, the 2025 Finals (Oklahoma City over
  Indiana in seven, the real scores), so they read as complete; the 2025 season's first round
  under way, made up for the tests, with two finals, a live game and a scheduled one with no
  tip-off time; eight teams; and a whole made-up 2023 bracket of sixteen teams whose Finals
  (Boston v Dallas) are two games in with the third live, with that season's standings; and two
  made-up play-in games of the 2024 season (`games-2024-play-in.json`), served for
  `season_type=playin`, marked `postseason: false` since the document does not say how the vendor
  marks them. The reader takes every game the `playin` request returns as a play-in game whatever
  its `postseason` flag, so the series filter (`postseason: true`) must never be applied to the
  play-in list; record a real play-in game's flag here once seen. Every one must fit the document
  (`nba-contract.test.ts`).
- `wnba/*.json` are written to the WNBA document's schemas, which give no response examples:
  the 2025 season's playoffs as all seven series of that year's bracket, eight teams to Finals
  Las Vegas won four games to none, each series' games in a made-up order and score, with two
  regular season games the reader must leave out; the 2026 playoffs just begun, with a final, a
  live, a scheduled and an `unknown` game and a regular season game; and nine teams and a folded
  franchise in no conference. Every one
  must fit the document (`wnba-contract.test.ts`).

- `ncaaf/*.json` are written to the NCAAF document's schemas, which give no response examples:
  the 2025 season from a late November game to the national championship, with the Big Ten title
  game between two playoff teams (Indiana v Ohio State, kicked off 8 PM Eastern on Saturday
  December 6, so `2025-12-07T01:00Z`), the Army-Navy game and all eleven playoff games, the real
  pairings and scores; the 2026 season's title game and its first round just begun, with a live,
  a scheduled and an `unknown` game; five teams; and `rankings-week.json`, a week's poll of
  three of those teams, its ranks and votes made up, since no rankings answer has been recorded
  yet (#2165). Every one must fit the document (`ncaaf-contract.test.ts`).
- `epl/*.json` are written to the EPL document's schemas, which give no response examples: the
  2026 season's matchweek 11 with two finals (one a draw), a live, a scheduled and a postponed
  match, matchweek 12 with a scheduled and an `unknown` match, a match with no round number, and
  the ten teams playing them. Every one must fit the document (`soccer-matchweek-contract.test.ts`,
  which also holds the MLS document to the same fields).
- `fifa/*.json` are written to the FIFA document's schemas, which give no response examples: the
  2022 edition as a group match, two round of 16 matches (Japan and Croatia level, settled by a
  shoot-out), the third place play-off and the final (3-3, Argentina on penalties); the 2026
  edition part way through its round of 16, with a shoot-out final, a live, a scheduled and an
  `unknown` match and a quarter-final with one side to be decided; four nations; and 2026's
  group standings for two groups (`group-standings-2026.json`). Every one must fit the document (`fifa-world-cup-contract.test.ts`).
- `nhl/*.json` are written to the NHL document's schemas, which give no response examples: the
  2024 season's playoffs (played in 2025) as all fifteen series of that year's bracket, sixteen
  teams to a final Florida won four games to two, each series' games in a made-up order and
  score; the 2025 season's playoffs just begun, with a final, a live, a scheduled and an
  `unknown` game; and the sixteen teams with a moved franchise in no conference. Every one must
  fit the document (`nhl-contract.test.ts`).
- `mlb/*.json` are written to the MLB document's schemas, which give no response examples: the
  2025 postseason as all eleven series of that year's bracket, twelve teams from the Wild Card
  Series to a World Series the Dodgers won four games to three, each series' games in a made-up
  order and score; the 2026 postseason just begun, with a final, a live, a scheduled and an
  `unknown` game; and the twelve teams. Every one must fit the document (`mlb-contract.test.ts`).

## Assumptions to confirm against the real API

The first things to check once a key exists, each read by `npm run balldontlie:contract-check`:

- A result's `position` is a place (`1`, `T4`), or marks a golfer out with `CUT`, `WD` or
  `DQ` (the first two are documented on the v1 results; `DQ` is assumed). Any other spelling,
  such as `MDF`, `W/D` or `DNS`, fails the scores sync rather than being read as still
  playing; add it to the mapping once seen.
- `thru` is `F`, a hole count, or a hole count with `*` for a back-nine start.
- A full field comes back across pages. The client stops at a page shorter than `per_page`,
  as the document's example does, so an endpoint that caps `per_page` below 100 would end a
  field after its first page with no error. `--tournament <id>` prints the field size: check
  it against the tournament's real field by eye.
- `format_type` is served only when `include_format=true` is sent, which every tournament read
  does (the fake drops it otherwise).
- NFL: `season_types[]=3` returns the 13 playoff games and nothing else (no Pro Bowl), since a
  postseason is called complete only once it has 13 games done. `--game-league nfl --season 2025 --slot-codes <the postseason slots' codes>`
  prints the count.
- NFL: a game's `id`, `season`, `week`, `postseason`, `date` and both teams' `id` and
  `full_name` are always sent, though the document requires none of them; a game missing one
  fails the sync with the field named. A score is sent once a game starts; before kickoff the
  adapter ignores any.

- NCAAF: the vendor carries bowl and playoff games at all, and lists them by `date` under
  `start_date` and `end_date`. The document marks no game as a playoff game, so the adapter
  reads a season's College Football Playoff as every game from noon UTC on the day after the
  first Saturday of December through January 31 (`CFP_LEAGUE` in `ncaaf-mapping.ts`), and keeps
  only those in the window whatever the date filter let through (its time zone is not
  documented). `--game-league ncaaf --season 2025` prints the game count: the bowls and the
  playoff's eleven games together. If a game turns out to carry a playoff or postseason marker,
  replace the window with it (Derek, 2026-11-13).
- NCAAF: how the vendor numbers a January game's `season` and `week` is not documented; the
  adapter reads by date alone, so either numbering works.
- NCAAF: a team's `full_name` is the name the site's College Football Playoff teams are loaded
  under ("Indiana Hoosiers"), so the first import links them. College teams carry the tour
  `CFP` and link only to the playoff league's teams.
- NCAAF: `/ncaaf/v1/teams` returns every team in one response, as the document shows it with no
  paging.

- NCAAB: `/ncaab/v1/bracket?season=<s>` lists the whole tournament, every round, from Selection
  Sunday on, with later rounds' sides null until they are decided. A tournament is called
  complete once its championship (round 7) is listed and every listed game is done.
  `--game-league ncaab --season 2025` prints the game count: a full tournament has 67.
- NCAAB: `/ncaab/v1/teams` returns every Division I team (about 360) in one response, as the
  document shows it with no paging. A cut-off list fails no check here, so count the teams
  `npm run balldontlie:contract-check` prints against the real number.
- NCAAW: `/ncaaw/v1/bracket` works as the men's does, but numbers the First Four round 0 and the
  championship round 6 (the document's own description). `--game-league ncaaw --season 2025`
  prints the game count: a full tournament has 67.
- NCAAW: `/ncaaw/v1/teams` returns every Division I women's team in one response, as the men's
  does.
- NCAAB: a decided bracket side's `full_name` is the name the teams list gives ("Duke Blue
  Devils"), which is what the site's teams loaded from data files are called, so the first
  import links them rather than adding new ones. The women's teams carry the same names, so a
  team links only to the site's team affiliated with its own league (NCAA Men's or Women's
  Basketball, by match keyword).

- NBA: `season_type=playoffs` returns every playoff game of the season and no play-in game (the
  document lists `playin` as its own type, which the adapter reads as the PLAY_IN slot's games,
  #2369; check how a real play-in game is marked `postseason`, which the reader ignores), since playoffs are called complete only once the
  games pair one team fewer than they hold and a side has won four of the last series.
  `--game-league nba --season 2025` prints the game count: a full playoffs has 15 series of 4
  to 7 games.
- NBA: `season` is the year a season starts (2025 for 2025-26, whose playoffs run in 2026), and
  `datetime` is a game's tip-off, null until the league sets it; the adapter then takes `date`.
- NBA: `/nba/v1/teams` may list defunct franchises (ids above 30) with a blank `conference` and
  `division`, which the document's enums do not allow. The adapter reads both as any string and
  keeps only East and West teams, so either way passes; count the teams the check prints (30).
- NBA: the playoffs need no paid tier, but basketball's lists read the NCAA brackets in the same
  call, which need GOAT; on a lower plan that read fails and the NBA playoffs are not listed
  either. Confirm the plan in use reads both.
- NBA: a game names no round, so the adapter works a series' round out from the bracket: a team's
  first series is round 1 and each later one is one past the later of its two teams' previous
  series. A season's games must therefore be read whole; a fixture holding one series reads as
  round 1.
- NBA: a game's `id`, `season`, `date` and both teams' `id` and `full_name` are always sent,
  though the document requires none of them; a game missing one fails the sync with the field
  named. A team's `full_name` is the name the site's NBA teams are loaded under ("Oklahoma City
  Thunder").
- WNBA: `/wnba/v1/games` documents no `postseason` filter and no values for `season_type`, so a
  season's games are all read (about three pages) and the playoffs picked out by `postseason`,
  which every game is assumed to send; a game without it fails the sync. If `season_type`
  turns out to take a playoffs value, read with it instead and save the pages.
  `--game-league wnba --season 2025` prints the game count: a full playoffs has 7 series.
- WNBA: a game's `id`, `season`, `date` and both teams' `id` and `full_name` are always sent,
  as the NBA's are. A team's `full_name` is the name the site's WNBA teams are loaded under
  ("Las Vegas Aces"). `/wnba/v1/teams` may keep folded franchises (the Houston Comets, say); the
  adapter keeps only teams with a conference. Count the teams the contract check prints: 15.

- EPL: a match's `round_number` is its matchweek (1 to 38). The document does not say so; the
  adapter codes each match by it for its Season slot, and leaves out a match with none. `--game-league epl --season 2026 --slot-codes <matchweek 11's code>` prints the match count: a full matchweek has 10.
- EPL: `season` is the year a season starts (2026 for 2026-27), as the NCAA documents number
  theirs.
- EPL: a team's `name` is the name the site's Premier League teams are loaded under
  ("Manchester City", "Brighton & Hove Albion"), so the first import links them rather than
  adding new ones. A team the vendor names otherwise is added beside the site's: rename one of
  them once seen.
- FIFA: a group stage match has a `group` and a knockout match has none; a knockout match
  places on the Season slot its stage's `order` maps to (`POST:2` the round of 32 to `POST:7`
  the final, the group stage being order 1). Those orders are the 48-team edition's: the 2022
  fixture's 32-team edition has the final at order 6, so a past edition of another shape is
  history entered once, never synced. The matches list holds every knockout match from the
  start, a side null until decided. `/group_standings` gives each team's `position` in its group
  (`group.name`, "A" to "L"), read only by a root admin's seed load.
  Two checks on the live 2026 edition, before the first deploy that syncs it (#2182):
  `npm run balldontlie:contract-check -- --distinct-path /fifa/worldcup/v1/matches --distinct-query 'seasons[]=2026' --distinct stage.name,stage.order`
  must list the round of 32 at order 2 up to the final at 7 (a third-place match at 6); and
  `... --distinct stage.name,group.name,round_number,round_name` says whether a group stage
  match states its matchday. If `round_number` is 1 to 3 on group matches (24 matches each), the
  matchday slots map to it; if not, a root admin places the group matches through the
  confirmed-games route.
- FIFA: `home_score` is the score after extra time, and `home_score_penalties` the shoot-out's,
  set only when a shoot-out was taken.
- FIFA: a nation's `name` is the name the site's World Cup teams are loaded under ("United
  States", "Netherlands"); one the vendor names otherwise is added beside the site's.

- NHL: `/nhl/v1/games` takes its season filter as `seasons`, as the document declares it, not
  `seasons[]` as the other leagues' documents do; `postseason=true` returns the playoffs and
  nothing else. The shared reader also keeps only games marked as that season's postseason, so a
  filter the API ignores costs requests, not a wrong event. `--game-league nhl --season 2024` prints the game count (a full NHL postseason
  has 15 series, about 85 games), and a postseason is called complete only once its final
  series has a side at four wins.
- NHL: a game's `id`, `season`, `game_date` and both teams' `id` and `full_name` are always
  sent, though the document requires none of them; a game missing one fails the sync with the
  field named. `start_time_utc` is not read, since the document gives no format for it.
- NHL: `/nhl/v1/teams` may keep folded or moved franchises (the Arizona Coyotes, say) with a
  null `conference_name`; the adapter keeps only teams in a conference. Count the teams the
  contract check prints: 32.
- NHL: a team's `full_name` is the name the site's NHL teams are loaded under ("Florida
  Panthers"); one the vendor names otherwise ("Montréal Canadiens" with its accent, say) is
  added beside the site's: rename one of them once seen.
- MLB: `postseason=true` returns the Wild Card Series to the World Series and nothing else (no
  tiebreaker game); the shared reader also keeps only games marked as that season's postseason. `--game-league mlb --season 2025` prints the game count (11 series, 30 to
  53 games), and a postseason is called complete only once its World Series has a side at four
  wins.
- MLB: a game's `id`, `season`, `date` and both teams' `id` and `display_name` are always sent,
  though the document requires none of them; a game missing one fails the sync with the field
  named. A side's score is `home_team_data.runs`; before the first pitch there is none.
- MLB: a team's `display_name` is the name the site's MLB teams are loaded under ("Los Angeles
  Dodgers"); one the vendor names otherwise is added beside the site's.
- MLB: `/mlb/v1/teams` may list sides that are no MLB club (All-Star teams, say) with a league
  the document does not list; the adapter reads `league` and `division` as any string and keeps
  only the American and National League clubs. Count the teams the contract check prints: 30.

Keep the doc-example files beside the recorded ones: the pair shows where the vendor's
document and its API disagree.
- `f1/*.json` are written to the Formula 1 document's schemas, which give no response examples
  (#2045): the 2025 season as a final Monaco weekend, a scheduled Abu Dhabi weekend, one whose
  state the vendor calls `unknown` and one with no start; their sessions (practice, qualifying,
  the race, and a sprint with no start yet); the Monaco race's results with a winner, a second
  place, a retirement and a driver with no place; the 2025 driver standings and an empty 2026
  list, as at a season's start; and the drivers. Every one must fit the document
  (`f1-contract.test.ts`).
