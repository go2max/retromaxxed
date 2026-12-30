# RK3326 Studio screen: Find a game
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# Type letters: the games whose names contain them are listed under each console, with counts. Or browse by first
# letter. Reads the games folders and their gamelist.xml files. Writes the index rk3326-studio/find-index.tsv, only
# when a console folder or a gamelist changed, and the last search in /dev/shm (cleared at each restart). Starting a
# game from here is not done: it shows where the game is.

FIND_HEAD=$'H\trk3326-studio-find\t4'
FIND_MAX=400
FIND_STATE="$FS/dev/shm/rk3326-studio-find-state"  # the last search: letters, browse letter, console; see find_state_save
FIND_LETTERS=""   # typed letters, lower case
FIND_BROWSE=""    # a first letter (or "#" for other names) when browsing; empty otherwise
FIND_FILTER=""    # "root/folder" of the one console shown; empty is All
FIND_PLAYED=""    # 1 while the games played lately are shown (their title, not the letters)

# Console labels from the menu's own list (es_systems.cfg): "folder<TAB>full name". The folder is the last part of the
# <path>, which is what the menu scans. A missing or unreadable file gives no labels; the folder name is shown instead.
find_labels() {
  local f="$FS/etc/emulationstation/es_systems.cfg"
  [ -f "$f" ] && [ ! -L "$f" ] && [ -r "$f" ] || return 0
  awk '
    function tag(s, op, cl,   i, j) {
      i = index(s, op); if (i == 0) return ""
      s = substr(s, i + length(op)); j = index(s, cl); if (j == 0) return ""
      return substr(s, 1, j - 1)
    }
    /<system>/ { p = ""; full = "" }
    /<path>/ { p = tag($0, "<path>", "</path>") }
    /<fullname>/ { full = tag($0, "<fullname>", "</fullname>") }
    /<\/system>/ {
      sub(/\/+$/, "", p); n = split(p, a, "/")
      gsub(/&amp;/, "\\&", full); gsub(/&quot;/, "\"", full)
      if (n > 0 && a[n] != "" && full != "") print a[n] "\t" full
      p = ""; full = ""
    }' "$f" 2>/dev/null
  return 0
}

find_label_of() { # folder labels-file
  local l=""
  [ -n "$2" ] && [ -f "$2" ] && l=$(LABEL_FOLDER="$1" awk -F'\t' '$1 == ENVIRON["LABEL_FOLDER"] { print $2; exit }' "$2" 2>/dev/null)
  [ -n "$l" ] || l="$1"
  printf '%s' "$l"
}

# The games folders: "home<TAB>folder", and "other<TAB>folder" when the second card is there (see other_games_root).
find_games_roots() {
  printf '%s\t%s\n' home "$FS$ROMS_ROOT"
  local other
  other=$(other_games_root) && printf '%s\t%s\n' other "$FS/$other"
  return 0
}

# The console folders of one games folder: plain sub-folders, not Tools, themes, BIOS or this app's folder.
find_console_dirs() { # folder
  local d n
  for d in "$1"/*/; do
    [ -d "$d" ] && [ ! -L "${d%/}" ] || continue
    n="${d%/}"; n="${n##*/}"
    case "$n" in tools|themes|bios|rk3326-studio) continue ;; esac
    printf '%s\n' "$n"
  done
  return 0
}

# One line per console and games folder: a checksum of the folder's file names, sizes and times (to the fraction of a
# second, so a change in the same second still counts), and a checksum of its gamelist. A changed line means the index
# is stale. A missing gamelist is "none"; a link is "link" and is not followed; a folder that cannot be listed is "?".
find_stamp() {
  local root base sys d gl ds gs st
  while IFS=$'\t' read -r root base; do
    while IFS= read -r sys; do
      d="$base/$sys"; gl="$d/gamelist.xml"
      ds=$(find "$d" -mindepth 1 -maxdepth 1 -printf '%f\t%s\t%T@\n' 2>/dev/null); st=$?
      if [ "$st" -ne 0 ]; then ds="?"; else ds=$(printf '%s' "$ds" | cksum); fi
      if [ -L "$gl" ]; then gs="link"
      elif [ -f "$gl" ]; then gs=$(cksum < "$gl" 2>/dev/null) || gs="?"
      else gs="none"; fi
      printf 'S\t%s\t%s\t%s\t%s\n' "$root" "$sys" "$ds" "$gs"
    done < <(find_console_dirs "$base")
  done < <(find_games_roots)
  return 0
}

