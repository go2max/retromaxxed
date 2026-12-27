#!/bin/bash
# RK3326 Studio Leaderboard
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# Run from the Tools menu. Shows the five longest-played games, the five with most sessions, the total time,
# the badges the app wrote (rk3326-studio/badges.txt), and one random suggestion from rk3326-studio/what-next.txt.
# Reads plays.jsonl and plays-totals.jsonl only. Writes nothing.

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
GPTK_PID=""

# Plain text on the handheld's screen. Strips control characters and cuts long lines, so card text can't do harm.
clean_line() { tr -d '\000-\010\013-\037\177' | cut -c1-"${1:-60}"; }

# Every play, folded per game: "total<TAB>sessions<TAB>longest<TAB>game". Totals are included.
fold_plays() {
  # A missing file would stop awk, so an empty placeholder stands in for it.
  local totals="$CARD/plays-totals.jsonl" plays="$CARD/plays.jsonl"
  [ -f "$totals" ] || totals=/dev/null
  [ -f "$plays" ] || plays=/dev/null
  awk '
    function unesc(s,   out, i, n, c, d) {
      out = ""; n = length(s)
      for (i = 1; i <= n; i++) {
        c = substr(s, i, 1)
        if (c == "\\" && i < n) { i++; d = substr(s, i, 1); out = out (d == "n" ? "\n" : (d == "t" ? "\t" : d)) }
        else out = out c
      }
      return out
    }
    function field(line, a, b,   i, j, s) {
      i = index(line, a); if (i == 0) return ""
      s = substr(line, i + length(a))
      j = index(s, b); if (j == 0) return ""
      return substr(s, 1, j - 1)
    }
    FILENAME ~ /plays-totals/ {
      if (!match($0, /"game":"(([^"\\]|\\.)*)"/)) next
      g = unesc(substr($0, RSTART + 8, RLENGTH - 9))
      S[g] += field($0, "\"s\":", ",\"n\":") + 0
      N[g] += field($0, "\"n\":", ",\"max\":") + 0
      m = field($0, "\"max\":", ",\"first\":") + 0; if (m > M[g]) M[g] = m
      next
    }
    {
      if (!match($0, /"game":"(([^"\\]|\\.)*)"/)) next
      g = unesc(substr($0, RSTART + 8, RLENGTH - 9))
      s = field($0, "\"s\":", "}") + 0
      S[g] += s; N[g] += 1; if (s > M[g]) M[g] = s
    }
    END { for (g in S) printf "%d\t%d\t%d\t%s\n", S[g], N[g], M[g], g }
  ' "$totals" "$plays" 2>/dev/null
}

hm() { awk -v s="$1" 'BEGIN { printf "%dh %02dm", int(s / 3600), int((s % 3600) / 60) }'; }

leaderboard_text() {
  local data total sessions
  data=$(fold_plays)
  if [ -z "$data" ]; then
    printf '%s\n' "Play something first." "" "Games that run for 20 seconds or more" "are counted here."
    return 0
  fi
  total=$(printf '%s\n' "$data" | awk -F'\t' '{ s += $1 } END { print s + 0 }')
  sessions=$(printf '%s\n' "$data" | awk -F'\t' '{ n += $2 } END { print n + 0 }')
  printf '%s\n' "Longest played"
  printf '%s\n' "$data" | sort -t$'\t' -k1,1nr | head -n 5 | awk -F'\t' '{ g = $4; gsub(/[\t\n\r]/, " ", g); printf " %d. %-26.26s %s\n", NR, g, sprintf("%dh %02dm", int($1 / 3600), int(($1 % 3600) / 60)) }'
  printf '\n%s\n' "Most sessions"
  printf '%s\n' "$data" | sort -t$'\t' -k2,2nr | head -n 5 | awk -F'\t' '{ g = $4; gsub(/[\t\n\r]/, " ", g); printf " %d. %-26.26s %s\n", NR, g, $2 " sessions" }'
  printf '\n%s %s  (%s sessions)\n' "Total played:" "$(hm "$total")" "$sessions"
}

