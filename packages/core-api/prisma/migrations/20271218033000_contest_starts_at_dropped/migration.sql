-- League model 16 part B (#2015): a contest's start is no longer stored. Its cutoff is its first
-- covered Game's start (a squares grid's own Game's kickoff), computed from its covered slots, and
-- the API returns it computed. The column held the moment a contest went live, a copy of that.

-- AlterTable
ALTER TABLE "contests" DROP COLUMN "starts_at";
