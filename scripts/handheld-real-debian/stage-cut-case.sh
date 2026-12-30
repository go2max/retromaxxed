#!/bin/bash
# RK3326 Studio: one power cut between two stages, with every feature on. Run by run.sh (section 6c).
# Usage: stage-cut-case.sh <stop marker, e.g. before:emulators or after:ssh>
# Env: WORK, SHIMLOG, CUTBASE (the install under the test root /., never changed), RESULTS (one line is appended).
# The case: copy CUTBASE, write every feature on (settings, SSH, RetroAchievements), run the stage with the stop marker
# (a power cut right after that step), then a full start (before, then after), then a second full start, then removal.
# The root after removal must equal the root before install (the snapshot the run compares with).
set -u
source "$(dirname "$0")/lib.sh"
marker=$1
label=$(printf '%s' "$marker" | tr -c 'A-Za-z0-9._-' '_')
CASE="$WORK/stage/$label"
extra=(--setenv=RK3326_STUDIO_TEST_ROOT=/.)
mkdir -p "$WORK/stage"
fresh_copy "$CUTBASE" "$CASE"

# Every feature on. Each catalogue setting gets its first value; the rest are the menu, saves, time and volume choices.
REPO_JSON=$(cd "$(dirname "$0")/../.." && pwd)/data/handheld-settings.json
{
  printf 'format=1\nvolume=40\nbrightness=60\ntimezone=Europe/London\nbackgrounds=off\nscreensaver=1\nrecordGames=1\nsaveCopies=1\n'
  printf 'hidden=\nsort=alpha\n'
  node -e 'const s=require(process.argv[1]); for (const e of s.settings) console.log("set."+e.id+"="+e.values[0].value)' "$REPO_JSON"
} > "$CASE/roms/rk3326-studio/settings.conf"
KEY="$SHIMLOG/stage-key-$label"
ssh-keygen -q -t ed25519 -N '' -f "$KEY" -C stage
printf 'format=1\nwish=on\nkey=%s\n' "$(cut -d' ' -f1,2 "$KEY.pub")" > "$CASE/roms/rk3326-studio/ssh-request.txt"
printf 'format=1\nwish=on\nusername=cutter\npassword=cut-test-only\n' > "$CASE/roms/rk3326-studio/retroachievements-request.txt"

case "$marker" in
  after:*)
    run_in "$CASE" "/usr/local/bin/rk3326-studio-boot before" "${extra[@]}"; before_rc=$?
    run_in "$CASE" "/usr/local/bin/rk3326-studio-boot after" "${extra[@]}" --setenv=RK3326_STUDIO_TEST_STOP="$marker"; cut_rc=$?
    ;;
  *)
    run_in "$CASE" "/usr/local/bin/rk3326-studio-boot before" "${extra[@]}" --setenv=RK3326_STUDIO_TEST_STOP="$marker"; cut_rc=$?
    before_rc=0
    ;;
esac
# The full start after the cut, twice: the second start must change nothing the first one did not.
run_in "$CASE" "/usr/local/bin/rk3326-studio-boot before" "${extra[@]}"; start_rc=$?
run_in "$CASE" "/usr/local/bin/rk3326-studio-boot after" "${extra[@]}"; start_rc2=$?
run_in "$CASE" "/usr/local/bin/rk3326-studio-boot before" "${extra[@]}"; start_rc3=$?
run_in "$CASE" "/usr/local/bin/rk3326-studio-boot after" "${extra[@]}"; start_rc4=$?
run_in "$CASE" "bash '$APP_PATH' remove" "${extra[@]}"; remove_rc=$?
snapshot "$CASE" "$WORK/stage/$label.meta"
# A snapshot that was not written is a failure, never a clean diff.
# Save copies are kept on removal by design (only "remove copies" deletes them), so their folder and the card folder that
# holds it may stay. Everything else must be as before install.
if [ -s "$WORK/stage/$label.meta" ]; then
  changed=$(diff "$WORK/before.meta" "$WORK/stage/$label.meta" | grep '^[<>]')
  kept=$(printf '%s\n' "$changed" | grep -cP '\./roms/rk3326-studio/save-copies(\t|/)')
  diffs=$(printf '%s\n' "$changed" | grep -vP '\./roms/rk3326-studio(\t|/save-copies(\t|/))' | grep -c '^[<>]')
else
  kept=0
  diffs=missing
fi
printf '%s\tcut=%s\tbefore=%s\tstart=%s/%s/%s/%s\tremove=%s\tdiff=%s\tkept-copies=%s\n' "$marker" "$cut_rc" "$before_rc" \
  "$start_rc" "$start_rc2" "$start_rc3" "$start_rc4" "$remove_rc" "$diffs" "$kept" >> "$RESULTS"