show_text() { # title, text
  local title="$1" text="$2"
  if command -v dialog >/dev/null 2>&1 && [ -z "$FS" ]; then
    printf '%s\n' "$text" > "/dev/shm/rk3326-leaderboard.$$"
    dialog --backtitle "RK3326 Studio" --title "$title" --textbox "/dev/shm/rk3326-leaderboard.$$" 16 60 </dev/tty1 >/dev/tty1 2>&1
    rm -f "/dev/shm/rk3326-leaderboard.$$"
  else
    printf '\n== %s ==\n%s\n' "$title" "$text"
    [ -t 0 ] && read -r -p "Press Enter " _ || true
  fi
}

# The first line of each file the app writes is its own marker. It is never shown, and never picked.
BADGES_MARKER='[rk3326_studio] badges'
WHAT_NEXT_MARKER='[rk3326_studio] what next'

badges_text() {
  if [ -f "$CARD/badges.txt" ] && [ ! -L "$CARD/badges.txt" ] && [ "$(head -n 1 "$CARD/badges.txt" | tr -d '\r')" = "$BADGES_MARKER" ]; then
    head -c 8192 "$CARD/badges.txt" | tail -n +2 | clean_line 56 | head -n 40
  else
    printf '%s\n' "No badges yet." "Badges appear as games are played."
  fi
}

# One random line of what-next.txt ("Title (Console)"). Only suggests; never starts anything.
random_suggestion() {
  if [ ! -f "$CARD/what-next.txt" ] || [ -L "$CARD/what-next.txt" ] ||
     [ "$(head -n 1 "$CARD/what-next.txt" | tr -d '\r')" != "$WHAT_NEXT_MARKER" ]; then
    printf '%s\n' "Open RK3326 Studio on your computer once" "to make the suggestion list."
    return 0
  fi
  head -c 65536 "$CARD/what-next.txt" | tail -n +2 | awk -v seed="$RANDOM" '
    BEGIN { srand(seed) }
    {
      line = $0
      gsub(/[^[:print:]]/, "", line)
      if (length(line) > 0 && length(line) <= 120) L[++n] = line
    }
    END { if (n > 0) print L[int(rand() * n) + 1]; else print "No suggestions in the list yet." }'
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

menu() { # prints the chosen item number, or nothing
  if command -v dialog >/dev/null 2>&1 && [ -z "$FS" ]; then
    dialog --backtitle "RK3326 Studio" --title "Leaderboard" --menu "Choose:" 14 60 4 \
      1 "Leaderboard" 2 "Badges" 3 "What next?" 4 "Back" 2>&1 >/dev/tty1 </dev/tty1
  else
    printf '%s\n' "1) Leaderboard  2) Badges  3) What next?  4) Back" >&2
    read -r choice || choice=4
    printf '%s\n' "$choice"
  fi
}

what_next() {
  while true; do
    local pick
    pick=$(random_suggestion)
    if command -v dialog >/dev/null 2>&1 && [ -z "$FS" ]; then
      dialog --backtitle "RK3326 Studio" --title "What next?" --extra-button --extra-label "Back" \
        --ok-label "Another one" --msgbox "$pick" 8 60 </dev/tty1 >/dev/tty1 2>&1
      [ $? -eq 0 ] || return 0
    else
      printf '\n%s\n' "$pick" >&2
      read -r -p "Another one (y/n)? " again || return 0
      case "$again" in y|Y) ;; *) return 0 ;; esac
    fi
  done
}

main() {
  start_controls
  trap stop_controls EXIT
  while true; do
    case "$(menu)" in
      1) show_text "Leaderboard" "$(leaderboard_text)" ;;
      2) show_text "Badges" "$(badges_text)" ;;
      3) what_next ;;
      *) break ;;
    esac
  done
  stop_controls
}

main
exit 0
