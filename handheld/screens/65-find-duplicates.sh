# RK3326 Studio screen: Find duplicates
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# Finds copies of the same game, with the rules the computer uses (region, discs, versions, tags; arcade and ports are
# left out). Suggests the copy to keep; when nothing tells the best copies apart, it asks which one stays. "Put away" asks the start-up stage to hide the other copies in the menu, with the
# gamelist's hidden tag. Nothing is deleted or moved. A copy with a save is never put away. Bring back undoes it.
# Writes rk3326-studio/duplicates.conf and rk3326-studio/duplicates-request.txt. The start-up stage applies the request
# before EmulationStation runs, so EmulationStation never writes over the change.

#@@DUPLICATE_DEFINITIONS@@
#@@DUPLICATE_REGIONS@@
#@@DUPLICATE_LANGUAGES@@

DUP_MAX=400
DUP_REQ_MAX=2000
DUP_CONF="$CARD/duplicates.conf"
DUP_REQ="$CARD/duplicates-request.txt"
DUP_PUT="$CARD/duplicates-put-away.tsv"
DUP_GROUPS="$FS/dev/shm/rk3326-studio-dup-groups"

# The answer for the region or the language: duplicates.conf first (chosen here), then settings.conf (from the computer).
# Prints the answer ("" for no preference). Returns 1 when neither file has a valid answer: the app asks.
dup_answer() { # region|language
  local key="$1" from v x
  local -a list
  if [ "$key" = region ]; then list=("${DUP_REGIONS[@]}"); else list=("${DUP_LANGUAGES[@]}"); fi
  for from in "$DUP_CONF" "$SETTINGS"; do
    [ -f "$from" ] && [ ! -L "$from" ] || continue
    v=$(awk -v K="$key" 'index($0, K "=") == 1 { f = 1; v = substr($0, length(K) + 2) } END { if (f) printf "%s", v; else exit 1 }' "$from" 2>/dev/null) || continue
    [ -z "$v" ] && { printf ''; return 0; }
    for x in "${list[@]}"; do [ "$x" = "$v" ] && { printf '%s' "$v"; return 0; }; done
  done
  return 1
}

# True when duplicates.conf has a line for the key (an empty value counts: "no preference" was chosen here).
dup_conf_has() { # key
  [ -f "$DUP_CONF" ] && [ ! -L "$DUP_CONF" ] && awk -v K="$1" 'index($0, K "=") == 1 { f = 1 } END { exit f ? 0 : 1 }' "$DUP_CONF" 2>/dev/null
}

# One setting: region and language come from dup_answer; one_per_game is read from duplicates.conf.
dup_setting() { # key default
  local v="" a
  if [ "$1" = region ] || [ "$1" = language ]; then
    a=$(dup_answer "$1") && { printf '%s' "$a"; return 0; }
    printf '%s' "$2"; return 0
  fi
  if [ -f "$DUP_CONF" ] && [ ! -L "$DUP_CONF" ]; then
    v=$(awk -v K="$1" 'index($0, K "=") == 1 { v = substr($0, length(K) + 2) } END { printf "%s", v }' "$DUP_CONF" 2>/dev/null)
  fi
  printf '%s' "${v:-$2}"
}

# Changes one setting and keeps the others. Written in one step, so a stop leaves the old file. A region or language
# line is written only once it is answered (here, or on the card already); an empty one is "no preference".
dup_set_setting() { # key value
  local tmp="$DUP_CONF.tmp" region language one hasr=0 hasl=0
  dup_conf_has region && hasr=1
  dup_conf_has language && hasl=1
  region=$(awk -v K=region 'index($0, K "=") == 1 { v = substr($0, length(K) + 2) } END { printf "%s", v }' "$DUP_CONF" 2>/dev/null)
  language=$(awk -v K=language 'index($0, K "=") == 1 { v = substr($0, length(K) + 2) } END { printf "%s", v }' "$DUP_CONF" 2>/dev/null)
  one=$(dup_setting one_per_game 0)
  case "$1" in
    region) region="$2"; hasr=1 ;;
    language) language="$2"; hasl=1 ;;
    one_per_game) one="$2" ;;
    *) return 1 ;;
  esac
  mkdir -p -- "$CARD" 2>/dev/null || return 1
  [ ! -L "$DUP_CONF" ] || return 1
  {
    [ "$hasr" = 1 ] && printf 'region=%s\n' "$region"
    [ "$hasl" = 1 ] && printf 'language=%s\n' "$language"
    printf 'one_per_game=%s\n' "$one"
  } > "$tmp" && mv -f -- "$tmp" "$DUP_CONF"
}

