-- #3871 (epic #3280): a participant is its league's, whatever loaded it. Since #3290 P1 a set's
-- participants are written by the TEST_DATA provider through its identity mappings, and no route
-- makes a test participant any more (#3290 slice D2), so the column every row holds as false goes.
-- Whether a league's participants came from test data is its provider's (#3290, 1-A).
ALTER TABLE "participants" DROP COLUMN "is_test_data";
