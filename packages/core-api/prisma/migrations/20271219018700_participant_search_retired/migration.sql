-- #3291 S3: the participant catalog is listed one sport league at a time, so nothing searches it
-- by text any more (its last callers were the browser suite's hand-made test players). The trigram
-- indexes that served that substring search serve nothing.

-- DropIndex
DROP INDEX "participants_name_trgm_idx";
DROP INDEX "participants_first_name_trgm_idx";
DROP INDEX "participants_last_name_trgm_idx";
DROP INDEX "participants_short_name_trgm_idx";
DROP INDEX "participants_abbreviation_trgm_idx";