# The groups, from the Find a game index (made first when a folder changed). Writes the output file given as $1.
dup_run() { # out-file
  find_setup || return 1
  awk -F'\t' -v PREF="$(dup_setting region '')" -v LPREF="$(dup_setting language '')" "$DUP_TABLES_AWK"$'\n'"$DUP_GROUPS_AWK" "$CARD/find-index.tsv" > "$1" 2>/dev/null
}

# A console's name from the index labels (the folder name when there is none).
dup_label() { # folder
  local l=""
  [ -f "$CARD/find-index.tsv" ] && l=$(awk -F'\t' -v F="$1" '$1 == "C" && tolower($3) == tolower(F) { print $4; exit }' "$CARD/find-index.tsv" 2>/dev/null)
  printf '%s' "${l:-$1}"
}

# The first note from the index about a folder that could not be read in full, or nothing.
dup_note() {
  [ -f "$CARD/find-index.tsv" ] || return 0
  awk -F'\t' '$1 == "N" { print $4; exit }' "$CARD/find-index.tsv" 2>/dev/null
}

# A size in words: "512 bytes", "3.4 MB".
dup_size() { # bytes
  awk -v B="$1" 'BEGIN {
    if (B == "-" || B == "") { print "size not known"; exit }
    if (B + 0 >= 1073741824) printf "%.1f GB\n", B / 1073741824
    else if (B + 0 >= 1048576) printf "%.1f MB\n", B / 1048576
    else if (B + 0 >= 1024) printf "%.1f KB\n", B / 1024
    else printf "%d bytes\n", B
  }'
}

# Adds lines to the request file. Each line: put or back, root, folder, file. Refused when the file would be too long.
dup_request_add() { # lines-file
  local tmp="$DUP_REQ.tmp" have=0 n
  mkdir -p -- "$CARD" 2>/dev/null || return 1
  [ ! -L "$DUP_REQ" ] || return 1
  if [ -f "$DUP_REQ" ]; then have=$(awk 'END { print NR + 0 }' "$DUP_REQ" 2>/dev/null); fi
  n=$(awk 'END { print NR + 0 }' "$1")
  [ $((have + n)) -le "$DUP_REQ_MAX" ] || return 1
  { if [ -f "$DUP_REQ" ]; then cat -- "$DUP_REQ"; fi; cat -- "$1"; } > "$tmp" && mv -f -- "$tmp" "$DUP_REQ"
}

# Asks for a restart, as Clean up Last Played does. The change waits in the request file until the start.
dup_ask_restart() {
  if ui_yesno "The change is made at the next start, before the game list loads. Restart the handheld now?" no; then
    as_root systemctl reboot >/dev/null 2>&1 || ui_msg "Please restart the handheld yourself."
  else
    ui_msg "The change will be made at the next start."
  fi
  return 0
}

# Lists the groups of the groups file for one folder (or all, when the folder is empty). Prints the chosen group's
# number, or nothing on Back.
dup_pick_group() { # groups-file folder
  local -a items=()
  local kind n folder title count label choice
  while IFS=$'\t' read -r kind n folder title count; do
    [ "$kind" = D ] || continue
    [ -z "$2" ] || [ "$folder" = "$2" ] || continue
    [ "${#items[@]}" -lt "$DUP_MAX" ] || break
    label=$(dup_label "$folder")
    items+=("$n. $title ($count copies, $label)")
  done < "$1"
  [ "${#items[@]}" -gt 0 ] || return 0
  choice=$(ui_menu "Copies of the same game. Choose one to see its copies. B goes back." "${items[@]}") || return 0
  printf '%s' "${choice%%.*}"
}