# The rows of one console folder, from its names (gamelist names first, file 1) and its files ("name<TAB>bytes").
# Needs the duplicate tables (DUP_TABLES_AWK). Save files are found by their names, as the desktop does.
FIND_ROWS_AWK='
BEGIN { FS = "\t" }
FILENAME == ENVIRON["NAMES_FILE"] { if (NF >= 3) { p = substr($2, length(ENVIRON["SYS_NAME"]) + 2); if (!(p in N)) N[p] = $3 }; next }
{
  # The size is after the last tab, so a tab in the name stays in the name.
  odd = 0
  if (match($0, /\t[0-9]+$/)) { f = substr($0, 1, RSTART - 1); bytes = substr($0, RSTART + 1) }
  else { f = $0; bytes = "-"; odd = 1 }  # no size: the name was split by a line break
  if (index(f, "\t") > 0 || index(f, "\r") > 0) { odd = 1; bytes = "-" }
  if (f == "" || substr(f, 1, 1) == "." || f == "gamelist.xml") next
  n++
  NM[n] = f; SZ[n] = bytes; ODD[n] = odd
  if (f in N) nm = N[f]
  else { nm = f; if (match(f, /\.[^.]+$/) && RSTART > 1) nm = substr(f, 1, RSTART - 1) }
  if (nm == "") nm = f
  gsub(/[\t\r\n]/, " ", nm); gsub(/[\t\r\n]/, " ", f)
  DN[n] = nm; DF[n] = f
  if (isSaveName(tolower(NM[n]))) {
    # A save beside a game: its name starts with the game stem and "." or "_" (as the desktop checks).
    s = tolower(NM[n])
    for (k = 2; k <= length(s); k++) { c = substr(s, k, 1); if (c == "." || c == "_") SP[substr(s, 1, k - 1)] = 1 }
  }
}
END {
  # Files that a sheet or playlist hides, as the desktop does (listing.ts buildEdges and closure). A .cue, .gdi, .ccd
  # or .m3u hides the files it names; a .cue, .gdi or .ccd hides the .img, .sub and .bin with its name, and a .mdf the
  # .mds with its name. A hidden file names more files to hide, all the way down. Sheets are read here, as the desktop reads them.
  for (i = 1; i <= n; i++) {
    k = tolower(NM[i]); IDX[k] = i
    st = k; ext = ""
    if (match(k, /\.[^.]*$/) && RSTART > 1) { st = substr(k, 1, RSTART - 1); ext = substr(k, RSTART) }
    EXT[i] = ext; STEM[i] = st
    BYSTEM[st] = BYSTEM[st] " " i
  }
  for (i = 1; i <= n; i++) {
    if (ODD[i] || !(EXT[i] ~ /^\.(cue|gdi|ccd|m3u|mdf)$/) || SZ[i] + 0 > 1048576) continue
    if (EXT[i] ~ /^\.(cue|gdi|ccd)$/) {
      m = split(BYSTEM[STEM[i]], SIB, " ")
      for (q = 1; q <= m; q++) { j = SIB[q] + 0; if (j != i && (EXT[j] == ".img" || EXT[j] == ".sub" || EXT[j] == ".bin")) addEdge(i, j) }
    }
    if (EXT[i] == ".mdf") {
      m = split(BYSTEM[STEM[i]], SIB, " ")
      for (q = 1; q <= m; q++) { j = SIB[q] + 0; if (j != i && EXT[j] == ".mds") addEdge(i, j) }
    }
    path = ENVIRON["CONSOLE_DIR"] "/" NM[i]
    while ((getline line < path) > 0) {
      if (EXT[i] == ".m3u") {
        t = line; sub(/^[ \t]+/, "", t); sub(/[ \t\r]+$/, "", t)
        if (t != "" && substr(t, 1, 1) != "#") addRef(i, t)
      } else if (EXT[i] == ".cue") {
        if (match(line, /^[ \t]*[Ff][Ii][Ll][Ee][ \t]+/)) {
          t = substr(line, RSTART + RLENGTH)
          if (substr(t, 1, 1) == "\"") { t = substr(t, 2); p = index(t, "\""); if (p > 0) addRef(i, substr(t, 1, p - 1)) }
          else { split(t, W, /[ \t\r]/); if (W[1] != "") addRef(i, W[1]) }
        }
      } else if (EXT[i] == ".gdi") {
        rest = line
        if (match(rest, /^[ \t]*[0-9]+[ \t]+/)) {
          rest = substr(rest, RSTART + RLENGTH)
          f = 0; while (f < 4 && match(rest, /"[^"]*"|[^ \t\r]+/)) { rest = substr(rest, RSTART + RLENGTH); f++ }
          if (f == 4 && match(rest, /"[^"]*"|[^ \t\r]+/)) { t = substr(rest, RSTART, RLENGTH); gsub(/^"|"$/, "", t); addRef(i, t) }
        }
      }
    }
    close(path)
  }
  for (i = 1; i <= n; i++) if (EDGES[i] != "") {
    m = split(EDGES[i], L, " ")
    for (q = 1; q <= m; q++) mark(L[q] + 0)
  }
  for (i = 1; i <= n; i++) {
    lf = tolower(NM[i])
    # Only the game file types of the console count. Saves, save states and their pictures, and the hidden discs are not games.
    if (!gameBase(NM[i], tolower(ENVIRON["SYS_NAME"]))) continue
    if (isSaveName(lf) || HID[i]) continue
    save = 0
    if (ODD[i] == 0 && STEM[i] in SP) save = 1
    # The eighth column is the name as searched: accents, capitals and punctuation removed (fold, from the duplicate tables).
    key = fold(DN[i])
    if (ODD[i]) printf "G\t%s\t%s\t%s\t%s\t-\t-\t%s\n", ENVIRON["ROOT_NAME"], ENVIRON["SYS_NAME"], DF[i], DN[i], key
    else printf "G\t%s\t%s\t%s\t%s\t%s\t%d\t%s\n", ENVIRON["ROOT_NAME"], ENVIRON["SYS_NAME"], DF[i], DN[i], SZ[i], save, key
  }
}
function addEdge(from, to) { EDGES[from] = EDGES[from] " " to }
# A file named by a sheet or playlist, as written: forward slashes, and only a name in the same folder counts.
function addRef(from, ref,   r, t) {
  r = ref; gsub(/\\/, "/", r); sub(/^[ \t]+/, "", r); sub(/[ \t\r]+$/, "", r)
  while (substr(r, 1, 2) == "./") r = substr(r, 3)
  if (r == "" || substr(r, 1, 1) == "/" || r ~ /^[A-Za-z]:/ || index(r, "/") > 0 || r == "..") return
  t = tolower(r)
  if (t in IDX && IDX[t] != from) addEdge(from, IDX[t])
}
function mark(t,   m, q, L) {
  if (HID[t]) return
  HID[t] = 1
  if (EDGES[t] != "") { m = split(EDGES[t], L, " "); for (q = 1; q <= m; q++) mark(L[q] + 0) }
}
'

# Writes the whole index to stdout. Rows: H header, S stamps, C console labels, N notes, G games (root, folder, file,
# name, bytes, save). A game is a plain file at the top of its console folder; its name is the gamelist's, else the file
# name without its last extension. Bytes is the file's size, and save is 1 when a save file sits beside it (the same
# rule as the desktop). A name with a tab in it gets "-" for both, so it is never used for duplicates. A folder or list
# that cannot be read gets an N note, never a silent empty list.
find_build() { # labels-file
  local root base sys d err files names raw gl gc ge ok=1 note f rec sz skip
  err="$FS/dev/shm/rk3326-studio-find-err.$$"
  raw="$FS/dev/shm/rk3326-studio-find-raw.$$"
  files="$FS/dev/shm/rk3326-studio-find-files.$$"
  names="$FS/dev/shm/rk3326-studio-find-names.$$"
  printf '%s\n' "$FIND_HEAD"
  find_stamp
  while IFS=$'\t' read -r root base; do
    while IFS= read -r sys; do
      d="$base/$sys"; gl="$d/gamelist.xml"; ok=1
      printf 'C\t%s\t%s\t%s\n' "$root" "$sys" "$(find_label_of "$sys" "$1")"
      if ! find "$d" -mindepth 1 -maxdepth 1 -type f -printf '%s %f\0' > "$raw" 2> "$err"; then
        ok=0
        printf 'N\t%s\t%s\t%s\n' "$root" "$sys" "Its folder could not be read in full, so its games are not listed."
      else
        # Names are read one by one, NUL-ended, so a name with a line break is seen whole and left out, not split.
        # The list is opened once for the whole loop: opening it per game takes seconds on a handheld.
        skip=0
        # Each record is "size name": the size is before the first space, so a name with spaces stays whole.
        while IFS= read -r -d '' rec; do
          sz=${rec%% *}; f=${rec#* }
          case "$f" in *$'\n'*|*$'\r'*) skip=$((skip + 1)); continue ;; esac
          printf '%s\t%s\n' "$f" "$sz"
        done < "$raw" > "$files"
        [ "$skip" -eq 0 ] || printf 'N\t%s\t%s\t%s\n' "$root" "$sys" "$skip game file name(s) have a line break in the name. They are not listed."
      fi
      : > "$names"
      note=""
      if [ -L "$gl" ]; then note="Its gamelist.xml is a link, which is not followed. Names are from the file names."
      elif [ -e "$gl" ]; then
        if [ ! -f "$gl" ] || [ ! -r "$gl" ]; then note="Its gamelist.xml could not be read. Names are from the file names."
        else
          titles_of_list "" "$sys" "$gl" > "$names"
          gc=$(grep -c '<game[ >]' "$gl" 2>/dev/null); gc=${gc:-0}
          ge=$(grep -c '</game>' "$gl" 2>/dev/null); ge=${ge:-0}
          if [ "$gc" -eq 0 ] && [ -s "$gl" ]; then note="Its gamelist.xml has no games in it. Names are from the file names."
          elif [ "$gc" != "$ge" ]; then note="Its gamelist.xml looks cut off. Some names are from the file names."
          fi
        fi
      fi
      [ -z "$note" ] || printf 'N\t%s\t%s\t%s\n' "$root" "$sys" "$note"
      if [ "$ok" = 1 ]; then
        NAMES_FILE="$names" ROOT_NAME="$root" SYS_NAME="$sys" CONSOLE_DIR="$d" awk -F'\t' "$DUP_TABLES_AWK"$'\n'"$FIND_ROWS_AWK" "$names" "$files"
      fi
    done < <(find_console_dirs "$base")
  done < <(find_games_roots)
  rm -f -- "$err" "$files" "$names" "$raw"
  return 0
}

# Makes the index on the home card when a console folder or list changed (or the index is missing or broken).
# Returns 1 when it could not be made or saved; nothing is left behind in that case.
find_setup() {
  local idx="$CARD/find-index.tsv" tmp="$CARD/find-index.tmp" labels new status=0
  mkdir -p -- "$CARD" "$FS/dev/shm" 2>/dev/null
  new="$FS/dev/shm/rk3326-studio-find-stamp.$$"
  labels="$FS/dev/shm/rk3326-studio-find-labels.$$"
  find_stamp > "$new"
  if [ -f "$idx" ] && [ ! -L "$idx" ] && [ "$(head -n 1 -- "$idx" 2>/dev/null)" = "$FIND_HEAD" ] &&
     cmp -s <(grep '^S' -- "$idx" 2>/dev/null) "$new"; then
    rm -f -- "$new"
    return 0
  fi
  find_labels > "$labels"
  if find_build "$labels" > "$tmp" && mv -f -- "$tmp" "$idx"; then status=0; else status=1; rm -f -- "$tmp"; fi
  rm -f -- "$new" "$labels"
  return $status
}

# "One per game": the copies that are not kept, from the duplicate groups (the same rules as the Find duplicates
# screen). Written to a file in the work folder, which the lists read first. Empty when the switch is off.
find_extras_file() {
  local ex="$FS/dev/shm/rk3326-studio-find-extras"
  mkdir -p "$FS/dev/shm" 2>/dev/null
  : > "$ex"
  if [ "$(dup_setting one_per_game 0)" = 1 ] && [ -f "$CARD/find-index.tsv" ]; then
    awk -F'\t' -v PREF="$(dup_setting region '')" -v LPREF="$(dup_setting language '')" "$DUP_TABLES_AWK"$'\n'"$DUP_GROUPS_AWK" "$CARD/find-index.tsv" 2>/dev/null |
      awk -F'\t' '$1 == "X"' > "$ex"
  fi
  printf '%s' "$ex"
}

# The games whose names match, from the index, sorted by console and name. Rows: root, folder, label, name, file.
# MODE "contains" matches the typed letters anywhere in the name. MODE "first" matches the first letter ("#" for other
# names, which start with a digit, a symbol or a non-English letter).
find_matches() { # text mode
  local idx="$CARD/find-index.tsv" ex
  [ -f "$idx" ] || return 0
  ex=$(find_extras_file)
  LC_ALL=C awk -F'\t' -v Q="$1" -v MODE="$2" -v EXF="$ex" '
    BEGIN { Q = tolower(Q) }
    FILENAME == EXF { if ($1 == "X") skip[$2 "\t" $3 "\t" $4] = 1; next }
    $1 == "C" { lab[$2 "\t" $3] = $4; next }
    $1 == "G" {
      if ((tolower($2) "\t" tolower($3) "\t" $4) in skip) next
      n = $8
      if (MODE == "first") {
        if (Q == "#") { if (substr(n, 1, 1) ~ /[a-z]/) next }
        else if (substr(n, 1, 1) != Q) next
      } else if (Q != "" && index(n, Q) == 0) next
      l = lab[$2 "\t" $3]; if (l == "") l = $3
      print $2 "\t" $3 "\t" l "\t" $5 "\t" $4
    }' "$ex" "$idx" | LC_ALL=C sort -t $'\t' -k1,1 -k2,2 -k4,4f
}

# Counts for the letter menu: the total, then how many names would match each letter added to the typed ones.
find_letter_counts() {
  local idx="$CARD/find-index.tsv" ex
  [ -f "$idx" ] || { printf '0'; for _ in $(seq 26); do printf ' 0'; done; printf '\n'; return 0; }
  ex=$(find_extras_file)
  LC_ALL=C awk -F'\t' -v Q="$FIND_LETTERS" -v EXF="$ex" '
    BEGIN { Q = tolower(Q); A = "abcdefghijklmnopqrstuvwxyz"; T = 0; for (i = 1; i <= 26; i++) C[i] = 0 }
    FILENAME == EXF { if ($1 == "X") skip[$2 "\t" $3 "\t" $4] = 1; next }
    $1 != "G" { next }
    (tolower($2) "\t" tolower($3) "\t" $4) in skip { next }
    {
      n = $8
      if (Q != "" && index(n, Q) == 0) next
      T++
      for (i = 1; i <= 26; i++) if (index(n, Q substr(A, i, 1)) > 0) C[i]++
    }
    END { printf "%d", T; for (i = 1; i <= 26; i++) printf " %d", C[i]; printf "\n" }' "$ex" "$idx"
}

# Counts for Browse by letter: other names first, then A to Z.
find_first_counts() {
  local idx="$CARD/find-index.tsv" ex
  [ -f "$idx" ] || { printf '0'; for _ in $(seq 26); do printf ' 0'; done; printf '\n'; return 0; }
  ex=$(find_extras_file)
  LC_ALL=C awk -F'\t' -v EXF="$ex" '
    BEGIN { A = "abcdefghijklmnopqrstuvwxyz"; for (i = 1; i <= 26; i++) C[i] = 0; O = 0 }
    FILENAME == EXF { if ($1 == "X") skip[$2 "\t" $3 "\t" $4] = 1; next }
    $1 != "G" { next }
    (tolower($2) "\t" tolower($3) "\t" $4) in skip { next }
    { c = substr($8, 1, 1); p = index(A, c); if (c != "" && p > 0) C[p]++; else O++ }
    END { printf "%d", O; for (i = 1; i <= 26; i++) printf " %d", C[i]; printf "\n" }' "$ex" "$idx"
}

# The result menu's lines, from the sorted matches (stdin). Consoles get unique labels; a console with another
# console's label gets its folder name added. Output lines:
#   G key text count       every console with matches (for the console menu), in label order
#   H key text             a heading, for each console shown (all, or FILT)
#   R key n pos count label name   a game, numbered n across the screen, up to FIND_MAX
#   M count                how many matches were left out (over FIND_MAX)
find_model() { # filter
  LC_ALL=C awk -F'\t' -v FILT="$1" -v MAX="$FIND_MAX" '
    function fit(s, max,   cut, c) {
      if (length(s) <= max) return s
      cut = max
      while (cut > 0) { c = substr(s, cut + 1, 1); if (c >= "\200" && c < "\300") cut--; else break }
      return substr(s, 1, cut) ".."
    }
    {
      key = $1 "/" $2
      if (!(key in cnt)) { ng++; K[ng] = key; L[key] = $3; ROOT[key] = $1; SYS[key] = $2; cnt[key] = 0 }
      cnt[key]++; NM[key, cnt[key]] = $4
    }
    END {
      for (i = 1; i <= ng; i++) {
        k = K[i]; d = fit(L[k], 30)
        if (ROOT[k] == "other") d = d " (second card)"
        D[k] = d; seen[d]++
      }
      for (i = 1; i <= ng; i++) { k = K[i]; if (seen[D[k]] > 1) D[k] = D[k] " (" SYS[k] ")" }
      for (i = 1; i <= ng; i++) O[i] = K[i]
      for (i = 2; i <= ng; i++) { v = O[i]; j = i - 1; while (j >= 1 && D[O[j]] > D[v]) { O[j + 1] = O[j]; j-- }; O[j + 1] = v }
      for (i = 1; i <= ng; i++) { k = O[i]; printf "G\t%s\t%s (%d)\t%d\n", k, D[k], cnt[k], cnt[k] }
      shown = 0; left = 0
      for (i = 1; i <= ng; i++) {
        k = O[i]; if (FILT != "" && k != FILT) continue
        printf "H\t%s\t%s (%d)\n", k, D[k], cnt[k]
        for (j = 1; j <= cnt[k]; j++) {
          if (shown >= MAX) { left++; continue }
          shown++
          printf "R\t%s\t%d\t%d\t%d\t%s\t%s\n", k, shown, j, cnt[k], D[k], fit(NM[k, j], 32)
        }
      }
      if (left > 0) printf "M\t%d\n", left
    }'
}

# Shows the games for the current search: the typed letters (contains) or the browsed first letter.
find_load() { # out-file
  if [ -n "$FIND_BROWSE" ]; then find_matches "$FIND_BROWSE" first > "$1"
  else find_matches "$FIND_LETTERS" contains > "$1"; fi
}

# The console menu: All, then each console that has a match, with its count. All brings every console back.
find_pick_console() { # model-file
  local -a items=() keys=()
  local kind key text cnt total=0 choice i
  while IFS=$'\t' read -r kind key text cnt; do
    [ "$kind" = G ] || continue
    total=$((total + cnt)); keys+=("$key"); items+=("$text")
  done < "$1"
  [ "${#items[@]}" -gt 0 ] || return 0
  # The likely entry is the filter already on: the console shown now, or every console. Both come from the current state.
  local now="All consoles ($total)" i
  for i in "${!keys[@]}"; do [ "${keys[$i]}" = "$FIND_FILTER" ] && [ -n "$FIND_FILTER" ] && now="${items[$i]}"; done
  if [ -n "$FIND_FILTER" ]; then
    choice=$(MENU_DEFAULT="$now" MENU_REASON="This is the console you are looking at now." ui_menu "Show only one console. All consoles shows every console. B goes back." "All consoles ($total)" "${items[@]}") || return 0
  else
    choice=$(MENU_DEFAULT="$now" MENU_REASON="Every console is shown now, as you left it." ui_menu "Show only one console. All consoles shows every console. B goes back." "All consoles ($total)" "${items[@]}") || return 0
  fi
  case "$choice" in
    "All consoles ("*) FIND_FILTER=""; return 0 ;;
  esac
  for i in "${!items[@]}"; do
    if [ "${items[$i]}" = "$choice" ]; then FIND_FILTER="${keys[$i]}"; return 0; fi
  done
  return 0
}

# What one game is, and where it is in the menu's list. Starting it from here is not done.
find_game_info() { # label pos count name
  local msg
  msg=$(printf '%s\n\n%s: place %s of %s when the list is sorted by name.\nThis is most likely; the menu may sort in another way.\n\nStarting a game from here is not done. Find it in the console'"'"'s list in the menu.' "$4" "$1" "$2" "$3")
  ui_msg "$msg"
}

# The results menu, for the current search. The console and the letters are kept until the screen closes.
# Items: a heading (a console; choosing it shows only that console), its notes, and its games, numbered across the
# screen so each item text is unique. "Choose a console" opens the console menu.
find_results() { # match-file
  local model kind key a b c d e choice k where where2
  local -a items=() note_lines=()
  local -A head_key=() res_label=() res_pos=() res_cnt=() res_name=()
  mapfile -t note_lines < <(awk -F'\t' '$1 == "N" { print $2 "/" $3 "\t" $4 }' "$CARD/find-index.tsv" 2>/dev/null)
  model="$FS/dev/shm/rk3326-studio-find-model.$$"
  while true; do
    find_model "$FIND_FILTER" < "$1" > "$model"
    items=(); head_key=(); where="All consoles"
    while IFS=$'\t' read -r kind key a b c d e; do
      case "$kind" in
        G) [ "$key" = "$FIND_FILTER" ] && where="${a% (*}" ;;
        H)
          items+=("$a"); head_key["$a"]="$key"
          for k in "${note_lines[@]}"; do
            [ "${k%%$'\t'*}" = "$key" ] && items+=("Note: ${k#*$'\t'}")
          done
          ;;
        R)
          # fields: a = number across the screen, b = place in the console, c = console count, d = label, e = name
          items+=("  $a. $e"); res_label[$a]="$d"; res_pos[$a]="$b"; res_cnt[$a]="$c"; res_name[$a]="$e"
          ;;
        M) items+=("More: $key matches are not shown. Type more letters to narrow the list.") ;;
      esac
    done < "$model"
    if [ -n "$FIND_PLAYED" ]; then where2="played lately"
    elif [ -n "$FIND_BROWSE" ]; then where2="starts with ${FIND_BROWSE^^}"
    else where2="letters ${FIND_LETTERS^^}"; fi
    choice=$(ui_menu "Games with $where2. Showing: $where. Press a console name to show only it." \
      "Choose a console (now: $where)" "Change letters" "${items[@]}") || { rm -f -- "$model"; return 0; }
    case "$choice" in
      "Choose a console"*) find_pick_console "$model" ;;
      "Change letters") rm -f -- "$model"; return 0 ;;
      "  "[0-9]*)
        k=${choice#  }; k=${k%%.*}
        find_game_info "${res_label[$k]}" "${res_pos[$k]}" "${res_cnt[$k]}" "${res_name[$k]}"
        ;;
      Note:*) ui_msg "${choice#Note: }" ;;
      More:*) ui_msg "$choice" ;;
      *)
        if [ -n "${head_key[$choice]+x}" ]; then FIND_FILTER="${head_key[$choice]}"; fi
        ;;
    esac
  done
}

