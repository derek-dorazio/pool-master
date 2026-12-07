-- #2666 part 3: a closed year's standings are read from league_championship_year_standings, which
-- only the close writes (part 2). A year closed before part 2 has no rows, so its standings would
-- be worked out again on every read and could move under a later re-settle.
--
-- Rather than compute places in SQL, the close is undone for those years and the championship year
-- is reopened: the hourly check closes each one again through the one writer, which writes the
-- standings and sends the year in review. A year the check re-closes keeps the league's profiles as
-- they stand, which for these years is what it had (the close froze the league's own profiles and
-- nothing between then and now could change a closed year's).
DELETE FROM "league_championship_years" lcy
WHERE NOT EXISTS (
  SELECT 1 FROM "league_championship_year_standings" s WHERE s."league_championship_year_id" = lcy."id"
);

-- Every settled year is checked again, since one of those closes may have been its last: the next
-- hourly check closes any league it reopened and settles the year again, and a year with nothing
-- left to close settles on that same run.
UPDATE "championship_years" SET "status" = 'OPEN', "settled_at" = NULL WHERE "status" = 'SETTLED';
