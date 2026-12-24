# Contest Template Guidelines

What we have learned so far about which contest templates a sport league should offer. These
are **guidelines and recommendations, not rules**. We are still learning which contest types
people use. Use them as the starting point when setting up a new sport or sport league, or when
reviewing a league's templates. Depart from them when the league gives a reason, and say why in
the PR. When one of these turns out wrong, change it here.

The templates themselves are rows seeded by migration, and the code is the source of truth for
what each league offers today. This page holds no per-league counts, so it does not go stale
when templates change.

**Some of these are checked by the seeded-template integration test**
(`tests/integration/core-api/contest-template-reference-data.integration.ts`); they are marked *(checked)*. Departing from
one means changing that test in the same PR, with the reason. How a template is named, described and checked is a rule:
`rules/ux-rules.md` §12 *League Pages and Commissioner Tools* (item 12).

They come from the owner's league-by-league template review of November 2026.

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
  competitions; only the contest types that allow it take it (`allowsSeasonCoverage`: random
  draw, survivor and pick'em today; tiered and budget wait on Season tiers and prices, #3075), and
  its coverage mode cannot change once a contest was made from it. A soccer tournament with a group
  stage offers a full-tournament survivor and pick'em straight up beside its matchday and knockout
  ones, neither a default (the owner, 2026-12-24): the survivor leaves out the third-place play-off,
  which only the two beaten semifinalists play, and the pick'em lists it. No NFL survivor runs from
  week 1 to the Super Bowl: the weekly survivor and the playoff survivor are enough.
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
- **No second-chance brackets** *(checked: every bracket starts at round 1)*. A bracket starting at a later round (the Sweet 16) is a
  possible future idea.

## Pick'em and survivor

- **Regular seasons get pick'em and survivor across the weeks**: straight up, against the
  spread, and confidence.
- **A slate of one-off postseason games** (bowl games, conference title games): pick'em straight
  up and against the spread, each slate its own competition, so a bowl pick'em leaves out the
  CFP games.
- **Against the spread is switched off until a feed sends spreads** (#2360): every setup scored
  against the spread is seeded but inactive, since no provider sends a spread and a live league
  can't depend on an admin typing one for every game. They are switched back on when a spread
  feed is chosen.
- **College football:** limit the weekly pick'em to ranked games, any game with a team ranked
  25 or better, which the commissioner can change.
- **A team can play twice in a week** (#3265): a calendar week's event holds every game the feed
  lists, so a team may play several games and a pair may meet twice. No template covers a
  calendar-week slot today; the first one that does must say how its picks read such a week
  (survivor's one team a week, a roster team's week score).
- **Survivor on a playoff:** one pick per round. Tennis gets no survivor. A bracket is the
  better format there.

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
