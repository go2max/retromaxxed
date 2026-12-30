# RK3326 Studio screen: Clean up Last Played
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# Lists the games whose last-played date and play count are recorded in the gamelists, most recent first, and asks
# before clearing them. EmulationStation keeps its own copy of the gamelists while it runs and writes them back when it
# exits, so the clearing happens at the next start, before EmulationStation: this screen only writes the request and
# offers a restart. Games in the app's play records keep their counts.

# Games with a play count over 0: "lastplayed<TAB>name<TAB>count<TAB>system", from every gamelist on the games folders (the other card only when it is there).
list_played() {
  local f d
  while IFS= read -r d; do
    for f in "$d"/*/gamelist.xml; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    awk -v SYS="$(basename "$(dirname "$f")")" "$DUP_TABLES_AWK"$'\n'"$(cat <<'AWK'
      function unxml(s) {
        gsub(/&lt;/, "<", s); gsub(/&gt;/, ">", s); gsub(/&quot;/, "\"", s); gsub(/&apos;/, "\047", s); gsub(/&amp;/, "\\&", s)
        return s
      }
      BEGIN { RS = "</game>" }
      {
        # Each path once (the desktop's menu counts do the same), and only the console's game files, not saves.
        p = ""; if (match($0, /<path>[^<]*<\/path>/)) p = unxml(substr($0, RSTART + 6, RLENGTH - 13))
        sub(/^\.\//, "", p); b = p; sub(/.*\//, "", b)
        if (p != "" && (tolower(p) in SEEN)) next
        if (p != "") SEEN[tolower(p)] = 1
        if (b == "" || isSaveName(tolower(b)) || !gameBase(b, tolower(SYS))) next
        if (!match($0, /<playcount>[0-9]+<\/playcount>/)) next
        count = substr($0, RSTART + 11, RLENGTH - 23) + 0
        if (count <= 0) next
        last = ""; if (match($0, /<lastplayed>[^<]*<\/lastplayed>/)) last = substr($0, RSTART + 12, RLENGTH - 25)
        name = ""; if (match($0, /<name>[^<]*<\/name>/)) name = unxml(substr($0, RSTART + 6, RLENGTH - 13))
        if (name == "" && match($0, /<path>[^<]*<\/path>/)) name = unxml(substr($0, RSTART + 6, RLENGTH - 13))
        gsub(/[\t\n\r]/, " ", name)
        printf "%s\t%s\t%d\t%s\n", last, name, count, SYS
      }
AWK
)" "$f" 2>/dev/null
    done
  done < <(games_folders) | LC_ALL=C sort -t$'\t' -k1,1r
}

screen_clean_up() {
  local list count f
  list=$(list_played | head -n 2000)
  count=$(printf '%s' "$list" | awk 'NF { n++ } END { print n + 0 }')
  if [ "$count" -eq 0 ]; then
    ui_msg "Nothing to clear. No game has a play count or a last-played date yet."
    return 0
  fi
  f="$FS/dev/shm/rk3326-studio-clean.$$"
  mkdir -p "$FS/dev/shm" 2>/dev/null
  { printf '%s\n' "$count games have a play count. Most recent first:" ""
    printf '%s\n' "$list" | awk -F'\t' 'NF { printf "%-10.10s %s\n", substr($1, 1, 8), $2 }'
  } > "$f"
  ui_textbox "Last played" "$f"
  rm -f -- "$f"
  if ! ui_yesno "Clear last played for $count games? Only the last-played date and play count go. Games the app has timed keep their counts." no; then
    ui_msg "Nothing was changed."
    return 0
  fi
  if [ ! -d "$CARD" ] || [ -L "$CARD" ]; then
    ui_msg "The RK3326 Studio folder is missing. Nothing was changed."
    return 1
  fi
  printf 'clear\n' > "$CARD/last-played-request.tmp" && mv -f -- "$CARD/last-played-request.tmp" "$CARD/last-played-request"
  if ui_yesno "It clears at the next start, before the game list loads. Restart the handheld now?" no; then
    as_root systemctl reboot >/dev/null 2>&1 || ui_msg "Please restart the handheld yourself."
  else
    ui_msg "The clear will happen at the next start."
  fi
  return 0
}

screen_entry "Clean up Last Played" screen_clean_up
