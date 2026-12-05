-- #2165: a provider season type for a feed that numbers its weeks across the whole season and names
-- no season type (BALLDONTLIE college football). A SEASON_PLACE mapping or finding with it names the
-- feed's week as its place.
ALTER TYPE "PrismaProviderSeasonType" ADD VALUE 'WHOLE_SEASON';
