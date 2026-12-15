-- Sign-in, passkey options, password reset and sign-up look an email up in
-- any case, as LOWER("email") IN (LOWER($1)): these indexes serve that
-- lookup, which the unique indexes on "email" cannot. Not unique: rows saved
-- before emails had one form may differ only in case; a unique index waits
-- for the production count. Built in the migration's transaction (not
-- CONCURRENTLY), so a failure leaves nothing behind; the tables are small
-- and writes to them wait only for the build.
-- schema.prisma cannot state an index on an expression: they live here only.
CREATE INDEX "users_email_lower_idx" ON "users"(lower("email"));
CREATE INDEX "sign_ins_email_lower_idx" ON "sign_ins"(lower("email"));
