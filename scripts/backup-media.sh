#!/usr/bin/env bash
# The nightly copy of the media, and the check that it can be restored. Run by
# the server's cron (scripts/install-backup-cron.sh).
#
#   ./scripts/backup-media.sh                 makes tonight's copy
#   ./scripts/backup-media.sh check <folder>  restores the newest copy into the
#                                             folder and compares it with the media
#
# A copy is a folder, uploads_<UTC date and time>, that holds every file. One
# that has not changed since the copy before is the same file on the disk (a
# hard link), so it takes its size once however many copies hold it, and is gone
# with the last of them. Copies are kept RETENTION_DAYS days.
#
# The media lives in a Docker volume the host cannot read: it is read through
# the backend container. MEDIA_REACH is what goes before `sh` to get there
# (empty for a folder of this machine), and MEDIA_DIR the folder there.
# Prints only names of copies, sizes and counts, never names of files.
set -euo pipefail
umask 077
export LC_ALL=C

COPIES="${BACKUP_DIR:-/srv/circlesfera/backups}/uploads"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
MEDIA_DIR="${MEDIA_DIR:-/app/circlesfera-backend/uploads}"
read -r -a REACH <<< "${MEDIA_REACH?what goes before sh to reach the media}"
# How many files the check compares byte by byte.
CHECKED_FILES="${CHECKED_FILES:-200}"

# Runs a piece of shell inside the media folder.
there() { "${REACH[@]}" sh -c "cd \"\$1\" || exit 1; $1" sh "$MEDIA_DIR"; }

# Size, time and name of every file of a folder. A file deleted meanwhile is
# left out; the last line says that the list is whole.
LIST='find . -type f -exec stat -c "%s %Y %n" {} + 2>/dev/null; [ $? -lt 128 ] || exit 1; echo end'
list_there() {
  there "$LIST" < /dev/null > "$1.raw"
  if [ "$(tail -n 1 "$1.raw")" != end ]; then
    echo "The list of the media is not whole" >&2
    return 1
  fi
  sed '$d' "$1.raw" | sort > "$1"
}
list_here() { (cd "$1" && find . -type f -exec stat -c "%s %Y %n" {} +) | sort; }
names() { cut -d ' ' -f 3-; }

newest() {
  find "$COPIES" -maxdepth 1 -type d -name 'uploads_*' ! -name '*.partial' 2>/dev/null | sort | tail -n 1
}

WORK="$(mktemp -d)"
NEW=""
cleanup() {
  rm -rf "$WORK"
  if [ -n "$NEW" ]; then rm -rf "$NEW"; fi
}
trap cleanup EXIT

make_copy() {
  mkdir -p "$COPIES"
  # What a night that was cut short left.
  find "$COPIES" -maxdepth 1 -name 'uploads_*.partial' -exec rm -rf {} +

  list_there "$WORK/media"
  if [ ! -s "$WORK/media" ]; then
    echo "There is no media to copy" >&2
    return 1
  fi

  local last name
  last="$(newest)"
  name="uploads_$(date -u +%Y%m%d_%H%M%S)"
  NEW="$COPIES/$name.partial"
  if [ -n "$last" ]; then cp -al "$last" "$NEW"; else mkdir "$NEW"; fi

  # What is no longer the same goes first: written over, it would change in
  # every copy that shares it.
  list_here "$NEW" > "$WORK/kept"
  comm -23 "$WORK/kept" "$WORK/media" | names > "$WORK/gone"
  (cd "$NEW" && xargs -r -d '\n' rm -f -- < "$WORK/gone")
  comm -13 "$WORK/kept" "$WORK/media" | names > "$WORK/wanted"
  if [ -s "$WORK/wanted" ]; then
    # What came is looked at below, whatever either side says: a file deleted
    # meanwhile is an error for them, and none here.
    { there 'tar -cf - -T -' < "$WORK/wanted" || true; } | tar -xf - -C "$NEW" || true
  fi

  # Whole when every file still there as it was listed is in the copy.
  list_here "$NEW" > "$WORK/kept"
  comm -23 "$WORK/media" "$WORK/kept" > "$WORK/missing"
  if [ -s "$WORK/missing" ]; then
    list_there "$WORK/media-now"
    local missing
    missing="$(comm -12 "$WORK/missing" "$WORK/media-now" | wc -l)"
    if [ "$missing" -gt 0 ]; then
      echo "$missing files did not reach the copy" >&2
      return 1
    fi
  fi
  find "$NEW" -mindepth 1 -type d -empty -delete
  # Its age counts from tonight, not from the copy it began as.
  touch "$NEW"
  mv "$NEW" "$COPIES/$name"
  NEW=""

  # Old copies go only once there is a good one: these folders, and the
  # archives kept before them.
  find "$COPIES" -mindepth 1 -maxdepth 1 -type d -name 'uploads_*' -mtime "+$RETENTION_DAYS" -exec rm -rf {} +
  find "$COPIES" -maxdepth 1 -type f \( -name 'uploads_*.tar' -o -name 'uploads_*.tar.gz' \) -mtime "+$RETENTION_DAYS" -delete

  echo "$name: $(wc -l < "$WORK/kept") files, $(wc -l < "$WORK/wanted") of them new; every copy together takes $(du -sh "$COPIES" | cut -f 1)"
}

# The fingerprint of each file named, with its size and its time.
# shellcheck disable=SC2016 # expanded by the shell that runs it
SUMS='while IFS= read -r f; do
  [ -f "$f" ] && printf "%s %s\n" "$(sha256sum < "$f" | cut -c 1-64)" "$(stat -c "%s %Y %n" "$f")"
done; true'

check_copy() {
  local into="$1" copy restored live
  copy="$(newest)"
  if [ -z "$copy" ]; then
    echo "no copy of the media (uploads_*) found"
    return 1
  fi
  echo "copy: $(basename "$copy") ($(du -sh "$copy" | cut -f 1))"
  mkdir -p "$into"
  tar -cf - -C "$copy" . | tar -xf - -C "$into"

  list_there "$WORK/media"
  restored="$(find "$into" -type f | wc -l)"
  live="$(wc -l < "$WORK/media")"
  printf '%-22s %10s %10s\n' check restored live files "$restored" "$live"
  # The copy is from the last night: the media may have grown since.
  if [ "$restored" -eq 0 ] || [ "$restored" -gt "$live" ]; then return 1; fi

  # Copies share their files, so a damaged one is damaged in all of them.
  (cd "$into" && find . -type f) | shuf -n "$CHECKED_FILES" > "$WORK/some"
  (cd "$into" && sh -c "$SUMS") < "$WORK/some" > "$WORK/sums-here"
  there "$SUMS" < "$WORK/some" > "$WORK/sums-there"
  local same damaged
  # Only those that have not changed since are compared.
  read -r same damaged < <(awk '
    { sum = $1; sub(/^[^ ]* /, "") }
    NR == FNR { live[$0] = sum; next }
    $0 in live { if (live[$0] == sum) same++; else damaged++ }
    END { print same + 0, damaged + 0 }
  ' "$WORK/sums-there" "$WORK/sums-here")
  echo "compared byte by byte: $same the same, $damaged different"
  [ "$damaged" -eq 0 ] && [ "$same" -gt 0 ]
}

case "${1:-copy}" in
  copy) make_copy ;;
  check) check_copy "${2:?the folder to restore into}" ;;
  *) echo "Usage: $0 [copy | check <folder>]" >&2; exit 2 ;;
esac
