#!/bin/bash
# RetroMaxxed: game-start hook
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# EmulationStation runs this before each game, as user ark, with the game's path and name as arguments.
# It does nothing unless game recording is on. When it is, it writes one small file in /dev/shm and returns at once.

FS="${RK3326_STUDIO_TEST_ROOT:-}"
ROMS_ROOT="@@ROMS_ROOT@@"
SETTINGS="$FS$ROMS_ROOT/rk3326-studio/settings.conf"
SHM="$FS/dev/shm/rk3326-studio"
LOG_DIR="$FS/dev/shm/rk3326-studio-log"
UPTIME="$FS/proc/uptime"
SUSPENDS="$FS/sys/power/suspend_stats/success"

# The menu builds the command with the path inside double quotes and the shell escapes still in it (Scripting.cpp,
# FileSystemUtil getEscapedPath), so "Super Game.sfc" can arrive as Super\ Game.sfc. A literal path that exists is
# used as it is. Otherwise the backslashes before the characters the escaper adds are taken out, and that is used if it
# exists. Failing both, the unescaped form is stored: the game is still recorded by its name.
unescape_path() {
  local s="$1" out="" i n c nxt
  local set=$'\\ \'"!$^&*(){}[]?;<>'
  n=${#s}
  for (( i = 0; i < n; i++ )); do
    c=${s:i:1}
    if [ "$c" = "\\" ] && [ $((i + 1)) -lt "$n" ]; then
      nxt=${s:i+1:1}
      case "$set" in
        *"$nxt"*) out+=$nxt; i=$((i + 1)); continue ;;
      esac
    fi
    out+=$c
  done
  printf '%s' "$out"
}

[ -f "$SETTINGS" ] && [ ! -L "$SETTINGS" ] || exit 0
grep -qx 'recordGames=1' "$SETTINGS" || exit 0
[ -n "${1:-}" ] || exit 0

game=$1
if [ ! -e "$game" ]; then
  game=$(unescape_path "$1")
fi

mkdir -p "$SHM" "$LOG_DIR" 2>/dev/null || exit 0
rm -f -- "$LOG_DIR"/*.log 2>/dev/null
# Four lines: wall-clock start (may be wrong), uptime at start (/proc/uptime counts sleep too), the number of
# suspends so far, and the game's path as it was resolved above. game-end compares the suspend count to tell whether
# the machine slept.
up=$(cut -d' ' -f1 "$UPTIME" 2>/dev/null)
case "$up" in ''|*[!0-9.]*) up=0 ;; esac
suspends=$({ tr -cd '0-9' < "$SUSPENDS"; } 2>/dev/null | head -c 12)
[ -n "$suspends" ] || suspends=0
printf '%s\n%s\n%s\n%s\n' "$(date +%s)" "$up" "$suspends" "$game" > "$SHM/current.tmp" && mv -f -- "$SHM/current.tmp" "$SHM/current"
# The seconds asleep since the handheld started: the clock that counts sleep (7 is CLOCK_BOOTTIME) minus the one that
# does not. In the background, so the game never waits for python3. The uptime in front ties it to this game.
# The suspend counter above came with Linux 5.4, and many of these handhelds have 4.4.
rm -f -- "$SHM/asleep" 2>/dev/null
( a=$(timeout 5 python3 -I -c 'import time; print(int(time.clock_gettime(7) - time.monotonic()))' 2>/dev/null)
  case "$a" in ''|*[!0-9]*) exit 0 ;; esac
  printf '%s %s\n' "$up" "$a" > "$SHM/asleep.tmp" && mv -f -- "$SHM/asleep.tmp" "$SHM/asleep" ) </dev/null >/dev/null 2>&1 &
exit 0
