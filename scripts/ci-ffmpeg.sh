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

# The C library belongs to the system: a copy of it only works with the
# loader it came with.
declare -A of_the_system=()
while read -r path; do
  of_the_system["${path##*/}"]=1
done < <(dpkg -L "libc6:$(dpkg --print-architecture)")

# The libraries a program loads, one per line, without the system's own: where
# each is, or "not found".
libraries_of() {
  local line
  while IFS= read -r line; do
    [[ $line =~ ^[[:space:]]*([^[:space:]]+)\ =\>\ (.+)$ ]] || continue
    [ -n "${of_the_system["${BASH_REMATCH[1]##*/}"]:-}" ] && continue
    printf '%s\n' "${BASH_REMATCH[2]% (0x*)}"
  done < <(ldd "$1")
}

# Fails when a program would load a library from outside the folder: it starts
# where that one is installed, and would not on another machine.
is_complete() {
  local program library
  for program in "${programs[@]}"; do
    while IFS= read -r library; do
      if [[ $library != "$folder/lib/"* ]]; then
        echo "The copy of $program loads a library from outside: $library"
        return 1
      fi
    done < <(LD_LIBRARY_PATH="$folder/lib" libraries_of "$folder/programs/$program")
  done
}

copy_programs() {
  local program path library

  rm -rf "$folder"
  mkdir -p "$folder/bin" "$folder/lib" "$folder/programs"
  for program in "${programs[@]}"; do
    path=$(command -v "$program")
    cp -L "$path" "$folder/programs/$program"
    while IFS= read -r library; do
      cp -Lu "$library" "$folder/lib/"
    done < <(libraries_of "$path")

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

if works && is_complete; then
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
