-- One account and one sign-in per email, whatever its case: Ana@x.com and
-- ana@x.com are one address, and the database refuses a second row with
-- either in "users" or in "sign_ins", whatever code writes it. Sign-in,
-- passkey options, password reset and sign-up look an email up as
-- LOWER("email") IN (LOWER($1)), so these indexes serve those lookups too,
-- and the non-unique ones of 20270114090000 they replace are dropped.
--
-- Decision: a plain CREATE UNIQUE INDEX, not CONCURRENTLY, all in one
-- statement. Both tables are small, so a build is short. Prisma runs a
-- migration's statements one by one, not in one transaction, so the work is
-- one DO block: a statement is all or nothing. A build that fails (a
-- duplicate that came in after the check, a lock not given) then leaves
-- nothing behind: no index half built, and the old indexes in place.
-- scripts/prisma-migrate-deploy.sh marks the migration rolled back, so the
-- previous image starts, and the next deploy applies it.
--
-- Run again, it finishes what is left and changes nothing that is done: a
-- block that committed while its record was never written (the start cut
-- off during the build) is recorded as failed, and the wrapper applies it
-- once more. A unique index of the right name that is valid, unique and on
-- lower(email) is kept, never dropped or built again; any other index of
-- that name makes the CREATE fail, for a person to look at. An old index is
-- dropped only once its table's unique one is there.
--
-- Locks: from its build on, each table is held in SHARE mode (writes wait,
-- reads go on), then in ACCESS EXCLUSIVE mode for its drop (reads wait too),
-- until the block ends. Each lock is waited for 5 seconds at most
-- (lock_timeout), so a lock not given fails the block instead of queueing
-- sign-in behind it. In the worst case writes to users and sign_ins wait
-- about 4 x 5 seconds plus the builds, and an app transaction that takes
-- these locks in the other order may be aborted as a deadlock and answered
-- with a 500. Acceptable for tables this small.
--
-- schema.prisma cannot state an index on an expression: they live here only.
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';

  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
    WHERE i.indexrelid = to_regclass('users_email_lower_key')
      AND i.indrelid = to_regclass('users')
      AND i.indisvalid AND i.indisunique
      -- On lower(email) alone, and for every row.
      AND i.indnatts = 1 AND i.indpred IS NULL
      AND pg_get_expr(i.indexprs, i.indrelid) = 'lower(email)'
  ) THEN
    CREATE UNIQUE INDEX "users_email_lower_key" ON "users"(lower("email"));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
    WHERE i.indexrelid = to_regclass('sign_ins_email_lower_key')
      AND i.indrelid = to_regclass('sign_ins')
      AND i.indisvalid AND i.indisunique
      AND i.indnatts = 1 AND i.indpred IS NULL
      AND pg_get_expr(i.indexprs, i.indrelid) = 'lower(email)'
  ) THEN
    CREATE UNIQUE INDEX "sign_ins_email_lower_key" ON "sign_ins"(lower("email"));
  END IF;

  DROP INDEX IF EXISTS "users_email_lower_idx";
  DROP INDEX IF EXISTS "sign_ins_email_lower_idx";
END;
$$;
