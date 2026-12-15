-- One /ana, whatever the case (PD-110): ana, Ana and ANA are one username, and
-- the database refuses a second Profile with any of them, whatever code writes
-- the row. Username lookups compare lower("username") with lower() of the name
-- asked for, so this index also serves them. Prisma's schema cannot state an
-- index on an expression; it is kept here only, as the partial indexes are.
-- No IF NOT EXISTS: a build that failed leaves an invalid index of this name,
-- and running this again must fail on it rather than take it as done.
CREATE UNIQUE INDEX CONCURRENTLY "profiles_username_lower_key" ON "profiles"(lower("username"));
