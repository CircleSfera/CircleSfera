-- One account and one sign-in per email, whatever its case: Ana@x.com and
-- ana@x.com are one address, and the database refuses a second row with
-- either in "users" or in "sign_ins", whatever code writes it. Sign-in,
-- passkey options, password reset and sign-up look an email up as
-- LOWER("email") IN (LOWER($1)), so these indexes serve those lookups too,
-- and the non-unique ones of 20270114090000 they replace are dropped.
--
-- Decision: a plain CREATE UNIQUE INDEX, not CONCURRENTLY, all in one
-- statement. Both tables are small, so writes to them wait only for the
-- build. Prisma runs a migration's statements one by one, not in one
-- transaction, so the four are one DO block: a statement is all or nothing.
-- A build that fails (a duplicate that came in after the check, a lock not
-- given) then leaves nothing behind: no index half built or valid without
-- its record, and the old indexes in place. scripts/prisma-migrate-deploy.sh
-- marks the migration rolled back, so the previous image starts, and the
-- next deploy applies it. Each lock is waited for 5 seconds at most: DROP
-- INDEX takes ACCESS EXCLUSIVE on its table, and a drop left waiting would
-- queue every read of sign-in behind it.
--
-- schema.prisma cannot state an index on an expression: they live here only.
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  CREATE UNIQUE INDEX "users_email_lower_key" ON "users"(lower("email"));
  CREATE UNIQUE INDEX "sign_ins_email_lower_key" ON "sign_ins"(lower("email"));
  DROP INDEX "users_email_lower_idx";
  DROP INDEX "sign_ins_email_lower_idx";
END;
$$;