# The text for one group: the copy to keep first, then the other copies, each with its region, size and save.
dup_group_text() { # groups-file number
  awk -F'\t' -v N="$2" '
    function human(b) {
      if (b == "-" || b == "") return "size not known"
      if (b + 0 >= 1073741824) return sprintf("%.1f GB", b / 1073741824)
      if (b + 0 >= 1048576) return sprintf("%.1f MB", b / 1048576)
      if (b + 0 >= 1024) return sprintf("%.1f KB", b / 1024)
      return sprintf("%d bytes", b)
    }
    $1 == "M" && $2 == N {
      region = ($5 == "-") ? "no region" : $5
      what = ($7 == "1") ? "has a save, so it is never put away" : "no save"
      if ($8 == "1") { kept = 1; printf "Keep (suggested): %s\n    %s, %s, %s\n\n", $4, region, human($6), what; next }
      if (!other) { printf (kept ? "Other copies:\n" : "The app finds no difference between the best copies, so you choose which one stays.\n\nCopies:\n"); other = 1 }
      printf "  %s\n    %s, %s, %s\n", $4, region, human($6), what
    }
    END { if (kept) printf "\nThe copy to keep is only a suggestion."; printf "\nPut away hides the other copies in the menu at the next start.\n" }
  ' "$1"
}

# True when the group has a suggested copy.
dup_has_keep() { # groups-file number
  [ "$(awk -F'\t' -v N="$2" '$1 == "M" && $2 == N && $8 == "1" { n++ } END { print n + 0 }' "$1")" -gt 0 ]
}

# A tie: asks which copy stays, and writes the groups again with that copy as the one to keep. Fails on Back.
dup_choose_keep() { # groups-file number out-file
  local -a items=()
  local file choice
  while IFS= read -r file; do items+=("$((${#items[@]} + 1)). $file"); done < <(
    awk -F'\t' -v N="$2" '$1 == "M" && $2 == N { print $4 ($7 == "1" ? " (has a save)" : "") }' "$1")
  [ "${#items[@]}" -ge 2 ] || return 1
  choice=$(ui_menu "Which copy should stay? The others can be put away then. B goes back." "${items[@]}") || return 1
  choice=${choice%%.*}
  [ "$choice" -ge 1 ] 2>/dev/null && [ "$choice" -le "${#items[@]}" ] || return 1
  awk -F'\t' -v N="$2" -v C="$choice" 'BEGIN { OFS = "\t" }
    $1 == "M" && $2 == N && ++m == C { $8 = "1" }
    { print }' "$1" > "$3"
}

# One group: its copies (in a text box), then put away or back. The copies that may be put away go in a request list.
dup_group_screen() { # groups-file number
  local text="$FS/dev/shm/rk3326-studio-dup-text.$$" list="$FS/dev/shm/rk3326-studio-dup-put.$$" chosen="$FS/dev/shm/rk3326-studio-dup-chosen.$$"
  mkdir -p "$FS/dev/shm" 2>/dev/null
  dup_group_text "$1" "$2" > "$text"
  ui_textbox "Copies" "$text"
  rm -f -- "$text"
  if ! dup_has_keep "$1" "$2"; then
    dup_choose_keep "$1" "$2" "$chosen" || { rm -f -- "$chosen"; return 0; }
    dup_group_actions "$chosen" "$2" "$list"
    rm -f -- "$chosen"
    return 0
  fi
  dup_group_actions "$1" "$2" "$list"
}

# Offers to put away the copies without a save, other than the one to keep. Without a copy to keep, none is offered.
dup_group_actions() { # groups-file number list-file
  local list="$3" k choice
  dup_has_keep "$1" "$2" || return 0
  # "put" lines (put, root, folder, file).
  awk -F'\t' -v N="$2" 'BEGIN { OFS = "\t" }
    $1 == "D" && $2 == N { folder = $3 }
    $1 == "M" && $2 == N && $7 == "0" && $8 == "0" { print "put", $3, folder, $4 }' "$1" > "$list"
  k=$(awk 'END { print NR + 0 }' "$list")
  if [ "$k" -eq 0 ]; then
    rm -f -- "$list"
    ui_msg "Nothing can be put away here. Every other copy has a save, or there are no other copies."
    return 0
  fi
  choice=$(ui_menu "What next? Copies are only hidden, never deleted." "Put away the other copies ($k)" "Back") || { rm -f -- "$list"; return 0; }
  if [ "$choice" = "Put away the other copies ($k)" ]; then dup_put_away "$1" "$2" "$list"; fi
  rm -f -- "$list"
  return 0
}

