#!/usr/bin/env sh
# Deploy Prisma migrations, recovering the ones whose failure can be undone.
# A migration recorded as failed stops every later `migrate deploy` (P3009),
# this image's and the previous one's alike, so production would stay down:
# a failure that changed nothing is never left recorded as failed.
#
# Each recovery retries the deploy at most once. When the retry fails too,
# the migration is marked rolled back again, the reason is printed, and the
# script exits 1: the deploy's health check fails and the previous image,
# which does not have the migration, starts on a database it accepts.
set -eu

PRISMA=./node_modules/.bin/prisma
ERR=$(mktemp)
trap 'rm -f "$ERR"' EXIT

# Failed once on production; a failed run of each changed nothing. Recorded
# as failed (P3009): marked rolled back and applied again.
RECOVERABLE_MIGRATIONS="20260827160002_user_profile_ownership_sync 20261228090000_drop_person_payout_account_column"

# Refuse, before changing anything, while the data is not ready for them
# (the reason is in the error). A refusal is marked rolled back at once, so
# it never stays recorded as failed; once the data is fixed, the next deploy
# applies it. One recorded as failed by an older run of this script is
# marked rolled back and applied again.
#   20270101200000_plan_withdrawal_columns_archived: an old-style plan
#     withdrawal is unfinished.
#   20270113090000_profiles_username_case_duplicates_check: two Profiles hold
#     one username in different case.
#   20270115090000_email_case_duplicates_check: two accounts, or two
#     sign-ins, hold one email in different case or spacing.
#   20270115090100_email_lower_unique_indexes: builds its unique indexes and
#     drops the old ones in one statement, so a failure (a duplicate that
#     came in after the check, a lock waited for 5 seconds) changes nothing
#     either. Applied again after a run that committed but was not recorded,
#     it keeps the indexes built and finishes what is left.
REFUSING_MIGRATIONS="20270101200000_plan_withdrawal_columns_archived 20270113090000_profiles_username_case_duplicates_check 20270115090000_email_case_duplicates_check 20270115090100_email_lower_unique_indexes"

# Builds profiles_username_lower_key CONCURRENTLY, outside a transaction: a
# build that fails or is cut off leaves the index behind, invalid, and the
# migration recorded as failed; running it again fails on that index.
USERNAME_INDEX_MIGRATION="20270113090100_profiles_username_lower_index"

deploy() {
  "$PRISMA" migrate deploy 2> "$ERR"
}

# Prints the error of the last deploy into the deploy's log, without the
# values a row holds. A unique or foreign key violation names the key and
# its value ("Key (lower(email))=(ana@x.com) is duplicated"); a value may hold
# ")", "=" or spaces (a quoted email), so all of it, key included, from
# "Key (" to Postgres's own ending is redacted; with no ending on the line,
# the rest of the line. "Failing row contains (...)" names a whole row: the
# rest of that line too. The index or constraint is named elsewhere in the
# error. A value broken over lines is beyond a line-by-line redaction.
print_error() {
  sed -E \
    -e 's/Key \(.*\)( is duplicated| already exists| is not present in table| is still referenced from table)/Key (redacted)\1/' \
    -e 't' \
    -e 's/Key \(.*/Key (redacted)/' \
    -e 's/Failing row contains \(.*/Failing row contains (redacted)/' \
    "$ERR" >&2
}

# The first of these migrations that the error of the last deploy names, when
# it failed on a migration (P3018: it failed now; P3009: it was recorded as
# failed before).
failed_migration_among() {
  grep -qE "P3009|P3018" "$ERR" || return 1
  for migration in $1; do
    if grep -q "$migration" "$ERR"; then
      echo "$migration"
      return 0
    fi
  done
  return 1
}

roll_back() {
  "$PRISMA" migrate resolve --rolled-back "$1"
}

# Runs SQL on the database; quiet, its exit code tells whether it ran.
run_sql() {
  printf '%s\n' "$1" | "$PRISMA" db execute --stdin > /dev/null 2>&1
}

# The same, printing the database's error when it fails.
run_sql_telling_why() {
  printf '%s\n' "$1" | "$PRISMA" db execute --stdin > /dev/null
}

