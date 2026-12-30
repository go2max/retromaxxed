# Duplicate groups, from the "G" rows of the Find a game index: root, folder, file, name, bytes, save.
# Same result as findDuplicates() in src/core/duplicates.ts. PREF is the preferred region and LPREF the preferred
# language, both as the lists give them (any case), or empty. The copies are told apart in this order: save, whole file,
# language, region, revision, verified. The app's own region order is not used. Two copies with a save: nobody is kept.
# The checksum list the desktop can use is not on the handheld: its step is left out here.
# Output, one line per fact:
#   D  group folder title copies         a group of two or more copies (group numbers from 1)
#   M  group root file region bytes save keep    each copy; keep is 1 for the suggested copy. On a tie (nothing tells
#                                        the best two apart) every copy has 0: the person chooses, the app doesn't guess
#   X  root folder file                  a copy left out of a "one per game" list (a view only, nothing is put away).
#                                        Only for a group with a suggested copy, and never for a copy with a save
# A row with "-" for bytes or save could not be read (a tab in the name); it is never grouped.
BEGIN { FS = "\t"; PREF = trim(tolower(PREF)); LPREF = trim(tolower(LPREF)); NM = 0; NK = 0 }

$1 != "G" { next }
$6 == "-" || $7 == "-" { next }
{
  root = $2; fl = tolower($3); file = $4; bytes = $6 + 0; save = ($7 + 0) ? 1 : 0
  if (fl == "ports" || (fl in ARC)) next
  if (!gameBase(file, fl)) next
  if (isSaveName(tolower(file))) next
  base = substr(file, 1, length(file) - length(PKNOWN))
  parseBase(base)
  if (PKEY == "") next
  region = ""; rev = 0; ver = 0; nd = 0
  for (t = 1; t <= NT; t++) {
    if (TT_K[t] == "I") {
      if (region == "" && TT_R[t] != "") region = TT_R[t]
      if (TT_V[t] != "" && rev == 0) rev = TT_V[t]
      if (TT_F[t]) ver = 1
    } else {
      nd++; DF[nd] = TT_T[t]
    }
  }
  # Sorted differences, so their order in the name does not matter.
  for (i = 2; i <= nd; i++) { v = DF[i]; j = i - 1; while (j >= 1 && DF[j] > v) { DF[j + 1] = DF[j]; j-- }; DF[j + 1] = v }
  key = fl
  for (i = 1; i <= nd; i++) key = key "\001" DF[i]
  key = key "\002" PKEY
  NM++
  MROOT[NM] = root; MFILE[NM] = file; MFL[NM] = fl; MREG[NM] = region; MREV[NM] = rev; MVER[NM] = ver
  MSAVE[NM] = save; MBYTES[NM] = bytes; MTITLE[NM] = PTITLE
  MLANG[NM] = (LPREF != "" && langMatches(file, LPREF)) ? 1 : 0
  if (!(key in CNT)) { CNT[key] = 0; NK++; KEYS[NK] = key }
  CNT[key]++; BK[key, CNT[key]] = NM
}

# The order of two groups: folder, then title.
function gless(a, b,   c) {
  c = natcmp(GF[a], GF[b])
  if (c != 0) return c < 0
  return natcmp(GT[a], GT[b]) < 0
}

function pref(m) { return (PREF != "" && MREG[m] != "" && tolower(MREG[m]) == PREF) ? 1 : 0 }

# Negative when copy a is better than copy b, 0 when nothing tells them apart (the steps in findDuplicates).
function better(a, b,   pa, pb) {
  if (MSAVE[a] != MSAVE[b]) return MSAVE[b] - MSAVE[a]
  if ((MBYTES[a] > 0) != (MBYTES[b] > 0)) return (MBYTES[a] > 0) ? -1 : 1
  if (MLANG[a] != MLANG[b]) return MLANG[b] - MLANG[a]
  pa = pref(a); pb = pref(b)
  if (pa != pb) return pb - pa
  if (MREV[a] != MREV[b]) return (MREV[b] < MREV[a]) ? -1 : 1
  if (MVER[a] != MVER[b]) return MVER[b] - MVER[a]
  return 0
}

function before(a, b,   c) {
  c = better(a, b)
  return (c != 0) ? c : natcmp(MFILE[a], MFILE[b])
}

END {
  G = 0
  for (k = 1; k <= NK; k++) {
    key = KEYS[k]; n = CNT[key]
    if (n < 2) continue
    for (i = 1; i <= n; i++) ORD[i] = BK[key, i]
    for (i = 2; i <= n; i++) { v = ORD[i]; j = i - 1; while (j >= 1 && before(v, ORD[j]) < 0) { ORD[j + 1] = ORD[j]; j-- }; ORD[j + 1] = v }
    # Two copies with a save: the app won't choose between them, so the person does (as on the desktop).
    saves = 0
    for (i = 1; i <= n; i++) saves += MSAVE[ORD[i]]
    tie = (saves > 1 || better(ORD[1], ORD[2]) == 0) ? 1 : 0
    # The rest are listed by file name, as in findDuplicates. On a tie that is every copy.
    first = tie ? 1 : 2
    for (i = first + 1; i <= n; i++) { v = ORD[i]; j = i - 1; while (j >= first && natcmp(MFILE[v], MFILE[ORD[j]]) < 0) { ORD[j + 1] = ORD[j]; j-- }; ORD[j + 1] = v }
    G++
    GK[G] = ORD[1]; GTIE[G] = tie; GN[G] = n; GT[G] = MTITLE[ORD[1]]; GF[G] = MFL[ORD[1]]
    for (i = 2; i <= n; i++) GO[G, i - 1] = ORD[i]
  }
  # Groups in order of folder, then title (as the list is shown). A merge sort: the list can be thousands long.
  for (i = 1; i <= G; i++) GS[i] = i
  for (w = 1; w < G; w *= 2) {
    for (lo = 1; lo <= G; lo += 2 * w) {
      mid = lo + w - 1; hi = lo + 2 * w - 1
      if (mid > G) mid = G
      if (hi > G) hi = G
      i = lo; j = mid + 1; k = 0
      while (i <= mid && j <= hi) {
        if (gless(GS[j], GS[i])) TMP[++k] = GS[j++]
        else TMP[++k] = GS[i++]
      }
      while (i <= mid) TMP[++k] = GS[i++]
      while (j <= hi) TMP[++k] = GS[j++]
      for (t = 1; t <= k; t++) GS[lo + t - 1] = TMP[t]
    }
  }
  for (i = 1; i <= G; i++) {
    g = GS[i]
    printf "D\t%d\t%s\t%s\t%d\n", i, GF[g], GT[g], GN[g]
    m = GK[g]
    printf "M\t%d\t%s\t%s\t%s\t%d\t%d\t%d\n", i, MROOT[m], MFILE[m], (MREG[m] == "" ? "-" : MREG[m]), MBYTES[m], MSAVE[m], GTIE[g] ? 0 : 1
    for (j = 1; j < GN[g]; j++) {
      m = GO[g, j]
      printf "M\t%d\t%s\t%s\t%s\t%d\t%d\t0\n", i, MROOT[m], MFILE[m], (MREG[m] == "" ? "-" : MREG[m]), MBYTES[m], MSAVE[m]
      # A copy is hidden from "one per game" only when the app has a choice and the copy has no save.
      if (!GTIE[g] && !MSAVE[m]) printf "X\t%s\t%s\t%s\n", MROOT[m], MFL[m], MFILE[m]
    }
  }
}
