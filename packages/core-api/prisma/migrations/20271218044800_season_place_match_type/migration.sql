-- 10h.4b (#2442): a slot provider mapping can match a game by the season type and place the
-- provider puts it in, typed, instead of a code string (`POST:3`). The enum value is added on its
-- own, so the next migration can use it once it is committed.
ALTER TYPE "PrismaSlotProviderMatchType" ADD VALUE 'SEASON_PLACE' AFTER 'PROVIDER_CODE';

CREATE TYPE "PrismaProviderSeasonType" AS ENUM ('REGULAR_SEASON', 'PLAY_IN', 'POSTSEASON');
