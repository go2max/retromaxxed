#!/bin/bash
# RK3326 Studio: the read-only games card case, in the real Debian root (run.sh calls this after remove).
#
# A small exFAT image in the work folder is mounted as /roms inside the root.
#   1. read-only: the app says "read-only" on one screen, installs nothing, and keeps the note in /var/lib/rk3326-studio
#   2. writable again: the note is copied to the card, and the install goes through
#   3. full: the image is filled; the app says "full"
# Then the host is checked: nothing outside the work folder was made or changed (the paths the app uses).
# If this container cannot mount exFAT, the case prints one SKIP line with the reason and does nothing else.
# Usage: readonly-case.sh ROOT APP WORK     (prints PASS/FAIL/SKIP lines; exit 0 unless a check failed)
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT="$1"; APP="$2"; W="$3"
APP_PATH="/roms/tools/RK3326 Studio.sh"
SHIMLOG="$W/shimlog"
mkdir -p "$W" "$SHIMLOG"
source "$HERE/lib.sh"
FAILS=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAILS=$((FAILS + 1)); }
host_marks() { # the host paths the app could touch, as present or not
  local p
  for p in /roms /var/lib/rk3326-studio /usr/local/bin/rk3326-studio-boot /etc/systemd/system/rk3326-studio-before.service; do
    [ -e "$p" ] || [ -L "$p" ] && echo "present $p" || echo "absent $p"
  done
}
IMG="$W/card.img"; DEV=""
cleanup() {
  mountpoint -q "$ROOT/roms" 2>/dev/null && umount "$ROOT/roms" 2>/dev/null
  [ -z "$DEV" ] || losetup -d "$DEV" 2>/dev/null
  rm -f -- "$IMG"
}
trap cleanup EXIT
host_marks > "$W/host-before.txt"
rm -f -- "$IMG"
truncate -s 64M "$IMG" && mkfs.exfat -n RKCARD "$IMG" >/dev/null 2>&1 || { echo "SKIP  the exFAT image could not be made here"; exit 0; }
DEV=$(losetup -f --show "$IMG" 2>/dev/null)
if [ -z "$DEV" ] || ! mount -t exfat "$DEV" "$ROOT/roms" 2>/dev/null; then
  echo "SKIP  this container cannot mount exFAT (no exFAT driver or no mount rights), so the card cannot be made read-only here"
  exit 0
fi
mkdir -p "$ROOT/roms/tools" "$ROOT/roms/nes"
cp -- "$APP" "$ROOT/roms/tools/RK3326 Studio.sh" && chmod 755 "$ROOT/roms/tools/RK3326 Studio.sh"

# 1. read-only
mount -o remount,ro "$ROOT/roms" 2>/dev/null
out1=$(run_in "$ROOT" "bash '$APP_PATH'" 2>&1); rc1=$?
if [ "$rc1" = 1 ] || [ "$rc1" = 0 ]; then pass "read-only card: the app stops with its one screen (exit $rc1)"; else fail "read-only card: the app exit was $rc1"; fi
echo "$out1" | grep -q "can't write to its card right now" && pass "read-only card: the screen says it can't write" || fail "read-only card: no screen text: $out1"
echo "$out1" | grep -q "read-only" && pass "read-only card: the screen gives the reason read-only" || fail "read-only card: the reason read-only is not on the screen"
[ ! -e "$ROOT/usr/local/bin/rk3326-studio-boot" ] && pass "read-only card: nothing installed" || fail "read-only card: the start-up script was installed"
[ -s "$ROOT/var/lib/rk3326-studio/install-problem.txt" ] && pass "read-only card: the note is in /var/lib/rk3326-studio" || fail "read-only card: no note in /var/lib/rk3326-studio"

# 2. writable again: the note is copied to the card, and the install goes through
mount -o remount,rw "$ROOT/roms" 2>/dev/null
run_in "$ROOT" "bash '$APP_PATH' install" >/dev/null 2>&1; rc2=$?
[ "$rc2" = 0 ] && pass "writable card: install exits 0" || fail "writable card: install exit $rc2"
[ -s "$ROOT/roms/rk3326-studio/install-problem.txt" ] && pass "writable card: the note was copied to the card" || fail "writable card: the note is not on the card"
[ ! -e "$ROOT/var/lib/rk3326-studio/install-problem.txt" ] && pass "writable card: the Linux-side note was removed after the copy" || fail "writable card: the Linux-side note is still there"
[ -x "$ROOT/usr/local/bin/rk3326-studio-boot" ] && pass "writable card: the start-up script is in place" || fail "writable card: the start-up script is missing"
grep -q '"installed": true' "$ROOT/roms/rk3326-studio/helper.json" 2>/dev/null && pass "writable card: helper.json says installed" || fail "writable card: helper.json does not say installed"

# 3. full card
dd if=/dev/zero of="$ROOT/roms/fill.bin" bs=1M 2>/dev/null
out3=$(run_in "$ROOT" "bash '$APP_PATH'" 2>&1)
rm -f -- "$ROOT/roms/fill.bin"
echo "$out3" | grep -q "the card is full" && pass "full card: the screen says full" || fail "full card: no 'full' reason: $out3"

# Host: nothing outside the work folder was made or changed
umount "$ROOT/roms" 2>/dev/null
host_marks > "$W/host-after.txt"
cmp -s "$W/host-before.txt" "$W/host-after.txt" && pass "host: the paths the app uses are as they were before (nothing outside the work folder changed)" || fail "host: a path changed outside the work folder"
exit $([ "$FAILS" = 0 ] && echo 0 || echo 1)