# Asks, then writes the request for the copies in the list file (put, root, folder, file).
dup_put_away() { # groups-file number list-file
  local title keep n names
  title=$(awk -F'\t' -v N="$2" '$1 == "D" && $2 == N { print $4; exit }' "$1")
  keep=$(awk -F'\t' -v N="$2" '$1 == "M" && $2 == N && $8 == "1" { print $4; exit }' "$1")
  n=$(awk 'END { print NR + 0 }' "$3")
  names=$(awk -F'\t' 'NR <= 8 { printf "  %s\n", $4 }' "$3")
  if [ "$n" -gt 8 ]; then names="$names
  and $((n - 8)) more"; fi
  if ! ui_yesno "Put away $n copies of \"$title\"? They are hidden in the menu at the next start. Nothing is deleted.

The copy to keep stays: $keep

$names" no; then
    ui_msg "Nothing was changed."
    return 0
  fi
  if ! dup_request_add "$3"; then
    ui_msg "The change could not be asked for. Nothing was changed."
    return 0
  fi
  dup_ask_restart
}

# The console menu: each console with groups, and its count.
dup_pick_console() { # groups-file
  local -a items=() folders=()
  local kind n folder title count choice i
  declare -A cnt=() seen=()
  while IFS=$'\t' read -r kind n folder title count; do
    [ "$kind" = D ] || continue
    cnt[$folder]=$(( ${cnt[$folder]:-0} + 1 ))
    if [ -z "${seen[$folder]:-}" ]; then seen[$folder]=1; folders+=("$folder"); fi
  done < "$1"
  [ "${#folders[@]}" -gt 0 ] || { ui_msg "No copies of games were found in any console."; return 1; }
  for i in "${!folders[@]}"; do
    items+=("$((i + 1)). $(dup_label "${folders[$i]}") (${cnt[${folders[$i]}]} groups)")
  done
  choice=$(ui_menu "Choose a console. B goes back." "${items[@]}") || return 1
  i=${choice%%.*}
  [ "$i" -ge 1 ] 2>/dev/null && [ "$i" -le "${#folders[@]}" ] || return 1
  printf '%s' "${folders[$((i - 1))]}"
}

# Shows the groups (all, or one console) and opens each one. Stops when the list is left.
dup_groups_screen() { # folder ("" for all)
  local groups="$DUP_GROUPS" n note total
  mkdir -p "$FS/dev/shm" 2>/dev/null
  dup_run "$groups" || { ui_msg "The games could not be read. Nothing was changed."; return 0; }
  total=$(awk -F'\t' '$1 == "D" { n++ } END { print n + 0 }' "$groups")
  note=$(dup_note)
  if [ "$total" -eq 0 ]; then
    ui_msg "No copies of the same game were found.${note:+

Note: $note}"
    rm -f -- "$groups"
    return 0
  fi
  if [ -n "$note" ]; then ui_msg "Note: $note"; fi
  while true; do
    n=$(dup_pick_group "$groups" "$1")
    [ -n "$n" ] || break
    dup_group_screen "$groups" "$n"
  done
  rm -f -- "$groups"
  return 0
}

