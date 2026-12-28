# RK3326 Studio screen: Leaderboard
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# The five longest-played games, the five with most sessions, and the total time. Reads play records only.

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
  printf '\n%s %dh %02dm  (%s sessions)\n' "Total played:" "$((total / 3600))" "$(((total % 3600) / 60))" "$sessions"
}

screen_leaderboard() {
  local f="$FS/dev/shm/rk3326-studio-screen.$$"
  mkdir -p "$FS/dev/shm" 2>/dev/null
  leaderboard_text > "$f"
  ui_textbox "Leaderboard" "$f"
  rm -f -- "$f"
  return 0
}

screen_entry "Leaderboard" screen_leaderboard
