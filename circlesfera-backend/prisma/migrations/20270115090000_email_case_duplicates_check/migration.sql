-- An email has one form, and one account or sign-in holds it whatever its
-- case: the next migration makes lower("email") unique in "users" and in
-- "sign_ins". Two rows of one table whose emails differ only in case, or in
-- the spaces around them, would make that build fail, so they are looked for
-- first, and the deploy stops here while any exist. The refusal changes no
-- table; Prisma records the migration as failed, and
-- scripts/prisma-migrate-deploy.sh marks it rolled back at once, so that the
-- next deploy, or the previous image, can still start. No email is changed
-- and no row is merged or removed: which account keeps an address is decided
-- by a person, never by a migration. A read of production on 15 December
-- 2026 found none in either table.

DO $$
DECLARE
  users_duplicated integer;
  sign_ins_duplicated integer;
BEGIN
  SELECT count(*) INTO users_duplicated
  FROM (
    SELECT lower(btrim("email"))
    FROM "users"
    GROUP BY lower(btrim("email"))
    HAVING count(*) > 1
  ) AS emails;
  SELECT count(*) INTO sign_ins_duplicated
  FROM (
    SELECT lower(btrim("email"))
    FROM "sign_ins"
    GROUP BY lower(btrim("email"))
    HAVING count(*) > 1
  ) AS emails;
  IF users_duplicated > 0 OR sign_ins_duplicated > 0 THEN
    RAISE EXCEPTION '% emails in users and % in sign_ins are held by more than one row in different case or spacing; one row each is needed before the unique indexes on lower(email) can be built', users_duplicated, sign_ins_duplicated
      USING ERRCODE = 'unique_violation';
  END IF;
END;
$$;
