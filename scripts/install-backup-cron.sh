#!/usr/bin/env bash
# Install daily backup cron on the OVH VPS (run from /srv/circlesfera as deploy user).
# Usage (on VPS):
#   cd /srv/circlesfera && ./scripts/install-backup-cron.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BACKUP_DIR="${BACKUP_DIR:-/srv/circlesfera/backups}"
CRON_MARKER="# circlesfera-backups"

mkdir -p "${BACKUP_DIR}/postgres/full" "${BACKUP_DIR}/uploads" "${BACKUP_DIR}/etl"
# Dumps and copies of the media are readable by the deploy user only.
chmod 700 "${BACKUP_DIR}"

# Wrapper: dump Postgres via compose (host has no published 5432), then copy the media.
WRAPPER="${ROOT}/scripts/.run-daily-backups.sh"
cat > "${WRAPPER}" <<EOF
#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "${ROOT}"
set -a
# shellcheck disable=SC1091
source "${ROOT}/.env.production"
set +a
export BACKUP_DIR="${BACKUP_DIR}"
export RETENTION_DAYS="\${RETENTION_DAYS:-30}"
TIMESTAMP="\$(date -u +%Y%m%d_%H%M%S)"
OUT_DIR="${BACKUP_DIR}/postgres/full"
mkdir -p "\${OUT_DIR}" "${BACKUP_DIR}/uploads"
DUMP="\${OUT_DIR}/pg_backup_\${TIMESTAMP}.dump"
DC="docker compose -f docker-compose.prod.yml --env-file .env.production"
FAILED=0
ts() { date -u +%Y-%m-%dT%H:%M:%SZ; }
# Shown in the Operations page of the Backoffice. A copy is as good or as bad
# when this cannot be written down.
note() { ./scripts/record-server-task.sh "\$@" || echo "[\$(ts)] The result of \$1 could not be noted" >&2; }
{
  echo "[\$(ts)] Starting Postgres dump → \${DUMP}"
  if \${DC} exec -T postgres pg_dump -U "\${POSTGRES_USER}" -Fc "\${POSTGRES_DB}" > "\${DUMP}"; then
    echo "[\$(ts)] Postgres backup OK"
    note DATABASE_BACKUP ok "\$(stat -c %s "\${DUMP}" || true)"
  else
    echo "[\$(ts)] Postgres backup FAILED" >&2
    rm -f "\${DUMP}" || true
    FAILED=1
    note DATABASE_BACKUP failed
  fi
  find "\${OUT_DIR}" -type f -name 'pg_backup_*.dump' -mtime "+\${RETENTION_DAYS}" -delete || true

  # The media is read through the backend container, the only one that mounts
  # its volume to write it. Each copy shares with the one before what did not
  # change, and is kept only when it is whole. One run at a time.
  echo "[\$(ts)] Starting media backup"
  if MEDIA_REACH="\${DC} exec -T backend" flock -w 3600 "${BACKUP_DIR}/uploads/.lock" ./scripts/backup-media.sh; then
    echo "[\$(ts)] Media backup OK"
    NEWEST="\$(find "${BACKUP_DIR}/uploads" -maxdepth 1 -type d -name 'uploads_*' ! -name '*.partial' | sort | tail -n 1 || true)"
    note MEDIA_BACKUP ok "\$(du -s -B1 "\${NEWEST}" | cut -f1 || true)"
  else
    echo "[\$(ts)] Media backup FAILED" >&2
    FAILED=1
    note MEDIA_BACKUP failed
  fi

  if [ "\${FAILED}" = 1 ] && [ -n "\${SLACK_WEBHOOK_ALERTS:-}" ]; then
    curl -s -m 10 -X POST -H 'Content-type: application/json' \\
      --data '{"text":"CircleSfera: the nightly backup FAILED on the VPS. See backups/backup.log."}' \\
      "\${SLACK_WEBHOOK_ALERTS}" > /dev/null 2>&1 || true
  fi
} >> "${BACKUP_DIR}/backup.log" 2>&1
EOF
chmod +x "${WRAPPER}"

# Weekly restore drill: proves the latest backups restore, two hours
# after Sunday's nightly backup, and alerts when it fails.
DRILL_MARKER="# circlesfera-restore-drill"
DRILL_WRAPPER="${ROOT}/scripts/.run-restore-drill.sh"
cat > "${DRILL_WRAPPER}" <<EOF
#!/usr/bin/env bash
set -o pipefail
umask 077
cd "${ROOT}"
# Read without -u, so a value of the environment file never stops the drill
# before it can alert.
set -a
# shellcheck disable=SC1091
source "${ROOT}/.env.production"
set +a
export BACKUP_DIR="${BACKUP_DIR}"
{
  echo "[\$(date -u +%Y-%m-%dT%H:%M:%SZ)] Starting restore drill"
  # One at a time with a deploy, which takes the same lock: a deploy never
  # recreates the containers or migrates in the middle of the drill.
  RESULT=ok
  flock -w 1800 "${ROOT}/.ops.lock" "${ROOT}/scripts/backup-restore-drill.sh" || RESULT=failed
  # Shown in the Operations page of the Backoffice.
  ./scripts/record-server-task.sh RESTORE_DRILL "\${RESULT}" || echo "The result could not be noted" >&2
  if [ "\${RESULT}" = failed ]; then
    if [ -n "\${SLACK_WEBHOOK_ALERTS:-}" ]; then
      curl -s -m 10 -X POST -H 'Content-type: application/json' \\
        --data '{"text":"CircleSfera: the weekly backup restore drill FAILED on the VPS. See backups/restore-drill.log."}' \\
        "\${SLACK_WEBHOOK_ALERTS}" > /dev/null 2>&1 || true
    fi
  fi
} >> "${BACKUP_DIR}/restore-drill.log" 2>&1
EOF
chmod +x "${DRILL_WRAPPER}"

# 02:00 UTC daily; the drill at 04:00 UTC on Sundays
CRON_LINE="0 2 * * * ${WRAPPER} ${CRON_MARKER}"
DRILL_LINE="0 4 * * 0 ${DRILL_WRAPPER} ${DRILL_MARKER}"

EXISTING="$(crontab -l 2>/dev/null || true)"
FILTERED="$(printf '%s\n' "${EXISTING}" | grep -v -e "${CRON_MARKER}" -e "${DRILL_MARKER}" || true)"
{
  printf '%s\n' "${FILTERED}"
  echo "${CRON_LINE}"
  echo "${DRILL_LINE}"
} | crontab -

echo "Installed cron:"
crontab -l | grep -e "${CRON_MARKER}" -e "${DRILL_MARKER}" || true
echo "BACKUP_DIR=${BACKUP_DIR}"

# Each task is expected from now on. The cron is installed by now, so a note
# that fails ends with a code of its own (3): whoever installs it tells of it,
# and can still go on.
NOTED=0
for TASK in DATABASE_BACKUP MEDIA_BACKUP RESTORE_DRILL; do
  "${ROOT}/scripts/record-server-task.sh" "${TASK}" expected || NOTED=3
done
if [ "${NOTED}" -ne 0 ]; then
  echo "The cron is installed, but it could not be noted that its tasks are expected" >&2
fi
exit "${NOTED}"
