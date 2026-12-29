# 333 Save copies on the handheld

**What it does.** With "Keep a second copy of each save on the card" on (off by default), the handheld keeps the last 5
versions of each save in `rk3326-studio/save-copies/`. Each version has a record (`.sha`: sha256, size, kind). The game-end
pass compares every save; the start pass checks 200 saves in turn. Saves are compared by size and time and, when those
differ, by bytes, so a clock that went back or was corrected never hides a change.

**Room.** In-game saves and save states share a total of 256 MB; states may use at most 96 MB. When a new version does not
fit, the oldest states go first, then the oldest extra versions of other saves. The last version of every save is never
dropped. Free space is kept above the larger of 200 MB and 2 % of the card. The one status line
("checked N of M saves; copied; not copied: too big, empty, no room, could not be read, could not be written") is shown
in the desktop Saves tab.

**Files.** `handheld/payload/boot.sh` (`pick_saves`, `copy_pass`, `make_room`, `store_version`, `restore_copy`,
`write_save_status`; stop points `RK3326_SAVECOPY_TEST_CRASH`); `handheld/payload/game-end.sh` (full pass);
`handheld/app.sh` (after-stage unit `TimeoutStartSec=150`); `handheld/screens/45-save-copies.sh`;
`src/core/handheld-copies.ts`, `src/core/save-copies.ts`; `src/main/saves.ts`, `src/preload/saves-api.ts`,
`src/renderer/src/HandheldCopies.tsx`, `Saves.tsx`, `styles.css`.

**Decisions.** No date is used to skip a save. A start checks 200 saves in turn (a cursor per store), so it stays
short on a big card; the game-end pass checks all of them. Versions are ordered by counter, not time. Names are hex on
the card. A new version never takes an existing name. Desktop paths go only through `decodeSaveHex` and `saveRefusal`.
An unfinished bring-back (`*.rk3326-tmp` from before this start) is removed at the next pass; a newer one is left alone.

**Time budget (after stage).** Volume 2 s, Wi-Fi looks 10 s, SSH looks and waits about 14 s, SSH timeouts 70 s, copies
40 s, overhead 5 s: about 141 s, so the unit limit is 150 s. A test adds these up from the scripts.

**Measured here (not on a handheld).** Start pass (200 of 2,000 saves, 20,000 other files): 0.7 s. Game-end pass (all
2,000): 1.2 s. First copy of 2,000 saves takes several start passes (about 40 s each here).

**Not done.** Real power cuts, start-up time on a handheld, and the handheld's own copy list screenshot need a device
(#305). A stopped bring-back that leaves its temp file is removed at the next pass, not at once.

**If this breaks, look at.** `pick_saves` (the batch), `copy_pass`, `make_room` (room rules), `store_version` (record and
checks), `restore_copy`, and `readHandheldCopies` (desktop check).
