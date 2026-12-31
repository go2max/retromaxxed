#!/bin/bash
# RetroMaxxed: the read-only games card case, in the real Debian root (run.sh calls this after remove).
#
# A small exFAT image in the work folder is mounted as /roms inside the root.
#   1. read-only: the app's real main runs and says "can't write to its card" with the reason, installs nothing, and
#      keeps the note in /var/lib/rk3326-studio
#   2. writable again: the app's real main copies the note to the card; then the install runs (install_all, through
#      the dispatcher file, because the real main asks its questions with buttons)
#   3. full: the image is filled; the app's real main says "the card is full"
# The buttons cannot be read in this container, so dialog is taken out of the root for this case. Without dialog the
# real main prints its screen text instead of showing a box, which is the path these checks need.
# Then the host is checked: nothing outside the work folder was made or changed (the paths the app uses).
# If this container cannot mount exFAT, the case prints one SKIP line with the reason and does nothing else.
# Usage: readonly-case.sh ROOT FULL_APP DISPATCH_APP WORK     (prints PASS, FAIL, SKIP and NOTE lines; exit 0 unless a check failed)
#   FULL_APP is the built app as shipped (its last line runs main). DISPATCH_APP is the same app with install/remove only.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT="$1"; FULL="$2"; DISPATCH="$3"; W="$4"
APP_PATH="/roms/tools/RetroMaxxed.sh"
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
# exFAT is the card's own format. Where this container has no exFAT driver, ext4 stands in: the write check does not
# depend on the file system, and the read-only switch is the same mount option. The line below says which one ran.
truncate -s 64M "$IMG" || { echo "SKIP  the card image could not be made here"; exit 0; }
FSTYPE=exfat
mkfs.exfat -n RKCARD "$IMG" >/dev/null 2>&1 || FSTYPE=ext4
[ "$FSTYPE" = ext4 ] && { mkfs.ext4 -q -F -m 0 "$IMG" >/dev/null 2>&1 || { echo "SKIP  the card image could not be made here"; exit 0; }; }
DEV=$(losetup -f --show "$IMG" 2>/dev/null)
if [ -z "$DEV" ] || ! mount -t "$FSTYPE" "$DEV" "$ROOT/roms" 2>/dev/null; then
  [ -n "$DEV" ] && losetup -d "$DEV" 2>/dev/null; DEV=""
  FSTYPE=ext4; truncate -s 64M "$IMG" && mkfs.ext4 -q -F -m 0 "$IMG" >/dev/null 2>&1 || { echo "SKIP  the card image could not be made here"; exit 0; }
  DEV=$(losetup -f --show "$IMG" 2>/dev/null)
  if [ -z "$DEV" ] || ! mount -t ext4 "$DEV" "$ROOT/roms" 2>/dev/null; then
    echo "SKIP  this container cannot mount a test card image (no file system driver or no mount rights), so the card cannot be made read-only here"
    exit 0
  fi
fi
if [ "$FSTYPE" = exfat ]; then echo "NOTE  the card image is exFAT"; else echo "NOTE  the card image is ext4 (no exFAT driver in this container; the write check does not depend on the file system)"; fi
mkdir -p "$ROOT/roms/tools" "$ROOT/roms/nes"
cp -- "$FULL" "$ROOT/roms/tools/RetroMaxxed.sh" && chmod 755 "$ROOT/roms/tools/RetroMaxxed.sh"
rm -f -- "$ROOT/usr/bin/dialog"   # no buttons here: the real main takes its no-dialog path (see the header)

# 1. read-only, the real main
mount -o remount,ro "$ROOT/roms" 2>/dev/null
out1=$(run_in "$ROOT" "bash '$APP_PATH'" 2>&1); rc1=$?
if [ "$rc1" = 1 ]; then pass "read-only card: the app stops with its one screen (exit 1)"; else fail "read-only card: the app exit was $rc1: $out1"; fi
echo "$out1" | grep -q "can't write to its card right now" && pass "read-only card: the screen says it can't write" || fail "read-only card: no screen text: $out1"
echo "$out1" | grep -q "Reason: the card is read-only" && pass "read-only card: the screen gives the reason read-only" || fail "read-only card: the reason read-only is not on the screen: $out1"
[ ! -e "$ROOT/usr/local/bin/rk3326-studio-boot" ] && pass "read-only card: nothing installed" || fail "read-only card: the start-up script was installed"
[ -s "$ROOT/var/lib/rk3326-studio/install-problem.txt" ] && pass "read-only card: the note is in /var/lib/rk3326-studio" || fail "read-only card: no note in /var/lib/rk3326-studio"

# 2. writable again: the real main copies the note to the card; the install then goes through (install_all)
mount -o remount,rw "$ROOT/roms" 2>/dev/null
run_in "$ROOT" "bash '$APP_PATH'" >/dev/null 2>&1
# The dispatcher must sit in the Tools folder on the card: the app finds the card from the folder that holds it.
DISP_CARD="$ROOT/roms/tools/rk3326-test-dispatch.sh"
cp -- "$DISPATCH" "$DISP_CARD" && chmod 755 "$DISP_CARD"
run_in "$ROOT" "bash /roms/tools/rk3326-test-dispatch.sh install" >/dev/null 2>&1; rc2=$?
rm -f -- "$DISP_CARD"
[ "$rc2" = 0 ] && pass "writable card: install exits 0" || fail "writable card: install exit $rc2"
[ -s "$ROOT/roms/rk3326-studio/install-problem.txt" ] && pass "writable card: the note was copied to the card" || fail "writable card: the note is not on the card"
[ ! -e "$ROOT/var/lib/rk3326-studio/install-problem.txt" ] && pass "writable card: the Linux-side note was removed after the copy" || fail "writable card: the Linux-side note is still there"
[ -x "$ROOT/usr/local/bin/rk3326-studio-boot" ] && pass "writable card: the start-up script is in place" || fail "writable card: the start-up script is missing"
grep -q '"installed": true' "$ROOT/roms/rk3326-studio/helper.json" 2>/dev/null && pass "writable card: helper.json says installed" || fail "writable card: helper.json does not say installed"

# 3. full card, the real main
# Filled until a write really fails: a single big write can stop with some space still free (seen on ext4), and then the
# app's small test write would still work. Small files go on until one is refused.
dd if=/dev/zero of="$ROOT/roms/fill.bin" bs=1M 2>/dev/null
n=0
while head -c 4096 /dev/zero > "$ROOT/roms/fill-$n.bin" 2>/dev/null; do n=$((n + 1)); [ "$n" -lt 5000 ] || break; done
out3=$(run_in "$ROOT" "bash '$APP_PATH'" 2>&1)
rm -f -- "$ROOT/roms"/fill.bin "$ROOT/roms"/fill-*.bin
echo "$out3" | grep -q "Reason: the card is full" && pass "full card: the screen says full" || fail "full card: no 'full' reason: $out3"

# Host: nothing outside the work folder was made or changed
umount "$ROOT/roms" 2>/dev/null
host_marks > "$W/host-after.txt"
cmp -s "$W/host-before.txt" "$W/host-after.txt" && pass "host: the paths the app uses are as they were before (nothing outside the work folder changed)" || fail "host: a path changed outside the work folder"
exit $([ "$FAILS" = 0 ] && echo 0 || echo 1)
