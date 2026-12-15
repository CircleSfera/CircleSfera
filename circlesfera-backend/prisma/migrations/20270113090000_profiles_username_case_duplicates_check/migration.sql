-- There is one /ana, whatever the case (PD-110): the next migration builds a
-- unique index on lower("username"). Two Profiles whose usernames differ only
-- in case would make that build fail halfway and leave an invalid index
-- behind, so they are looked for first, and the deploy stops here, with
-- nothing written, while any exist. No username is changed or removed: which
-- Profile keeps the name is decided by a person, never by a migration. A read
-- of production on 14 December 2026 found none.

DO $$
DECLARE
  duplicated integer;
BEGIN
  SELECT count(*) INTO duplicated
  FROM (
    SELECT lower("username")
    FROM "profiles"
    GROUP BY lower("username")
    HAVING count(*) > 1
  ) AS names;
  IF duplicated > 0 THEN
    RAISE EXCEPTION '% usernames are held by more than one Profile in different case; one name each is needed before the unique index on lower(username) can be built', duplicated
      USING ERRCODE = 'unique_violation';
  END IF;
END;
$$;
