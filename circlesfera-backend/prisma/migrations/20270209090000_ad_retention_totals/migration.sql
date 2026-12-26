-- How many people a row of the test counts: one while the person is known, and
-- all of a group once they are let go, so that only totals stay.
ALTER TABLE "ad_retention" ADD COLUMN     "people" INTEGER NOT NULL DEFAULT 1;
