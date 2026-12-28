# 59 and 103: Collections for the handheld

**What it does.** The app makes a collection from a tag, or from games you pick. It writes one list per collection to the helper's folder on the card (`rk3326-studio/collections/<name>.list`). At each start, before the menu, the start-up script (`boot.sh`) writes the menu's own file, `custom-<name>.cfg`, and adds the name to `CollectionSystemsCustom` in `es_settings.cfg`. Removing a list moves it to the archive; the next start takes the collection off the menu.

**Files.** `src/core/collections.ts` (names, list format, screen, save, remove), `src/core/handheld.ts` (list reads and safe writes, appended at the end), `src/main/tools/collections.ts`, `src/renderer/src/tools/collections/` (screen and CSS), `handheld/payload/boot.sh` (section "Collections", and three hooks: journal kinds `cfile` and `clist`, and the folder), `src/core/ledger.ts` (action label), `docs/handheld-helper.md` (two rows). Tests: `test/collections.test.ts`, `test/handheld-collections.test.ts`.

**Decisions.**
- Lists hold card paths only. Each game's device path (`/roms` or `/roms2`) is found by the start-up script, per game, when it writes the menu file.
- One app, no new Tools script (issue #59 suggested one; not built).
- Menu format and key read from EmulationStation-fcamod, `es-app/src/CollectionSystemManager.cpp` (folder `~/.emulationstation/collections`, `custom-<name>.cfg`, one path per line, `CollectionSystemsCustom` comma list). Source: https://github.com/christianhaitian/EmulationStation-fcamod/blob/master/es-app/src/CollectionSystemManager.cpp
- Only one item of the comma list changes. Undo removes our name and, if we wrote the key line, the line. A file or name made by hand is never touched.
- A list is kept as the owner left it if the menu file was changed on the handheld. The notes file says so.
- Names are refused when the menu already uses them, ignoring capitals.

**Not done.** No copy of the definitions on the computer (#59 asked for one). No collection editing from the computer on the Linux side. Updating a list made from picked games (only tag lists have "Update"). Artwork.

**Not tested.** Nothing ran on a real handheld. Tested in a fake root only, with `bash`, GNU `awk` and `sha256sum`. Not checked: whether the menu rewrites `es_settings.cfg` on exit; dArkOS forks; the second card mounted late (a later start rewrites the menu file, so it should recover).

**If this breaks, look at.** `handheld/payload/boot.sh`, function `apply_collections` and `edit_custom_list`; the card's `rk3326-studio/collections-notes.txt`; the journal at `/var/lib/rk3326-studio/changes.tsv` (kinds `cfile`, `clist`, `mkdir`); and `src/core/collections.ts` `parseList` for lists the app says are damaged.
