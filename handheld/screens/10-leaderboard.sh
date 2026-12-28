# RK3326 Studio screen: Leaderboard
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# The five longest-played games, the five with most sessions, and the total time. Reads play records only.

# Every play, folded per game and folder: "total<TAB>sessions<TAB>longest<TAB>root<TAB>game". Totals are included. The
# root is empty for the home folder, or "roms2"/"roms" for a game on the other one, so one path on two cards stays two games.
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
    function keyof(g, r) { G[r SUBSEP g] = g; R[r SUBSEP g] = r; return r SUBSEP g }
    FILENAME ~ /plays-totals/ {
      if (!match($0, /"game":"(([^"\\]|\\.)*)"/)) next
      k = keyof(unesc(substr($0, RSTART + 8, RLENGTH - 9)), field($0, ",\"root\":\"", "\"}"))
      S[k] += field($0, "\"s\":", ",\"n\":") + 0
      N[k] += field($0, "\"n\":", ",\"max\":") + 0
      m = field($0, "\"max\":", ",\"first\":") + 0; if (m > M[k]) M[k] = m
      next
    }
    {
      if (!match($0, /"game":"(([^"\\]|\\.)*)"/)) next
      k = keyof(unesc(substr($0, RSTART + 8, RLENGTH - 9)), field($0, ",\"root\":\"", "\"}"))
      s = field($0, "\"s\":", "}") + 0
      S[k] += s; N[k] += 1; if (s > M[k]) M[k] = s
    }
    END { for (k in S) printf "%d\t%d\t%d\t%s\t%s\n", S[k], N[k], M[k], R[k], G[k] }
  ' "$totals" "$plays" 2>/dev/null
}

# The title of each game in one gamelist: "root<TAB>system/path<TAB>name". The root is "" for the home folder.
# Only the list of the console given is read.
titles_of_list() { # root-name system folder
  local rname="$1" sys="$2" f="$3"
  [ -e "$f" ] && [ ! -L "$f" ] || return 0
  awk -v R="$rname" -v SYS="$sys" '
    function unxml(s) {
      gsub(/&lt;/, "<", s); gsub(/&gt;/, ">", s); gsub(/&quot;/, "\"", s); gsub(/&apos;/, "\047", s); gsub(/&amp;/, "\\&", s)
      return s
    }
    BEGIN { RS = "</game>" }
    {
      if (!match($0, /<path>[^<]*<\/path>/)) next
      p = unxml(substr($0, RSTART + 6, RLENGTH - 13)); sub(/^\.\//, "", p)
      if (!match($0, /<name>[^<]*<\/name>/)) next
      name = unxml(substr($0, RSTART + 6, RLENGTH - 13))
      gsub(/[\t\n\r]/, " ", name); gsub(/[\t\n\r]/, " ", p)
      if (name != "") printf "%s\t%s/%s\t%s\n", R, SYS, p, name
    }' "$f" 2>/dev/null
}

# Titles for the consoles that appear in the fold (stdin), and nothing else: a console nobody played is not opened.
# The other games folder is read only when it is there.
titles_for() {
  local other r sys base
  other=$(other_games_root) || other=""
  # The home folder's root is sent as "-": a tab is white space to read, so an empty first field would be lost.
  while IFS=$'\t' read -r r sys; do
    [ -n "$sys" ] || continue
    case "$sys" in */*|.*) continue ;; esac
    if [ "$r" = "-" ]; then r=""; base="$FS$ROMS_ROOT"
    elif [ "$r" = "$other" ]; then base="$FS/$r"
    else continue; fi
    titles_of_list "$r" "$sys" "$base/$sys/gamelist.xml"
  done < <(awk -F'\t' '{ s = $5; sub(/\/.*/, "", s); print ($4 == "" ? "-" : $4) "\t" s }' | LC_ALL=C sort -u)
}

# The fold rows (stdin) with the title in place of the path: total, sessions, longest, title. Without a title, the path.
with_titles() { # title file
  awk -F'\t' -v TF="$1" '
    BEGIN { while ((getline line < TF) > 0) { n = split(line, a, "\t"); if (n >= 3) T[a[1] "\t" a[2]] = a[3] }; close(TF) }
    { t = T[$4 "\t" $5]; if (t == "") t = $5; printf "%s\t%s\t%s\t%s\n", $1, $2, $3, t }'
}

leaderboard_text() {
  local data rows total sessions tf
  data=$(fold_plays)
  if [ -z "$data" ]; then
    printf '%s\n' "Play something first." "" "Games that run for 20 seconds or more" "are counted here."
    return 0
  fi
  tf="$FS/dev/shm/rk3326-studio-titles.$$"
  mkdir -p "$FS/dev/shm" 2>/dev/null
  printf '%s\n' "$data" | titles_for > "$tf"
  rows=$(printf '%s\n' "$data" | with_titles "$tf")
  rm -f -- "$tf"
  total=$(printf '%s\n' "$data" | awk -F'\t' '{ s += $1 } END { print s + 0 }')
  sessions=$(printf '%s\n' "$data" | awk -F'\t' '{ n += $2 } END { print n + 0 }')
  printf '%s\n' "Longest played"
  printf '%s\n' "$rows" | sort -t$'\t' -k1,1nr | head -n 5 | awk -F'\t' '{ g = $4; gsub(/[\t\n\r]/, " ", g); printf " %d. %-26.26s %s\n", NR, g, sprintf("%dh %02dm", int($1 / 3600), int(($1 % 3600) / 60)) }'
  printf '\n%s\n' "Most sessions"
  printf '%s\n' "$rows" | sort -t$'\t' -k2,2nr | head -n 5 | awk -F'\t' '{ g = $4; gsub(/[\t\n\r]/, " ", g); printf " %d. %-26.26s %s\n", NR, g, $2 " sessions" }'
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
