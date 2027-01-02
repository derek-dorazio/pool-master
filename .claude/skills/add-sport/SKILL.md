---
name: add-sport
description: Adding a new sport (or a new scoring family) to PoolMaster — refine it, add the registry entry, scoring family, storage, admin results, contest setup, web vocabulary and tests, set up its first event, then reflect on this skill. Use whenever work makes contests possible for a sport that is not yet supported.
user-invocable: true
allowed-tools: [Read, Grep, Glob, Edit, Write, Bash]
---

# Adding a sport

A sport is supported when it is in the sport registry and nowhere else. The `Sport` enum and
the validity matrices say what is coherent; the registry says what is built
(`rules/architecture-rules.md` §2 *Validity / Compatibility Matrices Source of Truth*,
§4 *Sport extension*). The compiler is your checklist: add the sport to the registry first,
then fix what `tsc` and lint report.

The loop is refine, implement, reflect. Do all three in the same piece of work.

## Step 0 — refine

Fill in a refinement table for the sport before any code, one row per decision:

| Decision | What to settle |
|---|---|
| Participant | Individual or team, and what the audience calls one |
| Sport leagues | Which real-world leagues or tours run its events (one sport, many leagues: auto racing has F1, IndyCar and NASCAR) |
| Event and field | What one event is, how big its field is, how many rounds or stages |
| Seeding source | Ranking, seed lines or odds: what feeds tiers and budget prices, and how an admin gets it in before release |
| Contest types | Which existing contest types fit: roster picks (tiered, budget, random draw), and for a sport played in games the prediction types too (bracket, pick'em, survivor) |
| Scoring rules and presets | How a participant scores, and any per-league presets |
| Results source | Admin entry only, or a provider feed |
| Vocabulary | Participant, round, knocked out, event start, as the audience says them |

Write every open point as a question with a recommendation. The table goes in the ticket, or
in a plan only when the sport needs a new scoring family or a model change.

Settle the seeding source for real, not as "later". Releasing an event requires every active
participant to have a tier and a price, even when every contest on it will be a random draw,
so a sport with no way to tier and price its field cannot release an event at all. Tiers come
from ranking or odds; budget prices come from seed numbers, then odds for participants with
no seed, so a sport seeded by odds needs only its odds before pricing.

## Step 1 — classify the sport

1. **Scoring family.** Does an existing family already score this sport?
   - Stroke play: lowest total wins (golf).
   - Head to head: a bracket of matches, points per round won plus an optional seed upset
     bonus (basketball, American football, hockey, baseball, soccer, tennis). A league whose rounds the sport's names
     do not fit names its own (`SportLeague.roundNames`, seeded with the league: the NBA's). Every league names a tier
     profile, a pricing profile and a lock profile (`platformTierProfileId`, `pricingProfile`,
     `platformLockProfileId`: when its slots and Games lock, `STANDARD` or `EARLY_START`): the migration that seeds a new league
     points it at an existing tier and lock profile, or adds one first, and sets `pricing_profile` to a `PricingProfile` value (the College Football Playoff names "SEEDS_4_8_12"); a team playoff's tiers each hold at least four teams (`rules/domain-model-concepts.md` §4 *Not in the model*). Its matches are `SportEventRoundMatch` rows in the event core, not family tables.
     A sport whose level match is settled by a shoot-out sets the definition's `shootout` to
     true and gives the shoot-out its word (`sport.<SPORT>.shootout`, soccer's "pens"); every
     other sport sets it to false. The score stays level and the shoot-out's winner goes
     through. A sport that calls overtime something else (soccer's "extra time") gives
     `sport.<SPORT>.overtime`, which the final-score label reads.
     A two-legged tie (the Champions League's) is one match scored on aggregate, scheduled at the
     first leg, with no period scores; it needs no model of its own. Nor does a series (MLS's
     best-of-three round one): one match scored in games won. Either one can't take a squares
     pool, so a league with them sets `SportLeague.squaresFromRound` to its first round of
     single games. A league its sport's word for a sport league does not fit (tennis's "tour"
     for the NCAA's championships) sets `SportLeague.noun`, seeded with the league.
   - Finish position: points by place (horse racing, auto racing, cycling).
   Reusing a family is the normal case and needs no new tables. A **new** family is a model
   change and a much larger slice: stop and confirm with the user.
2. **Participant type.** Individual or team.
3. **Contest types.** A sport league offers the contest types of its active templates, and
   nothing else: seed a template for each type it offers. The API answers a league's and a
   sport's offered types from those rows; the registry lists none. What fits follows the scoring
   family:
   - Every sport: the roster picks, `TIERED`, `BUDGET_PICK` and `RANDOM_DRAW`.
   - A sport played in games (head to head) can add the prediction types: `BRACKET`, a knockout
     bracket pool, picked from the first round to the final before it starts; `PICK_EM`, the winner of every game of each week,
     straight up or by confidence, optionally against the spread; and `SURVIVOR`, one team a
     week, each team once. The validity matrix allows prediction contests only on events of
     games.
   - Any sport: a contest across several slots of a Season, whose entries submit per event
     (an NFL pick'em or survivor across weeks). Which slots a template covers is its
     `ContestConfigTemplateSlot` rows and `coverageMode`, so the sport adds nothing for it; a
     field pool never spans events (`rules/domain-model-concepts.md` §4 *Not in the model*).
   A new contest type is separate work through the selection-engine registry, not part of
   adding a sport.
   Which of these a league should offer, and how many variations of each, is a judgement, not a
   rule: start from the recommendations in `docs/CONTEST-TEMPLATE-GUIDELINES.md` (the 12-team
   cut for tiered and budget, the random draw and bracket variations by whether the field has
   seeds, where squares fit, Clutch Card and Margin Card), and say in the PR where the league
   departs from them. For Clutch Card on a new sport, ask the owner first.
4. **Results source.** A new provider follows `rules/architecture-rules.md` §3 *Provider and
   Adapter Registry Discipline*. A new BALLDONTLIE league's code also goes into `LEAGUE_CODES` in
   `scripts/check-balldontlie-league-names.mjs`, in the same PR as its `provider_league` row, or
   that scanner cannot see the league's name in the adapter. Its endpoint paths are one row of
   `BALLDONTLIE_PATHS` (`balldontlie-endpoints.ts`), under its code; no other adapter file
   spells a path, and the adapter hands the league's reader that row, so its reader and mapping
   never name the code.
5. **Vocabulary.** Check `rules/domain-model-concepts.md` §2 *Vocabulary* so product terms
   keep their meaning.

## Step 2 — work the chain

In order:

1. **Enum and reference row.** Add the sport to the `Sport` domain enum and the Prisma enum in
   one migration, and its `sports` reference row (and any contest templates) in the next one,
   with its stored `url_segment` (`football`: what every address names the sport by,
   never built from the code) and its `display_order` (its place wherever sports are listed
   together, most popular first). Every sport league row gets a `url_segment` too: a short
   code such as `nfl`, `ncaamb` or `f1` that names the league on its own, never a slug of its
   full name, and unique across every sport. Postgres refuses a new enum value inside the transaction that adds it
   (`rules/architecture-rules.md` §6 *Reference data goes in a migration*). Use the
   `model-change` skill. A sport whose presets differ by sport league seeds those leagues in
   the same reference-data migration, and each template finds its league by sport and name
   (same section).
   **A sport league is added only by migration**, never on a screen: the league row, its
   tier, pricing and lock profiles, its provider mapping when a feed covers it, its participant type
   and scoring family, its playing positions with their provider codes, and its phase and
   slot definitions, all in the reference-data migration
   (`rules/domain-model-concepts.md` §1 *The Entity Chain*). Give it one `SportLeaguePhase` per
   phase it plays; a phase its sync does not read (the NFL's preseason) is `isSynced` false
   and gets no slots. Each `SportLeagueCompetitionSlot` has a key nothing parses (`WEEK_14`,
   `FINAL`, `MASTERS`), a `slotKind` counted back from the final (a 12-team bracket's opening
   round is `ROUND_OF_16`), a proper `name` only where the league has one (Super Bowl, Sweet
   16), `awardsTrophy`, `squaresEligible` (single games with period scores only), its
   series format, games and pairing, its `matchFormat` (`HEAD_TO_HEAD` when two sides meet,
   `FIELD` when a whole field is ranked), `canEndTied` (a real game can finish level, so
   scoring handles a tie: a soccer regular season, a leg of a two-legged tie, the NFL's regular
   season; never a tie pick, since a pick names a winner), and its `periodUnit` with `periodCount` (four
   quarters, nine innings, eighteen holes; both null for a race). Weeks go to the longest
   season the league plays. An open phase (golf, tennis, racing) has one `TOURNAMENT` slot per recurring tournament. A
   synced league gives each slot it syncs a `SportLeagueCompetitionSlotProviderMapping` on its
   `SportLeagueProviderMapping`: `SEASON_PLACE` with the season type and place its adapter
   reduces a game to (`REGULAR_SEASON` and the week, `POSTSEASON` and the round's place in the
   postseason, first round 1, `PLAY_IN` with no place), which also decides the season types the
   league's games are asked for; `PROVIDER_CODE` with a vendor id;
   `NAME_PATTERN` with the normalized tournament name, or `CALENDAR_WEEK` for a daily
   league's weeks. Mappings are inclusion only: a slot with none is never synced. The same
   migration sets the league's `timeZone` (the IANA zone its calendar weeks break in) and adds
   its Seasons: one `SportLeagueSeason` per championship year, named as the league names it
   (`2026`, `2026-27`), with its span, unique on league and year, and for a synced league each
   Season's `SportLeagueSeasonProviderMapping` with the provider's own id for it. The sync never
   adds a Season (it raises `SEASON_MISSING` instead) and `currentSeasonId` is never set by hand:
   the nightly recompute sets it. Open the league's Structure tab on the League page and read
   it back.
2. **Sport definition.** The sport registry is frozen (`rules/architecture-rules.md` §4
   *Sport extension*): a new sport fills in the existing `SportDefinition` fields and adds no
   field. Its one new definition export is a new entry in `scripts/sport-registry-frozen.json`,
   declared in `scripts/baseline-raises.json` with the reason "new sport". That entry names
   the sport's one definition and excuses nothing; it is one of the two declarations a change
   may still make there (`rules/workflow-rules.md` §1 *Grounding a plan in code before it is
   reviewed*). Anything the sport
   needs beyond the existing fields is a model column or row the API returns. Who competes and
   how it is scored go on each of its sport league rows, never on the sport. Run `tsc`; every
   exhaustive map that lacks the sport now fails. Fix each.
   Its words go in the display strings, not the definition: a `sport.<SPORT>` entry in
   `en-US.ts` for every role it uses (`rules/ux-rules.md` §16 *Display Strings*).
   A sport whose family lands before its scoring gets no contest templates until the scoring
   slice adds its definition: a contest is scored by its template's definition, never the sport's.
3. **Scoring definitions.** If the sport needs a new participant scoring definition, add it to
   the exhaustive scoring-definition record with its direction, unit and formatters, and its
   contest settings schema to the settings record (the empty object when it takes none).
   Direction is declared once there and nowhere else. Every contest takes its template's
   scoring, so each template the reference-data migration seeds gets its scoring configuration's
   definition and that definition's typed settings row (one table per definition with settings,
   keyed by the configuration and its definition), and each setting its bounds in
   `CONTEST_SCORING_BOUNDS`, which the API sends the form. Make every settings field required,
   never defaulted: the settings travel in a discriminated union, and a JSON Schema `default`
   inside a `oneOf` is not applied (Ajv strict mode refuses it).
4. **Scoring family.** Reusing one: nothing beyond the registry entry. New one: implement the
   scoring-family interface, add its extension tables beside the core round and standing rows
   (one table set per family, never per sport), and register it in the scoring-family registry
   and the leaderboard detail map; the compiler lists both maps once the family is in the enum.
   Add a live-score variant to the results union only when a provider for it exists; until
   then the family declares `liveScores: null` and its results come from admin entry. A
   supported sport with no provider sits in the default scheduled sports anyway, and the
   ingestion scheduler logs one warning per change in that set: expected, not a defect.
5. **Field seeding and pricing.** Confirm the seeding source feeds tiers and budget prices
   through the existing event services, and that an event can be released (step 0).
6. **Test-slot results.** Results come from the league's feed (`rules/architecture-rules.md`
   §4 *A live provider sync is the source of its league's events*). A new family's result
   route serves test slots only, for the test-data loader, and refuses an event of another
   family with 422 `EVENT_SCORING_FAMILY_MISMATCH`, as golf's score routes do. The web has no
   results entry: the Manage event, field, tier, participant and sport league pages are shared
   by every sport under `/manage/sports/<sport URL segment>/`, so a new sport needs no new
   admin pages; its menu entry comes from the registry and its URL segment from its row
   (`rules/architecture-rules.md` §4 *Sport extension*).
7. **Contract.** Any new DTO, route or error code goes through the `add-endpoint` skill and
   regenerates the SDK in the same slice.
8. **Web app.** Copy and round labels come from the sport definition and its words, admin
   screens included: the definition's `name`, and `sportVocabulary`'s `participant`, `event`,
   `sportLeague`, `round`, `withdrawn`, `eventStart` and `eliminated` (each the generic word
   where the sport keeps none). A new family adds its block to
   `ContestEntryStandingPickDto`, its case to the API's `pickDetailOf`, and its columns and cells
   to `SCORE_BLOCKS` (`features/contests/components/scoring-families/entry-lineup.ts`); a new scoring
   definition adds its contest-setup inputs to `SCORING_SETTINGS_UI`. Both are exhaustive
   records. Use the `add-frontend-feature` skill.
   The public How to Play page and each league's Contest types page (the commissioner's menu
   of contest types) read the contest templates and sport leagues, so the sport's leagues and
   formats appear there once their templates exist. A league is named for what it is, the
   sport included ("NCAA Men's Basketball"), never for its postseason, and that name is the
   only one screens show, so its How to Play chip says the sport. Every league gets a `display_order` in its migration, its place among its
   sport's leagues (major professional first, then NCAA); a new sport's own place comes from
   its row's `display_order` (step 1), which the web app reads from the API. The hand-written
   parts are the sport's line in `SPORT_BLURBS` and, for a new sport, its photo named by its URL
   segment (the `update-pictures` skill); a new way to play also needs its picture and its guide. Write the
   line for a new sport, and rewrite it when a slice adds a sport league or a format to a
   sport already there. Then open both pages and read the sport's section
   (`rules/ux-rules.md` §12 *League Pages and Commissioner Tools*, item 12).
9. **Tests.** The registry conformance suite covers the new definition automatically; make
   sure it runs. Give the season row that plays the sport's committed test data set (step 11)
   a call to `rosterJourneysOn` (`tests/season/roster-journeys.ts`) before the set plays: it
   yields a journey per roster contest type, from preset to settled board. A playoff league's
   set also joins one of the `tests/season/playoff-pools-*.season.ts` rows (a bracket and a
   playoff survivor pool). Add integration coverage for any new query (`rules/testing-rules.md` §9
   *Integration Test Depth Requirement*), and one end-to-end journey: create event, seed field,
   create contest, enter, score, settle (`rules/testing-rules.md` §6 *Functional and Browser
   E2E Rules*). A slice with no UI yet proves it as an SDK functional journey; once the
   screens exist, a browser journey. A sport that joins a family whose shared screens already
   have a browser journey proves itself with an SDK journey, and words that differ with a
   component test under its own sport. The browser journey sets `JourneyRun.sport` and reuses the
   golden journey's teardown (extend `JourneySport`), and tiers its field the realistic way:
   odds in the field grid, then auto-assign tiers from odds.
10. **Docs and gates.** Update the docs the change touches in the same PR, then run the
    `release-check` skill.
11. **Go live.** A sport's real events and fields come only from its provider's sync; a sport
    league no sync covers stays off (`rules/architecture-rules.md` §6 *Manual-testing seed data
    goes through the admin API*). Turn the league's sync on, then write down what stays an
    admin's job as a procedure in `docs/` (odds, tiers, prices, release, results: screen names,
    paths, buttons, what to do when a result changes). Walking it is how a missing admin step
    shows up before the first real event does. Each sport league also gets, in this PR, a test
    data set of its last season as played (`docs/PROVIDER-DOCUMENT-LOADING.md` *Test data as
    documents*), its players carrying the provider's feed ids wherever the provider serves them
    today, and its sources in `docs/SPORT-DATA-SOURCES.md`, each checked by one fetch. The "Fetch sport sources" workflow
    gathers the source pages (a cloud session cannot reach the source sites), and "Load test
    data" applies the file; neither needs a change for a new sport. A knockout's test data is
    its last real bracket, played out. A sport league whose last edition
    was a while ago (a World Cup every four years) uses its last edition played, whatever the
    year. A regular season of games is last season's weeks as played, each week an event whose
    games link nowhere.

## Step 3 — reflect

Before the PR is marked ready, compare what was built against this skill: steps that were
missing, wrong or unused, and traps you hit. Fix this file in the same PR, so the review sees
it, and add one line to the PR body saying what changed in the skill. A sport PR that changes
nothing here says so explicitly.

Add the sport's sources to `docs/SPORT-DATA-SOURCES.md`, so its schedules and fields can be
loaded without keying them in.

When the sport lands as a series of slices, each slice's PR still records what it learned,
and the closing slice folds the lessons in. Check each against the code before writing it
down: a lesson that was true mid-series may not be by the end.

## Where this goes wrong

- **Reading an event's definition off its sport alone.** The participant type and scoring
  family are the sport league's, so anything decided for an event (its family, contest
  types, tiers, rounds) reads `eventSportDefinition(event)`, and whether
  it plays matches reads its slots' match format through `eventPlaysMatches(event)`. Whatever builds an event shape
  for a service (contest setup's event reader) carries the league's two along; the types
  require them, so a reader that drops them does not compile.

- **Comparing the sport by value.** `event.sport === Sport.TENNIS` outside the sport registry
  and scoring-family folders is the bug this structure exists to prevent; lint rejects it.
  Put the difference in the definition or the family.
- **Keying format behaviour off the sport.** What a bracket needs (its release checks, the
  seed lock at release) follows the event's slots' match format through `eventPlaysMatches`,
  so the next bracket sport inherits it. Its release checks join the event service's blocker list rather
  than adding a second release path.
- **A `switch` without an exhaustive default.** End it in `default: assertNever(value)`, so the
  next sport fails the build instead of falling through silently.
- **One extension table set per sport.** Tennis and March Madness share knockout tables. A
  table named after a sport, for a family that already exists, is a duplicate.
- **One sport per league.** F1, IndyCar and NASCAR are sport leagues of one auto racing sport,
  not three sports. A new sport is a new way of competing, not a new organiser.
- **Golf words in shared screens.** "Golfer", "tee time", "to par" and "cut" in a shared
  component are a vocabulary leak; read them through `sportWord` or `sportVocabulary`.
- **Sport words in a family's screens.** Two sports in one family can still say different
  things: horse racing has a "Rider" column and calls its top places "Win / Place / Show"
  (the optional `rider` and `topPlaces` roles). A word that differs between sports of the same
  family belongs in the sport's display strings, not hard-coded in the family's card or leaderboard.
- **Vocabulary words read inside a sentence.** Copy puts each word into a sentence of its own:
  `eventStart` follows "the" ("Entries close at the post time"), so "the start" would read "at
  the the start". Read where a word is used before choosing it, not only how the audience says it.
- **Family copy that names one sport's participant.** A message such as "every runner still in
  the field" in a family's admin card reads wrong for the next sport. Error and hint copy reads
  the vocabulary too, not only headings and column labels.
- **Unseeded teams seeded by their place.** A test seed's field entry without a `seed` takes its
  place in the field, so an unseeded team in a 48-team draw reads as seed 40 and an upset bonus
  over it pays out wildly. Give unseeded teams the seed after the last one (17 in the NCAA men's
  soccer field, 9 in each women's bracket).
- **A defaulted rules field.** The contest rules travel in the same kind of union as the
  scoring settings, so a new yes/no rule (survivor's "teams can be picked again once every team
  is used") cannot carry a zod `.default()` either: the OpenAPI export fails on Ajv strict mode.
  Make it optional, say in its description what left out means, and resolve it where it is read
  and stored.
- **A season across two years.** A data file's events start in its season year, so a league
  season from August to May (the Premier League) is two test files, one per year its weeks start
  in, each with the same players and rankings.
- **A league with no knockout.** A league played only in weeks has no roster presets, since
  roster formats cover one event, and its week templates are its only defaults.
- **League presets without their leagues.** A per-league template needs its league row, so the
  league is reference data even though admins normally create leagues
  (`rules/architecture-rules.md` §6 *Reference data goes in a migration*). Every template
  names its sport league, so a setup each league of the sport plays is one row per league with
  the same key, never one row for the whole sport. Give each league its templates and one
  default per format, the slots each covers (`contest_config_template_slots`), named and described
  as `rules/ux-rules.md` §12 *League Pages and Commissioner Tools* (item 12) says. The template's foreign key then keeps
  those leagues through any test cleanup that empties sport leagues, and a test that counts
  sports or leagues sees them.
- **A league that plays differently from its sport's other leagues.** The tier layout belongs to
  the league's tier profile, not the sport. The profile's tier size is used only while an event
  keeps the profile's tier count and the field reaches the last tier at that size, or while a root
  admin has given the event slot a size of its own; otherwise *Auto-assign tiers from odds* spreads the field evenly (an F1 field of 22 on four tiers comes
  out 6/6/5/5), and release refuses an event with an empty tier.
  So a league on fewer tiers names a profile with that count (or its setup procedure deletes
  tiers), and its tiered preset must count the tiers it plays. A league default in a format other than tiered is fine:
  the create-contest page starts on the format of the league's own default.
- **Looking up a sport league by its sport.** `SportLeagueDto` carries no `sport` (only
  `sportId`). Find a sport's leagues by listing with `?sport=`, not by filtering the DTOs.
- **Applying race results with POST.** The finishing-order apply is a `PUT` (it replaces the
  rows it names); only its preview is a `POST`. Tests and helpers that guess the verb fail.
- **Web tests that list every sport.** The Manage menu and its layout test name each sport
  in registry order, so a new sport fails two web unit tests until they list it. Expected, not
  a defect: add the sport's name to both.
- **Dating a test seed from a fixed day in a functional test.** Release refuses an event that
  has started by the server's clock, which a test cannot set, so a test seed moved forward from
  a fixed `now` stops releasing once real time passes it. Load a seed with today as `now`.
- **Test cleanup that deletes sport reference rows.** Sports, their reference sport leagues
  and contest templates come from migrations; a cleanup that empties them breaks every test
  that runs after it, and a database that is not rebuilt between runs. Delete only the rows
  the test made (`rules/testing-rules.md` §9A *Integration Test Isolation and Cleanup*).
- **Copying an older sport's reference migration.** The sports row has no tournament format
  any more: a slot definition's `match_format` says how its games are played. A league that reads the sport's round names stores
  an empty `round_names` array, never null (the column is not null). A new period layout
  (hockey's three periods) is a Postgres enum value too: add it in the enum migration beside the
  sport, and its squares moment labels where the compiler points.
- **Scenario rows keyed by league name.** A league name is unique only within its sport, so a
  functional suite whose test names or tags come from the league name can run two rows under
  one name. Key them by event name, or name the sport too.
- **ESPN date ranges.** The ESPN scoreboard refuses `dates=<from>-<to>` with a 400 for most
  leagues; fetch one day per URL, at most 20 URLs a run. Each "Fetch sport sources" run
  replaces the folder the last one wrote, so copy what you need before the next run.
- **A bye on the away side.** A fixed bracket may name a team placed straight into a later
  round on either side of its match (MLB's byes are home sides, the Champions League's away
  sides); the earlier round's winner fills the other side through `advancesTo`.
- **Team words in a match sport's screens.** The bracket and survivor screens read the sport's
  participant noun, its `match` word ("match", else the generic word), its `eventStart` and its
  `scoreUnit` ("sets" for tennis, else "points") through the helpers in
  `contest-sport.ts`. An individual sport in the head-to-head family shows any "team" left in
  copy at once; render one screen on the new sport and read it.
- **A tie word for a sport that never ties.** Every head-to-head sport names a tie
  (`sport.<SPORT>.tie`), tennis included, because the shared result and pick screens read it; the
  definition test refuses one without.
- **A second tier layout for a variation.** Tiers live on the event and every contest shares
  them, and a tiered entry picks from every tier. A variation that wants fewer tiers is a
  different tier profile on the sport league, not a new tier layout or a contest setting.
- **Squares on a league whose final is a series.** A series is one bracket match scored in
  games won, so it has no single game for a grid. Leave squares out of such a sport's contest
  types and its period layout off the definition, and add the league to the template checks'
  series leagues, which otherwise expect a squares default (MLB, the NBA, the NHL).
- **Choosing templates for an event by hand.** Which templates fit an event is the template
  list asked for the event's league and the slot definitions its slots play
  (`sportLeagueId`, `slotDefinitionIds`). A script or screen that filters templates itself
  drifts from Create contest
  (`rules/architecture-rules.md` §4 *Sport extension*).
- **A stale sport line on How to Play.** Adding a league or format to a sport that already has
  one fails no build and no test: the new tiles appear, and the sport's line goes on naming only
  the old ones. Rewrite it in the same PR.
- **A slot named with a generic word.** "Semifinal" or "Week 3" in a slot's `name` is a copy
  of the display strings the screen already falls back to, and drifts from them. Leave
  `name` null unless the league has a proper name of its own for the slot.
- **A slot kind read off a round's name.** A 12-team bracket's First Round is not a
  `ROUND_OF_64`: kinds count back from the final, so the final is `FINAL`, the round before it
  `SEMIFINAL`, and so on. The database refuses a second slot of one kind in a phase.
- **Adding catalog values "for later".** Add a sport, scoring definition or enum value only
  with the code that uses it. Unused values are dead code and get deleted.
- **Hiding missing results with defaults.** An unscored participant is unranked, never a
  made-up score (`rules/testing-rules.md` §1B *Forbidden Application-Code Patterns*). A
  sport's real rule for a missing result (golf's unplayed-round score, a contest setting) is a documented scoring
  rule in its family, not a fallback.