# Results for the current search, or a message when there are none.
find_show() {
  local match="$FS/dev/shm/rk3326-studio-find-match.$$" n
  mkdir -p "$FS/dev/shm" 2>/dev/null
  find_load "$match"
  n=$(awk 'END { print NR + 0 }' "$match")
  if [ "$n" = 0 ]; then
    if [ -n "$FIND_BROWSE" ]; then
      ui_msg "No game starts with ${FIND_BROWSE^^}. Pick another letter."
    elif [ -n "$FIND_LETTERS" ]; then
      if ui_yesno "No game has the letters ${FIND_LETTERS^^}. Remove the last letter to widen the search?" no; then
        FIND_LETTERS=${FIND_LETTERS%?}; FIND_FILTER=""
      fi
    fi
  else
    find_results "$match"
  fi
  rm -f -- "$match"
  return 0
}

FIND_ALPHABET="ABCDEFGHIJKLMNOPQRSTUVWXYZ"

# The games played most recently, newest first, up to ten, as match rows (root, folder, label, name, file). Only games
# on the card's index are listed. A play is the path under the games folder ("snes/Mario.sfc") and the root (the other
# games card; none means the home card). The index names its roots "home" and "other". Reads the last 400 play lines.
find_played_matches() {
  local plays="$CARD/plays.jsonl" idx="$CARD/find-index.tsv" recent="$FS/dev/shm/rk3326-studio-find-recent.$$"
  [ -f "$plays" ] && [ ! -L "$plays" ] && [ -f "$idx" ] && [ ! -L "$idx" ] || return 0
  mkdir -p "$FS/dev/shm" 2>/dev/null
  tail -n 400 -- "$plays" 2>/dev/null | awk '
    {
      if (match($0, /"game":"[^"]*"/) == 0) next
      g = substr($0, RSTART + 8, RLENGTH - 9)
      if (match($0, /"t":[0-9]+/) == 0) next
      t = substr($0, RSTART + 4, RLENGTH - 4) + 0
      # No root on the play: the home card. A root (the other games card) is the index root "other".
      r = "home"
      if (match($0, /"root":"[a-z0-9]+"/)) r = "other"
      key = r "\t" g
      if (!(key in last) || t > last[key]) last[key] = t
    }
    END { for (k in last) print last[k] "\t" k }' | LC_ALL=C sort -t $'\t' -k1,1nr | head -n 10 > "$recent"
  if [ -s "$recent" ]; then
    LC_ALL=C awk -F'\t' -v RECENT="$recent" '
      FILENAME == RECENT { order[++n] = $2 "\t" $3; next }
      $1 == "C" { lab[$2 "\t" $3] = $4; next }
      $1 == "G" { key = $2 "\t" $3 "/" $4; if (!(key in name)) { name[key] = $5; root[key] = $2; folder[key] = $3; file[key] = $4 } }
      END {
        for (i = 1; i <= n; i++) {
          if (!(order[i] in name)) continue
          k = order[i]
          l = lab[root[k] "\t" folder[k]]; if (l == "") l = folder[k]
          printf "%s\t%s\t%s\t%s\t%s\n", root[k], folder[k], l, name[k], file[k]
        }
      }' "$recent" "$idx"
  fi
  rm -f -- "$recent"
  return 0
}

# How many games were played lately and are on the card (for the menu's label).
find_played_count() {
  find_played_matches | awk 'END { print NR + 0 }'
}

# The games in one flat list: "Name (console)", numbered, and the first one marked as the newest when asked. Rows come in
# as match rows (root, folder, label, name, file). Choosing one shows where it is; starting it is not done here.
find_flat_list() { # title match-file newest-marked(1|0)
  local title="$1" file="$2" mark="$3" n=0 root folder label name rel pre choice i
  local -a items=() labels=() names=()
  while IFS=$'\t' read -r root folder label name rel; do
    n=$((n + 1)); pre="$n. "
    if [ "$n" = 1 ] && [ "$mark" = 1 ]; then pre="Newest: "; fi
    items+=("$pre$name ($label)"); labels+=("$label"); names+=("$name")
  done < "$file"
  while true; do
    choice=$(ui_menu "$title" "${items[@]}") || return 0
    for i in "${!items[@]}"; do
      if [ "${items[$i]}" = "$choice" ]; then
        ui_msg "${names[$i]}
${labels[$i]}

Starting a game from here is not done. Find it in the console's menu."
        break
      fi
    done
  done
}

# Results for the games played lately: one flat list, newest first, the newest marked. A short message when none.
find_played_show() {
  local match="$FS/dev/shm/rk3326-studio-find-match.$$"
  mkdir -p "$FS/dev/shm" 2>/dev/null
  find_played_matches > "$match"
  if [ -s "$match" ]; then find_flat_list "Played lately, newest first. B goes back." "$match" 1
  else ui_msg "No game has been played yet. A game shows here after 20 seconds of play."; fi
  rm -f -- "$match"
  return 0
}

# The favourites: each gamelist.xml's <game> with <favorite>true</favorite>, read where the list is (not followed if a
# link). Rows root, folder, path; the path is the file name in the console folder (a "./" is dropped).
find_favorite_paths() {
  local root base sys gl
  while IFS=$'\t' read -r root base; do
    while IFS= read -r sys; do
      gl="$base/$sys/gamelist.xml"
      [ -f "$gl" ] && [ ! -L "$gl" ] && [ -r "$gl" ] || continue
      awk -v R="$root" -v S="$sys" '
        /<game[ >]/ { inside = 1; p = ""; fav = 0 }
        inside && /<path>/ { p = $0; sub(/.*<path>/, "", p); sub(/<\/path>.*/, "", p) }
        inside && /<favorite>true<\/favorite>/ { fav = 1 }
        /<\/game>/ { if (inside && fav && p != "") { sub(/^\.\//, "", p); printf "%s\t%s\t%s\n", R, S, p }; inside = 0 }' "$gl" 2>/dev/null
    done < <(find_console_dirs "$base")
  done < <(find_games_roots)
}

# The favourites that are on the card's index, in index order, as match rows.
find_favorites_matches() {
  local idx="$CARD/find-index.tsv" favs="$FS/dev/shm/rk3326-studio-find-favs.$$"
  [ -f "$idx" ] && [ ! -L "$idx" ] || return 0
  mkdir -p "$FS/dev/shm" 2>/dev/null
  find_favorite_paths > "$favs"
  if [ -s "$favs" ]; then
    LC_ALL=C awk -F'\t' -v FAVS="$favs" '
      FILENAME == FAVS { fav[$1 "\t" $2 "/" $3] = 1; next }
      $1 == "C" { lab[$2 "\t" $3] = $4; next }
      $1 == "G" {
        k = $2 "\t" $3 "/" $4
        if (k in fav && !(k in done)) {
          done[k] = 1
          l = lab[$2 "\t" $3]; if (l == "") l = $3
          printf "%s\t%s\t%s\t%s\t%s\n", $2, $3, l, $5, $4
        }
      }' "$favs" "$idx"
  fi
  rm -f -- "$favs"
  return 0
}

# How many favourites are on the card (for the start menu's label).
find_favorites_count() {
  find_favorites_matches | awk 'END { print NR + 0 }'
}

# The favourites, as a flat list.
find_favorites_show() {
  local match="$FS/dev/shm/rk3326-studio-find-match.$$"
  mkdir -p "$FS/dev/shm" 2>/dev/null
  find_favorites_matches > "$match"
  if [ -s "$match" ]; then find_flat_list "Favourites. B goes back." "$match" 0
  else ui_msg "No favourites yet. Favourites are set in the games list of the handheld's menu."; fi
  rm -f -- "$match"
  return 0
}

# The last search survives leaving the app and opening it again, until the handheld restarts (/dev/shm is cleared
# then). Three lines: letters, browse letter, console key. A link or a damaged file is ignored: the screen starts empty.
# The console key is kept only if the index still has that console.
find_state_save() {
  local tmp="$FS/dev/shm/rk3326-studio-find-state.$$"
  mkdir -p -- "$FS/dev/shm" 2>/dev/null || return 0
  [ -L "$FIND_STATE" ] && return 0
  if printf '%s\n%s\n%s\n' "$FIND_LETTERS" "$FIND_BROWSE" "$FIND_FILTER" > "$tmp" 2>/dev/null &&
     mv -f -- "$tmp" "$FIND_STATE" 2>/dev/null; then :; else rm -f -- "$tmp"; fi
  return 0
}

find_state_load() {
  local l="" b="" k=""
  FIND_LETTERS=""; FIND_BROWSE=""; FIND_FILTER=""
  [ -f "$FIND_STATE" ] && [ ! -L "$FIND_STATE" ] || return 0
  { IFS= read -r l; IFS= read -r b; IFS= read -r k; } < "$FIND_STATE" 2>/dev/null || true
  case "$l" in *[!a-z]*) return 0 ;; esac
  [ "${#l}" -le 12 ] || return 0
  case "$b" in ""|"#"|[a-z]) ;; *) return 0 ;; esac
  FIND_LETTERS="$l"; FIND_BROWSE="$b"
  if [ -n "$k" ] && [ -f "$CARD/find-index.tsv" ] && [ ! -L "$CARD/find-index.tsv" ]; then
    FIND_FILTER_KEY="$k" awk -F'\t' '$1 == "G" && $2 "/" $3 == ENVIRON["FIND_FILTER_KEY"] { found = 1; exit } END { exit !found }' \
      "$CARD/find-index.tsv" 2>/dev/null && FIND_FILTER="$k"
  fi
  return 0
}

find_browse() {
  local counts choice i items=() c
  counts=$(find_first_counts)
  read -r -a c <<< "$counts"
  for i in $(seq 26); do
    items+=("${FIND_ALPHABET:i-1:1} (${c[$i]})")
  done
  items+=("Other (numbers, symbols) (${c[0]})")
  choice=$(ui_menu "Browse: pick a first letter. B goes back." "${items[@]}") || return 0
  case "$choice" in
    Other*) FIND_BROWSE="#" ;;
    *) FIND_BROWSE=$(printf '%s' "${choice%% *}" | tr 'A-Z' 'a-z') ;;
  esac
  FIND_LETTERS=""; FIND_FILTER=""
  find_show
  FIND_BROWSE=""
  return 0
}

