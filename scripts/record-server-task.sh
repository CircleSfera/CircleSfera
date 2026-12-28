#!/usr/bin/env bash
# Notes in the database how a task of the server's cron ended, so the
# Operations page of the Backoffice shows it and the team is told when one has
# not worked for too long (scripts/install-backup-cron.sh calls it).
#
#   ./scripts/record-server-task.sh DATABASE_BACKUP|MEDIA_BACKUP|RESTORE_DRILL ok|failed [bytes]
#
# SQL_REACH is what goes before `sh` to get to the database's container.
set -euo pipefail

TASK="${1:-}"
case "$TASK" in
  DATABASE_BACKUP | MEDIA_BACKUP | RESTORE_DRILL) ;;
  *) echo "Unknown task" >&2; exit 2 ;;
esac
case "${2:-}" in
  ok) SUCCEEDED=true ;;
  failed) SUCCEEDED=false ;;
  *) echo "How it ended is ok or failed" >&2; exit 2 ;;
esac
case "${3:-}" in
  '' | *[!0-9]*) BYTES=NULL ;;
  *) BYTES="$3" ;;
esac
read -r -a REACH <<< "${SQL_REACH:-docker exec CircleSfera-Postgres}"

SQL="INSERT INTO server_task_runs (task, succeeded, \"sizeBytes\") VALUES ('$TASK', $SUCCEEDED, $BYTES);"
# shellcheck disable=SC2016 # expanded by the shell of the container
"${REACH[@]}" sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qc "$1"' sh "$SQL" < /dev/null
