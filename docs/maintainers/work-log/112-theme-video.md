# 112 Video and Theme Manager

## What it does
A tool called "Themes and video previews", in the Pictures and sound group.
- **Themes:** lists every folder in the card's `themes` folder, with its file count and size. A theme with no picture is marked. A link is shown and never followed. A folder that can't be read is marked, not counted as fine.
- **Theme in use:** read from `es_settings.cfg` at the top of the games partition. That file is usually on the handheld's Linux part, so the app usually says it can't tell, and asks before setting any theme aside.
- **Set a theme aside:** moves all of its files into the card's archive, with undo in History. Refuses the theme in use, the only theme, links, unreadable themes, and themes over the change limit.
- **Video previews:** per console, the number of videos and their size. Setting one console's videos aside moves them and removes their `<video>` entries from its game list. Undo puts back both.

## Files
- `src/core/theme-video.ts`: listing, the in-use check, planning. Reading only.
- `src/core/changes.ts`: `planThemeFolder` (new, narrow) and `MAX_CHANGE_FILES` (now exported). Theme folders are on the restricted list, so `planFiles` can't be used for them.
- `src/core/gamelist-edit.ts`: `removeVideoTags` (new). Removes only the `<video>` lines, reads back, and refuses on mismatch.
- `src/main/tools/theme-video.ts`: the five actions. Accepts item numbers only.
- `src/renderer/src/tools/theme-video/tool.tsx` and `tool.css`: the screen.
- `test/theme-video.test.ts`: 15 tests.

## Decisions and why
- **Themes list does not use `scanThemes`.** It skips links without saying so, and returns nothing for an unreadable folder. The new listing shows both.
- **Refuse, don't split, above 2,000 files.** One change holds at most 2,000 files (`MAX_CHANGE_FILES`). A bigger theme or console is refused with the count. Splitting would mean several undo records for one action.
- **Game list first, then files.** If the files then fail, every video is still there and only a tag is gone. The other order could leave a tag pointing at a missing file.
- **Two History entries for a console.** One for the game list, one for the files. Undo both.
- **Empty folders stay.** An emptied theme folder is left in place. Nothing is deleted.
- **Ask before setting aside when the theme in use is unknown.** The window asks "Is this theme not the one the menu uses?" first.

## Not done or not tested
- Choosing another theme from the computer: out of scope (#126 decides the settings route).
- Video playback and theme previews as images: not built. Pictures are only flagged.
- Not tested on a real handheld or on Windows/macOS. Symlink tests need the same permission as the existing media test.
- Cards with two games partitions: sets are per partition, but only one is tested.
- The in-use check works only when `es_settings.cfg` is on the games partition.

## If this breaks, look at…
- Wrong sizes or missing themes: `listThemes` and `measureTheme` in `src/core/theme-video.ts`.
- A theme or console that won't set aside: its status note and the refusal in `planThemeSetAside` / `planConsoleVideos`.
- A game list that changed or got an entry removed by mistake: `removeVideoTags` in `src/core/gamelist-edit.ts`.
- Undo not restoring: `planThemeFolder` in `src/core/changes.ts` and the existing `undoChange`.
