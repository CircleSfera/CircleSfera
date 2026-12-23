#!/usr/bin/env bash
# Give the host nginx the access log format of the CircleSfera sites
# (nginx/00-circlesfera-access-log.conf). Run by apply-production-site.sh and
# apply-environments.sh before they install a site, which names the format;
# on its own it changes no site and no log. Safe to run again.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run with sudo." >&2
  exit 1
fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE="${HERE}/nginx/00-circlesfera-access-log.conf"
TARGET=/etc/nginx/conf.d/00-circlesfera-access-log.conf

if cmp -s "${TARGET}" "${SOURCE}"; then
  echo "The access log format is already the repository's."
  exit 0
fi

previous=""
if [ -f "${TARGET}" ]; then
  previous="$(mktemp)"
  cp "${TARGET}" "${previous}"
fi
install -m 0644 "${SOURCE}" "${TARGET}"
if ! nginx -t 2> /dev/null; then
  # nginx never reloads a configuration that does not pass its own test.
  nginx -t || true
  if [ -n "${previous}" ]; then
    cat "${previous}" > "${TARGET}"
    rm -f "${previous}"
  else
    rm -f "${TARGET}"
  fi
  echo "nginx rejected the access log format; it was put back as it was." >&2
  exit 1
fi
[ -z "${previous}" ] || rm -f "${previous}"
systemctl reload nginx
echo "Access log format installed."
