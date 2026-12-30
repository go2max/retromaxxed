# Shared functions for the duplicate rules on the handheld. The same rules as src/core/duplicates.ts and
# src/core/saves.ts; the tables (regions, consoles, save types, letters) are written in front of this file at build
# time from data/duplicate-rules.json, src/core/consoles.ts and data/save-types.json. Tests run both on one table.
# POSIX awk only (mawk and busybox awk): no gensub, no {n} intervals, no \d or \s.

# Replaces every key of M in s with its value (literal text, not regular expressions).
function mapall(s, M,   k, i) {
  for (k in M) {
    while ((i = index(s, k)) > 0) s = substr(s, 1, i - 1) M[k] substr(s, i + length(k))
  }
  return s
}

function trim(s) { gsub(/^[ \t\r\n]+/, "", s); gsub(/[ \t\r\n]+$/, "", s); return s }
function squash(s) { gsub(/[ \t\r\n]+/, " ", s); return s }

# Lower case, as toLowerCase() for the letters in the table. Plain ASCII needs no table.
function lowerk(s) {
  s = tolower(s)
  if (s ~ /[^\001-\177]/) s = mapall(s, LOWER)
  return s
}

# normaliseText() in src/core/search.ts: accents removed, lower case, punctuation as spaces, spaces squashed.
function fold(s) {
  s = tolower(s)
  if (s ~ /[^\001-\177]/) s = mapall(s, FOLD)
  gsub(/[]!"#$%&'()*+,.\/:;<=>?@[\\^_`{|}~-]/, " ", s)
  return trim(squash(s))
}

# compareNatural() in src/core/search.ts, for the names here: digit runs as numbers, the rest by character.
function natcmp(x, y,   dx, dy, cx, cy) {
  x = lowerk(x); y = lowerk(y)
  while (1) {
    if (x == "") return (y == "") ? 0 : -1
    if (y == "") return 1
    if (substr(x, 1, 1) ~ /[0-9]/ && substr(y, 1, 1) ~ /[0-9]/) {
      match(x, /^[0-9]+/); dx = substr(x, 1, RLENGTH) + 0; x = substr(x, RLENGTH + 1)
      match(y, /^[0-9]+/); dy = substr(y, 1, RLENGTH) + 0; y = substr(y, RLENGTH + 1)
      if (dx != dy) return (dx < dy) ? -1 : 1
      continue
    }
    cx = substr(x, 1, 1); cy = substr(y, 1, 1)
    if (cx != cy) return (cx < cy) ? -1 : 1
    x = substr(x, 2); y = substr(y, 2)
  }
}

# isRegionCode() in duplicates.ts: one to three distinct letters, each one of the ignorable region codes.
function isRegionCode(text,   letters, i, c, seen) {
  letters = toupper(text)
  if (letters !~ /^[A-Z][A-Z]?[A-Z]?$/) return 0
  for (i = 1; i <= length(letters); i++) {
    c = substr(letters, i, 1)
    if (!(c in ICODE) || index(seen, c) > 0) return 0
    seen = seen c
  }
  return 1
}

# The revision in a tag ("Rev 1", "v1.1", "Rev A"): sets RVAL and returns 1, else 0.
function revision(c,   s, lc) {
  lc = tolower(c)
  if (substr(lc, 1, 3) == "rev") s = substr(lc, 4)
  else if (substr(lc, 1, 1) == "v") s = substr(lc, 2)
  else return 0
  sub(/^[ \t]+/, "", s)
  if (s ~ /^[a-z]$/) { RVAL = index("abcdefghijklmnopqrstuvwxyz", s); return 1 }
  if (s ~ /^[0-9]+(\.[0-9]+)?$/) { RVAL = s + 0; return 1 }
  return 0
}

# classify() in duplicates.ts. Sets TK ("I" ignorable, "K" a difference), TR (region or ""), TV (revision or ""),
# TVF (1 when verified [!]) and TT (the text used when it is a difference).
function classify(whole, inner, isSq,   content, items, n, i, allreg, alllang, letters) {
  TK = "K"; TR = ""; TV = ""; TVF = 0
  TT = trim(squash(lowerk(whole)))
  content = trim(inner)
  if (isSq) {
    if (content == "!") { TK = "I"; TVF = 1 }
    return
  }
  if (content == "") return
  n = split(content, items, ",")
  for (i = 1; i <= n; i++) items[i] = trim(items[i])
  allreg = 1
  for (i = 1; i <= n; i++) if (!((lowerk(items[i])) in RGN)) allreg = 0
  if (allreg) { TK = "I"; TR = RGN[lowerk(items[1])]; return }
  if (n == 1 && isRegionCode(items[1])) {
    letters = toupper(items[1]); TK = "I"
    if (substr(letters, 1, 1) in CODE) TR = CODE[substr(letters, 1, 1)]
    return
  }
  alllang = 1
  for (i = 1; i <= n; i++) if (!((lowerk(items[i])) in LANG)) alllang = 0
  if (alllang) { TK = "I"; return }
  if (revision(content)) { TK = "I"; TV = RVAL; return }
}

# Strips the known game extension (the first one of the console's list that the name ends with, as in parse()).
# Sets PKNOWN. Returns 0 when the name is not a game of this console.
function gameBase(file, fl,   lf, n, i, e) {
  lf = tolower(file); PKNOWN = ""
  if (!(fl in EXTS)) return 0
  n = split(EXTS[fl], E, " ")
  for (i = 1; i <= n; i++) {
    e = E[i]
    if (length(lf) >= length(e) && substr(lf, length(lf) - length(e) + 1) == e) { PKNOWN = e; break }
  }
  if (PKNOWN == "") return 0
  return 1
}

# parse() in duplicates.ts for the base name (extension already removed). Sets PTITLE, PKEY and the tags TT_K,
# TT_R, TT_V, TT_F, TT_T (1..NT). Tags are read left to right, as the replace() in parse() does.
function parseBase(base,   rest, i, L, c, stop, closer, j, d, ok, whole, inner, cleaned, ws, titled, moved, t, pre) {
  NT = 0; rest = ""; L = length(base); i = 1
  while (i <= L) {
    c = substr(base, i, 1)
    if (c == "(" || c == "[") {
      closer = (c == "(") ? ")" : "]"
      stop = (c == "(") ? "()" : "[]"
      ok = 0
      for (j = i + 1; j <= L; j++) {
        d = substr(base, j, 1)
        if (d == closer) { ok = 1; break }
        if (index(stop, d) > 0) break
      }
      if (ok) {
        whole = substr(base, i, j - i + 1)
        inner = substr(base, i + 1, j - i - 1)
        classify(whole, inner, c == "[")
        NT++; TT_K[NT] = TK; TT_R[NT] = TR; TT_V[NT] = TV; TT_F[NT] = TVF
        TT_T[NT] = (TK == "K") ? TT : ""
        rest = rest " "
        i = j + 1
        continue
      }
    }
    rest = rest c
    i++
  }
  cleaned = trim(rest)
  ws = cleaned
  sub(/^[0-9]+ - /, "", ws)
  sub(/^[0-9][0-9][0-9][0-9]?\.[ \t\r\n]*/, "", ws)
  ws = trim(ws)
  titled = squash(ws != "" ? ws : cleaned)
  moved = titled
  if (match(titled, /,[ \t]*[Tt][Hh][Ee]$/) && RSTART > 1) moved = "The " substr(titled, 1, RSTART - 1)
  PTITLE = moved
  PKEY = fold(moved)
}

# Is this name a save file (isSaveFileName in src/core/saves.ts)? Takes the lower-case name.
function isSaveName(lf,   e) {
  for (e in SAVEEXT) if (length(lf) >= length(e) && substr(lf, length(lf) - length(e) + 1) == e) return 1
  if (lf ~ SAVEPAT[1] || lf ~ SAVEPAT[2]) return 1
  return 0
}

# nameFactsOf() in game-release.ts, for the one question the duplicate rules ask: does the name say the game is in
# language want (lower case)? Language tokens in the parentheses ("En", "English"), and the language of a translation
# tag ("[T+Eng]", "[T-Ger]"). Returns 1 or 0. A region is never a language.
function langMatches(file, want,   s, inner, parts, n, k, tok, name, p, r, code, lc, found) {
  found = 0
  s = file
  while (match(s, /\([^()]*\)/)) {
    inner = substr(s, RSTART + 1, RLENGTH - 2)
    s = substr(s, RSTART + RLENGTH)
    n = split(inner, parts, ",")
    for (k = 1; k <= n; k++) {
      tok = trim(parts[k]); name = ""
      if (tok ~ /^[A-Z][a-z]$/ && (tok in LCODE)) name = LCODE[tok]
      else if (tolower(tok) in LFULL) name = LFULL[tolower(tok)]
      if (name != "" && tolower(name) == want) found = 1
    }
  }
  s = file
  while ((p = index(s, "[T")) > 0) {
    r = substr(s, p + 2)
    if (substr(r, 1, 1) == "+" || substr(r, 1, 1) == "-") r = substr(r, 2)
    if (match(r, /^[A-Za-z]+\]/) && RLENGTH - 1 >= 3) {
      code = substr(r, 1, RLENGTH - 1); lc = tolower(code)
      if (lc in ISO3) lc = ISO3[lc]
      if (lc in LFULL && tolower(LFULL[lc]) == want) found = 1
    }
    s = substr(s, p + 2)
  }
  return found
}
