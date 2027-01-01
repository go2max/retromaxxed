#!/bin/bash
# RetroMaxxed: game-end hook
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# EmulationStation runs this after each game, as user ark, with no arguments. When recording is on:
#   - a game that ran for under 20 seconds is a quick exit in games.jsonl:
#       {"v":1,"t":<start, or null when the clock was wrong>,"game":"snes/Game.sfc","s":<seconds>,"oom":false,"log":"..."}
#   - a game that ran for 20 seconds or more is a play in plays.jsonl: {"v":1,"game":"...","t":...,"s":...}, and if the
#     game had a quick exit before, a line {"v":1,"t":...,"game":"...","ok":true} clears it in games.jsonl.
# Length is measured with /proc/uptime, not the clock. /proc/uptime counts time asleep as well (it is CLOCK_BOOTTIME,
# and CLOCK_MONOTONIC is not exposed under /proc). So the time asleep is asked for with python3 at the start and the end
# of the game and taken off. Without that answer, a session during which the suspend counter moved is not recorded.
# A game on the other games folder (the second card, when Tools is on the first) carries one more field at the end of its
# line: "root":"roms2" (or "roms"). Lines without it are on the home card, as before. Records stay on the home card.
# plays.jsonl keeps up to 2 MB. Its oldest half is folded into plays-totals.jsonl, and only then removed. A stop at any
# point is finished or undone by the next run (see rotate_plays). Not read: out-of-memory kills (the kernel log needs root).
# With save copies on (saveCopies=1), the saves that changed are copied in the background (see boot.sh, copy_saves).

FS="${RK3326_STUDIO_TEST_ROOT:-}"
ROMS_ROOT="@@ROMS_ROOT@@"
CARD="$FS$ROMS_ROOT/rk3326-studio"
SHM="$FS/dev/shm/rk3326-studio"
LOG_DIR="$FS/dev/shm/rk3326-studio-log"
UPTIME="$FS/proc/uptime"
SUSPENDS="$FS/sys/power/suspend_stats/success"
SHORT_RUN_SECONDS=20
FILE_LIMIT=524288
KEEP_BYTES=393216
PLAYS_LIMIT=2097152
CLOCK_OK_AFTER=1704067200
PENDING="$CARD/plays-rotate.pending"

[ -f "$CARD/settings.conf" ] && [ ! -L "$CARD/settings.conf" ] || exit 0

# Save copies (when on, or when their removal was asked for) run in the background with a time limit, and only
# the boot script's copy-saves does the work. They are not part of the play record below.
if grep -qxE 'saveCopies=1|saveCopiesRemove=1' "$CARD/settings.conf" 2>/dev/null; then
  ( timeout 120 "$FS/usr/local/bin/rk3326-studio-boot" copy-saves </dev/null >/dev/null 2>&1 & )
fi

# With the clock choice on, the time now is kept as the last time seen, so a power-off that sets the clock back cannot
# take it back at the next start (boot.sh uses the later of this and the saved time). It only ever moves forward, and
# costs one small read and at most one small write, and only when a game ends.
record_clock_seen() {
  local seen="$CARD/state/clock-seen.txt" now prev="" tmp="$CARD/state/clock-seen.txt.tmp"
  grep -q '^clock=[0-9]' "$CARD/settings.conf" || return 0
  now=$(date +%s 2>/dev/null) || return 0
  case "$now" in ''|*[!0-9]*|?????????????*) return 0 ;; esac
  [ "$now" -ge "$CLOCK_OK_AFTER" ] 2>/dev/null || return 0
  if [ -f "$seen" ] && [ ! -L "$seen" ]; then prev=$(head -c 13 "$seen" 2>/dev/null | tr -d '\r\n'); fi
  case "$prev" in ''|*[!0-9]*) prev=0 ;; esac
  [ "$now" -gt "$prev" ] 2>/dev/null || return 0
  [ -L "$CARD/state" ] && return 0
  mkdir -p "$CARD/state" 2>/dev/null || return 0
  printf '%s\n' "$now" > "$tmp" && sync -- "$tmp" 2>/dev/null; mv -f -- "$tmp" "$seen" 2>/dev/null || rm -f -- "$tmp"
}
record_clock_seen

