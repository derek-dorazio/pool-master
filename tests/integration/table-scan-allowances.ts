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
    table: 'users',
    sqlIncludes: 'WHERE is_root_admin = true AND status = $?::"UserStatus"',
    reason: "The last-root-admin rule locks the active root admins' rows in id order (#2474). The users index on (is_root_admin, status) reaches the handful of "
      + "root admins at scale; on the tests' small users table the planner walks the primary key instead, because that already gives the id order the lock needs.",
  },
  {
    table: 'sport_league_season_competition_slots',
    sqlIncludes: '"status" IN (CAST($?::text AS "public"."PrismaSeasonSlotStatus")',
    reason: "A league's current contests leave out a draft whose first covered slot has started (#2013): under way, or past its first game's start. Measured "
      + 'at scale (#2272: 100,000 contests, 200,000 covered slots, every seeded Season\'s 1,244 slots): Postgres hashes the started slots once, a whole read of '
      + "this table in 0.3 ms, and joins them to the league's own covered slots, reached through the contests' league index (8 ms in all). The table holds one row "
      + 'per Season slot of every sport league and keeps every past Season, so it grows by about 1,200 rows a year; half a Season\'s slots have started by '
      + 'mid-season, so no index on status or start would narrow it. Recheck the plan once the table passes about 25,000 rows (some 20 Seasons) or the read passes 50 ms.',
  },
  {
    table: 'leagues',
    sqlIncludes: 'FROM "public"."leagues" WHERE "public"."leagues"."is_active" = $? ORDER BY',
    reason: 'The commissioner notices tell every active league of a due event, so they read every active league, and only when an event email is due; '
      + 'no screen calls it (#1313). The lifecycle sweep test sends it (#1303).',
  },
  {
    table: 'contest_sport_events',
    sqlIncludes: 'NOT ("public"."contests"."status" = CAST($?::text AS "public"."PrismaContestStatus") AND (EXISTS(SELECT "t0"."contest_id" FROM "public"."contest_sport_events"',
    reason: "A league's current contests leave out a draft whose event has started. The generic plan on the tests' near-empty tables hashes that EXISTS over every row; "
      + 'the real plan checks each of the league\'s contests through contest_sport_events_contest_id_sport_event_id_key, and costs far less, so Postgres keeps it (checked on 50k contests, #1302).',
  },
  {
    table: 'contest_entries',
    sqlIncludes: 'SET "last_standings_email_position" = placed.position',
    reason: "A standings email records each placed entry's position by id. On the tests' near-empty table the plan hashes the ids against every entry; "
      + 'the real plan looks up each id through contest_entries_pkey, so Postgres keeps it (checked on 200k entries, #1302).',
  },
  {
    table: 'sport_events',
    sqlIncludes: 'FROM "public"."sport_events" WHERE 1=1 GROUP BY "public"."sport_events"."sport_league_season_id"',
    reason: "The root admin's Sports page (#1847) counts every sport league's events, so it groups every event: one row per Season (#2004), a few thousand "
      + 'events in all. Only that page reads it, and an index cannot narrow a read of every row. (Its seasons are the current Season\'s own span since #2003.)',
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
    table: 'sport_league_seasons',
    sqlIncludes: 'SELECT "public"."sport_league_seasons"."id", "public"."sport_league_seasons"."sport_league_id" FROM "public"."sport_league_seasons" WHERE 1=1',
    reason: "The root admin's Sports page (#1847) names the league of every Season its event counts are grouped by (#2004): a few Seasons per league, "
      + 'a few hundred rows in all, read whole once for the page. An index cannot narrow a read of every row.',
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
