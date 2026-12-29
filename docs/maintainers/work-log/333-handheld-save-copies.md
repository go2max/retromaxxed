# 333 Save copies on the handheld

**What it does.** With "Keep a second copy of each save on the card" on (off by default), the handheld keeps the last 5
versions of each save in `rk3326-studio/save-copies/`, each with a record (`.sha`: sha256 and size). Copies are made at
the end of a game (background) and in the after stage at start. An empty or too big save is not copied; a much smaller
save is kept beside the good copy, which is never pushed out. The handheld's "Bring back a save" screen puts a copy back
and keeps the save that was there. In the desktop Saves tab, "Kept on the card by the handheld" lists the copies,
checks each against its record, and puts one back through a change record (one Undo in History).

**Files.** `handheld/payload/boot.sh` (copy functions, `save-list`, `save-restore`, stop points `RK3326_SAVECOPY_TEST_CRASH`);
`handheld/payload/game-end.sh`; `handheld/screens/45-save-copies.sh`; `src/core/save-copies.ts` (list reader);
`src/core/handheld-copies.ts` (desktop read, plan, apply via `applySaves`); `src/main/saves.ts`, `src/preload/saves-api.ts`,
`src/renderer/src/HandheldCopies.tsx`, `Saves.tsx`, `styles.css` (the tab); `src/core/backup.ts` (the app's folder is not
a save folder); the settings in `handheld.ts` and the handheld tab.

**Decisions.** Versions are ordered by a counter, not by time (handheld clocks are often wrong). Names are hex on the
card, so spaces, quotes, `$` and new lines are exact. Only files changed since the last complete pass are read (a stamp
file), so a steady card costs one find. A new version never takes an existing name. Desktop paths go only through
`decodeSaveHex` and `saveRefusal`; a copy that does not match its record is shown as damaged and can't be put back.

**Not done.** Not tested on a real handheld or a real power cut (see #305 lines in the PR). The handheld's copy list
is not screenshot-tested. Temporary files of a stopped bring-back stay as `*.rk3326-tmp` in the games folder until the
next bring-back of that save.

**Tested.** Shell (`test/handheld-save-copies.test.ts`, 28): deleted, emptied and cut-off saves come back exactly; a stop
at each step of storing a version, dropping the oldest, and putting a copy back (`RK3326_SAVECOPY_TEST_CRASH`); a
read-only card; shrinking saves; damaged and unrecorded copies refused; 2,000 saves. Desktop (`test/handheld-copies.test.ts`,
8): listing, damaged, refused names, bring-back with one Undo, changed-since-preview. Real app: `work/hh` screenshots.

**If this breaks, look at.** `store_version` and `prune_versions` (boot.sh), `restore_copy`, `readHandheldCopies` and
`applyHandheldRestore` (handheld-copies.ts), and the Saves tab section (HandheldCopies.tsx).
