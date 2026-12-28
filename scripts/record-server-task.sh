#!/usr/bin/env bash
# Notes in the database how a task of the server's cron ended, so the
# Operations page of the Backoffice shows it and the team is told when one has
# not worked for too long (scripts/install-backup-cron.sh calls it).
#
#   ./scripts/record-server-task.sh DATABASE_BACKUP|MEDIA_BACKUP|RESTORE_DRILL ok|failed|expected [bytes]
#
# `expected` is noted when the cron is installed, once per task, so one that
# never runs is noticed too.
#
# SQL_REACH is what goes before `sh` to get to the database's container.
set -euo pipefail

TASK="${1:-}"
case "$TASK" in
  DATABASE_BACKUP | MEDIA_BACKUP | RESTORE_DRILL) ;;
  *) echo "Unknown task" >&2; exit 2 ;;
esac
case "${2:-}" in
  ok) OUTCOME=WORKED ;;
  failed) OUTCOME=FAILED ;;
  expected) OUTCOME=EXPECTED ;;
  *) echo "How it ended is ok, failed or expected" >&2; exit 2 ;;
esac
case "${3:-}" in
  '' | *[!0-9]*) BYTES=NULL ;;
  *) BYTES="$3" ;;
esac
read -r -a REACH <<< "${SQL_REACH:-docker exec CircleSfera-Postgres}"

SQL="INSERT INTO server_task_runs (task, outcome, \"sizeBytes\") SELECT '$TASK', '$OUTCOME', $BYTES"
if [ "$OUTCOME" = EXPECTED ]; then
  SQL="$SQL WHERE NOT EXISTS (SELECT 1 FROM server_task_runs WHERE task = '$TASK')"
fi
# With a limit of time: a database that does not answer never holds up the
# copies, nor the alert that one failed.
# shellcheck disable=SC2016 # expanded by the shell of the container
timeout 60 "${REACH[@]}" sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qc "$1"' sh "$SQL;" < /dev/null