grep -qx 'recordGames=1' "$CARD/settings.conf" || exit 0
[ -f "$SHM/current" ] || exit 0

started_epoch=$(sed -n '1p' "$SHM/current")
started_up=$(sed -n '2p' "$SHM/current")
started_susp=$(sed -n '3p' "$SHM/current")
game=$(sed -n '4p' "$SHM/current")
rm -f -- "$SHM/current"
case "$started_epoch" in ''|*[!0-9]*) exit 0 ;; esac
[ -n "$game" ] || exit 0

end_up=$(cut -d' ' -f1 "$UPTIME" 2>/dev/null)
end_susp=$({ tr -cd '0-9' < "$SUSPENDS"; } 2>/dev/null | head -c 12)
[ -n "$end_susp" ] || end_susp=0
seconds=$(awk -v a="$started_up" -v b="$end_up" 'BEGIN { if (a ~ /^[0-9.]+$/ && b ~ /^[0-9.]+$/ && b >= a) printf "%d", b - a; else printf "-1" }')
case "$seconds" in ''|-*) exit 0 ;; esac

# JSON string of stdin: control characters dropped, quotes and backslashes escaped, lines joined with \n.
json_string() {
  tr -d '\000-\010\013-\037\177' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/\t/\\t/g' |
    awk 'BEGIN { printf "\"" } { if (NR > 1) printf "\\n"; printf "%s", $0 } END { printf "\"" }'
}

# The path relative to the games folder it is under, and which folder that is when it is not the home one.
# Outside both folders, just the name, as before.
rel=""
root=""
for name in roms roms2; do
  case "$game" in
    "$FS/$name"/*)
      rel=${game#"$FS/$name"/}
      [ "$name" = "${ROMS_ROOT#/}" ] || root=$name
      break
      ;;
  esac
done
[ -n "$rel" ] || rel=${game##*/}
[ -n "$rel" ] || exit 0
root_field=""
if [ -n "$root" ]; then root_field=",\"root\":\"$root\""; fi

game_json=$(printf '%s' "$rel" | json_string)
t=null
if [ "$started_epoch" -ge "$CLOCK_OK_AFTER" ]; then t=$started_epoch; fi

append_line() { # file, line
  local f="$CARD/$1" size
  mkdir -p "$CARD" 2>/dev/null || return 0
  printf '%s\n' "$2" >> "$f" || return 0
  size=$(wc -c < "$f" | tr -d ' ')
  case "$size" in ''|*[!0-9]*) return 0 ;; esac
  if [ "$1" = games.jsonl ] && [ "$size" -gt "$FILE_LIMIT" ]; then
    tail -c "$KEEP_BYTES" "$f" | tail -n +2 > "$f.tmp" && mv -f -- "$f.tmp" "$f"
  fi
  return 0
}

# ---- Folding plays into totals, safe to stop at any point ----