# Whether the index is there, valid, and the one the migration builds: then
# the build finished and only its record was not written.
username_index_built() {
  run_sql "DO \$\$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
    WHERE i.indexrelid = to_regclass('profiles_username_lower_key')
      AND i.indrelid = to_regclass('profiles')
      AND i.indisvalid AND i.indisunique
      AND i.indnatts = 1 AND i.indpred IS NULL
      AND pg_get_expr(i.indexprs, i.indrelid) = 'lower(username)'
  ) THEN
    RAISE EXCEPTION 'not built';
  END IF;
END
\$\$;"
}

# Drops the index only while it is invalid, never a valid one; a drop of an
# invalid index changes no row. The validity is read under SHARE UPDATE
# EXCLUSIVE, the lock a build holds, so a build still running is waited for
# and one that has just made the index valid is seen: that index stays. The
# DROP then takes ACCESS EXCLUSIVE on profiles, which queues every read of
# the table behind it while it waits: each lock is waited for 5 seconds at
# most, and a wait that long fails the drop instead of stalling the reads.
drop_invalid_username_index() {
  run_sql_telling_why "DO \$\$
BEGIN
  SET LOCAL lock_timeout = '5s';
  LOCK TABLE \"profiles\" IN SHARE UPDATE EXCLUSIVE MODE;
  IF EXISTS (
    SELECT 1 FROM pg_index
    WHERE indexrelid = to_regclass('profiles_username_lower_key')
      AND NOT indisvalid
  ) THEN
    DROP INDEX \"profiles_username_lower_key\";
  END IF;
END
\$\$;"
}

# Migrations whose comments were rewritten after they were applied keep the
# checksum of their new file (scripts/realign-migration-checksums.sql), so
# the database's record matches the files: `migrate dev` would offer to reset
# a copy of it otherwise. Once moved, a run changes nothing. A failure here
# leaves the old checksums, which the deploy does not need: it goes on.
if ! "$PRISMA" db execute --file ./scripts/realign-migration-checksums.sql > /dev/null; then
  echo "⚠️  The checksums of migrations with rewritten comments were not updated (the reason is above); the deploy goes on." >&2
fi

retried=no
while :; do
  if deploy; then
    exit 0
  fi

  if migration=$(failed_migration_among "$REFUSING_MIGRATIONS"); then
    if grep -q "P3009" "$ERR" && [ "$retried" = no ]; then
      echo "⚠️  $migration was recorded as failed — marking it rolled back and applying it again..."
      roll_back "$migration"
      retried=yes
      continue
    fi
    roll_back "$migration"
    print_error
    echo "✗ $migration refused to run (the reason is above). It changed nothing and is marked rolled back: fix what it names and deploy again." >&2
    exit 1
  fi

  if failed_migration_among "$USERNAME_INDEX_MIGRATION" > /dev/null; then
    if username_index_built; then
      # Marked applied, it cannot fail again: the deploy goes on.
      echo "⚠️  $USERNAME_INDEX_MIGRATION built its index but was not recorded — marking it applied..."
      "$PRISMA" migrate resolve --applied "$USERNAME_INDEX_MIGRATION"
      continue
    fi
    print_error
    if ! drop_invalid_username_index; then
      # Never left recorded as failed, so the previous image can start: the
      # next run of the migration fails on the index (42P07) and comes here
      # to drop it again.
      roll_back "$USERNAME_INDEX_MIGRATION"
      echo "✗ $USERNAME_INDEX_MIGRATION failed, and the invalid index it left could not be dropped (both reasons are above). It is marked rolled back; the next deploy tries again." >&2
      exit 1
    fi
    roll_back "$USERNAME_INDEX_MIGRATION"
    if [ "$retried" = no ]; then
      echo "⚠️  $USERNAME_INDEX_MIGRATION failed — any invalid index it left is dropped and the migration marked rolled back, applying it again..."
      retried=yes
      continue
    fi
    echo "✗ $USERNAME_INDEX_MIGRATION failed again (the reason is above). Any invalid index it left is dropped and it is marked rolled back." >&2
    exit 1
  fi

  if migration=$(failed_migration_among "$RECOVERABLE_MIGRATIONS") \
    && grep -q "P3009" "$ERR" && [ "$retried" = no ]; then
    echo "⚠️  Detected failed migration $migration — marking rolled back and retrying..."
    roll_back "$migration"
    retried=yes
    continue
  fi

  print_error
  exit 1
done