# The typed-letters screen (the search by letters, as before). Returns when the person leaves it.
find_type_menu() {
  local counts total i choice text
  local -a c items
  while true; do
    counts=$(find_letter_counts)
    read -r -a c <<< "$counts"
    total=${c[0]}
    items=("Show results ($total)")
    [ -n "$FIND_LETTERS" ] && items+=("Delete last letter")
    items+=("Browse by letter")
    for i in $(seq 26); do
      items+=("${FIND_ALPHABET:i-1:1} (${c[$i]})")
    done
    if [ -n "$FIND_LETTERS" ]; then
      text="Typed: ${FIND_LETTERS^^}. $total games have these letters. Press a letter to add it, or Show results."
    else
      text="Press a letter to add it. Two or three letters are usually enough. Show results is the first item."
    fi
    choice=$(ui_menu "$text" "${items[@]}") || return 0
    case "$choice" in
      "Show results ("*) find_show ;;
      "Delete last letter") FIND_LETTERS=${FIND_LETTERS%?}; FIND_FILTER="" ;;
      "Browse by letter") find_browse ;;
      [A-Z]" ("*)
        if [ "${#FIND_LETTERS}" -ge 12 ]; then
          ui_msg "That is enough letters. Show results, or delete a letter."
        else
          FIND_LETTERS="$FIND_LETTERS$(printf '%s' "${choice%% *}" | tr 'A-Z' 'a-z')"; FIND_FILTER=""
        fi
        ;;
    esac
  done
}

