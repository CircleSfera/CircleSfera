#!/usr/bin/env bash
# Leaves ffmpeg and ffprobe ready in <folder>/bin for the tests that make and
# read real videos.
#
# The folder is kept between runs. When it already holds a copy that works,
# nothing is downloaded: the tests, and the merges and deploys that wait for
# them, do not depend on the package mirror answering at that moment. Only
# without one are the packages installed, and the programs copied to the
# folder with every library they load, so that the copy works on a machine
# where they were never installed.
#
# Usage: ci-ffmpeg.sh <folder>
#   <folder>  Its full path. Its contents are replaced when nothing in it works.
# Needs Ubuntu and sudo. In a workflow, its output "new" is true when the copy
# was made in this run, and so is worth keeping.
set -euo pipefail

folder=${1:?Usage: ci-ffmpeg.sh <folder>}
programs=(ffmpeg ffprobe)

works() {
  local program
  for program in "${programs[@]}"; do
    "$folder/bin/$program" -version > /dev/null 2>&1 || return 1
  done
}

# Each try has its own limit, so that one that hangs leaves time for the next.
apt() {
  sudo timeout --kill-after=10 "$1" apt-get -qq \
    -o DPkg::Lock::Timeout=30 \
    -o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 "${@:2}" || {
    local code=$?
    echo "apt-get $2 ended with $code (124 or 137: it hung)."
    return "$code"
  }
}

install_packages() {
  local try
  for try in 1 2 3; do
    if apt 75 update &&
      apt 120 install -y --fix-broken --no-install-recommends ffmpeg; then
      return 0
    fi
    [ "$try" = 3 ] && return 1
    sleep $((try * 10))
    # One cut short may leave packages half set up.
    sudo timeout --kill-after=10 30 dpkg --configure -a || true
  done
}

# Fails when a program would load a library from outside the folder: it starts
# here, where the packages are installed, and would not on another machine.
is_complete() {
  local program outside
  for program in "${programs[@]}"; do
    outside=$(LD_LIBRARY_PATH="$folder/lib" ldd "$folder/programs/$program" |
      awk -v own="$folder/lib/" '$2 == "=>" && index($3, own) != 1 { print $1 }' |
      while read -r library; do
        [ -n "${of_the_system["$library"]:-}" ] || echo "$library"
      done)
    if [ -n "$outside" ]; then
      echo "Not in the copy of $program: ${outside//$'\n'/ }"
      return 1
    fi
  done
}

# The C library belongs to the system: a copy of it only works with the
# loader it came with.
declare -A of_the_system=()

copy_programs() {
  local program path library
  while read -r path; do
    of_the_system["${path##*/}"]=1
  done < <(dpkg -L "libc6:$(dpkg --print-architecture)")

  rm -rf "$folder"
  mkdir -p "$folder/bin" "$folder/lib" "$folder/programs"
  for program in "${programs[@]}"; do
    path=$(command -v "$program")
    cp -L "$path" "$folder/programs/$program"
    while read -r library; do
      [ -n "${of_the_system["${library##*/}"]:-}" ] && continue
      cp -Lu "$library" "$folder/lib/"
    done < <(ldd "$path" | awk '$2 == "=>" && $3 ~ /^\// { print $3 }')

    # Started with its own libraries before the system's, and in the place of
    # the shell, so that a signal sent to it reaches the program.
    cat > "$folder/bin/$program" << WRAPPER
#!/bin/sh
export LD_LIBRARY_PATH="$folder/lib"
exec "$folder/programs/$program" "\$@"
WRAPPER
    chmod +x "$folder/bin/$program"
  done
}

if works; then
  echo "Using the copy kept from an earlier run."
else
  if [ -e "$folder/bin" ]; then
    echo "::warning::The copy of ffmpeg that was kept does not work here: installing it again."
  fi
  install_packages
  copy_programs
  if ! works || ! is_complete; then
    echo "::error::The copy of ffmpeg does not work on its own."
    exit 1
  fi
  echo "new=true" >> "${GITHUB_OUTPUT:-/dev/null}"
fi

# Read to its end: a reader that leaves early would count as a failure.
"$folder/bin/ffmpeg" -version | sed -n 1p
