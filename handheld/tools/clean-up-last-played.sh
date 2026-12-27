#!/bin/bash
# RK3326 Studio Clean Up Last Played
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# Run from the Tools menu. Lists the games whose "last played" and "play count" the menu has recorded, most recent
# first, and asks before clearing them. EmulationStation keeps its own copy of the gamelists while it runs and writes
# them back when it exits, so the clearing is only asked for here: the boot script does it before EmulationStation
# starts, and removes the request at once. Games in the app's play records keep their counts.

FS="${RK3326_STUDIO_TEST_ROOT:-}"
SELF="$0"
TOOLS_DIR=$(cd "$(dirname "$SELF")" 2>/dev/null && pwd)
# The Tools menu runs this from /opt/system/Tools, which is /roms/tools or /roms2/tools bind-mounted there. So the
# games folder is found by comparing folders (same directory, whatever the path): /roms2 first, then /roms.
ROOT_ABS=""
for candidate in "$FS/roms2" "$FS/roms"; do
  if [ -d "$candidate/tools" ] && [ "$candidate/tools" -ef "$TOOLS_DIR" ]; then
    ROOT_ABS="$candidate"
    break
  fi
done
[ -n "$ROOT_ABS" ] || ROOT_ABS=$(dirname "$TOOLS_DIR")
CARD="$ROOT_ABS/rk3326-studio"
REQUEST="$CARD/last-played-request"
LIST_LIMIT=2000
GPTK_PID=""

# Games with a play count over 0: "lastplayed<TAB>name<TAB>count<TAB>system", from every gamelist on the card.
list_played() {
  local f
  for f in "$FS/roms/"*/gamelist.xml "$FS/roms2/"*/gamelist.xml; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    awk -v SYS="$(basename "$(dirname "$f")")" '
      function unxml(s) {
        gsub(/&lt;/, "<", s); gsub(/&gt;/, ">", s); gsub(/&quot;/, "\"", s); gsub(/&apos;/, "\047", s); gsub(/&amp;/, "\\&", s)
        return s
      }
      BEGIN { RS = "</game>" }
      {
        if (!match($0, /<playcount>[0-9]+<\/playcount>/)) next
        count = substr($0, RSTART + 11, RLENGTH - 23) + 0
        if (count <= 0) next
        last = ""; if (match($0, /<lastplayed>[^<]*<\/lastplayed>/)) last = substr($0, RSTART + 12, RLENGTH - 25)
        name = ""; if (match($0, /<name>[^<]*<\/name>/)) name = unxml(substr($0, RSTART + 6, RLENGTH - 13))
        if (name == "" && match($0, /<path>[^<]*<\/path>/)) name = unxml(substr($0, RSTART + 6, RLENGTH - 13))
        gsub(/[\t\n\r]/, " ", name)
        printf "%s\t%s\t%d\t%s\n", last, name, count, SYS
      }' "$f" 2>/dev/null
  done | LC_ALL=C sort -t$'\t' -k1,1r
}

start_controls() {
  if [ -z "$FS" ] && [ -x /opt/inttools/gptokeyb ] && [ -f /opt/inttools/keys.gptk ]; then
    /opt/inttools/gptokeyb -1 "$SELF" -c /opt/inttools/keys.gptk > /dev/null 2>&1 &
    GPTK_PID=$!
  fi
}

stop_controls() {
  [ -n "$GPTK_PID" ] && kill "$GPTK_PID" 2>/dev/null
  GPTK_PID=""
}

use_dialog() { command -v dialog >/dev/null 2>&1 && [ -z "$FS" ]; }

main() {
  start_controls
  trap stop_controls EXIT
  local list count shown
  list=$(list_played | head -n "$LIST_LIMIT")
  count=$(printf '%s' "$list" | awk 'NF { n++ } END { print n + 0 }')
  if [ "$count" -eq 0 ]; then
    say_or_show "Nothing to clear" "No game has a play count or last-played date yet."
    stop_controls
    return 0
  fi
  shown=$(printf '%s\n' "$list" | head -n 12 | awk -F'\t' '{ printf "%s  %-24.24s\n", substr($1, 1, 8), $2 }')
  say_or_show "Last played" "$count games have a play count. Most recent first:
$shown
...
Clearing removes only the last-played date and play count.
Games the app has timed keep their counts.
EmulationStation must restart for this to take effect."
  if ! confirm "Clear last played for $count games?"; then
    say_or_show "Cancelled" "Nothing was changed."
    stop_controls
    return 0
  fi
  if [ ! -d "$CARD" ] || [ -L "$CARD" ]; then
    say_or_show "Not done" "The RK3326 Studio folder is missing. Nothing was changed."
    stop_controls
    return 1
  fi
  printf 'clear\n' > "$REQUEST.tmp" && mv -f -- "$REQUEST.tmp" "$REQUEST"
  if confirm "Restart now to clear it? (It is cleared before the game list loads.)"; then
    stop_controls
    sudo -n systemctl reboot >/dev/null 2>&1 || say_or_show "Restart" "Please restart the handheld yourself."
  else
    say_or_show "Waiting" "The clear will happen at the next start."
  fi
  stop_controls
  return 0
}

say_or_show() { # title, text
  if use_dialog; then
    printf '%s\n' "$2" > "/dev/shm/rk3326-clean.$$"
    dialog --backtitle "RK3326 Studio" --title "$1" --msgbox "$(cat "/dev/shm/rk3326-clean.$$")" 16 60 </dev/tty1 >/dev/tty1 2>&1
    rm -f "/dev/shm/rk3326-clean.$$"
  else
    printf '\n== %s ==\n%s\n' "$1" "$2"
  fi
}

confirm() { # question; true on yes
  if use_dialog; then
    dialog --backtitle "RK3326 Studio" --title "Are you sure?" --yesno "$1" 8 60 </dev/tty1 >/dev/tty1 2>&1
    return $?
  fi
  local answer
  read -r -p "$1 Type YES to continue: " answer || return 1
  [ "$answer" = YES ]
}

main
exit 0
