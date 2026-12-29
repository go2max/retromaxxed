# RK3326 Studio: helpers shared by run.sh and power-cut-case.sh. Sourced, not run.
# Needs: SHIMLOG (a folder for the test's own logs, bound into the container as /rk3326-shimlog).
LIB_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SHIM="$LIB_DIR/systemctl-stand-in.sh"
APP_PATH="/roms/tools/RK3326 Studio.sh"
SETTINGS_REL="roms/rk3326-studio/settings.conf"
EXCLUDE_REL="roms/tools/RK3326 Studio.sh"   # the app removes itself on removal, so the file itself is left out of the comparison

# Runs one command in the test root with systemd-nspawn. Extra arguments are passed to nspawn (for example
# --setenv=NAME=value). nspawn prints one line about its own cleanup; it is dropped here.
run_in() { # root command [nspawn options...]
  local root="$1" cmd="$2"; shift 2
  systemd-nspawn -q -D "$root" --register=no --keep-unit \
    --bind-ro="$SHIM:/usr/local/sbin/systemctl" --bind="$SHIMLOG:/rk3326-shimlog" \
    --setenv=LC_ALL=C.UTF-8 "$@" -- /bin/bash -c "$cmd" 2> >(grep -v 'Attempted to remove disk file system' >&2)
}

fresh_copy() { # from to
  rm -rf "$2"
  cp -a "$1" "$2"
}

# Writes one line per entry: path, type, numeric owner:group, mode, size (files only), link target; then one sha256
# line per regular file. Compared line by line, so any change in paths, owners, rights or contents shows.
snapshot() { # root out
  local r="$1" out="$2" prune
  # ./rk3326-test is the folder systemd-nspawn makes to hold the test scripts; it is not part of the system.
  prune=( \( -path ./proc -o -path ./sys -o -path ./dev -o -path ./run -o -path ./tmp -o -path ./var/cache \
    -o -path ./var/lib/apt/lists -o -path ./var/log -o -path ./rk3326-test -o -path "./$EXCLUDE_REL" \) -prune -o )
  ( cd "$r" && find . "${prune[@]}" -printf '%p\t%y\t%U:%G\t%m\t%s\t%l\n' | LC_ALL=C sort ) \
    | awk -F'\t' 'BEGIN { OFS = "\t" } $2 == "d" { $5 = "-" } { print }' > "$out"
  ( cd "$r" && find . "${prune[@]}" -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum ) >> "$out"
}