# Puts away and brings back. Lists the games this app has put away (from the start-up stage's record).
dup_put_list() {
  local -a items=() roots=() folders=() files=()
  local kind root folder file when choice i label n
  if [ -f "$DUP_PUT" ] && [ ! -L "$DUP_PUT" ]; then
    while IFS=$'\t' read -r kind root folder file when; do
      [ "$kind" = P ] || continue
      roots+=("$root"); folders+=("$folder"); files+=("$file")
    done < "$DUP_PUT"
  fi
  n=${#files[@]}
  if [ "$n" -eq 0 ]; then ui_msg "No game is put away."; return 0; fi
  for i in "${!files[@]}"; do
    label=$(dup_label "${folders[$i]}")
    items+=("$((i + 1)). ${files[$i]} ($label)")
  done
  choice=$(ui_menu "Put away. Choose one to bring it back at the next start. B goes back." "Bring back all ($n)" "${items[@]}") || return 0
  local lines="$FS/dev/shm/rk3326-studio-dup-back.$$"
  mkdir -p "$FS/dev/shm" 2>/dev/null
  if [ "$choice" = "Bring back all ($n)" ]; then
    for i in "${!files[@]}"; do printf 'back\t%s\t%s\t%s\n' "${roots[$i]}" "${folders[$i]}" "${files[$i]}"; done > "$lines"
    ui_yesno "Bring back all $n games? They show in the menu at the next start." no || { rm -f -- "$lines"; return 0; }
  else
    i=${choice%%.*}
    [ "$i" -ge 1 ] 2>/dev/null && [ "$i" -le "$n" ] || { rm -f -- "$lines"; return 0; }
    i=$((i - 1))
    printf 'back\t%s\t%s\t%s\n' "${roots[$i]}" "${folders[$i]}" "${files[$i]}" > "$lines"
    ui_yesno "Bring back ${files[$i]}? It shows in the menu at the next start." no || { rm -f -- "$lines"; return 0; }
  fi
  if dup_request_add "$lines"; then dup_ask_restart; else ui_msg "The change could not be asked for. Nothing was changed."; fi
  rm -f -- "$lines"
  return 0
}

# Asks for the region or the language, when neither the card's settings nor this screen has an answer yet.
# "No preference" is an answer: the app then can't choose by it, and asks which copy stays.
dup_pick() { # region|language
  local -a items=("No preference")
  local x choice title
  if [ "$1" = region ]; then
    for x in "${DUP_REGIONS[@]}"; do items+=("$x"); done
    title="Region first. The copy from this region is the one to keep. The computer's settings may have filled this in."
  else
    for x in "${DUP_LANGUAGES[@]}"; do items+=("$x"); done
    title="Language first. A copy whose name says this language is the one to keep. The computer's settings may have filled this in."
  fi
  choice=$(ui_menu "$title" "${items[@]}") || return 0
  if [ "$choice" = "No preference" ]; then dup_set_setting "$1" ""; else dup_set_setting "$1" "$choice"; fi
}

dup_region_menu() { dup_pick region; }
dup_language_menu() { dup_pick language; }

# Asks for whichever of region and language the app has no answer for yet.
dup_ask_missing() {
  dup_answer region > /dev/null || dup_pick region
  dup_answer language > /dev/null || dup_pick language
}

screen_find_duplicates() {
  local choice one region language n folder
  mkdir -p "$FS/dev/shm" 2>/dev/null
  # The index holds the console names and the games; it is made (or checked) before any list is shown.
  find_setup > /dev/null 2>&1
  dup_ask_missing
  while true; do
    region=$(dup_setting region "")
    language=$(dup_setting language "")
    one=$(dup_setting one_per_game 0)
    n=0
    [ -f "$DUP_PUT" ] && [ ! -L "$DUP_PUT" ] && n=$(awk -F'\t' '$1 == "P"' "$DUP_PUT" | awk 'END { print NR + 0 }')
    choice=$(ui_menu "Copies of the same game, found by name and tags as on the computer. Put away hides a copy in the menu at the next start. Nothing is deleted. B goes back." \
      "Find copies in all consoles" \
      "Find copies in one console" \
      "Region first: ${region:-no preference}" \
      "Language first: ${language:-no preference}" \
      "One per game in Find a game: $([ "$one" = 1 ] && echo on || echo off)" \
      "Put away games ($n)" \
      "Back") || return 0
    case "$choice" in
      "Find copies in all consoles") dup_groups_screen "" ;;
      "Find copies in one console")
        local groups="$DUP_GROUPS"
        dup_run "$groups" || { ui_msg "The games could not be read. Nothing was changed."; continue; }
        folder=$(dup_pick_console "$groups") && dup_groups_screen "$folder"
        rm -f -- "$groups"
        ;;
      "Region first:"*) dup_region_menu ;;
      "Language first:"*) dup_language_menu ;;
      "One per game"*) if [ "$one" = 1 ]; then dup_set_setting one_per_game 0; else dup_set_setting one_per_game 1; fi ;;
      "Put away games ("*) dup_put_list ;;
      *) return 0 ;;
    esac
  done
}

screen_entry "Find duplicates" screen_find_duplicates
