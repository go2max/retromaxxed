# 333 Save copies on the handheld

**What it does.** With "Keep a second copy of each save on the card" on (off by default), the handheld keeps the last 5
versions of each save in `rk3326-studio/save-copies/` on the card. Copies are made when a game ends (in the background)
and in the after stage at start. A save that is empty, much smaller than its last copy, or too big is never copied over a
good copy. "Bring back a save" in the handheld app lists the games with copies, then the copies (by counter, with size
and "about" time), and puts one back. The save that is there is kept as a copy first.

**Files.**
- `handheld/payload/boot.sh`: the copy functions (`copy_saves`, `copy_pass`, `store_version`, `restore_copy`,
  `save_list`, `save_copies_remove`), the `copy-saves`, `save-list`, `save-restore` and `save-remove` commands, the
  after-stage call (last, time-limited).
- `handheld/payload/game-end.sh`: starts `copy-saves` in the background when copies are on or their removal was asked.
- `handheld/screens/45-save-copies.sh`: the "Bring back a save" screen.
- `handheld/screens/45-save-copies.sh`: the "Bring back a save" screen.
- `src/core/handheld.ts`, `handheld-types.ts`, `src/main/handheld.ts`, `src/preload/handheld-api.ts`,
  `src/renderer/src/handheld/*`: the `saveCopies` setting, the toggle, and the question when it is turned off.
- `src/core/save-copies.ts`: reads the list the handheld writes (for the desktop app; no UI yet).
- `src/core/backup.ts`: the app's own folder is no longer a save folder, so copies are not backed up as saves.
- Tests: `test/handheld-save-copies.test.ts` (bash, fake card), `test/save-copies.test.ts`.

**Decisions and why.**
- Versions are ordered by a counter in the file names and the index, never by time: handheld clocks are often wrong.
- Index lines hold hex names, so a name with spaces, quotes, `$` or a new line is exact.
- Only files changed since the last complete pass are looked at (a stamp file, `find -newer`): one find on a steady card. Copies go on the other games card when there is one.
- A new version never takes a name that exists, so a stop cannot overwrite a complete version.
- Turning off asks first. "Yes" writes `saveCopiesRemove=1`; the handheld then removes only `save-copies/`.

**Not done.**
- The desktop Saves tab does not show the copies yet (only the reader `save-copies.ts` exists).
- No bring-back from the desktop app, so no Undo through `changes.ts` yet.
- No screenshots of the handheld screen or the desktop tab. A read-only card is tested as a failing `cp` and `mv`.
- The 2,000-save start time is measured on this computer (under 0.5 s steady), not on a handheld. That needs a device.

**Tested.** Deleted, emptied, cut-off saves; stops at copy and rename; names with spaces, quotes, `$` and a new line;
two cards; full card (failing copy); 2,000 saves steady run; oldest-out; turning off; the game-end hook. A deliberate break
of the "empty and small saves never replace a copy" guard made two tests fail; the guard was restored.
**If this breaks, look at.** `copy_pass` (the stamp and the skip), `store_version` (the name and the checks), and
`restore_copy`. The bash tests run the script the app installs (from `buildApp()`).
