-- 20c (#2023): cup weights go. Every contest counts x1 toward its cup and the championship, and a
-- commissioner no longer leaves a contest out.

-- A finish settled at another weight is scored again at x1 on its league's points table, the way
-- settlement scores one (`cupFinishPoints`): tied entries split the points of the places they
-- cover, in tenths, rounded. A NORMAL finish already is.
-- The rescore reads the league's scale as it is today; a NORMAL finish keeps the points of the
-- scale it was settled on, so the two can differ where a commissioner changed the scale since.
UPDATE "contest_squad_finishes" AS f
SET "points" = scored."points"
FROM (
  SELECT f2."contest_id", f2."squad_id", ROUND(SUM(
    CASE l."cup_points_scale"
      WHEN 'STANDARD' THEN COALESCE((ARRAY[100, 80, 65, 55, 48, 42, 37, 33, 30, 27, 25, 23, 21, 19, 17, 15, 13, 11, 9, 7])[covered.place], 5)
      WHEN 'TOP_TEN' THEN COALESCE((ARRAY[25, 18, 15, 12, 10, 8, 6, 4, 2, 1])[covered.place], 0)
      WHEN 'FIELD_BEATEN' THEN GREATEST(0, f2."ranked_entry_count" - covered.place + 1)
      ELSE COALESCE(l."cup_custom_points"[covered.place], 0)
    END
  ) * 10.0 / f2."tied_count")::INTEGER AS "points"
  FROM "contest_squad_finishes" AS f2
  JOIN "leagues" AS l ON l."id" = f2."league_id"
  CROSS JOIN LATERAL generate_series(f2."place", f2."place" + f2."tied_count" - 1) AS covered(place)
  WHERE f2."weight" <> 'NORMAL'
  GROUP BY f2."contest_id", f2."squad_id", f2."tied_count"
) AS scored
WHERE f."contest_id" = scored."contest_id" AND f."squad_id" = scored."squad_id";

ALTER TABLE "contest_squad_finishes" DROP COLUMN "weight";
ALTER TABLE "contests" DROP COLUMN "cup_weight";
DROP TYPE "PrismaCupWeight";
