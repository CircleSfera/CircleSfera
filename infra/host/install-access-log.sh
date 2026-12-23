#!/usr/bin/env bash
# Give the host nginx the access log format of the CircleSfera sites
# (nginx/00-circlesfera-access-log.conf). Run by apply-production-site.sh and
# apply-environments.sh before they install a site, which names the format;
# on its own it changes no site and no log. Safe to run again: it always
# tests and reloads, so a run that was cut short is finished by the next.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run with sudo." >&2
  exit 1
fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE="${HERE}/nginx/00-circlesfera-access-log.conf"
TARGET=/etc/nginx/conf.d/00-circlesfera-access-log.conf

previous="$(mktemp)"
existed=0
if [ -f "${TARGET}" ]; then
  existed=1
  cp "${TARGET}" "${previous}"
fi

# Puts a file in place whole: written beside it, under a name nginx does not
# load, and renamed over it. It is never there half written, whatever stops
# this.
put_in_place() {
  install -m 0644 "$1" "${TARGET}.new"
  mv -f "${TARGET}.new" "${TARGET}"
}

# Until nginx has taken the file, any way out leaves it as it was: a file it
# rejects would stop the reloads of every site on this server.
# Nothing cuts it short.
leave_as_it_was() {
  trap '' HUP INT TERM
  if [ "${existed}" -eq 1 ]; then
    put_in_place "${previous}"
  else
    rm -f "${TARGET}"
  fi
  rm -f "${previous}"
  echo "The access log format was left as it was." >&2
}
trap leave_as_it_was EXIT
trap 'exit 1' HUP INT TERM

put_in_place "${SOURCE}"
if ! nginx -t 2> /dev/null; then
  nginx -t || true
  echo "nginx rejected its configuration with the access log format." >&2
  exit 1
fi
# From here nginx may have the new file: a signal no longer takes it back.
trap '' HUP INT TERM
systemctl reload nginx

trap - EXIT HUP INT TERM
rm -f "${previous}"
echo "Access log format: the repository's."