# The first screen. Played lately and the starting letters that really exist on this card, with their counts, are first;
# "Type letters to search" is the last item. A search already typed goes straight to the typing screen.
find_start_menu() {
  local counts i played favs choice
  local -a c items=()
  counts=$(find_first_counts)
  read -r -a c <<< "$counts"
  played=$(find_played_count)
  [ "$played" -gt 0 ] && items+=("Played lately ($played)")
  favs=$(find_favorites_count)
  [ "$favs" -gt 0 ] && items+=("Favourites ($favs)")
  for i in $(seq 26); do
    [ "${c[$i]:-0}" -gt 0 ] && items+=("${FIND_ALPHABET:i-1:1} (${c[$i]})")
  done
  [ "${c[0]:-0}" -gt 0 ] && items+=("Other (numbers, symbols) (${c[0]})")
  items+=("Type letters to search")
  choice=$(ui_menu "Pick a first letter, or Played lately. B goes back." "${items[@]}") || return 1
  case "$choice" in
    "Played lately ("*) find_played_show ;;
    "Favourites ("*) find_favorites_show ;;
    "Type letters to search") find_type_menu; return 1 ;;
    "Other (numbers"*) FIND_BROWSE="#"; FIND_LETTERS=""; FIND_FILTER=""; find_show; FIND_BROWSE="" ;;
    [A-Z]" ("*) FIND_BROWSE=$(printf '%s' "${choice%% *}" | tr 'A-Z' 'a-z'); FIND_LETTERS=""; FIND_FILTER=""; find_show; FIND_BROWSE="" ;;
  esac
  return 0
}

# The letters menu's entry: a typed search goes to its own screen; otherwise the start menu, until B.
find_letters_menu() {
  if [ -n "$FIND_LETTERS" ]; then find_type_menu; return 0; fi
  while find_start_menu; do :; done
  return 0
}

screen_find_game() {
  if ! find_setup; then
    ui_msg "The game list could not be made or saved on the card. Nothing was changed."
    return 0
  fi
  if [ "$(grep -c '^G' -- "$CARD/find-index.tsv" 2>/dev/null)" = 0 ]; then
    ui_msg "No games were found in the games folders. Check that the console folders are on the card."
    return 0
  fi
  find_state_load
  find_letters_menu
  find_state_save
  return 0
}

screen_entry "Find a game" screen_find_game
