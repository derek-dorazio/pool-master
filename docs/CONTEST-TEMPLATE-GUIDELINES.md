# Contest Template Guidelines

What we have learned so far about which contest templates a sport league should offer. These
are **guidelines and recommendations, not rules**. We are still learning which contest types
people use. Use them as the starting point when setting up a new sport or sport league, or when
reviewing a league's templates. Depart from them when the league gives a reason, and say why in
the PR. When one of these turns out wrong, change it here.

The templates themselves are rows seeded by migration, and the code is the source of truth for
what each league offers today. The table under *What each league offers* below is a summary
for readers: it names contest types and what they cover, never counts, and a PR whose migration
adds a contest type to a league, or takes one away, changes its row in the same PR.

**Some of these are checked by the seeded-template integration test**
(`tests/integration/core-api/contest-template-reference-data.integration.ts`); they are marked *(checked)*. Departing from
one means changing that test in the same PR, with the reason. How a template is named, described and checked is a rule:
`rules/ux-rules.md` §12 *League Pages and Commissioner Tools* (item 12).

They come from the owner's league-by-league template review of November 2026, the whole-Season
decisions of 10 December 2026 (#2971) and the review of 24 December 2026, when the owner went
through a list of contest types to add (decisions log, #3260).

## What each league offers

A plain cell is on `main`. *Being built* is decided and under way, with its ticket. Against the
spread is seeded but switched off for every league until a feed sends spreads (#2360).

### Leagues switched on

| League | Pick'em | Survivor | Bracket | Sweepstakes | Tiered and budget | Squares | Clutch Card |
|---|---|---|---|---|---|---|---|
| NFL | Weekly, straight up and confidence; every playoff game, straight up and confidence | Weekly over weeks 1 to 18; playoffs, one team a round | Playoffs | Playoffs | Playoffs | Any playoff game | Playoffs, conference finals, Super Bowl |
| NCAA Men's Football | Weekly over weeks 1 to 14, the poll's top 25 games, straight up and confidence; bowls; conference title games; every CFP game, straight up and confidence. | Weekly over weeks 1 to 14; CFP | CFP | CFP; bowls | CFP | CFP, bowls and title games | CFP, semifinals, title game |
| NCAA Men's Basketball | None | Tournament | Tournament; conference tournaments | Tournament | Tournament | Championship game | Tournament, semifinals, championship |
| NCAA Women's Basketball | None | Tournament | Tournament | Tournament | Tournament | Championship game | Tournament, semifinals, championship |
| NBA | None | Playoffs | Playoffs | Playoffs | Playoffs | None | Conference finals, Finals |
| NHL | None | Playoffs | Playoffs | Playoffs | Playoffs | None | Conference finals, Stanley Cup Final |
| MLB | None | Playoffs | Playoffs | Playoffs | Playoffs | None | League championship series, World Series |
| WNBA | None | Playoffs | Playoffs | Playoffs | None (8 teams) | None | Semifinals, Finals |
| FIFA World Cup | Group matchdays, straight up and confidence; full tournament, straight up, not the default | Knockout; full tournament, not the default | Knockout | Full tournament (the default); knockout | Full tournament (the default); knockout | None | Semifinals, final |
| Premier League | Matchweek, straight up and confidence | Matchweeks ("Last Man Standing") | None | None | None | None | None |
| MLS | Matchweek, straight up and confidence | Matchweeks over the regular season ("Last Man Standing"); playoffs, one team a round | Playoffs | Playoffs | Playoffs | None | Conference finals, MLS Cup |
| PGA TOUR | None | None | None | Each tournament | Each tournament | None | None |
| Formula 1 | None | None | None | Each race | Each race | None | None |

### Leagues switched off

Their templates stay seeded (the owner, November 2026), so a league comes back with its contests.

| League | What is seeded | Being built or waiting |
|---|---|---|
| FIFA Women's World Cup, UEFA European Championship | As the World Cup, without Clutch Cards | Full-tournament pick'em and survivor, and full-tournament tiered and budget as the default, as the World Cup's. Switched on again with #1814 |
| Copa América | As the World Cup, without tiered, budget and Clutch Cards | Full-tournament pick'em and survivor as the World Cup's. Switched on again with #1814 |
| UEFA Champions League | League-phase matchday pick'em; knockout survivor, bracket, sweepstakes, tiered and budget; Clutch Cards on the semifinals and final | Deferred (#3854) |
| ATP, WTA, NCAA tennis | Bracket, sweepstakes, tiered and budget on each tournament | NCAA tennis: #1815 |
| LPGA Tour | As the PGA TOUR | |
| NASCAR Cup Series, IndyCar, US Thoroughbred, UCI WorldTour (men's and women's), World Marathon Majors | Sweepstakes, tiered and budget on each event | |
| NWSL, PWHL, NCAA Women's Hockey | Playoffs: survivor, bracket, sweepstakes | #1815 |
| NCAA Men's Hockey | Playoffs: survivor, bracket, sweepstakes, tiered and budget | #1815 |
| NCAA Men's and Women's Soccer | Tournament: bracket, sweepstakes | #1815 |

### Deferred or decided against

The owner's reason on 24 December 2026 for deferring more leagues: test each format on the first
sport leagues, with pilot leagues and contests, before adding more.

| What | Where it stands |
|---|---|
| La Liga, Bundesliga, Serie A, Ligue 1 and the other soccer leagues: matchweek pick'em and survivor | Deferred (#818) |
| Switching on the Champions League | Deferred (#3854) |
| One and Done: one competitor per event all season, each once, nobody knocked out (golf first) | Deferred, with a high-level plan (#3855) |
| March Madness squares on each Final Four semifinal | Deferred (#3856) |
| One squares board for a whole tournament | Deferred (#2166) |
| A bracket that starts at a later round ("second chance") | Deferred (#2171) |
| Margin Card | An idea, not scheduled (#2151) |
| Weekly pick'em and survivor on the NBA, WNBA, NHL and MLB regular seasons | Decided against for now (the owner, November 2026, kept 24 December 2026) |
| An NFL survivor from week 1 to the Super Bowl | Decided against (the owner, 24 December 2026): the weekly and playoff survivors are enough |
| Regular-season squares; squares on series, soccer or hockey | Decided against (the owner, November 2026) |

## General

- **Keep to the common formats.** Offer the formats people already know for the sport, and
  only the variations that change how it plays. A league few people will use gets fewer
  templates, not every format.
- **Men's and women's leagues get the same templates**, unless there is a real difference (fewer
  playoff rounds, a smaller field).
- **No template for a field that does not exist yet.** For example, no upset-bonus template where
  the field has no seeds. Add it when the feed starts giving seeds.
- **A contest stays inside one competition, unless it covers the whole Season.** This one is a
  rule, not a recommendation: the template coverage check refuses a template that spans
  competitions under every coverage but SEASON. A soccer tournament's group matchdays are its
  group stage, a competition of their own (#2971), so a matchday pick'em covers them while
  brackets stay on the knockout. A SEASON template covers every slot it lists across the Season's
  competitions; only the contest types that can take their picks before the first slot, or are
  picked slot by slot as each opens, allow it (`allowsSeasonCoverage`: random draw, tiered and
  budget, picked once before the first slot; survivor and pick'em, picked slot by slot), and its
  coverage mode cannot change once a contest was made from it. Where it is offered is under
  *Whole-Season contests* below.
- **A playoff pick'em picks every game of each round, a round a week.** The NFL and the College
  Football Playoff each offer one straight up and one with confidence points, from a starting
  round on, neither a default (the owner, 2026-12-24). Only the opening round's teams must be known
  to make one: the later rounds' come from the results.
- **Introduce a new contest type in one sport first** and see how it is taken up before adding
  it everywhere.

## Tiered and budget

- **Every tiered template has a budget twin** on the same slots, picks and counting rule
  *(checked)*. Clutch Card and Margin Card, below, are tiered only, but each is its own contest
  type rather than a tiered template, so the twin rule does not reach them and the test needs
  no exception.
- **Playoffs of 12 or more teams only** *(checked)*. With fewer teams the tiers are too thin to
  give a real choice. Leagues with an 8-team playoff (WNBA, NWSL) or a 4-team one (PWHL) get
  none. The test reads this as a knockout with a round of 16 or earlier, which agrees with 12 or
  more teams for every league today; a 9 to 11 team field is where the two could differ. Bowl
  games and conference title games get none: they are no playoff, and their teams have no seeds.
- **Team playoffs: three or four tiers, one pick each, all count**, the tiers following the
  field's seed structure. For example, the NFL's tier 1 is the #1 seeds, tier 2 seeds 2 to 4,
  tier 3 the rest, and March Madness uses seed lines 1-4, 5-8, 9-12 and 13 on. Fit the ranges to
  the league's real seed numbering, so no tier is left empty: the NHL seeds within each
  division, so its tiers are the 1 seeds, the 2 seeds, then the rest.
- **Individual fields (golf, tennis): two templates.** One with one pick per tier where every
  pick counts, and one where only the best 4 count.
- **Racing:** one tiered and one budget, every pick counts.
- **A budget entry has at least three picks.** Prices are worked out for the contest's number of
  picks, so the favorites together always cost more than the budget and every entry mixes dear and
  cheap picks (`rules/domain-model-concepts.md` §4, `PricingProfileDefinition`).
- **Tier and price source:** use seeds where the field has them, the odds where it does not, and
  a ranking as the fallback (college football). A profile can list its sources in order.

## Random draw (shown as "Sweepstakes")

- **Team knockouts and tennis: three templates** *(checked)*. *Straight up* (one point per win),
  *Escalating* (points double each round) and *Full* (escalating plus an upset bonus by seed
  difference).
  - Where the field has seeds, Full is the default.
  - Where it has none (World Cup, Euro, Copa América), offer only Straight up and Escalating,
    with Escalating as the default.
- **A tournament with a group stage: two pairs** (#2971). The *full tournament* pair (SEASON
  coverage) is drawn from every team of the Season before the first group match, so nobody is
  asked to enter before the groups for teams that score only later: a group stage win scores 1,
  then the first knockout round 2, doubling each round (Escalating, the league's default), or 1
  point a win throughout (Straight up). The *knockout* pair covers the knockout alone, is drawn
  from the teams seated in its first knockout round once they are set, and scores 1 for a first
  round win. Each pair says its scope in its name ("1 team each, full tournament, ...",
  "1 team each, knockout, ..."). A third-place play-off scores nothing in either.
- **A team that is out stays dealt.** In a full-tournament sweepstake a team out in the groups
  simply stops scoring: the knockout's board lists it under its entry as out, with no score there,
  once the knockout's first round is fully drawn, and as still in until then.
- **A slate of one-off postseason games** (bowl games) *(checked)*: Straight up alone, one point
  per win, each game its own final. Never the league's default: its playoff keeps that. A
  regular-season week gets none: weeks are for pick'em and survivor.
- **A bye counts as a win.** A series win counts as one win.
- Golf and finish-position random draws keep their own scoring.
- Call it "Sweepstakes" on screen in every sport. It is the classic office pool.

## Brackets

- **Brackets follow the random draw** *(checked)*: Straight up, Escalating and Full where the field has
  seeds (Full the default), and Straight up and Escalating where it has none (Escalating the
  default).
- **Any single-elimination event can have a bracket**, including conference tournaments.
- **A third-place game is no round of a bracket.** Round values count the knockout rounds only, so
  the final scores the last round's value whether or not the event plays a third-place game. The
  third-place pick itself scores what a semifinal pick scores (owner's decision, 2026-12-24, #3862):
  members have to make the pick, so it counts, but never for as much as the final.
- **No second-chance brackets** *(checked: every bracket starts at round 1)*. A bracket starting at a later round (the Sweet 16) is a
  possible future idea.

## Pick'em and survivor

- **A regular season that offers weekly contests** (football, and soccer per the bullet below)
  **gets pick'em and survivor across the weeks**: pick'em straight up, against the spread, and
  confidence.
- **A slate of one-off postseason games** (bowl games, conference title games): pick'em straight
  up and against the spread, each slate its own competition, so a bowl pick'em leaves out the
  CFP games.
- **Against the spread is switched off until a feed sends spreads** (#2360): every setup scored
  against the spread is seeded but inactive, since no provider sends a spread and a live league
  can't depend on an admin typing one for every game. They are switched back on when a spread
  feed is chosen.
- **College football:** limit the weekly pick'em to ranked games, any game with a team ranked
  25 or better, which the commissioner can change *(checked: the three NCAA men's football
  weekly pick'ems set the poll's top 25 and the NFL's play every game; survivor plays every
  game)*. Its weeks are the regular season's, 1 to 14; title games, Army–Navy and the bowls
  are in no week.
- **A team can play twice in a week** (#3265): a calendar week's event holds every game the feed
  lists, so a team may play several games and a pair may meet twice. No template covers a
  calendar-week slot today; the first one that does must say how its picks read such a week
  (survivor's one team a week, a roster team's week score).
- **Soccer league seasons read by matchweek** (the Premier League, MLS, #3857): pick'em straight
  up (the default) and confidence on one matchweek, and a Last Man Standing survivor over the
  regular season's matchweeks only, never running into a playoff, a team picked again once every
  club is used. MLS's playoff survivor stays its default survivor. A club can play two matches in
  an MLS matchweek; a survivor pick is one match, so the entry picks which.
- **Survivor on a playoff:** one pick per round. Tennis gets no survivor. A bracket is the
  better format there.
- **Pick'em on a playoff of single games** (the NFL's, the CFP; #2971 slice E):
  every game of each round, a round a week, straight up and confidence. Never the league's
  default.
- **A soccer league's regular season** follows the Premier League: matchweek pick'em straight
  up and confidence, and a survivor where a loss, a draw or a missed pick puts the entry
  out. No tiered, budget, squares or bracket.
- **Descriptions say what the rules do** (#4623): a survivor's says a missed pick puts the entry
  out, and a tie or a draw where a game it covers can end level; a bracket over series asks for
  every winner, not every game.

## Whole-Season contests

A contest that runs from a Season's first slot through its last, across competitions (#2971).

- **Only for a tournament whose group stage leads into its knockout** (the World Cup, the
  Women's World Cup, the Euro, Copa América): the full-tournament sweepstake, a full-tournament
  survivor and pick'em straight up (#2971 slice E; neither is a league's default, its matchday
  pick'em and knockout survivor keep that) and full-tournament tiered and budget
  for the World Cup, the Women's World Cup and the Euro (#3075; the league's default, the
  knockout versions staying).
- **Not for a league with a regular season and playoffs** (the owner, 24 December 2026): its
  weekly contests and its playoff contests already cover both, so the NFL gets no survivor from
  week 1 to the Super Bowl and MLS none into its playoffs.
- **A league phase that leads into a knockout** (the Champions League) gets none for now: the
  owner's choice of 24 December 2026 covers the four tournaments above, and the question comes
  back when that league is switched on (#3854).
- The full-tournament survivor leaves out a third-place match; the pick'em lists it.
- **A full-tournament tiered or budget template is picked once** (#3075), from the tier set or
  prices of the first slot it covers, so it lists the first group matchday, and it is offered
  only once every team of the Season holds a tier or a price there. Its description says how it
  counts: the best N in each event, then summed. Each of the pair says its scope in its name
  ("Tiered: full tournament, ...", "Tiered: knockout, ...").
- The rule that allows this coverage is the General bullet *A contest stays inside one
  competition* above.

## Squares

- **Squares only on single games with period scores** that people gather to watch: football
  games and the March Madness final *(checked)*.
- **None on series** (NBA, NHL, MLB), **on soccer or hockey**, or **on regular-season games**.

## Clutch Card (players scored by their stats)

Seeded (*checked*) for the NFL, the CFP, men's and women's March Madness, the NBA, WNBA, NHL and
MLB, and the World Cup, Champions League and MLS, by the shapes below, each 1 player per tier with
the best 4 counting, scored by each player's stats in every covered game (#2030). The widest card
is each league's default. Bowl cards come later.

- **The Clutch Cup.** A single-round Clutch Card counts in cups; a card over several rounds
  doesn't. A league with two or more counted Clutch Cards a year has a Clutch Cup: every league
  with a semifinals (or conference finals) card and a final card.

- **Playoffs only.** No regular-season cards for now.
- **Single-game knockouts** (NFL, CFP, March Madness): a card on the whole playoff, one on the
  semifinals alone (the NFL's conference finals), and one on the final. No final-four card: it
  would repeat the other two (the owner, December 2026). **A one-off postseason game** (a bowl game) gets its own card.
- **Series knockouts** (NBA, NHL, MLB, WNBA): a card on the semifinals (the conference finals)
  and one on the finals. **A two-round playoff:** the final only.
- **Single-match tournaments** (soccer cups): a card on the semifinals and one on the final.
- **Tiered only, never budget.** A salary-cap lineup of players is daily fantasy, which this
  product stays clear of in format and in wording (no "fantasy" or "DFS").
- **Team sports only, and only where the feed has per-game player stats.** None for individual
  sports (golf, tennis, racing, cycling, running, combat sports).
- **None for conference tournaments** at first. The biggest conferences may get one later.
- **For a new sport, check where Clutch Card stands, and ask the owner before choosing its
  cards.**

## Margin Card (teams scored by their point margin)

An idea, not built yet.

- **Football first, to see if it is taken up:** a card per regular-season week and per playoff
  round, for the NFL and college football.
- **Not over a slate that spans several weeks** (bowl games).
- **Tiered only.** Tiers come from the point spread, because a margin depends on the matchup,
  not only on the team. College football falls back to the ranking when a game has no spread.
- **Plain point differential.** The tiers already charge for picking the favorite.
