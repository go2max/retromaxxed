# 149 Console Menu Organizer

**What it does.** The Handheld tab gets a "Consoles in the menu" section. It lists each console on the card with its game count, and lets you show or hide each one. It also sets the menu's sort order. The choice is saved to `rk3326-studio/settings.conf` as two lines, `hidden=alg;wolf` and `sort=alpha`. The handheld's start-up script writes them into EmulationStation's `es_settings.cfg` before EmulationStation starts.

**Files.**
- `src/core/handheld.ts`: parse and write the two lines; `readConsoleMenu`, `saveConsoleMenu`, `consoleFoldersTable`.
- `handheld/payload/boot.sh`: `apply_console_menu` (its own function), `CONSOLE_FOLDERS`, and the two readers in `load_settings`.
- `src/main/handheld.ts`, `src/preload/handheld-api.ts`: `handheld:consoles-read` and `handheld:consoles-save`.
- `src/renderer/src/handheld/ConsoleMenu.tsx` (new), `HandheldTab.tsx`, `Report.tsx`, `handheld.css`.
- Tests: `test/console-menu.test.ts` (new), and six new cases at the end of `test/handheld-script.test.ts`.

**Decisions and why.**
- The ES key and separator were confirmed in christianhaitian/EmulationStation-fcamod (`es-app/src/SystemData.cpp` line 720 reads `HiddenSystems` split on `;`; `views/SystemView.cpp` line 479 and `CollectionSystemManager.cpp` line 282 read `SortSystems`). dArkOS `es_settings.cfg` files carry both keys.
- Sort values: `alpha`, `manufacturer`, `hardware`, `releaseDate`; "none" writes an empty value. The maker, hardware and year orders need the menu's system details, so they may do nothing on some builds. The UI says so.
- A custom order (`es_systems.cfg`) is not built. It would not survive system updates.
- A name in the menu's list that the app does not know is kept, so a console hidden on the handheld stays hidden.
- A missing `HiddenSystems` or `SortSystems` key is not added. A note goes to `handheld-changes.txt` instead.
- At least one console with games must stay visible. The app checks this from its own game count. With no games on the Tools card, the app checks every known console, since a second games card may hold them. The boot script counts non-empty console folders on both games cards (roms and roms2, via `other_games_root`).
- A count that fails is "couldn't be read", never "no games".
- A console hidden on the handheld itself is shown again at the next start after the first save from the app, because the card's list replaces it. The screen says so before the first save and next to the list afterwards.
- The section sits after the settings save bar in the page, so the sticky bar never covers its rows. Checked at 640x600.
- The game count is taken before the card is locked; the save checks the list it is given, not the games.

**Not done or not tested.**
- Nothing has run on a real handheld. The dArkOS and ArkOS menus have not been checked on a card.
- Undo restores the original line whatever the person changed since. The screensaver setting works the same way.
- The page's sticky "Save to card" bar can cover the bottom of this section on a short window.
- Custom order, and the "Also hide them in the list" button, are not tested on a card.
- Two real cards (roms and roms2) are tested with a fake root only.

**If this breaks, look at.**
- `apply_console_menu` in `handheld/payload/boot.sh`, and the notes it writes to `rk3326-studio/handheld-changes.txt`.
- `saveConsoleMenu` and `readConsoleMenu` in `src/core/handheld.ts`.
- `ConsoleMenu.tsx`: the Save button is disabled while the list is empty of visible consoles.
