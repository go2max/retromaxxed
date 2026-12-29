#!/bin/bash
# RK3326 Studio: one power-cut case, run by run.sh (section 6b). Several run at once.
# Usage: power-cut-case.sh <kind> <label> [crash option]
#   kind          install | ssh-on | ssh-off
#   crash option  --setenv=RK3326_STUDIO_TEST_CRASH_LINE=N (a cut right after journal line N), or
#                 --setenv=RK3326_SSH_TEST_CRASH=<name> (a cut at a named SSH step)
# Env: WORK, SHIMLOG, SRC (the root the case starts from, never changed), RESULTS (one line is appended).
# The test root is "/." (the real root, written so that the app's path checks accept it; "/" gives "//" paths they refuse).
# The case: copy SRC, run the step with the cut, then the start-up stage again, then remove, and compare the whole root
# with the one before install.
set -u
source "$(dirname "$0")/lib.sh"
kind=$1; label=$2; crash=${3:-}
CASE="$WORK/cut/$label"
extra=(--setenv=RK3326_STUDIO_TEST_ROOT=/.)
[ -n "$crash" ] && extra+=("$crash")

fresh_copy "$SRC" "$CASE"
KEY="$SHIMLOG/cut-key-$label"
ssh-keygen -q -t ed25519 -N '' -f "$KEY" -C cut
PUB=$(cut -d' ' -f1,2 "$KEY.pub")

case "$kind" in
  install)
    run_in "$CASE" "bash '$APP_PATH' install" "${extra[@]}"; cut_rc=$? ;;
  ssh-on|ssh-off)
    wish=on; [ "$kind" = ssh-off ] && wish=off
    printf 'format=1\nwish=%s\nkey=%s\n' "$wish" "$PUB" > "$CASE/roms/rk3326-studio/ssh-request.txt"
    run_in "$CASE" "/usr/local/bin/rk3326-studio-boot after" "${extra[@]}"; cut_rc=$? ;;
esac
# A cut before the start stage was put in place leaves nothing to run yet; that is not a failure.
if [ -x "$CASE/usr/local/bin/rk3326-studio-boot" ]; then
  run_in "$CASE" "/usr/local/bin/rk3326-studio-boot before" "${extra[@]}"; boot_rc=$?
else
  boot_rc=0
fi
run_in "$CASE" "bash '$APP_PATH' remove" "${extra[@]}"; remove_rc=$?
snapshot "$CASE" "$WORK/cut/$label.meta"
diffs=$(diff "$WORK/before.meta" "$WORK/cut/$label.meta" | grep -c '^[<>]')
printf '%s\tcut=%s\tboot=%s\tremove=%s\tdiff=%s\n' "$label" "$cut_rc" "$boot_rc" "$remove_rc" "$diffs" >> "$RESULTS"
rm -rf "$CASE"
