-- #3148: an account's email holds at most 254 characters, the longest address mail can deliver
-- (RFC 5321) and the most EmailInputSchema takes, so sign-in and reset take every address
-- registration took. An address already longer is never cut short: the migration stops and names
-- how many there are, so each is fixed by hand before it runs again.
DO $$
DECLARE
  too_long INTEGER;
BEGIN
  SELECT count(*) INTO too_long FROM "users" WHERE char_length("email") > 254;
  IF too_long > 0 THEN
    RAISE EXCEPTION 'users.email: % account(s) have an email longer than 254 characters; shorten them before this migration runs', too_long;
  END IF;
END $$;

ALTER TABLE "users" ALTER COLUMN "email" SET DATA TYPE VARCHAR(254);
