#!/usr/bin/env bash
# Moves every image pinned by digest to the digest its tag serves today, so
# that pinned images keep getting the fixes of their maintainers. The tag
# never changes, only the digest: a major version moves by hand.
#
# Every file that pins one is changed in place: the Dockerfiles, the Compose
# files and the workflows. The copies the workflows read from this
# repository's registry (…/mirror/<name>:<tag>) are checked against the
# source scripts/mirror-images.txt lists for them.
#
# Writes a Markdown report to the file given (one row per pin that moved), the
# images it could not read to the same name with .unread added, and the copies
# the registry must hold to the same name with .mirror added (name:tag|source|
# digest|kept, replaced or after: a digest still pinned, one this run moves
# off, and the one it moves to). Prints what it does. Needs skopeo. Run from
# the repository root.
#
# With COPY_ONLY=1 (a run on a branch) nothing is read from the sources and no
# file changes: it only lists the copies the branch's own pins need, as kept.
#
# A copy's digest is read from its listed source (mirror.gcr.io), the Compose
# pins' from Docker Hub: on a day that mirror lags, the same tag can pin two
# digests until the next run.
#
# Usage: refresh-image-digests.sh <report file>

# The backticks in the report rows are Markdown, not commands.
# shellcheck disable=SC2016
set -euo pipefail

report=${1:?Usage: refresh-image-digests.sh <report file>}
mirror=ghcr.io/circlesfera/circlesfera/mirror
copies=scripts/mirror-images.txt

files=$(git ls-files | grep -E '(^|/)Dockerfile[^/]*$|(^|/)docker-compose[^/]*\.ya?ml$|^\.github/workflows/[^/]+\.ya?ml$')
# shellcheck disable=SC2086
pins=$(grep -ohE '[A-Za-z0-9./_-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}' $files | sort -u)

# What a tag serves now, as the digest of its top manifest (every platform).
served() {
  local manifest
  manifest=$(skopeo inspect --raw --retry-times 2 "docker://$1") || return 1
  printf '%s' "$manifest" | sha256sum | sed 's/^/sha256:/; s/ .*//'
}

: > "$report"
: > "$report.unread"
: > "$report.mirror"
moved=0
unreachable=0
for pin in $pins; do
  image=${pin%@*}
  old=${pin#*@}
  lookup=$image
  name=
  if [[ $image == "$mirror/"* ]]; then
    # name:tag|source, in the list of copies.
    name=${image#"$mirror/"}
    source=$(awk -F'|' -v n="$name" '$1 == n { print $2; exit }' "$copies" | xargs)
    if [ -z "$source" ]; then
      echo "No source listed for $image in $copies"
      printf -- '- `%s`: no source listed in %s\n' "$image" "$copies" >> "$report.unread"
      unreachable=$((unreachable + 1))
      continue
    fi
    lookup="$source:${name#*:}"
  fi
  if [ "${COPY_ONLY:-}" = 1 ]; then
    if [ -n "$name" ]; then
      printf '%s|%s|%s|kept\n' "$name" "$source" "$old" >> "$report.mirror"
    fi
    continue
  fi
  # The public mirror the Dockerfiles name refuses anonymous readers once its
  # allowance for the runner's address is used up; Google's mirror of Docker
  # Hub and Docker Hub serve the same tags with the same digests.
  lookups=$lookup
  ecr=public.ecr.aws/docker/library/
  if [[ $lookup == "$ecr"* ]]; then
    lookups="$lookup mirror.gcr.io/library/${lookup#"$ecr"} docker.io/library/${lookup#"$ecr"}"
  fi
  new=
  for candidate in $lookups; do
    if new=$(served "$candidate"); then break; fi
    echo "Could not read $candidate"
    new=
  done
  if [ -z "$new" ]; then
    echo "Could not read $lookup"
    printf -- '- `%s`: could not be read\n' "$lookup" >> "$report.unread"
    unreachable=$((unreachable + 1))
    if [ -n "$name" ]; then
      printf '%s|%s|%s|kept\n' "$name" "$source" "$old" >> "$report.mirror"
    fi
    continue
  fi
  if [ "$new" = "$old" ]; then
    echo "Current: $image"
    if [ -n "$name" ]; then
      printf '%s|%s|%s|kept\n' "$name" "$source" "$old" >> "$report.mirror"
    fi
    continue
  fi
  # The whole pin is matched, so two tags that once served the same digest
  # each move to their own.
  echo "Moved: $image ${old:7:12} -> ${new:7:12}"
  # shellcheck disable=SC2086
  holders=$(grep -lF "$pin" $files || true)
  for file in $holders; do
    PIN=$pin NEW="$image@$new" perl -pi -e 's/\Q$ENV{PIN}\E/$ENV{NEW}/g' "$file"
  done
  if [ -n "$name" ]; then
    printf '%s|%s|%s|replaced\n' "$name" "$source" "$old" >> "$report.mirror"
    printf '%s|%s|%s|after\n' "$name" "$source" "$new" >> "$report.mirror"
  fi
  moved=$((moved + 1))
  printf '| `%s` | `%s` | `%s` | %s |\n' "$lookup" "${old:7:12}" "${new:7:12}" \
    "$(printf '%s' "$holders" | paste -sd, - | sed 's/,/, /g')" >> "$report"
done

echo "Moved: $moved. Not read: $unreachable."
{
  echo "moved=$moved"
  echo "unreachable=$unreachable"
} >> "${GITHUB_OUTPUT:-/dev/null}"
