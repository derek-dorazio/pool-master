/**
 * #1243 — app queries that read a growing table whole on purpose. Read by `index-check.ts`.
 *
 * An entry covers a statement on `table` whose shape (its SQL, placeholders written `$?`)
 * contains `sqlIncludes`; take the narrowest fragment that names the statement, usually its
 * filter. `reason` says why no index should serve it, or names the ticket that will add one. A fix
 * PR deletes its entry.
 */
export interface TableScanAllowance {
  table: string;
  sqlIncludes: string;
  reason: string;
}

export const TABLE_SCAN_ALLOWANCES: readonly TableScanAllowance[] = [
  {
    table: 'championship_years',
    sqlIncludes: 'FROM "public"."championship_years" WHERE "public"."championship_years"."status" = ',
    reason: 'The hourly championship year check reads the OPEN years (#2666). The table holds one row per calendar year a Season names, a handful '
      + 'that grows by one a year, so a whole read is the cheapest plan and an index on status would never be used.',
  },
  {
    table: 'championship_years',
    sqlIncludes: 'FROM "public"."championship_years" WHERE 1=1 ORDER BY "public"."championship_years"."id" DESC',
    reason: "The root admin's Championship years page (#2666) lists every year, newest first. The table holds one row per calendar year a Season names, "
      + 'a handful that grows by one a year, so the whole read is the plan any index would give.',
  },
  {
    table: 'sport_league_competition_play_in_links',
    sqlIncludes: 'WHERE ("public"."sport_league_competition_play_in_links"."slot_id" IN (',
    reason: "Copying a league's play-in links into a Season (#2369) reads the links from or into any of the slots being made. Adding a whole Season (#1995) names "
      + "every slot definition of the league, so the planner walks this table: definition rows set by migration, a handful per bracketed league (8 for March "
      + 'Madness), never growing with Seasons or contests. Read once per Season added or synced slot made.',
  },
  {
    table: 'sport_league_competition_slot_bracket_seats',
    sqlIncludes: 'WHERE ("public"."sport_league_competition_play_in_links"."slot_id" IN (',
    reason: "The same play-in link read (#2369, #1995) joins each link to the definition seat it feeds, to find links into the slots being made; with every "
      + "slot definition of the league named, the planner walks this table too. It holds definition rows set by migration (156 seats for March Madness), "
      + 'never growing with Seasons or contests.',
  },
  {
    table: 'leagues',
    sqlIncludes: 'FROM "public"."leagues" WHERE "public"."leagues"."status" = CAST($?::text AS "public"."PrismaLeagueStatus") ORDER BY',
    reason: 'The commissioner notices tell every active league of a due event, so they read every active league, and only when an event email is due; '
      + 'no screen calls it (#1313). The lifecycle sweep test sends it (#1303).',
  },
  {
    table: 'sport_events',
    sqlIncludes: 'FROM "public"."sport_events" WHERE 1=1 GROUP BY "public"."sport_events"."sport_league_id"',
    reason: "The root admin's Sports page (#1847) counts every sport league's events, so it groups every event: one row per sport league, a few thousand "
      + 'events in all. Only that page reads it, and an index cannot narrow a read of every row. (Its seasons are the current Season\'s own span since #2003.)',
  },
  {
    table: 'sport_events',
    sqlIncludes: 'FROM "public"."sport_events" WHERE EXISTS(SELECT "t0"."sport_event_id" FROM "public"."sport_event_provider_mappings" AS "t0" WHERE (1=1 AND ("public"."sport_events"."id") = ("t0"."sport_event_id") AND "t0"."sport_event_id" IS NOT NULL)) GROUP BY "public"."sport_events"."sport_league_season_id"',
    reason: 'The nightly current-Season recompute (#2003) asks which Seasons the sync has made an event in, for every league at once, so it groups every event that has '
      + 'a provider id by its Season. Only that nightly run reads it. It grows with the events synced: #3752 gives the fact an owner the recompute reads without walking events, '
      + 'and deletes this entry. (Seen once the repository tests ran on the app\'s client, #3697.)',
  },
  {
    table: 'sport_league_seasons',
    sqlIncludes: 'FROM "public"."sport_league_seasons" WHERE 1=1 OFFSET',
    reason: 'The nightly current-Season recompute (#2003) chooses every league\'s current Season from all its Seasons\' spans, so it reads every Season row: one per league per '
      + 'year, a few hundred in all. Only that nightly run reads it, and an index cannot narrow a read of every row.',
  },
  {
    table: 'sport_league_season_competition_slots',
    sqlIncludes: 'SELECT MIN("public"."sport_league_season_competition_slots"."starts_at") AS "_min$starts_at", "public"."sport_league_season_competition_slots"."sport_league_id" FROM "public"."sport_league_season_competition_slots"',
    reason: "The root admin's Sports page (#1847) shows every sport league's next start, the earliest of its Season slots still to be played (#2977), "
      + 'so it groups every league\'s scheduled slots: the current and next Seasons\' slots still to come, most of the table that is not a finished Season, '
      + 'a few thousand rows in all. Only that page reads it, and an index on status would pick most of the rows it does read.',
  },
  {
    table: 'sport_event_slots',
    sqlIncludes: 'SELECT MIN("public"."sport_league_season_competition_slots"."starts_at") AS "_min$starts_at", "public"."sport_league_season_competition_slots"."sport_league_id" FROM "public"."sport_league_season_competition_slots"',
    reason: "The root admin's Sports page next start (#2977) joins each slot to its event, for a test slot, which goes by its event's start: "
      + 'the same whole read as the slots above (the page already counts every event), one row per slot, a few thousand in all.',
  },
  {
    table: 'sport_events',
    sqlIncludes: 'SELECT MIN("public"."sport_league_season_competition_slots"."starts_at") AS "_min$starts_at", "public"."sport_league_season_competition_slots"."sport_league_id" FROM "public"."sport_league_season_competition_slots"',
    reason: "The root admin's Sports page next start (#2977) joins each slot to its event, for a test slot, which goes by its event's start: "
      + 'the same whole read as the slots above (the page already counts every event), one row per slot, a few thousand in all.',
  },
  {
    table: 'leagues',
    sqlIncludes: 'FROM "public"."leagues" WHERE 1=1 ORDER BY "public"."leagues"."name" ASC, "public"."leagues"."league_code" ASC',
    reason: "The root admin's Customers › Leagues grid (#1882) loads every league and filters on the client: no paging or server search in root admin "
      + '(Derek, 2026-11-18). Only that page reads it, and an index cannot narrow a read of every row.',
  },
  {
    table: 'users',
    sqlIncludes: 'FROM "public"."users" WHERE 1=1 ORDER BY "public"."users"."last_name" ASC, "public"."users"."first_name" ASC',
    reason: "The root admin's Customers › Users grid (#1882) loads every user and filters on the client: no paging or server search in root admin "
      + '(Derek, 2026-11-18). Only that page reads it, and an index cannot narrow a read of every row.',
  },
  {
    table: 'provider_sync_findings',
    sqlIncludes: 'FROM "public"."provider_sync_findings" WHERE 1=1 ORDER BY "public"."provider_sync_findings"."last_seen_at" DESC',
    reason: "The root admin's Findings grid (#1999) loads every finding and filters on the client: no paging or server search in root admin "
      + '(Derek, 2026-11-18). Resolved findings are deleted after 90 days, so the table stays small; an index cannot narrow a read of every row.',
  },
];
