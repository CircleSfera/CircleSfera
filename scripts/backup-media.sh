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
# The files the check found different: the next copy brings them again. The
# copies before keep theirs, as nobody knows which of the two is the good one.
AGAIN="$COPIES/.bring-again"

# Runs a piece of shell inside the media folder.
there() { "${REACH[@]}" sh -c "cd \"\$1\" || exit 1; $1" sh "$MEDIA_DIR"; }

# Runs it, and keeps in the file named what it says but its last line, which
# is only written when nothing was left out.
whole() {
  there "$1" > "$2.raw" || true
  if [ "$(tail -n 1 "$2.raw")" != end ]; then
    echo "Not all of the media could be read" >&2
    return 1
  fi
  sed '$d' "$2.raw" | sort > "$2"
}

# Size, time and name of every file of a folder. One deleted meanwhile is left
# out; any other trouble, a folder that cannot be read for one, is not let by.
# shellcheck disable=SC2016 # expanded by the shell that runs it
LIST='exec 3>&1
trouble=$({ find . -type f -exec stat -c "%s %Y %n" {} +; [ $? -lt 128 ] || echo stopped; } 2>&1 >&3 3>&- | grep -v "No such file or directory")
[ -z "$trouble" ] && echo end'
list_there() { whole "$LIST" "$1" < /dev/null; }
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

# What a night that was cut short left, and the copies no longer kept.
clear_partial() { find "$COPIES" -maxdepth 1 -name 'uploads_*.partial' -exec rm -rf {} +; }

make_copy() {
  mkdir -p "$COPIES"
  clear_partial

  list_there "$WORK/media"
  if [ ! -s "$WORK/media" ]; then
    echo "There is no media to copy" >&2
    return 1
  fi

  local last name
  last="$(newest)"
  name="uploads_$(date -u +%Y%m%d_%H%M%S)"
  NEW="$COPIES/$name.partial"
  if [ -z "$last" ]; then
    mkdir "$NEW"
  elif ! cp -al "$last" "$NEW" 2> /dev/null; then
    echo "The copy could not begin from the one before" >&2
    return 1
  fi

  # What is no longer the same goes first: written over, it would change in
  # every copy that shares it.
  if [ -s "$AGAIN" ]; then
    (cd "$NEW" && xargs -r -d '\n' rm -f -- < "$AGAIN")
  fi
  list_here "$NEW" > "$WORK/kept"
  comm -23 "$WORK/kept" "$WORK/media" | names > "$WORK/gone"
  (cd "$NEW" && xargs -r -d '\n' rm -f -- < "$WORK/gone")
  comm -13 "$WORK/kept" "$WORK/media" | names > "$WORK/wanted"
  if [ -s "$WORK/wanted" ]; then
    # What came is looked at below, whatever either side says, which would
    # name files: one deleted meanwhile is an error for them, and none here.
    { there 'tar -cf - -T - 2>/dev/null' < "$WORK/wanted" || true; } | tar -xf - -C "$NEW" 2> /dev/null || true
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
  touch -c "$NEW"
  mv "$NEW" "$COPIES/$name"
  NEW=""
  rm -f "$AGAIN"

  # Old copies go only once there is a good one: these folders, and the
  # archives kept before them. Each loses its name first, so that one deleted
  # by half is never taken for a copy.
  local past="+$((RETENTION_DAYS - 1))"
  find "$COPIES" -mindepth 1 -maxdepth 1 -type d -name 'uploads_*' -mtime "$past" -exec mv {} {}.partial \;
  clear_partial
  find "$COPIES" -maxdepth 1 -type f \( -name 'uploads_*.tar' -o -name 'uploads_*.tar.gz' \) -mtime "$past" -delete

  echo "$name: $(wc -l < "$WORK/kept") files, $(wc -l < "$WORK/wanted") of them new; every copy together takes $(du -sh "$COPIES" | cut -f 1)"
}

# The fingerprint of each file named. One deleted meanwhile is left out.
SUMS='tr "\\n" "\\0" | xargs -0 -r sha256sum 2>/dev/null; echo end'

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

  # Copies share their files, so a damaged one is damaged in all of them. Only
  # those that have not changed since are compared.
  list_here "$into" > "$WORK/restored"
  comm -12 "$WORK/restored" "$WORK/media" | names > "$WORK/same"
  (cd "$into" && sh -c "$SUMS") < "$WORK/same" | sed '$d' > "$WORK/sums-here"
  whole "$SUMS" "$WORK/sums-there" < "$WORK/same"
  awk '
    { sum = $1; sub(/^[^ ]* [ *]/, "") }
    NR == FNR { live[$0] = sum; next }
    $0 in live { print (live[$0] == sum ? "same" : "different") " " $0 }
  ' "$WORK/sums-there" "$WORK/sums-here" > "$WORK/compared"
  sed -n 's/^different //p' "$WORK/compared" > "$WORK/different"
  local same different
  same="$(grep -c '^same ' "$WORK/compared" || true)"
  different="$(wc -l < "$WORK/different")"
  echo "compared byte by byte: $same the same, $different different"
  if [ "$different" -gt 0 ]; then
    cp "$WORK/different" "$AGAIN"
    echo "the next copy brings the different ones again"
    return 1
  fi
  [ "$same" -gt 0 ]
}

case "${1:-copy}" in
  copy) make_copy ;;
  check) check_copy "${2:?the folder to restore into}" ;;
  *) echo "Usage: $0 [copy | check <folder>]" >&2; exit 2 ;;
esac