# Folds plays into one totals line per game and root. Input: the totals file (TOT), then plays. Output: totals lines.
# The key is the root (empty for the home card) and the game, so the same path on two cards is never merged.
TOTALS_AWK='
function between(s, a, b,   i, j) {
  i = index(s, a); if (i == 0) return ""
  s = substr(s, i + length(a))
  j = index(s, b); if (j == 0) return ""
  return substr(s, 1, j - 1)
}
function whole(v) { return (v ~ /^[0-9]+$/) ? v + 0 : "" }
function earliest(k, v) { if (v != "" && (F[k] == "" || v < F[k])) F[k] = v }
function latest(k, v) { if (v != "" && (L[k] == "" || v > L[k])) L[k] = v }
function keyof(g, r) { G[r SUBSEP g] = g; R[r SUBSEP g] = r; return r SUBSEP g }
FILENAME == TOT {
  g = between($0, "\"game\":\"", "\",\"s\":"); if (g == "") next
  k = keyof(g, between($0, ",\"root\":\"", "\"}"))
  S[k] += between($0, "\"s\":", ",\"n\":") + 0
  N[k] += between($0, "\"n\":", ",\"max\":") + 0
  m = between($0, "\"max\":", ",\"first\":") + 0; if (m > M[k]) M[k] = m
  earliest(k, whole(between($0, "\"first\":", ",\"last\":")))
  l = between($0, "\"last\":", "}"); sub(/,.*/, "", l)
  latest(k, whole(l))
  next
}
{
  g = between($0, "\"game\":\"", "\",\"t\":"); if (g == "") next
  k = keyof(g, between($0, ",\"root\":\"", "\"}"))
  s = between($0, "\"s\":", "}"); sub(/,.*/, "", s); s = s + 0
  S[k] += s; N[k] += 1; if (s > M[k]) M[k] = s
  t = whole(between($0, "\"t\":", ",\"s\":"))
  earliest(k, t); latest(k, t)
}
END {
  for (k in S) {
    extra = R[k] == "" ? "" : ",\"root\":\"" R[k] "\""
    printf "{\"v\":1,\"game\":\"%s\",\"s\":%d,\"n\":%d,\"max\":%d,\"first\":%s,\"last\":%s%s}\n", \
      G[k], S[k], N[k], M[k], (F[k] == "" ? "null" : F[k]), (L[k] == "" ? "null" : L[k]), extra
  }
}'

# Checksum of a file as "crc size", or "none" when there is no file. Used to tell whether a fold was saved.
sum_of_file() { if [ -f "$1" ]; then cksum < "$1" | awk '{ print $1 " " $2 }'; else printf 'none'; fi; }
sum_of_first_line() { head -n 1 "$1" 2>/dev/null | cksum | awk '{ print $1 " " $2 }'; }

# Finishes or undoes a fold that a stop interrupted. The pending file says what the fold was about to do:
#   half<TAB>lines<TAB>totals checksum before<TAB>first-line checksum of plays before
# If the totals still have their old checksum, nothing was saved and nothing is dropped: the fold is simply redone.
# If the totals changed, the fold was saved; the old lines are dropped only if they are still there.
recover_rotation() {
  local f="$CARD/plays.jsonl" tot="$CARD/plays-totals.jsonl" half lines before first now
  if ! IFS=$'\t' read -r half lines before first < "$PENDING" 2>/dev/null; then
    rm -f -- "$PENDING"
    return 0
  fi
  case "$half" in ''|*[!0-9]*) rm -f -- "$PENDING"; return 0 ;; esac
  if [ "$(sum_of_file "$tot")" != "$before" ]; then
    if [ "$(sum_of_first_line "$f")" = "$first" ]; then
      tail -n +"$((half + 1))" "$f" > "$f.new" && mv -f -- "$f.new" "$f"
    fi
  fi
  rm -f -- "$f.old" "$f.new" "$tot.tmp" "$tot.empty" "$PENDING"
  return 0
}

# Moves the oldest half of plays.jsonl into plays-totals.jsonl. Order: write the intent, write the fold to a temporary
# file, commit the totals, then drop the old lines. Each step is one rename, so a stop leaves one of the four states
# that recover_rotation understands.
rotate_plays() {
  local f="$CARD/plays.jsonl" tot="$CARD/plays-totals.jsonl" size lines half before first src
  [ -f "$PENDING" ] && recover_rotation
  size=$(wc -c < "$f" 2>/dev/null | tr -d ' ')
  case "$size" in ''|*[!0-9]*) return 0 ;; esac
  [ "$size" -gt "$PLAYS_LIMIT" ] || return 0
  lines=$(wc -l < "$f" | tr -d ' ')
  half=$(( lines / 2 ))
  [ "$half" -gt 0 ] || return 0
  before=$(sum_of_file "$tot")
  first=$(sum_of_first_line "$f")
  head -n "$half" "$f" > "$f.old" && tail -n +"$((half + 1))" "$f" > "$f.new" || { rm -f -- "$f.old" "$f.new"; return 0; }
  printf '%s\t%s\t%s\t%s\n' "$half" "$lines" "$before" "$first" > "$PENDING.tmp" && mv -f -- "$PENDING.tmp" "$PENDING" || { rm -f -- "$f.old" "$f.new" "$PENDING.tmp"; return 0; }
  src="$tot"
  if [ ! -f "$tot" ]; then : > "$tot.empty"; src="$tot.empty"; fi
  if awk -v TOT="$tot" "$TOTALS_AWK" "$src" "$f.old" > "$tot.tmp" 2>/dev/null && [ -s "$tot.tmp" ] && mv -f -- "$tot.tmp" "$tot"; then
    mv -f -- "$f.new" "$f"
  else
    rm -f -- "$f.new" "$tot.tmp"
  fi
  rm -f -- "$f.old" "$tot.empty" "$PENDING"
  return 0
}

# ---- The record ----

if [ "$seconds" -lt "$SHORT_RUN_SECONDS" ]; then
  newest=$(ls -t "$LOG_DIR"/*.log 2>/dev/null | head -n 1)
  if [ -n "$newest" ] && [ -f "$newest" ]; then
    log_json=$(tail -n 40 "$newest" | tail -c 4096 | json_string)
  else
    log_json='""'
  fi
  append_line games.jsonl "{\"v\":1,\"t\":$t,\"game\":$game_json,\"s\":$seconds,\"oom\":false,\"log\":$log_json$root_field}"
  exit 0
fi

# Time asleep during this game is not play time. The start hook wrote "<uptime at start> <seconds asleep so far>"; a line
# from another game has another uptime and is not used.
asleep=""
{ read -r asleep_up asleep_start < "$SHM/asleep"; } 2>/dev/null
rm -f -- "$SHM/asleep" 2>/dev/null
case "${asleep_start:-}" in
  ''|*[!0-9]*) ;;
  *)
    if [ "$asleep_up" = "$started_up" ]; then
      asleep_end=$(timeout 5 python3 -I -c 'import time; print(int(time.clock_gettime(7) - time.monotonic()))' 2>/dev/null)
      case "$asleep_end" in ''|*[!0-9]*) ;; *) asleep=$((asleep_end - asleep_start)) ;; esac
    fi
    ;;
esac
if [ -n "$asleep" ]; then
  # One second either way is only rounding.
  if [ "$asleep" -gt 1 ]; then seconds=$((seconds - asleep)); fi
  # Awake for less than a play: neither a play nor a game that dropped back to the menu.
  [ "$seconds" -ge "$SHORT_RUN_SECONDS" ] || exit 0
elif [ "$end_susp" != "$started_susp" ]; then
  # The machine slept during this session, and for how long is not known: not recorded.
  exit 0
fi

# A game that worked after a quick exit clears that exit in the app's record.
# Only a quick exit from the same folder (same root, or both on the home card) counts for this game.
root_filter() {
  if [ -n "$root" ]; then grep -F "\"root\":\"$root\"}"; else grep -v -F '"root":'; fi
}
last=$(grep -F "\"game\":$game_json," "$CARD/games.jsonl" 2>/dev/null | root_filter | tail -n 1)
case "$last" in
  *'"s":'*) append_line games.jsonl "{\"v\":1,\"t\":$t,\"game\":$game_json,\"ok\":true$root_field}" ;;
esac

append_line plays.jsonl "{\"v\":1,\"game\":$game_json,\"t\":$t,\"s\":$seconds$root_field}"
rotate_plays
exit 0
